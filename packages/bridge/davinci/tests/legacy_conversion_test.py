"""Offline contracts for legacy conversion; not Resolve host acceptance."""
import copy
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake_resolve import FakeFolder, FakeGraph, FakeItem, FakeMedia, FakeProject, FakeResolve, FakeTimeline, temp_root, write_otio
import resolve_rpc as rpc
import legacy_conversion as legacy


class Media(FakeMedia):
    def __init__(self, identity, path):
        super().__init__(identity, path, properties={"FPS": "30", "Frames": "60", "Resolution": "640x360",
                                                     "Input Color Space": "Rec.709", "Clip Name": "render.mov"})

    def GetClipProperty(self, key=None):
        if key == "Field Dominance" and self.properties[key] == "Auto":
            return "Progressive"
        return super().GetClipProperty(key)


class Item(FakeItem):
    def __init__(self, identity, media, start, source, duration, intrinsic=False):
        super().__init__(media, identity, name="Legacy animation" if intrinsic else "Neighbor",
                         start=start, duration=duration, source=source,
                         properties={"ZoomX": 1.25, "ZoomY": 1.25, "Pan": 8, "Opacity": 90},
                         fades={"FadeIn": 0, "FadeOut": 0},
                         markers={2: {"color": "Blue", "name": "Keep", "note": "Note", "duration": 1, "customData": "owned-marker"}},
                         flags=["Red"], clip_color="Teal", graph=FakeGraph())
        self.intrinsic, self.extra_effects, self.fail_properties = intrinsic, [], False

    def GetMediaPoolItem(self): return None if self.intrinsic else self.media
    def GetSourceEndFrame(self): return self.source + self.duration
    def GetRightOffset(self, precise=False): return 60 - self.source - self.duration

    def SetProperties(self, value):
        if self.fail_properties:
            return False
        return super().SetProperties(value)

    def GetFusionCompCount(self): return 1 if self.intrinsic else 0
    def GetFusionCompByIndex(self, index): return self
    def GetAttrs(self): return {"COMPN_GlobalStart": self.source, "COMPN_GlobalEnd": self.source + self.duration - 1}
    def GetStereoRightFloatingWindowParams(self): return {} if self.intrinsic else self.GetStereoLeftFloatingWindowParams()

    def otio(self):
        reference = {"OTIO_SCHEMA": "MissingReference.1"} if self.intrinsic else {"OTIO_SCHEMA": "ExternalReference.1", "target_url": self.media.properties["File Path"]}
        effects = [{"OTIO_SCHEMA": "Effect.1", "effect_name": "Resolve Effect", "metadata": {"Resolve_OTIO": {"Effect Name": "Transform", "Enabled": True,
                    "Parameters": [{"Parameter ID": key, "Parameter Value": value, "Key Frames": {}} for key, value in self.properties.items() if key not in legacy._VIDEO_DEFAULTS]}}}]
        if not self.intrinsic:
            effects += [{"OTIO_SCHEMA": "Effect.1", "effect_name": "Resolve Effect", "metadata": {"Resolve_OTIO": {"Effect Name": name, "Enabled": True, "Parameters": []}}}
                        for name in ("Lens Correction", "Retime and Scaling")]
        return {"OTIO_SCHEMA": "Clip.2", "name": self.name, "source_range": {"duration": {"value": self.duration, "rate": 30}, "start_time": {"value": self.source, "rate": 30}},
                "effects": effects + copy.deepcopy(self.extra_effects),
                "markers": {frame + (self.source if self.intrinsic else 0): copy.deepcopy(marker) for frame, marker in self.markers.items()},
                "enabled": self.enabled, "media_reference": reference}


class Timeline(FakeTimeline):
    def __init__(self, identity, project, items):
        super().__init__(items, identity=identity, name="Original")
        self.project, self.transitions = project, False

    def DuplicateTimeline(self, name):
        self.project.native_writes.append("DuplicateTimeline")
        self.project.duplicate_calls += 1
        items = []
        for item in self.items:
            duplicate = copy.copy(item)
            duplicate.identity = "copy-" + item.identity
            items.append(duplicate)
        value = Timeline("copy", self.project, items)
        value.name, value.locked, value.transitions = name, self.locked, self.transitions
        self.project.timelines.append(value)
        return value

    def DeleteClips(self, items, ripple=False):
        self.project.native_writes.append("DeleteClips")
        assert self.identity != "original" and ripple is False
        self.items = [item for item in self.items if item not in items]
        return True

    def Export(self, path, format):
        return write_otio(path, sorted(self.items, key=lambda value: value.start), 100, lambda item: item.otio(), name=self.name, transitions=self.transitions)


