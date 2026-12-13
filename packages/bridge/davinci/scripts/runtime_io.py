"""File evidence, durable journals, and Resolve helpers shared across bridge scripts."""
import hashlib
import json
import math
import os
import tempfile
import uuid

INTERPRETATION_PROPERTIES = ("Alpha mode", "Input Color Space", "Input Gamma", "Data Level", "PAR", "Field Dominance")


def fsync_dir(directory):
    if os.name == "nt":
        return
    descriptor = os.open(directory, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def file_digest(path):
    digest = hashlib.sha256()
    with open(path, "rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return "sha256:" + digest.hexdigest()


def atomic_json(path, value, *, allow_nan=True):
    pending = path + "." + str(uuid.uuid4()) + ".pending"
    try:
        with os.fdopen(os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as stream:
            json.dump(value, stream, ensure_ascii=False, allow_nan=allow_nan)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(pending, path)
        fsync_dir(os.path.dirname(path))
    finally:
        if os.path.exists(pending):
            os.unlink(pending)


def all_media(folder):
    result = list(folder.GetClipList() or [])
    for child in folder.GetSubFolderList() or []:
        result.extend(all_media(child))
    return result


def scratch_dir(require=None, message="缺少桥接原生操作目录。", *, create=True):
    path = os.environ.get("MH_BRIDGE_SCRATCH", "")
    if require is not None:
        require(os.path.isabs(path), "INVALID_REQUEST", message)
    elif not path:
        return None
    if create:
        os.makedirs(path, mode=0o700, exist_ok=True)
    return os.path.realpath(path)


def node_tools(graph):
    return [graph.GetToolsInNode(index) or [] for index in range(1, graph.GetNumNodes() + 1)] if graph else []


def export_otio(resolve, timeline, scratch, prefix, require=None, message="OTIO export unavailable"):
    with tempfile.TemporaryDirectory(prefix=prefix, dir=scratch) as directory:
        path = os.path.join(directory, "timeline.otio")
        ok = timeline.Export(path, resolve.EXPORT_OTIO)
        if require is not None:
            require(ok, "CAPABILITY_UNAVAILABLE", message)
        elif not ok:
            raise RuntimeError(message)
        with open(path, encoding="utf-8") as stream:
            return json.load(stream)


def item_common(item):
    media = item.GetMediaPoolItem()
    return ({
        "id": item.GetUniqueId(), "kind": item.GetType(), "name": item.GetName(),
        "duration": item.GetDuration(True),
        "sourceStart": item.GetSourceStartFrame(), "sourceEnd": item.GetSourceEndFrame(),
        "sourceStartTime": item.GetSourceStartTime(), "sourceEndTime": item.GetSourceEndTime(),
        "speed": item.GetSpeed(), "properties": item.GetProperties(), "fades": item.GetFades(),
        "enabled": item.GetClipEnabled(), "markers": item.GetMarkers(),
        "fusionCount": item.GetFusionCompCount(),
    }, media.GetUniqueId() if media else None, [other.GetUniqueId() for other in item.GetLinkedItems() or []])


def otio_track_matches(document, track_index, start_frame, duration, timeline_start, fps, *, clips_only=False, require=None):
    video_track, found = 0, []
    for track in document.get("tracks", {}).get("children", []):
        if track.get("kind") != "Video":
            continue
        video_track += 1
        if video_track != track_index:
            continue
        cursor, children = float(timeline_start), track.get("children", [])
        for index, child in enumerate(children):
            kind = str(child.get("OTIO_SCHEMA", "")).split(".")[0]
            span = (child.get("source_range") or {}).get("duration")
            frames = span["value"] / span["rate"] * fps if span and span.get("rate") else None
            kind_ok = kind == "Clip" if clips_only else kind not in ("Gap", "Transition")
            if kind_ok and frames is not None and abs(cursor - start_frame) < .001 and abs(frames - duration) < .001:
                adjacent = any(str(children[neighbor].get("OTIO_SCHEMA", "")).startswith("Transition.")
                               for neighbor in (index - 1, index + 1) if 0 <= neighbor < len(children))
                found.append({"value": child, "track": track, "index": index, "adjacentTransition": adjacent})
            if kind != "Transition":
                if frames is None or not math.isfinite(frames):
                    if require is not None:
                        require(False, "CAPABILITY_UNAVAILABLE", "时间线区间无法完整读回。")
                    return None
                cursor += frames
    return found
