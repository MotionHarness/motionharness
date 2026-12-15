"""Shared offline Resolve SDK fakes for Python unit tests."""
import copy
import json
from pathlib import Path
import sys
import tempfile

SCRIPTS_DIR = Path(__file__).resolve().parents[1] / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

TMP_ROOT = Path(__file__).resolve().parents[4] / ".tmp/bridge-davinci"
DEFAULT_CLIP_PROPERTIES = {
    "FPS": 30, "Frames": "30", "Resolution": "320x180", "Audio Ch": "0", "Start": "0",
    "Alpha mode": "Straight", "Input Color Space": "Rec.709 (Scene)", "Input Gamma": "Rec.709",
    "Data Level": "Auto", "PAR": "Square", "Field Dominance": "Auto",
    "Clip Name": "User title", "Proxy Media Path": "",
}

def temp_root(test, name="python-tests"):
    parent = TMP_ROOT / name
    parent.mkdir(parents=True, exist_ok=True)
    directory = tempfile.TemporaryDirectory(dir=parent)
    test.addCleanup(directory.cleanup)
    return Path(directory.name)

def bridge_metadata(suffix="video"):
    return {"motionharness.bridge": json.dumps({
        "schemaVersion": 1, "sourceId": "source-" + suffix,
        "bindingId": "binding-" + suffix, "artifactId": "artifact-" + suffix,
    })}

def identity_lut_lines():
    return ["LUT_3D_SIZE 17"] + [
        f"{i % 17 / 16} {i // 17 % 17 / 16} {i // 289 / 16}" for i in range(4913)
    ]

def write_otio(path, items, start_frame, make_clip, *, name=None, transitions=False):
    children, cursor = [], start_frame
    for item in items:
        if item.start > cursor:
            children.append({"OTIO_SCHEMA": "Gap.1", "source_range": {"duration": {"rate": 30, "value": item.start - cursor}}})
        children.append(make_clip(item))
        if transitions and getattr(item, "intrinsic", False):
            children.append({"OTIO_SCHEMA": "Transition.1", "transition_type": "SMPTE_Dissolve"})
        cursor = item.GetEnd()
    doc = {"OTIO_SCHEMA": "Timeline.1", "tracks": {"OTIO_SCHEMA": "Stack.1", "children": [{"kind": "Video", "children": children}]}}
    if name is not None:
        doc["name"] = name
    Path(path).write_text(json.dumps(doc))
    return True

class FakeMedia:
    def __init__(self, identity="media", path="/bridge/render.mov", *, metadata=None, properties=None,
                 timeline=None, edl_name=False):
        self.identity = identity
        self.path = str(path) if isinstance(path, Path) else path
        self.metadata = {} if metadata is None else copy.deepcopy(metadata)
        self.properties = {**DEFAULT_CLIP_PROPERTIES, **(properties or {}), "File Path": self.path}
        self.timeline, self._edl_name = timeline, edl_name
    def GetUniqueId(self): return self.identity
    def GetTimeline(self): return self.timeline
    def GetClipProperty(self, key=None):
        props = {**copy.deepcopy(self.properties), "File Path": self.path}
        return props if key is None else props.get(key)
    def SetClipProperty(self, key, value): self.properties[key] = value; return True
    def SetName(self, value):
        self.properties["Clip Name"] = value
        if self._edl_name: self.properties["EDL Clip Name"] = value
        return True
    def GetName(self): return self.properties["Clip Name"]
    def GetThirdPartyMetadata(self): return copy.deepcopy(self.metadata)
    def SetThirdPartyMetadata(self, values): self.metadata = copy.deepcopy(values); return True

class FakeGraph:
    def GetNumNodes(self): return 1
    def GetToolsInNode(self, index): return []

