import hashlib
from pathlib import Path
import sys
import unittest

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake_resolve import temp_root
import resolve_rpc as rpc

class StableMediaTest(unittest.TestCase):
    def test_atomic_publish_keeps_history_and_rejects_changed_playback(self):
        root = temp_root(self, 'stable-media') / 'artifacts'
        source = root / 'artifact-new/render.mov'; source.parent.mkdir(parents=True); source.write_bytes(b'new')
        live = root / 'media/binding-test/render.mov'; live.parent.mkdir(parents=True); live.write_bytes(b'old')
        sha = lambda b: 'sha256:' + hashlib.sha256(b).hexdigest()
        publication = {'sourcePath': str(source), 'sha256': sha(b'new'), 'previousSha256': sha(b'old')}
        rpc.publish_playback(str(live), publication, str(live))
        self.assertEqual(live.read_bytes(), b'new')
        self.assertEqual(source.read_bytes(), b'new')
        self.assertNotEqual(live.stat().st_ino, source.stat().st_ino)
        rpc.publish_playback(str(live), publication, str(live))
        live.write_bytes(b'foreign')
        with self.assertRaises(Exception): rpc.publish_playback(str(live), publication, str(live))
        self.assertEqual(live.read_bytes(), b'foreign')
        self.assertFalse(list(live.parent.glob('.publish-*')))

if __name__ == '__main__': unittest.main()
