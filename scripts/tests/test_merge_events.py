import io
import json
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from scripts import merge_events


class LoadSourceTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.source = Path(directory) / "luma_events.json"

    def test_missing_file(self):
        self.assertEqual(merge_events._load_source(self.source), [])

    def test_valid_file(self):
        events = [{"api_id": "evt-fake", "name": "Fake Event"}]
        self.source.write_text(json.dumps({"events": events}), encoding="utf-8")

        self.assertEqual(merge_events._load_source(self.source), events)

    def test_malformed_json_warns_and_returns_empty_list(self):
        self.source.write_text("{", encoding="utf-8")

        with redirect_stdout(io.StringIO()) as output:
            self.assertEqual(merge_events._load_source(self.source), [])

        self.assertIn("Warning: could not read luma_events.json", output.getvalue())

    def test_missing_events_key_defaults_to_empty_list(self):
        self.source.write_text("{}", encoding="utf-8")

        self.assertEqual(merge_events._load_source(self.source), [])

    def test_non_list_events_values_are_returned_unchanged(self):
        for value in (None, {"api_id": "evt-fake"}, "unexpected"):
            with self.subTest(value=value):
                self.source.write_text(json.dumps({"events": value}), encoding="utf-8")
                self.assertEqual(merge_events._load_source(self.source), value)

    def test_non_object_payload_raises_attribute_error(self):
        for payload in ("[]", "null"):
            with self.subTest(payload=payload):
                self.source.write_text(payload, encoding="utf-8")
                with self.assertRaises(AttributeError):
                    merge_events._load_source(self.source)


class ShouldPruneTests(unittest.TestCase):
    now = datetime(2026, 1, 15, 12, tzinfo=timezone.utc)

    def test_empty_and_invalid_timestamps_trigger_pruning(self):
        for timestamp in ("", None, "invalid", 123):
            with self.subTest(timestamp=timestamp):
                self.assertTrue(merge_events._should_prune(timestamp, self.now))

    def test_weekly_interval_uses_absolute_time(self):
        cases = [
            ("2026-01-14T12:00:00Z", False),
            ("2026-01-07T12:00:00+00:00", True),
            ("2026-01-08T12:00:00Z", True),
            ("2026-01-08T07:00:00-05:00", True),
            ("2026-01-08T07:00:01-05:00", False),
        ]
        for timestamp, expected in cases:
            with self.subTest(timestamp=timestamp):
                self.assertIs(merge_events._should_prune(timestamp, self.now), expected)

    def test_naive_timestamp_cannot_be_compared_to_aware_now(self):
        with self.assertRaises(TypeError):
            merge_events._should_prune("2026-01-08T12:00:00", self.now)


class MergeEventsMainTests(unittest.TestCase):
    now = datetime(2026, 1, 15, 12, tzinfo=timezone.utc)

    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        data_dir = root / "data"
        output_dir = root / "public" / "data"
        self.source = data_dir / "luma_events.json"
        self.seen = data_dir / "seen_events.json"
        self.output = output_dir / "events.json"
        self.enterContext(
            patch.multiple(
                merge_events,
                DATA_DIR=data_dir,
                SOURCE_FILE=self.source,
                SEEN_FILE=self.seen,
                OUTPUT_DIR=output_dir,
                OUTPUT_FILE=self.output,
            )
        )
        clock = self.enterContext(patch.object(merge_events, "datetime", wraps=datetime))
        clock.now.return_value = self.now
        self.enterContext(redirect_stdout(io.StringIO()))

    @staticmethod
    def write_json(path, contents):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(contents), encoding="utf-8")

    def test_merges_current_catalog_and_prunes_seen_state(self):
        previous_update = "2026-01-14T12:00:00Z"
        first_seen = "2026-01-01T12:00:00Z"
        past_end = "2026-01-14T20:00:00Z"
        future_end = "2026-01-16T20:00:00Z"
        summary = {
            "summary": "Cached fake summary",
            "summary_source_hash": "fake-hash",
            "summary_checked_at": previous_update,
        }
        ended_state = {"first_seen_at": first_seen, "end_at": past_end}
        future_state = {"first_seen_at": first_seen, "end_at": future_end}
        self.write_json(
            self.output,
            {
                "updated_at": previous_update,
                "events": [
                    {"api_id": "evt-current", **summary},
                    {"api_id": "evt-expired"},
                    {"api_id": "evt-future"},
                ],
            },
        )
        self.write_json(
            self.seen,
            {
                "last_pruned_at": "2026-01-07T12:00:00Z",
                "events": {
                    "evt-current": future_state,
                    "evt-expired": ended_state,
                    "evt-future": future_state,
                },
            },
        )
        new_event = {
            "api_id": "evt-new",
            "name": "New Fake Event",
            "start_at": "2026-01-16T18:00:00Z",
            "end_at": future_end,
        }
        current_event = {
            "api_id": "evt-current",
            "name": "Updated Fake Event",
            "start_at": "2026-01-14T18:00:00Z",
            "end_at": past_end,
        }
        self.write_json(
            self.source,
            {
                "events": [
                    new_event,
                    {**current_event, "name": "Earlier Duplicate"},
                    {"name": "Missing ID"},
                    {**current_event, "raw_only": True, "summary": "Uncached summary"},
                ]
            },
        )

        merge_events.main()

        now_iso = self.now.isoformat()
        self.assertEqual(
            json.loads(self.output.read_text(encoding="utf-8")),
            {
                "updated_at": now_iso,
                "previous_updated_at": previous_update,
                "new_event_ids": ["evt-new"],
                "events": [
                    {**current_event, "first_seen_at": first_seen, **summary},
                    {**new_event, "first_seen_at": now_iso},
                ],
            },
        )
        self.assertEqual(
            json.loads(self.seen.read_text(encoding="utf-8")),
            {
                "last_pruned_at": now_iso,
                "events": {
                    "evt-current": ended_state,
                    "evt-future": future_state,
                    "evt-new": {"first_seen_at": now_iso, "end_at": future_end},
                },
            },
        )

    def test_empty_fetch_preserves_catalog_and_seen_state(self):
        self.write_json(self.output, {"events": [{"api_id": "evt-published"}]})
        self.write_json(self.seen, {"events": {"evt-published": {"end_at": None}}})
        self.write_json(self.source, {"events": []})
        original_output = self.output.read_bytes()
        original_seen = self.seen.read_bytes()

        with self.assertRaisesRegex(RuntimeError, "empty fetch"):
            merge_events.main()

        self.assertEqual(self.output.read_bytes(), original_output)
        self.assertEqual(self.seen.read_bytes(), original_seen)


if __name__ == "__main__":
    unittest.main()
