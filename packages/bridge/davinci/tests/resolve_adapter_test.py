"""Public native boundary contracts; these are not substitutes for Resolve acceptance."""
import importlib.util
import io
import json
import math
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from contextlib import nullcontext
sys.dont_write_bytecode = True
SPEC = importlib.util.spec_from_file_location('resolve_rpc', Path(__file__).parent.parent / 'scripts/resolve_rpc.py')
rpc = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(rpc)


class Media:
    def __init__(self, path):
        self.path, self.metadata = path, {}
        self.properties = {'FPS': 30, 'Frames': '30', 'Resolution': '320x180', 'Audio Ch': '0', 'Start': '0',
            'Alpha mode': 'Straight', 'Input Color Space': 'Rec.709 (Scene)', 'Input Gamma': 'Rec.709', 'Data Level': 'Auto',
            'PAR': 'Square', 'Field Dominance': 'Auto', 'Clip Name': 'User title', 'Proxy Media Path': ''}
    def GetUniqueId(self): return 'media'
    def GetTimeline(self): return None
    def GetClipProperty(self, key=None):
        properties = {**self.properties, 'File Path': self.path}
        return properties if key is None else properties.get(key)
    def SetClipProperty(self, key, value): self.properties[key] = value; return True
    def SetName(self, value): self.properties['Clip Name'] = value; return True
    def GetName(self): return self.properties['Clip Name']
    def GetThirdPartyMetadata(self): return self.metadata
    def SetThirdPartyMetadata(self, values): self.metadata.update(values); return True


class Item:
    def __init__(self, media, speed=100): self.media, self.speed = media, speed
    def GetMediaPoolItem(self): return self.media
    def GetFusionCompCount(self): return 0
    def GetTakesCount(self): return 0
    def GetUniqueId(self): return 'clip'
    def GetType(self): return 'video'
    def GetSpeed(self): return {'Percentage': self.speed}
    def GetProperties(self): return {'ZoomX': 1.2, 'ZoomY': 1.2}
    def GetFades(self): return {'FadeIn': 2, 'FadeOut': 3}
    def GetStart(self): return 100
    def GetEnd(self): return 130
    def GetSourceStartFrame(self): return 0
    def GetSourceEndFrame(self): return 29
    def GetSourceStartTime(self): return 0
    def GetSourceEndTime(self): return 1
    def GetLeftOffset(self): return 0
    def GetRightOffset(self): return 0
    def GetClipEnabled(self): return True
    def GetMarkers(self): return {3: {'name': 'Keep marker'}}


class Pool:
    def __init__(self, media): self.media, self.relinks = media, 0
    def GetRootFolder(self): return self
    def GetClipList(self): return [self.media]
    def GetSubFolderList(self): return []
    def RelinkClips(self, clips, directory):
        assert clips == [self.media]
        self.relinks += 1
        self.media.path = os.path.join(directory, os.path.basename(self.media.path))
        # Host re-detection must never replace the existing cut's interpretation.
        self.media.properties['Alpha mode'] = 'Premultiplied'
        self.media.properties['Clip Name'] = 'render.mov'
        return True


class Timeline:
    def __init__(self, items): self.items = items
    def GetName(self): return 'Isolated timeline'
    def GetUniqueId(self): return 'timeline'
    def GetTrackCount(self, kind): return 1
    def GetItemListInTrack(self, kind, track): return self.items
    def GetIsTrackEnabled(self, kind, track): return True
    def GetIsTrackLocked(self, kind, track): return False
    def GetSetting(self, key): return 30
    def GetStartFrame(self): return 100
    def GetNodeGraph(self): return None


class Project:
    def __init__(self, media): self.pool = Pool(media)
    def GetUniqueId(self): return 'project'
    def GetName(self): return 'Isolated fixture'
    def GetMediaPool(self): return self.pool
    def GetTimelineCount(self): return 0
    def IsRenderingInProgress(self): return False
    def GetSettings(self): return {'perfProxyMediaMode': '0', 'perfOptimisedMediaOn': '0', 'perfRenderCacheMode': 'none'}


