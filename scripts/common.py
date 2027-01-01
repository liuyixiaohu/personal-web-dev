"""Shared utilities for event fetch/merge scripts.

HTTPS calls go through a requests session. A bare ``requests.get`` or
``requests.post`` never installs an SSLContext. The adapter keeps certificate
and hostname checks on and offers the hybrid group first.
"""

from __future__ import annotations

import http.client
import json
import os
import ssl
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import requests
from requests.adapters import HTTPAdapter

# Hybrid first. Both classical groups stay until a logged handshake shows the hybrid.
TLS_GROUPS = ("X25519MLKEM768", "secp384r1", "x25519")


def group_list() -> str:
    return ":".join(TLS_GROUPS)


def client_context() -> ssl.SSLContext:
    """Default-verifying context whose ClientHello leads with the hybrid group."""
    context = ssl.create_default_context()
    if context.verify_mode != ssl.CERT_REQUIRED or context.check_hostname is not True:
        raise RuntimeError(
            "ssl.create_default_context() did not leave certificate and hostname verification on."
        )
    if not hasattr(context, "set_groups"):
        raise RuntimeError(
            "ssl.SSLContext.set_groups is missing. "
            f"Python {sys.version.split()[0]} ({ssl.OPENSSL_VERSION}) cannot set TLS groups. "
            "Python 3.15 or newer, linked to OpenSSL 3.5 or newer, is required."
        )
    groups = group_list()
    try:
        context.set_groups(groups)
    except NotImplementedError as exc:
        raise RuntimeError(
            "ssl.SSLContext.set_groups is not implemented by this OpenSSL. "
            f"{ssl.OPENSSL_VERSION} is too old to offer X25519MLKEM768."
        ) from exc
    except (ssl.SSLError, ValueError) as exc:
        raise RuntimeError(
            f"OpenSSL rejected the TLS group list {groups} ({ssl.OPENSSL_VERSION}). "
            "OpenSSL 3.5 or newer is required, and it must accept "
            "X25519MLKEM768, secp384r1, and x25519. This step does not continue "
            "with the default groups."
        ) from exc
    return context


class HybridTLSAdapter(HTTPAdapter):
    """HTTPS adapter. requests uses the context only for sessions that mount this."""

    def __init__(self, *args, **kwargs) -> None:
        self.ssl_context = client_context()
        super().__init__(*args, **kwargs)

    def init_poolmanager(self, connections, maxsize, block=False, **pool_kwargs):
        pool_kwargs["ssl_context"] = self.ssl_context
        return super().init_poolmanager(connections, maxsize, block=block, **pool_kwargs)

    def proxy_manager_for(self, proxy, **proxy_kwargs):
        proxy_kwargs["ssl_context"] = self.ssl_context
        return super().proxy_manager_for(proxy, **proxy_kwargs)

    def build_connection_pool_key_attributes(self, request, verify, cert=None):
        # Per-request pool kwargs replace the manager context. Put ours here or
        # requests speaks TLS with its own default groups.
        if verify is False:
            raise RuntimeError(
                "Certificate verification must stay on. Refusing to send without it."
            )
        host_params, pool_kwargs = super().build_connection_pool_key_attributes(
            request, verify, cert
        )
        pool_kwargs["ssl_context"] = self.ssl_context
        return host_params, pool_kwargs

    def send(self, request, stream=False, timeout=None, verify=True, cert=None, proxies=None):
        if verify is False:
            raise RuntimeError(
                "Certificate verification must stay on. Refusing to send without it."
            )
        response = super().send(
            request,
            stream=stream,
            timeout=timeout,
            verify=verify,
            cert=cert,
            proxies=proxies,
        )
        log_response_group(response)
        return response


def https_session() -> requests.Session:
    """Session for Luma, Cloudflare, and the other HTTPS calls in these scripts."""
    session = requests.Session()
    session.mount("https://", HybridTLSAdapter())
    return session


def _ssl_socket(response: requests.Response) -> ssl.SSLSocket | None:
    raw = getattr(response, "raw", None)
    connection = getattr(raw, "_connection", None)
    if connection is None:
        connection = getattr(raw, "connection", None)
    sock = getattr(connection, "sock", None)
    if isinstance(sock, ssl.SSLSocket):
        return sock
    return None