class Pool(FakeFolder):
    def __init__(self, project, media):
        super().__init__([media])
        self.project, self.fail_properties = project, False

    def ImportMedia(self, paths):
        self.project.native_writes.append("ImportMedia")
        item = Media("new-media", paths[0])
        self.clips.append(item)
        return [item]

    def AppendToTimeline(self, clips):
        self.project.native_writes.append("AppendToTimeline")
        clip = clips[0]
        item = Item("new-item", clip["mediaPoolItem"], clip["recordFrame"], clip["startFrame"], clip["endFrame"] - clip["startFrame"])
        item.properties, item.markers, item.flags, item.clip_color, item.fades = dict(legacy._VIDEO_DEFAULTS), {}, [], "", {"FadeIn": 0, "FadeOut": 0}
        item.fail_properties = self.fail_properties
        self.project.current.items.append(item)
        return [item]


class Project(FakeProject):
    def __init__(self, media):
        super().__init__(pool=Pool(self, media), name="Test project", settings={"nodeStackLayers": "1", "perfOptimisedMediaOn": "0"})
        self.duplicate_calls, self.native_writes = 0, []


Resolve = lambda project: FakeResolve(project, database={"DbName": "test"})

class LegacyTests(unittest.TestCase):
    def setUp(self):
        self.root = temp_root(self, "legacy-python-tests")
        self.old_path, self.new_path = self.root / "old.mov", self.root / "new.mov"
        self.old_path.write_bytes(b"immutable-native-fixture"); self.new_path.write_bytes(self.old_path.read_bytes())
        self.media = Media("old-media", self.old_path)
        self.identity = {"databaseId": "db", "projectId": "project", "workspaceKey": "legacy-workspace", "sourceId": "source", "bindingId": "old-binding", "mediaPoolItemId": "old-media"}
        self.scope = {"databaseId": "db", "projectId": "project"}
        self.project = Project(self.media)
        self.target = Item("legacy", self.media, 110, 10, 10, True)
        self.neighbor = Item("neighbor", self.media, 130, 0, 20)
        self.timeline = Timeline("original", self.project, [self.target, self.neighbor])
        self.project.timelines = [self.timeline]; self.project.current = self.timeline
        self.resolve, self.api = Resolve(self.project), vars(rpc)
        for patcher in [patch.dict(os.environ, {"MH_BRIDGE_SCRATCH": str(self.root)}), patch.object(tempfile, "tempdir", str(self.root)),
                        patch.object(legacy.intrinsic, "read_entry", side_effect=lambda item, _index: {"schemaVersion": 1, "identity": self.identity, "graphFingerprint": "graph"} if item.intrinsic else None)]:
            patcher.start(); self.addCleanup(patcher.stop)
        self.request = {"timelineId": "original", "scope": self.scope}

    def params(self):
        preview = legacy.preview(self.resolve, self.project, self.scope, self.request, self.api)
        return {**self.request, "expectedFingerprint": preview["fingerprint"], "convertItemIds": ["legacy"], "name": "Converted", "nativeJournal": str(self.root / "native.json"), "nativeToken": "token",
                "replacements": [{"oldBindingId": "old-binding", "oldMediaPoolItemId": "old-media", "sourceId": "source", "bindingId": "new-binding", "artifactId": "new-artifact",
                    "filePath": str(self.new_path), "sha256": "sha256:" + hashlib.sha256(self.new_path.read_bytes()).hexdigest(), "metadata": {"motionharness.bridge": json.dumps({"schemaVersion": 1, "sourceId": "source", "bindingId": "new-binding", "artifactId": "new-artifact"})}}]}

    def test_preview_is_readonly_and_reports_keyframes_transitions_and_changed_graph(self):
        plan = legacy.preview(self.resolve, self.project, self.scope, self.request, self.api)
        self.assertEqual(plan["candidates"][0]["status"], "convert")
        self.assertTrue(plan["copySafety"]["supported"])
        self.assertEqual(self.project.duplicate_calls, 0)
        self.timeline.transitions = True
        plan = legacy.preview(self.resolve, self.project, self.scope, self.request, self.api)
        self.assertIn("legacy-adjacent-transition", [reason["code"] for reason in plan["candidates"][0]["reasons"]])
        self.timeline.transitions = False
        self.target.extra_effects = [{"OTIO_SCHEMA": "Effect.1", "effect_name": "Resolve Effect", "metadata": {"Resolve_OTIO": {"Effect Name": "Transform", "Parameters": [{"Key Frames": {"0": 1, "10": 2}}]}}}]
        plan = legacy.preview(self.resolve, self.project, self.scope, self.request, self.api)
        self.assertIn("legacy-inspector-keyframes", [reason["code"] for reason in plan["candidates"][0]["reasons"]])

    def test_conversion_preserves_original_neighbors_and_static_properties_with_new_identity(self):
        params = self.params()
        original = legacy._capture(self.resolve, self.project, self.scope, self.timeline, self.api)[0]
        result = legacy.convert(self.resolve, self.project, self.scope, params, self.api)
        self.assertEqual(legacy._capture(self.resolve, self.project, self.scope, self.timeline, self.api)[0], original)
        self.assertTrue(result["structuralVerified"])
        self.assertEqual(result["mappings"][0]["oldItemId"], "legacy")
        self.assertEqual(result["mappings"][0]["newItemId"], "new-item")
        self.assertEqual(result["mappings"][0]["bindingId"], "new-binding")
        converted = next(item for item in self.project.timelines[-1].items if item.identity == "new-item")
        self.assertIn(12, converted.GetMarkers(), 'ordinary marker uses source frame, retaining legacy clip-relative frame 2 at sourceIn 10')
        self.assertEqual(result["pictureValidation"], "review-required")
        self.assertIs(self.project.current, self.timeline)
        self.assertTrue(legacy.check(self.resolve, self.project, self.scope, params, self.api)["completed"])
        self.assertEqual(legacy.convert(self.resolve, self.project, self.scope, params, self.api), result)
        self.assertEqual(self.project.duplicate_calls, 1)

    def test_stale_preview_never_duplicates(self):
        params = self.params(); self.target.properties["ZoomX"] = 2
        with self.assertRaises(rpc.BridgeFailure) as error: legacy.convert(self.resolve, self.project, self.scope, params, self.api)
        self.assertEqual(error.exception.code, "VERSION_CONFLICT")
        self.assertEqual(self.project.duplicate_calls, 0)

    def test_duplicate_name_is_rejected_before_any_native_copy(self):
        params = self.params(); params["name"] = self.timeline.GetName()
        with self.assertRaises(rpc.BridgeFailure) as error: legacy.convert(self.resolve, self.project, self.scope, params, self.api)
        self.assertEqual(error.exception.code, "TARGET_OCCUPIED")
        self.assertEqual(self.project.duplicate_calls, 0)

    def test_unsupported_generator_blocks_copy_before_any_native_write(self):
        unsupported = Item("other-legacy", self.media, 160, 0, 10, True)
        unsupported.extra_effects = [{"OTIO_SCHEMA": "Effect.1", "effect_name": "Resolve Effect", "metadata": {"Resolve_OTIO": {"Effect Name": "Transform", "Parameters": [{"Key Frames": {"0": 1, "10": 2}}]}}}]
        self.timeline.items.append(unsupported)
        params = self.params()
        preview = legacy.preview(self.resolve, self.project, self.scope, self.request, self.api)
        self.assertFalse(preview["copySafety"]["supported"])
        with self.assertRaises(rpc.BridgeFailure) as error: legacy.convert(self.resolve, self.project, self.scope, params, self.api)
        self.assertEqual(error.exception.code, "UNSUPPORTED_TIMELINE_ITEM")
        self.assertEqual(error.exception.details["copySafety"]["blockers"][0]["itemId"], "other-legacy")
        self.assertEqual(self.project.native_writes, [])
        self.assertEqual(len(self.project.timelines), 1)
        self.assertTrue(unsupported.intrinsic)

    def test_unselected_eligible_fusion_still_blocks_whole_timeline_copy(self):
        self.timeline.items.append(Item("unselected", self.media, 160, 0, 10, True))
        self.request["itemIds"] = ["legacy"]
        params = self.params()
        with self.assertRaises(rpc.BridgeFailure) as error: legacy.convert(self.resolve, self.project, self.scope, params, self.api)
        blocker = error.exception.details["copySafety"]["blockers"][0]
        self.assertEqual((blocker["itemId"], blocker["code"]), ("unselected", "legacy-unconverted-fusion"))
        self.assertEqual(self.project.native_writes, [])

    def test_final_requested_subset_is_rechecked_before_duplicate(self):
        self.timeline.items.append(Item("eligible-second", self.media, 160, 0, 10, True))
        preview = legacy.preview(self.resolve, self.project, self.scope, self.request, self.api)
        self.assertTrue(preview["copySafety"]["supported"])
        params = self.params()
        with self.assertRaises(rpc.BridgeFailure) as error: legacy.convert(self.resolve, self.project, self.scope, params, self.api)
        self.assertEqual(error.exception.details["copySafety"]["blockers"][0]["itemId"], "eligible-second")
        self.assertEqual(self.project.native_writes, [])

    def test_unknown_fusion_on_an_ordinary_neighbor_blocks_copy(self):
        self.neighbor.GetFusionCompCount = lambda: 1
        params = self.params()
        with self.assertRaises(rpc.BridgeFailure) as error: legacy.convert(self.resolve, self.project, self.scope, params, self.api)
        self.assertEqual(error.exception.details["copySafety"]["blockers"][0]["itemId"], "neighbor")
        self.assertEqual(self.project.native_writes, [])

    def test_nonzero_fades_on_target_or_neighbor_block_before_any_native_write(self):
        for item in (self.target, self.neighbor):
            with self.subTest(item=item.identity):
                item.fades = {"FadeIn": 2, "FadeOut": 3}
                params = self.params()
                with self.assertRaises(rpc.BridgeFailure) as error: legacy.convert(self.resolve, self.project, self.scope, params, self.api)
                blocker = error.exception.details["copySafety"]["blockers"][0]
                self.assertEqual((blocker["itemId"], blocker["code"]), (item.identity, "legacy-fades-persistence-unverified"))
                self.assertEqual(blocker["fades"], {"FadeIn": 2, "FadeOut": 3})
                self.assertEqual(self.project.native_writes, [])
                self.assertFalse((self.root / "native.json").exists())
                item.fades = {"FadeIn": 0, "FadeOut": 0}

    def test_completed_older_native_journal_is_read_back_without_replaying_copy(self):
        self.target.fades = {"FadeIn": 2, "FadeOut": 3}
        with patch.object(legacy, "_copy_safety", return_value={"supported": True, "fusionItems": [], "blockers": []}):
            params = self.params()
            result = legacy.convert(self.resolve, self.project, self.scope, params, self.api)
        writes = list(self.project.native_writes)
        self.assertFalse(legacy.preview(self.resolve, self.project, self.scope, self.request, self.api)["copySafety"]["supported"])
        self.assertTrue(legacy.check(self.resolve, self.project, self.scope, params, self.api)["completed"])
        self.assertEqual(legacy.convert(self.resolve, self.project, self.scope, params, self.api), result)
        self.assertEqual(self.project.native_writes, writes)

    def test_primary_grade_without_extra_tools_is_retained_by_lut_proof(self):
        original_export = self.target.ExportLUT
        def colored(format, path):
            original_export(format, path)
            document = Path(path).read_text().replace("0.0 0.0 0.0", "0.05 0.0 0.0", 1)
            Path(path).write_text(document)
            return True
        self.target.ExportLUT = colored
        preview = legacy.preview(self.resolve, self.project, self.scope, self.request, self.api)
        self.assertEqual(preview["candidates"][0]["status"], "keep")
        self.assertIn("legacy-nonidentity-grade", [reason["code"] for reason in preview["candidates"][0]["reasons"]])

    def test_trimmed_default_dynamic_zoom_and_stereo_are_distinguished_from_authored_curves(self):
        effect = {"OTIO_SCHEMA": "Effect.1", "effect_name": "Resolve Effect", "metadata": {"Resolve_OTIO": {
            "Effect Name": "Dynamic Zoom", "Enabled": False, "Parameters": [
                {"Parameter ID": "dynamicZoomCenter", "Key Frames": {"-10": {"Value": [0, 0]}, "990": {"Value": [0, 0]}}},
                {"Parameter ID": "dynamicZoomScale", "Key Frames": {"-10": {"Value": .8}, "990": {"Value": 1}}}]}}}
        self.assertEqual(legacy._effects_reasons({"effects": [effect]}, 10), [])
        effect["metadata"]["Resolve_OTIO"]["Parameters"][1]["Key Frames"]["990"]["Value"] = 1.2
        self.assertIn("legacy-disabled-animation", [code for code, _ in legacy._effects_reasons({"effects": [effect]}, 10)])
        self.assertFalse(legacy._default_stereo([{"10": .1}, {}, {}], 10))

    def test_partial_failure_is_visible_and_never_repeats_duplicate_or_changes_original(self):
        params = self.params(); self.project.pool.fail_properties = True
        original = legacy._capture(self.resolve, self.project, self.scope, self.timeline, self.api)[0]
        with self.assertRaises(rpc.BridgeFailure) as error: legacy.convert(self.resolve, self.project, self.scope, params, self.api)
        self.assertEqual(error.exception.code, "APPLY_OUTCOME_UNKNOWN")
        self.assertEqual(legacy._capture(self.resolve, self.project, self.scope, self.timeline, self.api)[0], original)
        state = legacy.check(self.resolve, self.project, self.scope, params, self.api)
        self.assertTrue(state["originalPreserved"])
        self.assertFalse(state["canResume"])
        self.assertEqual(state["mappings"][0]["newItemId"], "new-item")
        self.assertFalse(state["mappings"][0]["verified"])
        with self.assertRaises(rpc.BridgeFailure): legacy.convert(self.resolve, self.project, self.scope, params, self.api)
        self.assertEqual(self.project.duplicate_calls, 1)

if __name__ == "__main__": unittest.main()