class Resolve:
    def __init__(self, project): self.project = project; self.version = [21, 1, 0, 14, '']
    def GetProjectManager(self): return self
    def GetCurrentProject(self): return self.project
    def GetCurrentDatabase(self): return {'DbName': 'fixture'}
    def GetVersion(self): return self.version
    def GetVersionString(self): return '.'.join(map(str, self.version[:4]))
    def GetProductName(self): return 'DaVinci Resolve Studio'


class HostDiagnosticsTests(unittest.TestCase):
    def test_diagnostics_report_versions_without_a_compatibility_gate(self):
        resolve = Resolve(None)
        for version in ([18, 6, 0, 1, ''], [20, 3, 2, 99, ''], [21, 1, 0, 1, ''], [22, 0, 0, 1, 'b']):
            resolve.version = version
            for operation in ('connection', 'discover'):
                with self.subTest(version=version, operation=operation):
                    result = rpc.dispatch(resolve, operation, {})
                    self.assertEqual(result['version'], resolve.GetVersionString())
                    self.assertNotIn('compatibility', result)
                    self.assertNotIn('basicBridgeValidated', result.get('profile', {}))

    def test_requests_report_actual_api_failures_without_reading_host_version(self):
        resolve = Resolve(None)
        with patch.object(resolve, 'GetVersion', side_effect=AssertionError('version gate')), \
             patch.object(resolve, 'GetVersionString', side_effect=AssertionError('version gate')), \
             patch.object(resolve, 'GetProjectManager', side_effect=RuntimeError('Native scripting call failed')), \
             patch.object(rpc, 'connect', return_value=resolve):
            for operation in ('selection', 'ofx_source_target', 'target', 'timeline', 'entry_target',
                              'bind', 'replace', 'insert', 'preview', 'create_render', 'cancel_render',
                              'legacy_preview', 'legacy_convert', 'duplicate_instance'):
                request = {'operation': operation, 'params': {'scope': {'databaseId': 'database', 'projectId': 'project'},
                           'mediaPoolItemId': 'media', 'path': '/bridge/render.mov'}}
                with self.subTest(operation=operation), \
                     patch.object(rpc.sys, 'stdin', io.StringIO(json.dumps(request))), \
                     patch.object(rpc.sys, 'stdout', io.StringIO()) as output:
                    rpc.main()
                    response = json.loads(output.getvalue())
                    self.assertFalse(response['ok'])
                    self.assertEqual(response['error'], {'code': 'RESOLVE_ADAPTER_ERROR', 'message': 'Native scripting call failed'})


