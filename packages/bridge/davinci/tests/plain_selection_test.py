"""Read-only current-selection entry; no native Resolve calls."""
import importlib.util
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
SPEC = importlib.util.spec_from_file_location('selection_rpc', Path(__file__).parent.parent / 'scripts/resolve_rpc.py')
rpc = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(rpc)


class Media:
    def __init__(self, identity='media', path='/bridge/render.mov'):
        self.identity, self.path, self.timeline = identity, path, None
        self.metadata = {'motionharness.bridge': '{"bindingId":"binding"}'}
    def GetUniqueId(self): return self.identity
    def GetClipProperty(self): return {'File Path': self.path}
    def GetThirdPartyMetadata(self): return self.metadata
    def GetTimeline(self): return self.timeline


class Item:
    def __init__(self, media, identity='item', kind='video'):
        self.media, self.identity, self.kind = media, identity, kind
    def GetMediaPoolItem(self): return self.media
    def GetUniqueId(self): return self.identity
    def GetType(self): return self.kind
    def GetName(self): return 'Plain video'


class Timeline:
    def __init__(self, selected): self.selected = selected
    def GetSelectedClips(self): return self.selected
    def GetUniqueId(self): return 'timeline'


class Project:
    def __init__(self, timeline): self.timeline = timeline
    def GetCurrentTimeline(self): return self.timeline
    def GetUniqueId(self): return 'project'
    def IsRenderingInProgress(self): return False


class Resolve:
    def __init__(self, project): self.project = project; self.database = {'DbName': 'fixture'}
    def GetVersion(self): return [21, 1, 0, 14, '']
    def GetVersionString(self): return '21.1.0.14'
    def GetProjectManager(self): return self
    def GetCurrentProject(self): return self.project
    def GetCurrentDatabase(self): return self.database