def log_negotiated_group(sock: object) -> None:
    """Record SSLSocket.group() only. Never certificates, tokens, or bodies."""
    if not isinstance(sock, ssl.SSLSocket):
        return
    try:
        name = sock.group()
    except NotImplementedError as exc:
        raise RuntimeError(
            "SSLSocket.group() is not implemented by this OpenSSL. "
            f"{ssl.OPENSSL_VERSION} cannot report the negotiated TLS group."
        ) from exc
    if not isinstance(name, str) or not name:
        raise RuntimeError("The TLS handshake finished without a negotiated group name.")
    _emit_group(name)


def log_response_group(response: object) -> None:
    if isinstance(response, requests.Response):
        url = response.url or ""
        if url.startswith("http://"):
            return
        sock = _ssl_socket(response)
        if sock is None:
            raise RuntimeError("Could not read the negotiated TLS group from the HTTPS response.")
        log_negotiated_group(sock)
        return
    if isinstance(response, http.client.HTTPResponse):
        # HTTPResponse.fp is a BufferedReader over SocketIO. _sock is the SSLSocket.
        fp = getattr(response, "fp", None)
        raw = getattr(fp, "raw", None)
        sock = getattr(raw, "_sock", None)
        if not isinstance(sock, ssl.SSLSocket):
            raise RuntimeError("Could not read the negotiated TLS group from the HTTPS response.")
        log_negotiated_group(sock)


def _emit_group(name: str) -> None:
    line = f"Negotiated TLS group: {name}"
    print(line)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if not summary:
        return
    with open(summary, "a", encoding="utf-8") as handle:
        handle.write(f"- {line}\n")


def request_with_retry(
    url: str,
    params: dict | None = None,
    headers: dict | None = None,
    page: int = 0,
    max_retries: int = 1,
    backoff: float = 2.0,
) -> requests.Response:
    """GET *url* with retry on transient and 5xx errors.

    Returns the raw ``requests.Response`` so callers can use ``.json()``
    or ``.text`` as needed. HTTPS calls use ``https_session`` so the hybrid
    group list is actually offered.
    """
    for attempt in range(max_retries + 1):
        session = https_session()
        try:
            resp = session.get(url, params=params, headers=headers, timeout=30)
            resp.raise_for_status()
            return resp
        except (requests.exceptions.ConnectionError, requests.exceptions.Timeout) as e:
            if attempt < max_retries:
                print(f"  Retry page {page} after transient error: {e}")
                time.sleep(backoff)
            else:
                raise
        except requests.exceptions.HTTPError as e:
            status = e.response.status_code if e.response is not None else 0
            if status >= 500 and attempt < max_retries:
                print(f"  Retry page {page} after server error {status}")
                time.sleep(backoff)
            else:
                raise
        finally:
            session.close()
    # Unreachable in practice (the last attempt either returns or raises),
    # but keeps mypy happy.
    raise RuntimeError("request_with_retry: exhausted retries without result")


def merge_into(merged: dict[str, dict], events: list[dict], label: str) -> None:
    """Merge *events* into *merged* (keyed by api_id), deduplicating categories.

    For each event, if the api_id already exists the *label* is appended to its
    categories list (unless already present).  Otherwise the event is inserted
    with ``categories=[label]``.

    Prints the number of events merged.
    """
    new_count = 0
    updated_count = 0
    for event in events:
        aid = event["api_id"]
        if aid in merged:
            cats = merged[aid].get("categories", [])
            if label not in cats:
                cats.append(label)
                merged[aid]["categories"] = cats
            updated_count += 1
        else:
            event["categories"] = [label]
            merged[aid] = event
            new_count += 1
    print(f"  {len(events)} events fetched ({new_count} new to merge, {updated_count} duplicates)")


def load_old_events(data_file: Path) -> tuple[dict[str, dict], str]:
    """Read an existing events JSON file and return (old_map, old_updated_at).

    old_map is keyed by api_id so callers can preserve first_seen_at timestamps.
    Returns empty dict and empty string if the file doesn't exist or is invalid.
    """
    if not data_file.exists():
        return {}, ""
    try:
        with open(data_file) as f:
            data = json.load(f)
        old_updated_at = data.get("updated_at", "")
        old_map = {e["api_id"]: e for e in data.get("events", []) if e.get("api_id")}
        return old_map, old_updated_at
    except (json.JSONDecodeError, KeyError) as e:
        print(f"  Warning: could not read {data_file.name}: {e}")
        return {}, ""


