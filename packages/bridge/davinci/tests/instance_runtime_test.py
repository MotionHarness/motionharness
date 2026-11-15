"""Native duplicate transaction failure/recovery contracts; no Resolve process."""
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
import uuid
from unittest.mock import patch

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).parent.parent / 'scripts'))
SPEC = importlib.util.spec_from_file_location('instance_runtime', Path(__file__).parent.parent / 'scripts/instance_runtime.py')
native = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(native)


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


class Failure(Exception):
    def __init__(self, code, message, **details):
        super().__init__(message)
        self.code, self.details = code, details


def require(value, code, message, **details):
    if not value:
        raise Failure(code, message, **details)


def metadata(suffix):
    return {'motionharness.bridge': json.dumps({'schemaVersion': 1, 'sourceId': 'source-' + suffix,
                                               'bindingId': 'binding-' + suffix, 'artifactId': 'artifact-' + suffix})}


class Media:
    def __init__(self, identifier, path, owner=None):
        self.identifier, self.path, self.metadata = identifier, str(path), owner or {}
        self.properties = {'FPS': 30.0, 'Frames': '30', 'Resolution': '320x180', 'Audio Ch': '0',
                           'Alpha mode': 'Straight', 'Input Color Space': 'Rec.709 (Scene)', 'Input Gamma': 'Rec.709',
                           'Data Level': 'Auto', 'PAR': 'Square', 'Field Dominance': 'Auto', 'Proxy Media Path': '', 'Clip Name': 'render.mov'}

    def GetUniqueId(self): return self.identifier
    def GetClipProperty(self, key=None):
        value = {**self.properties, 'File Path': self.path}
        return value if key is None else value.get(key)
    def SetClipProperty(self, key, value): self.properties[key] = value; return True
    def SetName(self, name):
        self.properties.update({'Clip Name': name, 'EDL Clip Name': name})
        return True
    def GetName(self): return self.properties['Clip Name']
    def GetThirdPartyMetadata(self): return copy.deepcopy(self.metadata)
    def SetThirdPartyMetadata(self, value): self.metadata.update(value); return True


