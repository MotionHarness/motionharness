"""OFX identity uses the actual file, never a timeline selection or a clip scan."""
import importlib.util
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
SPEC = importlib.util.spec_from_file_location('ofx_rpc', Path(__file__).parent.parent / 'scripts/resolve_rpc.py')
rpc = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(rpc)


class Media:
    def __init__(self, identity='media', path='/bridge/render.mov'):
        self.identity, self.path = identity, path
        self.metadata = {'motionharness.bridge': '{"bindingId":"binding"}'}
    def GetUniqueId(self): return self.identity
    def GetClipProperty(self): return {'File Path': self.path}
    def GetThirdPartyMetadata(self): return self.metadata


class Folder:
    def __init__(self, clips=None, children=None):
        self.clips = [] if clips is None else clips
        self.children = [] if children is None else children
    def GetClipList(self): return self.clips
    def GetSubFolderList(self): return self.children


class Project:
    def __init__(self, root): self.root = root
    def GetUniqueId(self): return 'project'
    def GetName(self): return 'Current project'
    def GetMediaPool(self): return self
    def GetRootFolder(self): return self.root


class Resolve:
    def __init__(self, project): self.project = project; self.database = {'DbName': 'fixture'}
    def GetProjectManager(self): return self
    def GetCurrentProject(self): return self.project
    def GetCurrentDatabase(self): return self.database


class OfxIdentityTests(unittest.TestCase):
    def setUp(self):
        self.media = Media()
        self.root = Folder(clips=[self.media])
        self.project = Project(self.root)
        self.resolve = Resolve(self.project)
        self.scope = rpc.scope_for(self.resolve, self.project)
        self.params = {'scope': self.scope, 'mediaPoolItemId': 'media', 'path': self.media.path}

    def call(self): return rpc.dispatch(self.resolve, 'ofx_source_target', self.params)
    def rejected(self, code='VERSION_CONFLICT'):
        with self.assertRaises(rpc.BridgeFailure) as failure: self.call()
        self.assertEqual(failure.exception.code, code)

    def test_unique_source_reads_pool_once_without_timeline_or_selection(self):
        self.root.children = [Folder([Media('other', '/other.mov')])]
        with patch.object(self.root, 'GetClipList', wraps=self.root.GetClipList) as read, \
             patch.object(rpc, 'media_snapshot', side_effect=AssertionError('timeline scan')):
            actual = self.call()
        read.assert_called_once()
        self.assertEqual(actual['scope'], self.scope)
        self.assertEqual(actual['mediaPoolItemId'], 'media')
        self.assertEqual(actual['metadata'], self.media.metadata)
        self.assertTrue(actual['unique'])
        self.assertTrue(actual['fingerprint'])
        self.assertFalse(actual['usageScanComplete'])

    def test_unrelated_subtitle_without_metadata_does_not_block_target(self):
        subtitle = Media('subtitle', '/captions.srt'); subtitle.metadata = None
        self.root.children = [Folder([subtitle])]
        with patch.object(subtitle, 'GetThirdPartyMetadata', side_effect=RuntimeError('SRT metadata')) as read:
            self.assertTrue(self.call()['unique'])
        read.assert_not_called()

    def test_unrelated_fileless_or_unreadable_media_does_not_block_target(self):
        other = Media('other', '')
        self.root.clips.append(other)
        self.assertTrue(self.call()['unique'])
        with patch.object(other, 'GetClipProperty', side_effect=RuntimeError('unrelated properties')):
            self.assertTrue(self.call()['unique'])

    def test_missing_malformed_scope_or_media_id_rejected(self):
        for field, value in [('scope', None), ('scope', {}), ('scope', {'databaseId': '', 'projectId': 'project'}),
                             ('mediaPoolItemId', None), ('mediaPoolItemId', ' '), ('mediaPoolItemId', 'bad\0id')]:
            with self.subTest(field=field, value=value):
                original = self.params[field]; self.params[field] = value
                self.rejected('INVALID_ARGUMENT'); self.params[field] = original

    def test_path_must_be_nonempty_absolute_without_nul(self):
        for path in [None, '', ' ', 'relative.mov', '/bad\0.mov', 3]:
            with self.subTest(path=path):
                self.params['path'] = path; self.rejected('INVALID_ARGUMENT')

    def test_canonical_path_and_duplicate_alias_rejected(self):
        original = rpc.os.path.realpath
        def realpath(path): return '/bridge/render.mov' if path == '/alias.mov' else original(path)
        with patch.object(rpc.os.path, 'realpath', side_effect=realpath):
            self.params['path'] = '/alias.mov'
            self.assertEqual(self.call()['path'], '/bridge/render.mov')
            self.root.children = [Folder([Media('duplicate', '/alias.mov')])]
            self.rejected()

    def test_no_match_and_wrong_explicit_id_rejected(self):
        self.params['mediaPoolItemId'] = 'wrong'; self.rejected()
        self.params['mediaPoolItemId'] = 'media'; self.params['path'] = '/absent.mov'; self.rejected()

    def test_duplicate_source_even_without_binding_metadata_rejected(self):
        duplicate = Media('duplicate'); duplicate.metadata = None
        self.root.children = [Folder([duplicate])]
        self.rejected()

    def test_target_unreadable_properties_fail(self):
        with patch.object(self.media, 'GetClipProperty', side_effect=RuntimeError('failed')):
            self.rejected('CAPABILITY_UNAVAILABLE')

    def test_target_metadata_failure_is_reported_and_missing_tag_is_explicit(self):
        self.media.metadata = None
        self.assertEqual(self.call()['metadata'], {})
        with patch.object(self.media, 'GetThirdPartyMetadata', side_effect=RuntimeError('failed')):
            self.rejected('CAPABILITY_UNAVAILABLE')
        self.media.metadata = {'key': None}; self.rejected('CAPABILITY_UNAVAILABLE')

    def test_project_or_database_changed_during_read_rejected(self):
        original = self.media.GetThirdPartyMetadata
        for kind in ['project', 'database']:
            with self.subTest(kind=kind):
                self.resolve.project = self.project; self.resolve.database = {'DbName': 'fixture'}
                def changed():
                    if kind == 'project': self.resolve.project = None
                    else: self.resolve.database = {'DbName': 'other'}
                    return original()
                with patch.object(self.media, 'GetThirdPartyMetadata', side_effect=changed):
                    with self.assertRaises(rpc.BridgeFailure) as failure: self.call()
                    self.assertIn(failure.exception.code, ['VERSION_CONFLICT', 'PROJECT_MISSING'])

    def test_target_relinked_during_read_rejected(self):
        count = 0
        def properties():
            nonlocal count
            count += 1
            return {'File Path': self.media.path if count == 1 else '/changed.mov'}
        with patch.object(self.media, 'GetClipProperty', side_effect=properties): self.rejected()


if __name__ == '__main__': unittest.main()