class PlainSelectionTests(unittest.TestCase):
    def setUp(self):
        self.media = Media()
        self.item = Item(self.media)
        self.timeline = Timeline([self.item])
        self.project = Project(self.timeline)
        self.resolve = Resolve(self.project)
        self.scope = rpc.scope_for(self.resolve, self.project)

    def call(self, plain=True):
        return rpc.dispatch(self.resolve, 'selection', {'plainMediaOnly': True} if plain else {})

    def rejected(self, code='CAPABILITY_UNAVAILABLE'):
        with self.assertRaises(rpc.BridgeFailure) as failure: self.call()
        self.assertEqual(failure.exception.code, code)

    def test_plain_video_returns_fixed_identity_and_canonical_path(self):
        self.media.path = '/bridge/sub/../render.mov'
        actual = self.call()
        self.assertEqual(actual['scope'], self.scope)
        self.assertEqual(actual['timelineId'], 'timeline')
        self.assertEqual(actual['selectedCount'], 1)
        self.assertEqual(actual['item'], {'id': 'item', 'name': 'Plain video', 'mediaPoolItemId': 'media',
                                        'bridgeMetadata': self.media.metadata['motionharness.bridge'], 'path': '/bridge/render.mov'})
        self.assertEqual(actual['fingerprint'], rpc.fingerprint({key: value for key, value in actual.items() if key != 'fingerprint'}))

    def test_selection_accepts_older_and_newer_releases(self):
        for version in ([18, 6, 0, 1, ''], [20, 3, 2, 1, ''], [21, 1, 0, 15, ''], [21, 2, 0, 1, ''], [22, 0, 0, 1, '']):
            with self.subTest(version=version), patch.object(self.resolve, 'GetVersion', return_value=version):
                self.assertEqual(self.call()['item']['mediaPoolItemId'], 'media')

    def test_no_selection_multi_video_or_audio_only_produces_no_target(self):
        for selected, count in [([], 0), ([self.item, Item(self.media, 'second')], 2), ([Item(self.media, kind='audio')], 0)]:
            with self.subTest(count=count):
                self.timeline.selected = selected
                actual = self.call()
                self.assertEqual(actual['selectedCount'], count)
                self.assertIsNone(actual['item'])

    def test_one_video_plus_linked_audio_still_identifies_video(self):
        self.timeline.selected.append(Item(self.media, 'audio', 'audio'))
        self.assertEqual(self.call()['item']['id'], 'item')

    def test_no_direct_media_never_attempts_intrinsic_fallback(self):
        self.item.media = None
        with patch.object(rpc.intrinsic, 'read_entry', side_effect=AssertionError('intrinsic forbidden')), \
             patch.object(rpc, 'all_media', side_effect=AssertionError('pool scan forbidden')):
            self.rejected()

    def test_nested_or_compound_media_rejected(self):
        self.media.timeline = self.timeline; self.rejected()

    def test_empty_relative_nul_nonstring_path_rejected(self):
        for value in ['', ' ', 'relative.mov', None, '/bad\0.mov', 7]:
            with self.subTest(value=value):
                self.media.path = value; self.rejected()

    def test_missing_properties_metadata_and_identity_rejected(self):
        with patch.object(self.media, 'GetClipProperty', return_value=None): self.rejected()
        with patch.object(self.media, 'GetClipProperty', return_value={}): self.rejected()
        with patch.object(self.media, 'GetThirdPartyMetadata', return_value=None): self.rejected()
        with patch.object(self.media, 'GetUniqueId', return_value=''): self.rejected()

    def test_none_selection_read_is_not_proof_of_empty_selection(self):
        self.timeline.selected = None; self.rejected()

    def test_selection_id_or_type_changed_between_reads_rejected(self):
        for selected in [[Item(self.media, 'other')], [Item(self.media, 'item', 'audio')]]:
            with self.subTest(selected=selected):
                with patch.object(self.timeline, 'GetSelectedClips', side_effect=[[self.item], selected]):
                    self.rejected('VERSION_CONFLICT')

    def test_same_item_relinked_to_other_mpi_between_reads_rejected(self):
        with patch.object(self.item, 'GetMediaPoolItem', side_effect=[self.media, Media('different')]):
            self.rejected('VERSION_CONFLICT')

    def test_path_or_bridge_metadata_changed_between_reads_rejected(self):
        with patch.object(self.media, 'GetClipProperty', side_effect=[{'File Path': '/before.mov'}, {'File Path': '/after.mov'}]):
            self.rejected('VERSION_CONFLICT')
        with patch.object(self.media, 'GetThirdPartyMetadata', side_effect=[{'motionharness.bridge': 'before'}, {'motionharness.bridge': 'after'}]):
            self.rejected('VERSION_CONFLICT')

    def test_project_database_or_timeline_changed_during_read_rejected(self):
        for target in ['project', 'database', 'timeline']:
            with self.subTest(target=target):
                self.resolve.project = self.project; self.resolve.database = {'DbName': 'fixture'}; self.project.timeline = self.timeline
                def read():
                    if target == 'project': self.resolve.project = None
                    elif target == 'database': self.resolve.database = {'DbName': 'other'}
                    else: self.project.timeline = None
                    return self.media.metadata
                with patch.object(self.media, 'GetThirdPartyMetadata', side_effect=read):
                    self.rejected('VERSION_CONFLICT')

    def test_absent_project_or_timeline_stable_snapshot(self):
        self.project.timeline = None
        self.assertEqual(self.call()['scope'], self.scope)
        self.resolve.project = None
        self.assertIsNone(self.call()['scope'])

    def test_legacy_selection_still_accepts_nested_media_and_no_path_field(self):
        self.media.timeline = self.timeline; self.media.path = ''
        actual = self.call(plain=False)
        self.assertEqual(actual['item']['mediaPoolItemId'], 'media')
        self.assertNotIn('path', actual['item'])

    def test_legacy_intrinsic_fallback_kept(self):
        self.item.media = None
        self.project.GetMediaPool = lambda: self.project
        self.project.GetRootFolder = lambda: object()
        entry = {'identity': {**self.scope, 'mediaPoolItemId': 'media'}}
        with patch.object(rpc, 'all_media', return_value=[self.media]), patch.object(rpc.intrinsic, 'read_entry', return_value=entry):
            self.assertEqual(self.call(plain=False)['item']['mediaPoolItemId'], 'media')


if __name__ == '__main__': unittest.main()