class Item:
    def __init__(self, project, media, identifier, start=0, speed=100):
        self.project, self.media, self.identifier = project, media, identifier
        self.start, self.duration, self.speed = start, 15, speed
        self.source_start = 10 if speed == 0 else 0
        self.takes, self.selected, self.name = [], 0, 'User edited title'
        self.props, self.markers = {'Pan': 7, 'ZoomX': 1.1}, {'2': {'name': 'Keep marker'}}
        self.linked, self.unsupported = [], []

    def trigger(self, operation, before=False):
        fault = self.project.fault
        if not fault or fault[0] != operation or (fault[1] == 'crash-before') != before:
            return True
        self.project.fault = None
        if fault[1] == 'false': return False
        if fault[1] == 'raise': raise RuntimeError('native call failed after mutation')
        if fault[1] == 'other-edit': self.project.items[1].props['Pan'] = 99; return False
        if fault[1] == 'playhead-change': self.project.playhead = '00:00:03:21'; return True
        if fault[1] in ('crash', 'crash-before'): raise SystemExit('simulated process loss')
        return True

    def GetUniqueId(self): return self.identifier
    def GetType(self): return 'video'
    def GetName(self): return self.name
    def SetName(self, value): self.name = value; return self.trigger('name')
    def GetMediaPoolItem(self): return self.media
    def GetTakesCount(self): return len(self.takes)
    def GetSelectedTakeIndex(self): return self.selected
    def GetTakeByIndex(self, index): return self.takes[index - 1]
    def GetStart(self, subframe=False): return self.start
    def GetEnd(self, subframe=False): return self.start + self.duration
    def GetDuration(self, subframe=False): return self.duration
    def GetSpeed(self): return {'Percentage': self.speed}
    def SetSpeed(self, value):
        assert value['RippleTimeline'] is False
        self.trigger('speed', True)
        self.speed = value['Percentage']
        return self.trigger('speed')
    def GetSourceStartFrame(self): return self.source_start + (self.duration - 1 if self.speed < 0 else 0)
    def GetSourceEndFrame(self):
        if self.speed == 0: return self.source_start
        return self.source_start if self.speed < 0 else min(29, self.source_start + int((self.duration - 1) * self.speed / 100))
    def GetSourceStartTime(self): return self.source_start / 30
    def GetSourceEndTime(self): return min(30, self.source_start + (1 if self.speed == 0 else self.duration * abs(self.speed) / 100)) / 30
    def GetLeftOffset(self, subframe=False): return self.source_start
    def GetRightOffset(self, subframe=False): return 30 - self.GetSourceEndTime() * 30
    def GetProperties(self): return dict(self.props)
    def GetFades(self): return {'FadeIn': 2.0, 'FadeOut': 3.0}
    def GetMarkers(self): return copy.deepcopy(self.markers)
    def GetClipEnabled(self): return True
    def GetFusionCompCount(self): return 0
    def GetLinkedItems(self): return self.linked
    def AddTake(self, media, start, end):
        self.trigger('add', True)
        assert self.speed == 100 and not self.takes
        self.takes = [{'mediaPoolItem': self.media, 'startFrame': start, 'endFrame': end},
                      {'mediaPoolItem': media, 'startFrame': start, 'endFrame': end}]
        self.selected = 1
        return self.trigger('add')
    def SelectTakeByIndex(self, index):
        self.trigger('select', True)
        self.selected = index
        self.media = self.takes[index - 1]['mediaPoolItem']
        self.name = self.media.GetName()
        return self.trigger('select')
    def DeleteTakeByIndex(self, index):
        del self.takes[index - 1]
        self.selected = 1
        return True
    def FinalizeTake(self):
        self.trigger('finalize', True)
        self.takes, self.selected = [], 0
        return self.trigger('finalize')


class Project:
    EXPORT_OTIO = 'otio'

    def __init__(self, root, speed):
        self.root = root
        self.original = Media('old-media', root / 'old.mov', metadata('old'))
        self.media = [self.original]
        self.items = [Item(self, self.original, 'target', speed=speed), Item(self, self.original, 'other', 30)]
        self.fault = None
        self.playhead = '00:00:01:12'
        self.imports = 0

    def GetUniqueId(self): return 'timeline'
    def GetStartFrame(self): return 0
    def GetTrackCount(self, kind): return 1 if kind == 'video' else 0
    def GetItemListInTrack(self, kind, index): return self.items if kind == 'video' else []
    def GetCurrentTimeline(self): return self
    def GetCurrentTimecode(self): return self.playhead
    def GetMediaPool(self): return self
    def GetRootFolder(self): return self
    def GetClipList(self): return self.media
    def GetSubFolderList(self): return []
    def IsRenderingInProgress(self): return False
    def ImportMedia(self, paths):
        self.imports += 1
        result = Media('new-media', paths[0])
        self.media.append(result)
        if self.fault == ('import', 'missing-result'):
            self.fault = None
            return []
        return [result]
    def Export(self, path, format):
        assert format == self.EXPORT_OTIO
        Path(path).write_text(json.dumps(self.otio()))
        return True
    def otio(self):
        children, cursor = [], 0
        for item in self.items:
            if item.start != cursor:
                children.append({'OTIO_SCHEMA': 'Gap.1', 'source_range': {'duration': {'value': item.start - cursor, 'rate': 30}}})
            children.append({'OTIO_SCHEMA': 'Clip.2', 'name': item.name, 'source_range': {'start_time': {'value': item.GetSourceStartFrame(), 'rate': 30},
                             'duration': {'value': item.duration, 'rate': 30}}, 'effects': [{'speed': item.speed, 'properties': item.GetProperties()}],
                             'markers': item.GetMarkers(), 'media_references': {'DEFAULT': {'target_url': item.media.path}}})
            cursor = item.GetEnd()
        return {'OTIO_SCHEMA': 'Timeline.1', 'tracks': {'children': [{'kind': 'Video', 'children': children}]}}


