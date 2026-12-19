"""TLS group list for Luma, Cloudflare, and the other Python HTTPS calls.

The context is the one ``ssl.create_default_context()`` returns, with
certificate and hostname checks left on. The group list is
X25519MLKEM768, secp384r1, x25519. A missing ``set_groups`` or a rejected
group name fails the call. There is no fallback to the default groups.
"""

from __future__ import annotations

import importlib.util
import socket
import ssl
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import requests
from requests.adapters import HTTPAdapter

from scripts import common
from scripts.enrich_event_summaries import fetch_detail


def _assert_hybrid_context(test, context, record):
    test.assertIsInstance(context, ssl.SSLContext)
    test.assertIn(context, record.created)
    test.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
    test.assertIs(context.check_hostname, True)
    matched = [groups for candidate, groups in record.groups if candidate is context]
    test.assertTrue(matched)
    test.assertEqual(matched[0].split(":"), ["X25519MLKEM768", "secp384r1", "x25519"])


class OfferedGroupsCase(unittest.TestCase):
    def setUp(self):
        self.record = SimpleNamespace(groups=[], created=[])
        original_set = ssl.SSLContext.set_groups
        original_create = ssl.create_default_context
        record = self.record

        def spy_set(ctx, groups):
            record.groups.append((ctx, groups))
            return original_set(ctx, groups)

        def spy_create():
            context = original_create()
            record.created.append(context)
            return context

        self._patches = [
            patch.object(ssl.SSLContext, "set_groups", spy_set),
            patch.object(ssl, "create_default_context", spy_create),
        ]
        for item in self._patches:
            item.start()

    def tearDown(self):
        for item in reversed(self._patches):
            item.stop()


class ClientContextTests(OfferedGroupsCase):
    def test_client_context_leads_with_hybrid(self):
        context = common.client_context()

        _assert_hybrid_context(self, context, self.record)


class FailClosedTests(unittest.TestCase):
    def test_missing_set_groups_fails_closed(self):
        real = ssl.create_default_context

        def fake():
            context = real()

            class Proxy:
                verify_mode = context.verify_mode
                check_hostname = context.check_hostname

            return Proxy()

        with patch.object(common.ssl, "create_default_context", fake):
            with self.assertRaisesRegex(RuntimeError, "set_groups is missing"):
                common.client_context()

    def test_rejected_group_does_not_fall_through(self):
        real = ssl.create_default_context

        def fake():
            context = real()

            def reject(groups):
                raise ssl.SSLError("unrecognized group")

            context.set_groups = reject
            return context

        with patch.object(common.ssl, "create_default_context", fake):
            with self.assertRaisesRegex(RuntimeError, "rejected the TLS group list"):
                common.client_context()

    def test_unimplemented_set_groups_fails_closed(self):
        real = ssl.create_default_context

        def fake():
            context = real()

            def reject(groups):
                raise NotImplementedError("no groups")

            context.set_groups = reject
            return context

        with patch.object(common.ssl, "create_default_context", fake):
            with self.assertRaisesRegex(RuntimeError, "not implemented"):
                common.client_context()

    def test_refuses_context_without_verification(self):
        real = ssl.create_default_context

        def fake():
            context = real()
            context.check_hostname = False
            context.verify_mode = ssl.CERT_NONE
            return context

        with patch.object(common.ssl, "create_default_context", fake):
            with self.assertRaisesRegex(RuntimeError, "verification"):
                common.client_context()

    def test_probe_accepts_group_list(self):
        from io import StringIO
        from contextlib import redirect_stdout

        buffer = StringIO()
        with redirect_stdout(buffer):
            code = common.main()
        self.assertEqual(code, 0)
        output = buffer.getvalue()
        self.assertIn(
            "OpenSSL accepted the TLS group list X25519MLKEM768:secp384r1:x25519",
            output,
        )
        self.assertNotIn("BEGIN CERTIFICATE", output)

    def test_probe_fails_closed(self):
        from io import StringIO
        from contextlib import redirect_stderr

        def boom():
            raise RuntimeError("ssl.SSLContext.set_groups is missing. example")

        buffer = StringIO()
        with patch.object(common, "client_context", boom), redirect_stderr(buffer):
            code = common.main()
        self.assertEqual(code, 1)
        self.assertIn("set_groups is missing", buffer.getvalue())