class FakeItem:
    def __init__(self, media=None, identity="clip", *, kind="video", name="Plain video", start=100,
                 duration=30, source=0, speed=100, properties=None, fades=None, markers=None,
                 flags=None, clip_color="", enabled=True, fusion_count=0, linked=None, graph=None):
        self.media, self.identity, self.kind, self.name = media, identity, kind, name
        self.start, self.duration, self.source, self.speed = start, duration, source, speed
        self.properties = {"ZoomX": 1.2, "ZoomY": 1.2} if properties is None else copy.deepcopy(properties)
        self.fades = {"FadeIn": 2, "FadeOut": 3} if fades is None else copy.deepcopy(fades)
        self.markers = {3: {"name": "Keep marker"}} if markers is None else copy.deepcopy(markers)
        self.flags = [] if flags is None else list(flags)
        self.clip_color, self.enabled, self.fusion_count = clip_color, enabled, fusion_count
        self.linked = [] if linked is None else list(linked)
        self.takes, self.selected, self.graph = [], 0, graph
    def GetUniqueId(self): return self.identity
    def GetType(self): return self.kind
    def GetName(self): return self.name
    def SetName(self, value): self.name = value; return True
    def GetMediaPoolItem(self): return self.media
    def GetStart(self, precise=False): return self.start
    def GetEnd(self, precise=False): return self.start + self.duration
    def GetDuration(self, precise=False): return self.duration
    def GetSourceStartFrame(self): return self.source
    def GetSourceEndFrame(self): return self.source + self.duration - 1
    def GetSourceStartTime(self): return self.source / 30
    def GetSourceEndTime(self): return (self.source + self.duration) / 30
    def GetLeftOffset(self, precise=False): return self.source
    def GetRightOffset(self, precise=False): return 0
    def GetProperties(self): return copy.deepcopy(self.properties)
    def SetProperties(self, value): self.properties.update(copy.deepcopy(value)); return True
    def GetSpeed(self): return {"Percentage": self.speed}
    def GetFades(self): return copy.deepcopy(self.fades)
    def SetFades(self, value): self.fades = copy.deepcopy(value); return True
    def GetClipEnabled(self): return self.enabled
    def SetClipEnabled(self, value): self.enabled = value; return True
    def GetMarkers(self): return copy.deepcopy(self.markers)
    def AddMarker(self, frame, color, name, note, duration, custom):
        self.markers[int(frame)] = {"color": color, "name": name, "note": note, "duration": duration, "customData": custom}
        return True
    def GetFlagList(self): return list(self.flags)
    def AddFlag(self, value): self.flags.append(value); return True
    def GetClipColor(self): return self.clip_color
    def SetClipColor(self, value): self.clip_color = value; return True
    def GetFusionCompCount(self): return self.fusion_count
    def GetTakesCount(self): return len(self.takes)
    def GetSelectedTakeIndex(self): return self.selected
    def GetTakeByIndex(self, index): return self.takes[index - 1]
    def GetLinkedItems(self): return self.linked
    def GetNodeGraph(self): return self.graph
    def GetColorGroup(self): return None
    def GetCurrentVersion(self): return {"versionName": "Version1", "versionType": 0}
    def GetVersionNameList(self, kind): return ["Version1"] if kind == 0 else ["Version 1"]
    def GetOutputBlanking(self): return {}
    def GetUseTimelineForOutputBlanking(self): return True
    def SetUseTimelineForOutputBlanking(self, value): return value is True
    def GetStereoConvergenceValues(self): return {self.source: 0}
    def GetStereoLeftFloatingWindowParams(self): return {self.source: {"left": 0, "right": 0, "top": 0, "bottom": 0}}
    def GetStereoRightFloatingWindowParams(self): return self.GetStereoLeftFloatingWindowParams()
    def ExportLUT(self, format, path): Path(path).write_text("\n".join(identity_lut_lines())); return True

class FakeFolder:
    def __init__(self, clips=None, children=None):
        self.clips = [] if clips is None else list(clips)
        self.children = [] if children is None else list(children)
    def GetRootFolder(self): return self
    def GetClipList(self): return self.clips
    def GetSubFolderList(self): return self.children

class FakeTimeline:
    def __init__(self, items=None, *, identity="timeline", name="Isolated timeline", selected=None,
                 start_frame=100, locked=False, settings=None, playhead="00:00:01:12"):
        self.identity, self.name = identity, name
        self.items = [] if items is None else list(items)
        self.selected = list(self.items) if selected is None else selected
        self.start_frame, self.locked, self.playhead = start_frame, locked, playhead
        self.settings = {"timelineFrameRate": "30", "timelineResolutionWidth": "640", "timelineResolutionHeight": "360"} if settings is None else dict(settings)
    def GetUniqueId(self): return self.identity
    def GetName(self): return self.name
    def GetSelectedClips(self): return self.selected
    def GetTrackCount(self, kind): return 1 if kind == "video" else 0
    def GetTrackName(self, kind, track): return "V1"
    def GetItemListInTrack(self, kind, track): return list(self.items) if kind == "video" else []
    def GetIsTrackEnabled(self, kind, track): return True
    def GetIsTrackLocked(self, kind, track): return self.locked
    def GetSetting(self, key=None): return dict(self.settings) if key is None else self.settings.get(key, 30)
    def GetSettings(self): return self.GetSetting()
    def GetStartFrame(self): return self.start_frame
    def GetEndFrame(self): return max((item.GetEnd() for item in self.items), default=self.start_frame)
    def GetMarkers(self): return {0: {"name": "Timeline marker"}}
    def GetOutputBlanking(self): return {}
    def GetNodeGraph(self): return None
    def GetCurrentTimecode(self): return self.playhead

class FakeProject:
    def __init__(self, *, pool=None, timelines=None, current=None, identity="project",
                 name="Isolated fixture", settings=None):
        self.identity, self.name, self.pool = identity, name, pool
        self.timelines = [] if timelines is None else list(timelines)
        self.current = current if current is not None else (self.timelines[0] if self.timelines else None)
        self.settings = {"perfProxyMediaMode": "0", "perfOptimisedMediaOn": "0", "perfRenderCacheMode": "none"} if settings is None else dict(settings)
    def GetUniqueId(self): return self.identity
    def GetName(self): return self.name
    def GetMediaPool(self): return self.pool
    def GetTimelineCount(self): return len(self.timelines)
    def GetTimelineByIndex(self, index): return self.timelines[index - 1]
    def GetCurrentTimeline(self): return self.current
    def SetCurrentTimeline(self, timeline): self.current = timeline; return True
    def IsRenderingInProgress(self): return False
    def GetSettings(self): return dict(self.settings)

class FakeResolve:
    EXPORT_OTIO = 1
    EXPORT_LUT_17PTCUBE = 2
    def __init__(self, project=None, *, database=None, version=None, page="edit", product="DaVinci Resolve Studio"):
        self.project = project
        self.database = {"DbName": "fixture"} if database is None else database
        self.version = [21, 1, 0, 14, ""] if version is None else version
        self.page, self.product = page, product
    def GetProjectManager(self): return self
    def GetCurrentProject(self): return self.project
    def GetCurrentDatabase(self): return self.database
    def GetVersion(self): return self.version
    def GetVersionString(self): return ".".join(map(str, self.version[:4]))
    def GetProductName(self): return self.product
    def GetCurrentPage(self): return self.page
    def OpenPage(self, value): self.page = value; return True
