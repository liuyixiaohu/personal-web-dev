"""Focused checks for the detail-to-summary boundary."""

import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone

from pathlib import Path
from unittest.mock import patch, Mock

import requests

from scripts.enrich_event_summaries import (
    _parse_summaries,
    detail_description,
    is_due,
    main,
    request_batch,
)


def _patch_summary_post(response):
    """The Workers AI call has to go through the TLS session. requests.post does not."""
    session = Mock()
    session.post.return_value = response
    return (
        patch("scripts.enrich_event_summaries.https_session", return_value=session),
        patch(
            "scripts.enrich_event_summaries.requests.post",
            side_effect=AssertionError("requests.post ignores the TLS adapter"),
        ),
        session,
    )


class EventSummaryTests(unittest.TestCase):
    def test_prosemirror_detail_is_flattened(self):
        detail = {
            "event": {
                "description_mirror": {
                    "type": "doc",
                    "content": [
                        {"type": "heading", "content": [{"type": "text", "text": "AI workshop"}]},
                        {"type": "paragraph", "content": [{"type": "text", "text": "Build an agent."}]},
                    ],
                }
            }
        }
        self.assertEqual(detail_description(detail), "AI workshop Build an agent.")

    def test_missing_detail_does_not_create_summary_source(self):
        self.assertEqual(detail_description({"event": {"description_mirror": None}}), "")

    def test_cached_summary_refreshes_after_seven_days(self):
        now = datetime(2026, 11, 8, tzinfo=timezone.utc)
        self.assertFalse(
            is_due({"summary_checked_at": (now - timedelta(days=6)).isoformat()}, now)
        )
        self.assertTrue(
            is_due({"summary_checked_at": (now - timedelta(days=8)).isoformat()}, now)
        )


    def test_workers_ai_outage_keeps_cached_summary_and_event_due(self):
        event = {
            "api_id": "evt-test",
            "summary": "Cached summary.",
            "summary_source_hash": "old",
            "summary_checked_at": "2020-01-01T00:00:00+00:00",
        }
        catalog = {"events": [event]}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "events.json"
            path.write_text(json.dumps(catalog), encoding="utf-8")
            with (
                patch.dict(
                    "os.environ",
                    {
                        "CLOUDFLARE_ACCOUNT_ID": "acc",
                        "CLOUDFLARE_API_TOKEN": "tok",
                    },
                ),
                patch("scripts.enrich_event_summaries.EVENTS_FILE", path),
                patch("scripts.enrich_event_summaries.fetch_detail", return_value=("new text", "new")),
                patch("scripts.enrich_event_summaries.generate_batch", side_effect=requests.HTTPError("503")),
            ):
                main()
            self.assertEqual(json.loads(path.read_text(encoding="utf-8")), catalog)

    def test_missing_workers_ai_credentials_skip_gracefully(self):
        event = {
            "api_id": "evt-test",
            "summary": "Cached summary.",
            "summary_source_hash": "old",
            "summary_checked_at": "2020-01-01T00:00:00+00:00",
        }
        catalog = {"events": [event]}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "events.json"
            path.write_text(json.dumps(catalog), encoding="utf-8")
            with (
                patch.dict("os.environ", {}, clear=True),
                patch("scripts.enrich_event_summaries.EVENTS_FILE", path),
                patch(
                    "scripts.enrich_event_summaries.fetch_detail",
                    side_effect=AssertionError("fetch_detail must not run without credentials"),
                ),
            ):
                main()
            self.assertEqual(json.loads(path.read_text(encoding="utf-8")), catalog)

    def test_parse_summaries_accepts_string_and_object(self):
        parsed = _parse_summaries('{"summaries": [{"id": "x", "summary": "y"}]}')
        self.assertEqual(parsed, [{"id": "x", "summary": "y"}])

        parsed = _parse_summaries({"summaries": [{"id": "x", "summary": "y"}]})
        self.assertEqual(parsed, [{"id": "x", "summary": "y"}])

        self.assertEqual(
            _parse_summaries([{"id": "x", "summary": "y"}]),
            [{"id": "x", "summary": "y"}],
        )

        self.assertIsNone(_parse_summaries("not json"))
        self.assertIsNone(_parse_summaries({"unexpected": 1}))

    def test_request_batch_handles_workers_ai_envelope(self):
        """Full round-trip: builds the right URL/body and parses the envelope."""
        items = [
            {"api_id": "evt-a", "name": "Title A", "description": "Describe A."},
            {"api_id": "evt-b", "name": "Title B", "description": "Describe B."},
        ]
        fake_response = Mock()
        fake_response.status_code = 200
        fake_response.json.return_value = {
            "success": True,
            "errors": [],
            "result": {
                "response": {
                    "summaries": [
                        {"id": "evt-a", "summary": "  Summary A.  "},
                        {"id": "evt-b", "summary": None},
                    ]
                }
            },
        }
        fake_response.raise_for_status = Mock()

        session_patch, bare_post, session = _patch_summary_post(fake_response)
        with session_patch, bare_post:
            result = request_batch(items, {"account_id": "acc-123", "token": "tok-xyz"})

        self.assertEqual(result, {"evt-a": "Summary A.", "evt-b": None})
        call = session.post.call_args
        self.assertIn("acc-123", call.kwargs["url"] if "url" in call.kwargs else call.args[0])
        headers = call.kwargs["headers"]
        self.assertEqual(headers["Authorization"], "Bearer tok-xyz")
        body = call.kwargs["json"]
        self.assertEqual(body["response_format"]["type"], "json_schema")
        self.assertEqual(body["messages"][0]["role"], "system")
        self.assertEqual(body["temperature"], 0)

    def test_request_batch_drops_unexpected_ids(self):
        items = [{"api_id": "evt-a", "name": "A", "description": "a"}]
        fake_response = Mock()
        fake_response.status_code = 200
        fake_response.json.return_value = {
            "success": True,
            "result": {
                "response": {
                    "summaries": [
                        {"id": "evt-a", "summary": "A one-sentence summary."},
                        {"id": "evt-ghost", "summary": "Unexpected row."},
                    ]
                }
            },
        }
        fake_response.raise_for_status = Mock()
        session_patch, bare_post, _session = _patch_summary_post(fake_response)
        with session_patch, bare_post:
            result = request_batch(items, {"account_id": "acc", "token": "tok"})
        self.assertEqual(result, {"evt-a": "A one-sentence summary."})

    def test_request_batch_recovers_single_item_id_swap(self):
        """A single-item retry where the model forgets the id is reassigned."""
        items = [{"api_id": "evt-only", "name": "Only", "description": "Only desc."}]
        fake_response = Mock()
        fake_response.status_code = 200
        fake_response.json.return_value = {
            "success": True,
            "result": {
                "response": {
                    "summaries": [
                        {"id": "wrong-id", "summary": "Reassigned summary."},
                    ]
                }
            },
        }
        fake_response.raise_for_status = Mock()
        session_patch, bare_post, _session = _patch_summary_post(fake_response)
        with session_patch, bare_post:
            result = request_batch(items, {"account_id": "acc", "token": "tok"})
        self.assertEqual(result, {"evt-only": "Reassigned summary."})

    def test_request_batch_treats_unsuccessful_envelope_as_empty(self):
        items = [{"api_id": "evt-a", "name": "A", "description": "a"}]
        fake_response = Mock()
        fake_response.status_code = 200
        fake_response.json.return_value = {
            "success": False,
            "errors": [{"code": 5006, "message": "model unavailable"}],
            "result": None,
        }
        fake_response.raise_for_status = Mock()
        session_patch, bare_post, _session = _patch_summary_post(fake_response)
        with session_patch, bare_post:
            result = request_batch(items, {"account_id": "acc", "token": "tok"})
        self.assertEqual(result, {})


if __name__ == "__main__":
    unittest.main()