class GroupLogTests(unittest.TestCase):
    def test_emits_only_the_group_name(self):
        from io import StringIO
        from contextlib import redirect_stdout
        from tempfile import TemporaryDirectory

        with TemporaryDirectory() as directory:
            summary = Path(directory) / "summary.md"
            buffer = StringIO()
            with (
                patch.dict("os.environ", {"GITHUB_STEP_SUMMARY": str(summary)}),
                redirect_stdout(buffer),
            ):
                common._emit_group("X25519MLKEM768")
            captured = buffer.getvalue()
            self.assertEqual(captured, "Negotiated TLS group: X25519MLKEM768\n")
            self.assertEqual(
                summary.read_text(encoding="utf-8"),
                "- Negotiated TLS group: X25519MLKEM768\n",
            )
            self.assertNotIn("BEGIN CERTIFICATE", captured)
            self.assertNotIn("ghp_", captured)

    def test_ignores_non_ssl_sockets(self):
        from io import StringIO
        from contextlib import redirect_stdout

        buffer = StringIO()
        with redirect_stdout(buffer):
            common.log_negotiated_group(object())
        self.assertEqual(buffer.getvalue(), "")

    def test_response_group_requires_a_negotiated_name(self):
        from io import StringIO
        from contextlib import redirect_stdout
        from tempfile import TemporaryDirectory

        left, right = socket.socketpair()
        context = ssl.create_default_context()
        sock = context.wrap_socket(
            left,
            server_hostname="fixture.invalid",
            do_handshake_on_connect=False,
        )
        try:
            response = requests.Response()
            response.url = "https://api.cloudflare.com/"
            response.raw = SimpleNamespace(_connection=SimpleNamespace(sock=sock))
            with TemporaryDirectory() as directory:
                summary = Path(directory) / "summary.md"
                buffer = StringIO()
                with (
                    patch.dict("os.environ", {"GITHUB_STEP_SUMMARY": str(summary)}),
                    redirect_stdout(buffer),
                    self.assertRaisesRegex(RuntimeError, "without a negotiated group"),
                ):
                    common.log_response_group(response)
                self.assertEqual(buffer.getvalue(), "")
                self.assertFalse(summary.exists())
                self.assertNotIn("BEGIN CERTIFICATE", buffer.getvalue())
        finally:
            sock.close()
            right.close()

    def test_response_group_fails_when_the_socket_is_gone(self):
        from io import StringIO
        from contextlib import redirect_stdout

        response = requests.Response()
        response.url = "https://api.cloudflare.com/client/v4/zones"
        response.raw = SimpleNamespace(_connection=None)
        buffer = StringIO()
        with redirect_stdout(buffer), self.assertRaisesRegex(RuntimeError, "negotiated TLS group"):
            common.log_response_group(response)
        self.assertEqual(buffer.getvalue(), "")


class AdapterTests(OfferedGroupsCase):
    def test_adapter_mounts_the_verifying_context(self):
        session = common.https_session()
        adapter = session.get_adapter("https://api.lu.ma/")

        self.assertIsInstance(adapter, common.HybridTLSAdapter)
        _assert_hybrid_context(self, adapter.ssl_context, self.record)
        self.assertIs(adapter.poolmanager.connection_pool_kw["ssl_context"], adapter.ssl_context)

        request = requests.Request("GET", "https://api.lu.ma/").prepare()
        _host, pool_kwargs = adapter.build_connection_pool_key_attributes(request, True)
        self.assertIs(pool_kwargs["ssl_context"], adapter.ssl_context)
        self.assertNotEqual(pool_kwargs.get("cert_reqs"), "CERT_NONE")
        session.close()

    def test_adapter_refuses_verify_false(self):
        adapter = common.HybridTLSAdapter()
        request = requests.Request("GET", "https://api.cloudflare.com/").prepare()

        with self.assertRaisesRegex(RuntimeError, "verification must stay on"):
            adapter.send(request, verify=False)
        with self.assertRaisesRegex(RuntimeError, "verification must stay on"):
            adapter.build_connection_pool_key_attributes(request, False)
        adapter.close()

    def test_send_logs_the_group_from_the_open_socket(self):
        from io import StringIO
        from contextlib import redirect_stdout

        adapter = common.HybridTLSAdapter()
        seen = {}

        def fake_send(self, request, stream=False, timeout=None, verify=True, cert=None, proxies=None):
            seen["verify"] = verify
            response = requests.Response()
            response.url = "https://api.cloudflare.com/"
            response.status_code = 200
            response.raw = SimpleNamespace(_connection=SimpleNamespace(sock=object()))
            return response

        def remember(response):
            seen["logged"] = response

        request = requests.Request(
            "GET",
            "https://api.cloudflare.com/",
            headers={"Authorization": "Bearer secret-token"},
        ).prepare()
        buffer = StringIO()
        with (
            patch.object(HTTPAdapter, "send", fake_send),
            patch.object(common, "log_response_group", remember),
            redirect_stdout(buffer),
        ):
            response = adapter.send(request, verify=True)

        self.assertIs(seen["verify"], True)
        self.assertIs(seen["logged"], response)
        self.assertNotIn("secret-token", buffer.getvalue())
        adapter.close()


