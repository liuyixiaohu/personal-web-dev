#!/usr/bin/env python3
"""Vendor the Pyodide runtime, the marimo lock file, and every wheel the
McKinsey RSS audit page actually needs, into
public/projects/mckinsey-rss-audit/pyodide/, so the published report does
not depend on cdn.jsdelivr.net, wasm.marimo.app, or files.pythonhosted.org
at page load.

What this does:
  1. Fetches the marimo pyodide-lock.json from wasm.marimo.app for the
     Pyodide / marimo versions the exported report uses.
  2. Walks the lock-file dependency graph from the known root packages
     (the ones marimo's worker preloads at boot, plus every third-party
     import in notebooks/mckinsey_rss_audit.py), taking the full closure.
  3. Downloads each wheel in the closure. Wheels whose lock-file
     `file_name` is a plain filename come from Pyodide's jsdelivr
     mirror; wheels whose `file_name` is an absolute URL come from that
     URL (typically files.pythonhosted.org).
  4. Rewrites the lock file to include only the closure, with
     `file_name` set to each wheel's bare filename.
  5. Downloads the Pyodide runtime files (`pyodide.asm.mjs`,
     `pyodide.asm.wasm`, `python_stdlib.zip`) alongside the wheels.
  6. Updates public/projects/mckinsey-rss-audit/index.html's
     <marimo-wasm> element to set:
       data-pyodide-index-url   = "./pyodide/"
       data-pyodide-lockfile-url = "./pyodide/pyodide-lock.json"
     so both the Pyodide runtime and the wheel index resolve to
     same-origin paths under kunli.co.

Why not ship every package in the lock file: the lock lists 373
packages; most are unrelated to this notebook. Downloading only the
closure keeps the published site around tens of megabytes instead of
several hundred.

Rerun this script whenever the report's export (from the private
mckinsey-rss-audit repo) is regenerated; otherwise an older copy of
the lock file could silently reintroduce the external URLs. The script
is idempotent, writes only inside public/projects/mckinsey-rss-audit/,
and leaves the rest of the site alone.
"""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import sys
import urllib.request
from pathlib import Path
from urllib.parse import urlparse

if str(Path(__file__).resolve().parent) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import client_context, log_response_group

PYODIDE_VERSION = "v314.0.0"
MARIMO_VERSION = "0.26.1"

PYODIDE_BASE = f"https://cdn.jsdelivr.net/pyodide/{PYODIDE_VERSION}/full/"
MARIMO_LOCK_URL = (
    "https://wasm.marimo.app/pyodide-lock.json"
    f"?v={MARIMO_VERSION}&pyodide={PYODIDE_VERSION}"
)

# What marimo's worker preloads at boot, straight out of worker-BZtVBnw3.js:
#   packages: ['micropip','msgspec', el() /*marimo-base*/,
#              'Markdown','pymdown-extensions','narwhals','packaging']
# Plus the third-party imports from notebooks/mckinsey_rss_audit.py:
#   pandas, matplotlib, numpy
# pyodide_http is also loaded; marimo imports it during bootstrap.
ROOT_PACKAGES = [
    # Preloaded by marimo's bootstrap (worker-BZtVBnw3.js), in order:
    "micropip",
    "msgspec",
    "marimo-base",
    "Markdown",
    "pymdown-extensions",
    "narwhals",
    "packaging",
    # marimo also imports jedi during bootstrap for autocompletion; the
    # notebook never calls it, but the import runs and bootstrap aborts
    # without it. parso is jedi's dependency and comes along in the
    # closure.
    "jedi",
    # Imported by notebooks/mckinsey_rss_audit.py:
    "pandas",
    "matplotlib",
    "numpy",
    # Imported by marimo at runtime for urllib HTTP shims; the notebook
    # reads its data files via urllib.request.urlopen.
    "pyodide_http",
]

PYODIDE_RUNTIME_FILES = [
    "pyodide.asm.mjs",
    "pyodide.asm.wasm",
    "python_stdlib.zip",
]

REPO_ROOT = Path(__file__).resolve().parent.parent
TARGET_DIR = REPO_ROOT / "public" / "projects" / "mckinsey-rss-audit" / "pyodide"
INDEX_HTML = REPO_ROOT / "public" / "projects" / "mckinsey-rss-audit" / "index.html"


def fetch(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "vendor-mckinsey-rss-audit/1.0"})
    with urllib.request.urlopen(req, timeout=120, context=client_context()) as resp:
        log_response_group(resp)
        return resp.read()


def normalise(name: str) -> str:
    # pyodide-lock uses the project's own casing; look it up both ways.
    return re.sub(r"[-_.]+", "-", name).lower()


def resolve_closure(packages: dict, roots: list[str]) -> list[str]:
    by_norm = {normalise(k): k for k in packages}
    want: list[str] = []
    seen: set[str] = set()
    queue = list(roots)
    while queue:
        raw = queue.pop(0)
        key = by_norm.get(normalise(raw))
        if key is None:
            raise SystemExit(f"Package {raw!r} missing from lock file")
        if key in seen:
            continue
        seen.add(key)
        want.append(key)
        for dep in packages[key].get("depends", []) or []:
            queue.append(dep)
    return want


