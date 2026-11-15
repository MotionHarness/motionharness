import importlib.util
import pathlib
import hashlib
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[4]
spec = importlib.util.spec_from_file_location('stable_rpc', pathlib.Path(__file__).resolve().parents[1] / 'scripts/resolve_rpc.py')
rpc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rpc)

class StableMediaTest(unittest.TestCase):
    def test_atomic_publish_keeps_history_and_rejects_changed_playback(self):
        (ROOT / '.tmp').mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=ROOT / '.tmp') as directory:
            root = pathlib.Path(directory) / 'artifacts'
            source = root / 'artifact-new/render.mov'; source.parent.mkdir(parents=True); source.write_bytes(b'new')
            live = root / 'media/binding-test/render.mov'; live.parent.mkdir(parents=True); live.write_bytes(b'old')
            sha = lambda b: 'sha256:' + hashlib.sha256(b).hexdigest()
            publication = {'sourcePath': str(source), 'sha256': sha(b'new'), 'previousSha256': sha(b'old')}
            rpc.publish_playback(str(live), publication, str(live))
            self.assertEqual(live.read_bytes(), b'new')
            self.assertEqual(source.read_bytes(), b'new')
            self.assertNotEqual(live.stat().st_ino, source.stat().st_ino)
            # Interrupted after publication: an exact repeat is safe.
            rpc.publish_playback(str(live), publication, str(live))
            live.write_bytes(b'foreign')
            with self.assertRaises(Exception): rpc.publish_playback(str(live), publication, str(live))
            self.assertEqual(live.read_bytes(), b'foreign')
            self.assertFalse(list(live.parent.glob('.publish-*')))

if __name__ == '__main__': unittest.main()