class SessionRoutingTests(unittest.TestCase):
    def test_retry_get_uses_the_session(self):
        response = Mock()
        response.raise_for_status = Mock()
        session = Mock()
        session.get.return_value = response
        with (
            patch.object(common, "https_session", return_value=session),
            patch.object(
                common.requests,
                "get",
                side_effect=AssertionError("requests.get ignores the TLS adapter"),
            ),
        ):
            result = common.request_with_retry(
                "https://api.lu.ma/discover/get-paginated-events",
                params={"slug": "ai"},
                headers={"Accept": "application/json"},
            )
        self.assertIs(result, response)
        session.get.assert_called_once()
        self.assertEqual(session.get.call_args.kwargs["timeout"], 30)
        session.close.assert_called_once()

    def test_retry_closes_the_session_after_a_connection_error(self):
        response = Mock()
        response.raise_for_status = Mock()
        sessions = []

        def factory():
            session = Mock()
            if not sessions:
                session.get.side_effect = requests.exceptions.ConnectionError("down")
            else:
                session.get.return_value = response
            sessions.append(session)
            return session

        with (
            patch.object(common, "https_session", side_effect=factory),
            patch.object(common.time, "sleep"),
        ):
            result = common.request_with_retry("https://api.lu.ma/x", max_retries=1)
        self.assertIs(result, response)
        self.assertEqual(len(sessions), 2)
        for session in sessions:
            session.close.assert_called_once()

    def test_client_error_is_not_retried(self):
        error = requests.exceptions.HTTPError("missing")
        error.response = Mock(status_code=404)
        session = Mock()
        session.get.return_value = Mock(raise_for_status=Mock(side_effect=error))
        with (
            patch.object(common, "https_session", return_value=session),
            patch.object(common.time, "sleep") as sleep,
        ):
            with self.assertRaises(requests.exceptions.HTTPError):
                common.request_with_retry("https://api.lu.ma/x", max_retries=2)
        sleep.assert_not_called()
        session.close.assert_called_once()

    def test_luma_detail_uses_the_session(self):
        response = Mock()
        response.raise_for_status = Mock()
        response.json.return_value = {"event": {"description": "Build an agent."}}
        session = Mock()
        session.get.return_value = response
        with (
            patch("scripts.enrich_event_summaries.https_session", return_value=session),
            patch(
                "scripts.enrich_event_summaries.requests.get",
                side_effect=AssertionError("requests.get ignores the TLS adapter"),
            ),
        ):
            description, digest = fetch_detail({"api_id": "evt-1"})
        self.assertEqual(description, "Build an agent.")
        self.assertTrue(digest)
        session.get.assert_called_once()
        self.assertEqual(session.get.call_args.kwargs["params"], {"event_api_id": "evt-1"})
        session.close.assert_called_once()


def _load_vendor():
    path = Path(__file__).resolve().parents[1] / "vendor-mckinsey-rss-audit-runtime.py"
    spec = importlib.util.spec_from_file_location("vendor_mckinsey_rss_audit_runtime", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class VendorFetchTests(OfferedGroupsCase):
    def test_urlopen_uses_the_verifying_context(self):
        vendor = _load_vendor()

        class Body:
            def read(self):
                return b"wheel-bytes"

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

        with (
            patch.object(vendor.urllib.request, "urlopen", return_value=Body()) as urlopen,
            patch.object(vendor, "log_response_group") as log,
        ):
            data = vendor.fetch("https://cdn.jsdelivr.net/pyodide/example")

        self.assertEqual(data, b"wheel-bytes")
        self.assertEqual(urlopen.call_args.kwargs["timeout"], 120)
        _assert_hybrid_context(self, urlopen.call_args.kwargs["context"], self.record)
        log.assert_called_once()
        self.assertNotIn(b"BEGIN CERTIFICATE", data)


if __name__ == "__main__":
    unittest.main()