def item_snapshot(item):
    return {'id': item.identifier, 'timelineId': 'timeline', 'track': 1, 'mediaPoolItemId': item.media.GetUniqueId(),
            'kind': 'video', 'startFrame': item.GetStart(), 'endFrame': item.GetEnd(), 'speed': item.GetSpeed(),
            'unsupported': item.unsupported + (['take-selector-or-multicam'] if item.takes else []), 'trackLocked': False,
            'properties': item.GetProperties(), 'fades': item.GetFades(), 'markers': item.GetMarkers(), 'gradeHash': 'stable-grade'}


def timeline_snapshot(project, scope, timeline, resolve):
    result = {'scope': scope, 'timelineId': 'timeline', 'fps': {'num': 30, 'den': 1},
              'dropFrame': False, 'items': [item_snapshot(item) for item in project.items],
              'sources': [{'mediaPoolItemId': media.GetUniqueId(), 'properties': media.GetClipProperty(), 'metadata': media.GetThirdPartyMetadata()}
                          for media in project.media if any(item.media is media for item in project.items)]}
    result['fingerprint'] = fingerprint(result)
    return result


def media_snapshot(project, scope, media, resolve):
    result = {'scope': scope, 'mediaPoolItemId': media.GetUniqueId(), 'path': media.path, 'metadata': media.GetThirdPartyMetadata(),
              'uses': [item_snapshot(item) for item in project.items if item.media is media], 'usageScanComplete': True,
              'clipProperties': media.GetClipProperty()}
    result['fingerprint'] = fingerprint(result)
    return result