def wheel_url(entry: dict) -> str:
    file_name = entry["file_name"]
    if file_name.startswith("http://") or file_name.startswith("https://"):
        return file_name
    return PYODIDE_BASE + file_name


def wheel_filename(entry: dict) -> str:
    file_name = entry["file_name"]
    if "://" in file_name:
        return urlparse(file_name).path.rsplit("/", 1)[-1]
    return file_name


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def write_if_changed(path: Path, data: bytes) -> bool:
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists() and path.read_bytes() == data:
        return False
    path.write_bytes(data)
    return True


def download_runtime() -> None:
    print("==> Pyodide runtime")
    for name in PYODIDE_RUNTIME_FILES:
        url = PYODIDE_BASE + name
        print(f"    {name}  <-  {url}")
        data = fetch(url)
        write_if_changed(TARGET_DIR / name, data)


def download_wheels(packages: dict, closure: list[str]) -> dict[str, dict]:
    print(f"==> Wheels in dependency closure ({len(closure)} packages)")
    rewritten: dict[str, dict] = {}
    for key in closure:
        entry = packages[key]
        if entry.get("package_type") == "cpython_module":
            # Core Python stdlib pieces bundled in python_stdlib.zip; no
            # wheel to download.
            rewritten[key] = entry
            continue
        url = wheel_url(entry)
        filename = wheel_filename(entry)
        out_path = TARGET_DIR / filename
        if not out_path.exists():
            print(f"    {filename}  <-  {url}")
            data = fetch(url)
            expected = entry.get("sha256")
            if expected:
                got = sha256(data)
                if got != expected:
                    raise SystemExit(
                        f"sha256 mismatch for {filename}: got {got}, expected {expected}"
                    )
            write_if_changed(out_path, data)
        else:
            print(f"    {filename}  (cached)")
        new_entry = dict(entry)
        new_entry["file_name"] = filename
        rewritten[key] = new_entry
    return rewritten


def write_pruned_lock(info: dict, rewritten: dict[str, dict]) -> None:
    pruned = {"info": info, "packages": rewritten}
    path = TARGET_DIR / "pyodide-lock.json"
    path.write_text(json.dumps(pruned, indent=2, sort_keys=True) + "\n")
    print(f"==> Pruned lock file written: {path}")


def patch_marimo_wasm_tag() -> None:
    if not INDEX_HTML.exists():
        raise SystemExit(f"Expected {INDEX_HTML} to exist (build the audit site first).")
    html = INDEX_HTML.read_text()
    attrs = (
        'data-pyodide-index-url="./pyodide/" '
        'data-pyodide-lockfile-url="./pyodide/pyodide-lock.json"'
    )
    new_tag = f'<marimo-wasm {attrs} hidden=""></marimo-wasm>'

    # Replace the first <marimo-wasm ...></marimo-wasm> (the export always
    # produces a single bare tag). We rewrite unconditionally so reruns
    # after a regenerated export restore the data attributes.
    new_html, n = re.subn(
        r'<marimo-wasm[^>]*>\s*</marimo-wasm>', new_tag, html, count=1
    )
    if n != 1:
        raise SystemExit("Could not find <marimo-wasm></marimo-wasm> in index.html")
    if new_html != html:
        INDEX_HTML.write_text(new_html)
        print(f"==> Patched <marimo-wasm> tag in {INDEX_HTML}")
    else:
        print("==> <marimo-wasm> tag already pointed at the vendored paths")


def summarise_sizes() -> None:
    total = 0
    biggest: list[tuple[int, str]] = []
    for path in sorted(TARGET_DIR.iterdir()):
        size = path.stat().st_size
        total += size
        biggest.append((size, path.name))
    biggest.sort(reverse=True)
    print(f"==> Vendored {len(biggest)} files, {total / 1024 / 1024:.1f} MB total")
    print("    Largest files:")
    for size, name in biggest[:8]:
        print(f"      {size / 1024 / 1024:5.2f} MB  {name}")


def main() -> None:
    print(f"Marimo lock URL: {MARIMO_LOCK_URL}")
    lock_bytes = fetch(MARIMO_LOCK_URL)
    lock = json.loads(lock_bytes)
    packages = lock["packages"]
    print(f"Lock has {len(packages)} total packages")

    closure = resolve_closure(packages, ROOT_PACKAGES)
    print(f"Closure of roots {ROOT_PACKAGES!r}: {len(closure)} packages")
    TARGET_DIR.mkdir(parents=True, exist_ok=True)

    download_runtime()
    rewritten = download_wheels(packages, closure)
    write_pruned_lock(lock["info"], rewritten)
    patch_marimo_wasm_tag()
    summarise_sizes()


if __name__ == "__main__":
    try:
        main()
    except urllib.error.URLError as err:  # pragma: no cover
        print(f"Network error: {err}", file=sys.stderr)
        raise
