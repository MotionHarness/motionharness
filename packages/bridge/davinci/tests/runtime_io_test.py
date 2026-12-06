"""Durable journal publication contracts; no Resolve process."""
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from runtime_io import atomic_json, file_digest


class RuntimeIoTests(unittest.TestCase):
    def setUp(self):
        scratch = Path(__file__).resolve().parents[4] / ".tmp/bridge-davinci/runtime-io-tests"
        scratch.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=scratch)
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.path = self.root / "journal.json"
        self.path.write_text('{"stage":"before"}', encoding="utf-8")

    def test_publication_keeps_utf8_private_permissions_and_streaming_digest(self):
        value = {"stage": "已保存", "payload": "x" * (1024 * 1024 + 1)}
        atomic_json(str(self.path), value)
        self.assertEqual(json.loads(self.path.read_text(encoding="utf-8")), value)
        self.assertEqual(file_digest(self.path), "sha256:" + hashlib.sha256(self.path.read_bytes()).hexdigest())
        if os.name != "nt":
            self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(list(self.root.iterdir()), [self.path])

    def test_failed_serialization_or_replace_preserves_previous_journal(self):
        before = self.path.read_bytes()
        with self.assertRaises(ValueError):
            atomic_json(str(self.path), {"invalid": float("nan")}, allow_nan=False)
        with patch("runtime_io.os.replace", side_effect=OSError("publication failed")):
            with self.assertRaises(OSError):
                atomic_json(str(self.path), {"stage": "after"})
        self.assertEqual(self.path.read_bytes(), before)
        self.assertEqual(list(self.root.iterdir()), [self.path])