class TransactionTests(unittest.TestCase):
    def setUp(self):
        scratch = Path(__file__).resolve().parents[4] / '.tmp/bridge-davinci/native/instance-tests'
        scratch.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=scratch)
        self.root = Path(self.directory.name)
        for name in ['old.mov', 'copy.mov']:
            (self.root / name).write_bytes(b'identical immutable rendered bytes')
        self.environment = patch.dict(os.environ, {'MH_BRIDGE_SCRATCH': str(self.root)})
        self.environment.start()

    def tearDown(self):
        self.environment.stop()
        self.directory.cleanup()

    def fixture(self, speed=100):
        project = Project(self.root, speed)
        scope = {'projectId': 'isolated', 'databaseId': 'db'}
        api = {'require': require, 'BridgeFailure': Failure, 'fingerprint': fingerprint,
               'timeline_for': lambda project, identifier: project,
               'timeline_snapshot': timeline_snapshot, 'media_snapshot': media_snapshot,
               'media_for': lambda project, identifier: next(media for media in project.media if media.GetUniqueId() == identifier),
               'require_active_project': lambda resolve, project: None,
               'frame_timecode': lambda frame, fps, drop: '00:00:00:%02d' % frame,
               'seek_timecode': lambda project, timeline, code, **kwargs: setattr(project, 'playhead', code)}
        params = {'timelineId': 'timeline', 'itemId': 'target', 'oldMediaPoolItemId': 'old-media',
                  'newFilePath': str(self.root / 'copy.mov'), 'newMetadata': metadata('new'), 'sourceName': 'Editable source copy',
                  'nativeJournal': str(self.root / ('native-instance-' + str(uuid.uuid4()) + '.json')), 'nativeToken': str(uuid.uuid4()),
                  'expectedTimelineFingerprint': timeline_snapshot(project, scope, project, project)['fingerprint'],
                  'expectedMediaFingerprint': media_snapshot(project, scope, project.original, project)['fingerprint'],
                  'outputSpec': {'fps': {'num': 30, 'den': 1}, 'frameCount': 30, 'width': 320, 'height': 180}}
        return project, scope, params, api

    def call(self, fixture, **overrides):
        project, scope, params, api = fixture
        return native.duplicate_instance(project, project, scope, {**params, **overrides}, api)

    def test_constant_reverse_and_freeze_preserve_instance_and_playhead(self):
        for speed in [100, 200, 50, -100, 0]:
            with self.subTest(speed=speed):
                fixture = self.fixture(speed)
                project = fixture[0]
                old = native._native(project.items[0])
                other = native._native(project.items[1])
                response = self.call(fixture)
                self.assertTrue(response['unchangedOtherUses'])
                self.assertEqual(native._native(project.items[0]), {**old, 'mediaId': 'new-media'})
                self.assertEqual(native._native(project.items[1]), other)
                self.assertEqual(project.playhead, '00:00:01:12')
                recovery = self.call(fixture, recover='check')
                self.assertTrue(recovery['committed'])
                self.assertTrue(recovery['unchangedOtherUses'])
                self.assertEqual(project.imports, 1)

    def test_timeline_switch_zeroes_ui_take_index_without_changing_selected_media(self):
        fixture = self.fixture()
        project, _, _, api = fixture
        read_media = api['media_snapshot']
        def switched_snapshot(*args):
            result = read_media(*args)
            for item in project.items:
                if item.takes:
                    item.selected = 0
            return result
        api['media_snapshot'] = switched_snapshot
        response = self.call(fixture)
        self.assertTrue(response['unchangedOtherUses'])
        self.assertEqual(project.items[0].media.GetUniqueId(), 'new-media')
        self.assertEqual(project.items[0].GetTakesCount(), 0)

    def test_ambiguous_take_media_does_not_invent_a_selected_index(self):
        project, _, _, _ = self.fixture()
        item = project.items[0]
        item.takes = [{'mediaPoolItem': item.media, 'startFrame': 0, 'endFrame': 14},
                      {'mediaPoolItem': item.media, 'startFrame': 5, 'endFrame': 19}]
        self.assertEqual(native._native(item)['selectedTake'], 0)

    def test_false_or_exception_after_mutation_rolls_back_owned_checkpoint(self):
        for operation, fault in [('add', 'false'), ('select', 'false'), ('finalize', 'raise'), ('name', 'false')]:
            with self.subTest(operation=operation):
                fixture = self.fixture(200)
                project = fixture[0]
                old = native._native(project.items[0])
                project.fault = (operation, fault)
                with self.assertRaises(Failure) as caught:
                    self.call(fixture)
                self.assertTrue(caught.exception.details.get('rolledBack'), caught.exception.details)
                self.assertEqual(native._native(project.items[0]), old)
                self.assertTrue(self.call(fixture, recover='check')['rolledBack'])

    def test_concurrent_other_edit_prevents_automatic_rollback(self):
        fixture = self.fixture(200)
        project = fixture[0]
        project.fault = ('add', 'other-edit')
        with self.assertRaises(Failure) as caught:
            self.call(fixture)
        self.assertEqual(caught.exception.code, 'APPLY_OUTCOME_UNKNOWN')
        self.assertFalse(caught.exception.details['rolledBack'])
        self.assertEqual(project.items[1].props['Pan'], 99)
        self.assertFalse(self.call(fixture, recover='check')['canRollback'])
        with self.assertRaises(Failure):
            self.call(fixture, recover='rollback')
        self.assertEqual(project.items[1].props['Pan'], 99)

    def test_process_loss_before_host_mutation_allows_explicit_rollback(self):
        fixture = self.fixture(-100)
        old = native._native(fixture[0].items[0])
        fixture[0].fault = ('select', 'crash-before')
        with self.assertRaises(SystemExit):
            self.call(fixture)
        self.assertTrue(self.call(fixture, recover='check')['canRollback'])
        self.assertTrue(self.call(fixture, recover='rollback')['rolledBack'])
        self.assertEqual(native._native(fixture[0].items[0]), old)

    def test_process_loss_after_uncheckpointed_mutation_refuses_guess(self):
        fixture = self.fixture()
        fixture[0].fault = ('finalize', 'crash')
        with self.assertRaises(SystemExit):
            self.call(fixture)
        self.assertFalse(self.call(fixture, recover='check')['canRollback'])
        with self.assertRaises(Failure):
            self.call(fixture, recover='rollback')

    def test_variable_curve_and_linked_item_rejected_before_import(self):
        for linked in [False, True]:
            fixture = self.fixture()
            item = fixture[0].items[0]
            if linked:
                item.linked = [fixture[0].items[1]]
            else:
                item.unsupported = ['variable-retime-unverified']
            fixture[2]['expectedTimelineFingerprint'] = timeline_snapshot(fixture[0], fixture[1], fixture[0], fixture[0])['fingerprint']
            fixture[2]['expectedMediaFingerprint'] = media_snapshot(fixture[0], fixture[1], fixture[0].original, fixture[0])['fingerprint']
            with self.assertRaises(Failure):
                self.call(fixture)
            self.assertEqual(fixture[0].imports, 0)

    def test_retry_reuses_identical_unreferenced_owned_import(self):
        fixture = self.fixture()
        project, scope, params, api = fixture
        orphan = Media('new-media', self.root / 'copy.mov', metadata('new'))
        project.media.append(orphan)
        response = self.call(fixture)
        self.assertTrue(response['unchangedOtherUses'])
        self.assertEqual(project.imports, 0)

    def test_long_freeze_and_expanded_slow_motion_rejected_before_import(self):
        for speed in [0, 50]:
            fixture = self.fixture(speed)
            fixture[0].items[0].duration = 60
            fixture[2]['expectedTimelineFingerprint'] = timeline_snapshot(fixture[0], fixture[1], fixture[0], fixture[0])['fingerprint']
            fixture[2]['expectedMediaFingerprint'] = media_snapshot(fixture[0], fixture[1], fixture[0].original, fixture[0])['fingerprint']
            with self.assertRaises(Failure) as caught:
                self.call(fixture)
            self.assertEqual(caught.exception.code, 'UNSUPPORTED_TIMELINE_ITEM')
            self.assertEqual(fixture[0].imports, 0)

    def test_external_playhead_change_is_not_restored_over_user_input(self):
        fixture = self.fixture(0)
        fixture[0].fault = ('finalize', 'playhead-change')
        with self.assertRaises(Failure) as caught:
            self.call(fixture)
        self.assertEqual(caught.exception.code, 'APPLY_OUTCOME_UNKNOWN')
        self.assertEqual(fixture[0].playhead, '00:00:03:21')
        self.assertFalse(self.call(fixture, recover='check')['canRollback'])

    def test_import_side_effect_without_returned_identity_stays_unknown(self):
        fixture = self.fixture()
        fixture[0].fault = ('import', 'missing-result')
        with self.assertRaises(Failure) as caught:
            self.call(fixture)
        self.assertEqual(caught.exception.code, 'APPLY_OUTCOME_UNKNOWN')
        self.assertFalse(caught.exception.details['rolledBack'])
        self.assertEqual(fixture[0].items[0].media.identifier, 'old-media')
        self.assertEqual(fixture[0].media[-1].metadata, {})

    def test_foreign_import_and_changed_journal_identity_are_rejected(self):
        fixture = self.fixture()
        fixture[0].media.append(Media('foreign', self.root / 'copy.mov', metadata('foreign')))
        with self.assertRaises(Failure):
            self.call(fixture)
        self.assertEqual(fixture[0].imports, 0)
        fixture = self.fixture()
        self.call(fixture)
        with self.assertRaises(Failure):
            self.call(fixture, recover='rollback', nativeToken=str(uuid.uuid4()))


if __name__ == '__main__':
    unittest.main()