class AdapterTests(unittest.TestCase):
    def setUp(self):
        root = Path(__file__).resolve().parents[4] / '.tmp/bridge-python-tests'
        root.mkdir(parents=True, exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(dir=root)
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        for version in ('v1', 'v2'):
            (self.root / version).mkdir()
            (self.root / version / 'render.mov').write_bytes(b'not-real-media; native-boundary-fixture')
        self.media = Media(str(self.root / 'v1/render.mov'))
        self.project = Project(self.media)
        self.resolve = Resolve(self.project)
        self.scope = rpc.scope_for(self.resolve, self.project)

    def test_host_versions_and_architectures_do_not_gate_read_bind_or_update(self):
        profiles = [([18, 6, 0, 1, ''], 'darwin', 'x86_64'),
                    ([19, 1, 0, 1, ''], 'darwin', 'arm64'),
                    ([20, 3, 2, 1, ''], 'darwin', 'arm64'),
                    ([21, 1, 0, 1, ''], 'darwin', 'arm64'),
                    ([21, 1, 0, 15, ''], 'darwin', 'x86_64'),
                    ([21, 2, 0, 2, ''], 'win32', 'AMD64'),
                    ([21, 10, 0, 1, ''], 'linux', 'x86_64'),
                    ([22, 0, 0, 1, 'b'], 'darwin', 'arm64')]
        for version, system, architecture in profiles:
            with self.subTest(version=version, platform=system, architecture=architecture), \
                 patch.object(rpc.sys, 'platform', system), patch.object(rpc.platform, 'machine', return_value=architecture), \
                 patch.object(self.resolve, 'GetVersion', side_effect=AssertionError('version gate')), \
                 patch.object(self.resolve, 'GetVersionString', side_effect=AssertionError('version gate')):
                self.resolve.version = version
                identity = rpc.dispatch(self.resolve, 'media_identity', {'scope': self.scope, 'mediaPoolItemId': 'media'})
                bound = rpc.dispatch(self.resolve, 'bind', {'scope': self.scope, 'mediaPoolItemId': 'media',
                    'expectedFingerprint': identity['fingerprint'], 'metadata': {'motionharness.bridge': 'known-link'}})
                updated = rpc.dispatch(self.resolve, 'replace', {'scope': self.scope, 'mediaPoolItemId': 'media',
                    'filePath': str(self.root / 'v2/render.mov'), 'expectedFingerprint': bound['fingerprint'], 'metadata': {}})
                self.assertEqual(updated['mediaPoolItemId'], 'media')
                self.assertEqual(updated['path'], str(self.root / 'v2/render.mov'))
                self.assertEqual(updated['metadata']['motionharness.bridge'], 'known-link')
                self.assertEqual(updated['clipProperties']['Alpha mode'], 'Straight')
                self.assertEqual(updated['clipProperties']['Clip Name'], 'User title')
        self.assertEqual(self.project.pool.relinks, len(profiles))

    def test_media_identity_never_scans_or_changes_timeline_context(self):
        def forbidden(*args):
            self.fail('Routine status must not scan timelines or change the Resolve UI')
        self.project.GetTimelineCount = forbidden
        self.project.GetCurrentTimeline = forbidden
        self.project.SetCurrentTimeline = forbidden
        self.resolve.OpenPage = forbidden
        self.media.metadata['motionharness.bridge'] = '{"bindingId":"binding"}'
        with patch.object(rpc, 'media_snapshot', side_effect=forbidden), \
             patch.object(rpc, 'timeline_context', side_effect=forbidden):
            actual = rpc.dispatch(self.resolve, 'media_identity', {'scope': self.scope, 'mediaPoolItemId': 'media'})
        self.assertEqual(actual['scope'], self.scope)
        self.assertEqual(actual['mediaPoolItemId'], 'media')
        self.assertEqual(actual['path'], self.media.path)
        self.assertEqual(actual['metadata'], self.media.metadata)
        self.assertFalse(actual['usageScanComplete'])
        self.assertEqual(actual['uses'], [])
        self.assertTrue(actual['fingerprint'])

    def test_media_identity_rechecks_project_after_read(self):
        original = self.media.GetThirdPartyMetadata
        def changed():
            self.resolve.project = None
            return original()
        self.media.GetThirdPartyMetadata = changed
        with self.assertRaises(Exception) as failure:
            rpc.dispatch(self.resolve, 'media_identity', {'scope': self.scope, 'mediaPoolItemId': 'media'})
        self.assertEqual(failure.exception.code, 'VERSION_CONFLICT')

    def test_constant_retimes_keep_native_mapping_and_markers_in_snapshot(self):
        for speed in (100, 200, 50, -100, 0):
            actual = rpc.item_snapshot(Item(self.media, speed), 'timeline', 1)
            self.assertEqual(actual['unsupported'], [])
            self.assertEqual(actual['speed']['Percentage'], speed)
            self.assertEqual(actual['sourceStartTime'], 0)
            self.assertEqual(actual['sourceEndTime'], 1)
            self.assertEqual(actual['markers'][3]['name'], 'Keep marker')
        self.assertIn('speed-state-unverified', rpc.item_snapshot(Item(self.media, math.nan), 'timeline', 1)['unsupported'])

    def test_unknown_time_effects_remain_blocked(self):
        for effect in ({'OTIO_SCHEMA': 'FreezeFrame.1', 'time_scalar': 0}, {'OTIO_SCHEMA': 'LinearTimeWarp.1', 'time_scalar': -1}):
            self.assertEqual(rpc.otio_effect_reasons([effect]), [])
        for effect in ({'OTIO_SCHEMA': 'TimeEffect.1'}, {'OTIO_SCHEMA': 'LinearTimeWarp.1', 'time_scalar': math.inf}):
            self.assertIn('unsupported-otio-effect-or-retime', rpc.otio_effect_reasons([effect]))

    def test_identity_grade_requires_every_lut_grid_point_without_custom_curve_or_unknown_rows(self):
        data = ['LUT_3D_SIZE 17'] + ['%f %f %f' % ((index % 17) / 16, ((index // 17) % 17) / 16, (index // 289) / 16) for index in range(4913)]
        self.assertTrue(rpc.identity_lut(data))
        quantized = ['LUT_3D_SIZE 17'] + ['%.7f %.7f %.7f' % tuple(math.floor(value * 65535) / 65535 for value in ((index % 17) / 16, ((index // 17) % 17) / 16, (index // 289) / 16)) for index in range(4913)]
        self.assertTrue(rpc.identity_lut(quantized))
        shifted = list(quantized); shifted[2] = '.06248 0 0'
        self.assertFalse(rpc.identity_lut(shifted))
        changed = list(data); changed[120] = '0.1 0.2 0.3'
        self.assertFalse(rpc.identity_lut(changed))
        self.assertFalse(rpc.identity_lut(data[:-1]))
        changed[120] = 'NaN 0 0'
        self.assertFalse(rpc.identity_lut(changed))

    def test_media_grade_scope_keeps_all_reference_checks_and_the_same_target_evidence(self):
        target = Item(self.media)
        other_media = Media('/unrelated.mov'); other_media.GetUniqueId = lambda: 'unrelated-media'
        other = Item(other_media); other.GetUniqueId = lambda: 'other'
        unknown = Item(None); unknown.GetUniqueId = lambda: 'unknown'
        timeline = Timeline([target, other, unknown])
        self.project.GetTimelineCount = lambda: 1
        self.project.GetTimelineByIndex = lambda index: timeline
        checked = []
        def grades(resolve, timeline, items, intrinsic_ids):
            checked.append([item.GetUniqueId() for item in items])
            return {item.GetUniqueId(): {'hash': 'grade-' + item.GetUniqueId(), 'unsupported': [], 'identity': True}
                    for item in items if item.GetMediaPoolItem()}
        with patch.object(rpc, 'timeline_context', side_effect=lambda *args: nullcontext()), \
             patch.object(rpc, 'otio_evidence', return_value={'hash': 'full-otio', 'reasons': [], 'clipCount': 2}) as otio, \
             patch.object(rpc, 'otio_item_reasons', return_value={}) as reasons, \
             patch.object(rpc, 'grade_evidence', side_effect=grades):
            full = rpc.scan_current_timeline(timeline, self.resolve)
            actual = rpc.media_snapshot(self.project, self.scope, self.media, self.resolve)
        self.assertEqual(checked, [['clip', 'other', 'unknown'], ['clip']])
        self.assertEqual(actual['uses'], [full[0]])
        self.assertFalse(actual['usageScanComplete'], 'Unrelated unknown carriers can still hide references')
        self.assertEqual(otio.call_count, 2)
        self.assertTrue(all(len(call.args[1]) == 3 for call in reasons.call_args_list))

    def test_media_grade_scope_includes_owned_intrinsic_references(self):
        target = Item(self.media)
        intrinsic = Item(None); intrinsic.GetUniqueId = lambda: 'intrinsic'
        timeline = Timeline([target, intrinsic])
        native_snapshot = rpc.item_snapshot
        def snapshot(item, *args):
            value = native_snapshot(item, *args)
            if item is intrinsic:
                value.update(mediaPoolItemId='media', intrinsicEntry={'identity': self.scope}, unsupported=[])
            return value
        with patch.object(rpc, 'item_snapshot', side_effect=snapshot), \
             patch.object(rpc, 'otio_evidence', return_value={'hash': 'full-otio', 'reasons': [], 'clipCount': 2}), \
             patch.object(rpc, 'otio_item_reasons', return_value={}), \
             patch.object(rpc, 'grade_evidence', return_value={}) as grades:
            # The intrinsic item has no ordinary MPI handle; its verified entry
            # supplies the same media identity as the ordinary item.
            intrinsic.GetFusionCompCount = lambda: 1
            rpc.scan_current_timeline(timeline, self.resolve, grade_media_id='media')
        self.assertEqual(grades.call_args.args[2], [target, intrinsic])
        self.assertEqual(grades.call_args.args[3], {'intrinsic'})

    def test_mixed_rates_follow_native_sample_end_times_and_floor_timeline_spans(self):
        cases = [
            (25, {'num': 30, 'den': 1}, 0, 25, 30, 1.0),
            (25, {'num': 30, 'den': 1}, 5, 20, 18, .8066666666666666),
            (30, {'num': 30000, 'den': 1001}, 0, 30, 29, .9676),
            (25, {'num': 30000, 'den': 1001}, 5, 20, 17, .7738666666666667),
            (30, {'num': 25, 'den': 1}, 0, 30, 25, .9933333333333333),
        ]
        for source_rate, timeline_rate, start, end, span, native_end in cases:
            self.media.properties.update({'FPS': source_rate, 'Frames': str(source_rate)})
            item = Item(self.media)
            item.GetEnd = lambda: 100 + span
            item.GetSourceStartFrame = lambda: start
            item.GetSourceEndFrame = lambda: end - 1
            item.GetSourceStartTime = lambda: start / source_rate
            item.GetSourceEndTime = lambda: native_end
            self.assertEqual(rpc.native_timeline_frames(end - start, {'num': source_rate, 'den': 1}, timeline_rate), span)
            actual = rpc.item_snapshot(item, 'timeline', 1, timeline_fps=timeline_rate)
            self.assertEqual(actual['unsupported'], [])
            self.assertAlmostEqual(actual['sourceIn'], start)
            self.assertAlmostEqual(actual['sourceOut'], native_end * source_rate)
            item.speed = 50
            self.assertIn('cross-fps-retime-unverified', rpc.item_snapshot(item, 'timeline', 1, timeline_fps=timeline_rate)['unsupported'])
            item.speed = 100
            item.GetSourceEndTime = lambda: native_end + .01
            self.assertIn('source-sampling-or-variable-retime-unverified', rpc.item_snapshot(item, 'timeline', 1, timeline_fps=timeline_rate)['unsupported'])

    def test_unrelated_unsupported_source_rate_is_a_clip_reason_not_a_timeline_exception(self):
        self.media.properties['FPS'] = '23.976'
        actual = rpc.item_snapshot(Item(self.media), 'timeline', 1, timeline_fps={'num': 30, 'den': 1})
        self.assertIn('source-fps-unverified', actual['unsupported'])

    def test_native_and_exported_speed_must_agree(self):
        document = {'OTIO_SCHEMA': 'Timeline.1', 'tracks': {'OTIO_SCHEMA': 'Stack.1', 'children': [
            {'OTIO_SCHEMA': 'Track.1', 'kind': 'Video', 'children': [
                {'OTIO_SCHEMA': 'Clip.2', 'source_range': {'duration': {'rate': 30, 'value': 30}},
                 'effects': [{'OTIO_SCHEMA': 'LinearTimeWarp.1', 'time_scalar': 2}],
                 'media_reference': {'OTIO_SCHEMA': 'ExternalReference.1', 'target_url': self.media.path}}]}]}}
        evidence = rpc.inspect_otio(document)
        item = rpc.item_snapshot(Item(self.media, 50), 'timeline', 1)
        reasons = rpc.otio_item_reasons(evidence, [item], {'clip': self.media.path}, 100, {'num': 30, 'den': 1})
        self.assertIn('retime-native-and-otio-disagree', reasons['clip'])
        item['speed']['Percentage'] = 200
        self.assertEqual(rpc.otio_item_reasons(evidence, [item], {'clip': self.media.path}, 100, {'num': 30, 'den': 1})['clip'], [])

    def test_relink_uses_one_media_identity_and_preserves_interpretation(self):
        before = rpc.media_snapshot(self.project, self.scope, self.media, self.resolve)
        path = str(self.root / 'v2/render.mov')
        after = rpc.dispatch(self.resolve, 'replace', {'scope': self.scope, 'mediaPoolItemId': 'media', 'filePath': path,
            'expectedFingerprint': before['fingerprint'], 'metadata': {'motionharness.bridge': 'known-link'}})
        self.assertEqual(self.project.pool.relinks, 1)
        self.assertEqual(after['mediaPoolItemId'], 'media')
        self.assertEqual(after['path'], path)
        self.assertEqual(after['clipProperties']['Alpha mode'], 'Straight')
        self.assertEqual(after['clipProperties']['Clip Name'], 'User title')
        self.assertEqual(after['metadata']['motionharness.bridge'], 'known-link')

    def test_management_target_is_an_exact_read_without_timeline_or_color_page_switches(self):
        item = Item(self.media); item.GetName = lambda: 'Selected ordinary clip'
        timeline = type('Timeline', (), {'GetUniqueId': lambda _self: 'timeline', 'GetName': lambda _self: 'Isolated timeline', 'GetTrackCount': lambda _self, kind: 1,
            'GetItemListInTrack': lambda _self, kind, track: [item]})()
        self.project.GetTimelineCount = lambda: 1
        self.project.GetTimelineByIndex = lambda index: timeline
        self.project.SetCurrentTimeline = lambda *_: self.fail('Management inspection must not select a timeline')
        self.resolve.OpenPage = lambda *_: self.fail('Management inspection must not select a page')
        selection = {'scope': self.scope, 'timelineId': 'timeline', 'itemId': 'clip', 'mediaPoolItemId': 'media'}
        with patch.object(rpc, 'grade_evidence', side_effect=AssertionError('No LUT scan for the initial menu')):
            target = rpc.dispatch(self.resolve, 'entry_target', {'selection': selection})
        self.assertEqual(target['metadata'], {})
        self.assertEqual(target['itemId'], 'clip')
        self.assertEqual(target['projectName'], 'Isolated fixture')
        self.assertEqual(target['timelineName'], 'Isolated timeline')
        for wrong in ({'itemId':'different'}, {'mediaPoolItemId':'different'}, {'scope':{**self.scope,'projectId':'different'}}):
            with self.assertRaises(rpc.BridgeFailure) as caught:
                rpc.dispatch(self.resolve, 'entry_target', {'selection': {**selection,**wrong}})
            self.assertEqual(caught.exception.code, 'VERSION_CONFLICT')

    def test_update_and_bind_never_scan_or_edit_timeline_instances(self):
        self.project.GetTimelineCount = lambda: self.fail('must not enumerate timelines')
        self.project.GetSettings = lambda: self.fail('unrelated project policy is not an update gate')
        before = rpc.media_identity(self.project, self.scope, self.media)
        with patch.object(rpc, 'media_snapshot', side_effect=AssertionError('full usages')) as scan, \
             patch.object(rpc.intrinsic, 'refresh_media', side_effect=AssertionError('timeline edit')) as refresh:
            bound = rpc.dispatch(self.resolve, 'bind', {'scope': self.scope, 'mediaPoolItemId': 'media',
                'expectedFingerprint': before['fingerprint'], 'metadata': {'motionharness.bridge': 'bound'}})
            after = rpc.dispatch(self.resolve, 'replace', {'scope': self.scope, 'mediaPoolItemId': 'media',
                'filePath': str(self.root / 'v2/render.mov'), 'expectedFingerprint': bound['fingerprint'], 'metadata': {}})
        self.assertEqual(after['mediaPoolItemId'], 'media')
        self.assertEqual(after['metadata']['motionharness.bridge'], 'bound')
        scan.assert_not_called(); refresh.assert_not_called()
        self.assertEqual(self.media.properties['Clip Name'], 'User title')
        self.assertEqual(self.media.properties['Alpha mode'], 'Straight')

    def test_native_cache_modes_are_preserved_without_changing_project_settings(self):
        for mode in ('none', 'smart', 'user'):
            self.project.GetSettings = lambda: {'perfProxyMediaMode': '2', 'perfOptimisedMediaOn': '0', 'perfRenderCacheMode': mode}
            before = rpc.media_snapshot(self.project, self.scope, self.media, self.resolve)
            result = rpc.dispatch(self.resolve, 'replace', {'scope': self.scope, 'mediaPoolItemId': 'media', 'filePath': str(self.root / 'v2/render.mov'),
                'expectedFingerprint': before['fingerprint'], 'metadata': {}})
            self.assertNotIn('playbackPolicy', result)
            self.assertEqual(self.project.GetSettings()['perfRenderCacheMode'], mode)
        self.project.GetSettings = lambda: {'perfProxyMediaMode': '2', 'perfOptimisedMediaOn': '1', 'perfRenderCacheMode': 'user'}
        before = rpc.media_snapshot(self.project, self.scope, self.media, self.resolve)
        after = rpc.dispatch(self.resolve, 'replace', {'scope': self.scope, 'mediaPoolItemId': 'media', 'filePath': str(self.root / 'v2/render.mov'), 'expectedFingerprint': before['fingerprint'], 'metadata': {}})
        self.assertNotIn('playbackPolicy', after)
        self.media.properties['Proxy Media Path'] = '/linked-proxy/render.mov'
        before = rpc.media_snapshot(self.project, self.scope, self.media, self.resolve)
        with self.assertRaises(rpc.BridgeFailure) as error:
            rpc.dispatch(self.resolve, 'replace', {'scope': self.scope, 'mediaPoolItemId': 'media', 'filePath': str(self.root / 'v2/render.mov'), 'expectedFingerprint': before['fingerprint'], 'metadata': {}})
        self.assertEqual(error.exception.code, 'PROXY_UNSUPPORTED')

    def test_relink_rejects_changed_scope_fingerprint_and_basename_before_writing(self):
        before = rpc.media_snapshot(self.project, self.scope, self.media, self.resolve)
        other = self.root / 'v2/other.mov'; other.write_bytes(b'fixture')
        request = {'scope': self.scope, 'mediaPoolItemId': 'media', 'filePath': str(other), 'expectedFingerprint': before['fingerprint'], 'metadata': {}}
        for changed, code in (({}, 'BASENAME_CONFLICT'), ({'expectedFingerprint': 'stale'}, 'VERSION_CONFLICT'), ({'scope': {**self.scope, 'projectId': 'wrong'}}, 'VERSION_CONFLICT')):
            with self.assertRaises(rpc.BridgeFailure) as error: rpc.dispatch(self.resolve, 'replace', {**request, **changed})
            self.assertEqual(error.exception.code, code)
        self.assertEqual(self.project.pool.relinks, 0)

if __name__ == '__main__': unittest.main()