def stamp_first_seen(
    merged: dict[str, dict],
    old_map: dict[str, dict],
    now_iso: str,
) -> None:
    """Copy first_seen_at from old data or set it to now_iso for new events."""
    for aid, event in merged.items():
        old_entry = old_map.get(aid)
        if old_entry and old_entry.get("first_seen_at"):
            event["first_seen_at"] = old_entry["first_seen_at"]
        else:
            event["first_seen_at"] = now_iso


def save_events(
    data_file: Path,
    all_events: list[dict],
    old_updated_at: str,
    now_iso: str,
    new_ids: list[str],
    *,
    min_events: int = 1,
) -> bool:
    """Write events JSON with a zero-event safety check.

    Refuses to overwrite a non-empty file with 0 events, which would
    indicate a fetch failure rather than a genuine empty result.
    Returns False when that refusal happens, True after a write.
    """
    if len(all_events) < min_events and data_file.exists():
        old_count = 0
        try:
            with open(data_file) as f:
                old_count = len(json.load(f).get("events", []))
        except Exception:
            pass
        if old_count > 0:
            print(
                f"  Safety: refusing to overwrite {data_file.name} "
                f"({old_count} events) with {len(all_events)} events. "
                f"This looks like a fetch failure."
            )
            return False

    output = {
        "updated_at": now_iso,
        "previous_updated_at": old_updated_at,
        "new_event_ids": new_ids,
        "events": all_events,
    }

    data_file.parent.mkdir(parents=True, exist_ok=True)
    with open(data_file, "w") as f:
        json.dump(output, f, indent=2, ensure_ascii=False)

    print(f"Saved {len(all_events)} events to {data_file}")
    if new_ids:
        print(f"New events: {', '.join(new_ids[:10])}{'...' if len(new_ids) > 10 else ''}")
    return True


# --- Persistent state for "what we've already seen" ---
# Lives in data/seen_events.json. The public file is the live catalog;
# this state only remembers first_seen_at and end_at across daily fetches.

def load_seen_events(seen_file: Path) -> tuple[dict[str, dict], str]:
    """Load seen-events state. Returns (events_map, last_pruned_at_iso).

    events_map shape: {api_id: {"first_seen_at": iso, "end_at": iso | None}}
    Returns ({}, "") if the file doesn't exist or is malformed.
    """
    if not seen_file.exists():
        return {}, ""
    try:
        with open(seen_file) as f:
            data = json.load(f)
        return data.get("events", {}), data.get("last_pruned_at", "")
    except (json.JSONDecodeError, KeyError) as e:
        print(f"  Warning: could not read {seen_file.name}: {e}")
        return {}, ""


def save_seen_events(
    seen_file: Path,
    events_map: dict[str, dict],
    last_pruned_at: str,
) -> None:
    """Write seen-events state. Keys sorted for stable diffs."""
    output = {
        "last_pruned_at": last_pruned_at,
        "events": dict(sorted(events_map.items())),
    }
    seen_file.parent.mkdir(parents=True, exist_ok=True)
    with open(seen_file, "w") as f:
        json.dump(output, f, indent=2, ensure_ascii=False)
    print(f"Saved {len(events_map)} seen IDs to {seen_file}")


def prune_past_events(
    events_map: dict[str, dict],
    now: datetime,
    *,
    keep: set[str] | None = None,
) -> int:
    """Drop entries whose end_at is in the past — they won't reappear in
    Luma's catalog and we don't need to remember them. Returns count pruned.

    ``keep`` ids stay even if they have already ended, because the public
    catalog still lists them and every published id must exist in seen state.
    """
    retained = keep or set()
    pruned = 0
    for aid in list(events_map.keys()):
        if aid in retained:
            continue
        end_at = events_map[aid].get("end_at")
        if not end_at:
            continue
        try:
            end_dt = datetime.fromisoformat(end_at.replace("Z", "+00:00"))
        except (ValueError, AttributeError):
            continue
        if end_dt < now:
            del events_map[aid]
            pruned += 1
    return pruned


def main() -> int:
    """Exit unless this interpreter can offer the group list. No network, no secrets."""
    print(f"Python {sys.version.split()[0]}")
    print(ssl.OPENSSL_VERSION)
    try:
        client_context()
    except RuntimeError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    print(f"OpenSSL accepted the TLS group list {group_list()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
