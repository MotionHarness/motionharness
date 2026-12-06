"""Installed menu: snapshot the selected video, then use the public CLI."""

import json
import hashlib
import os
import subprocess
import sys
import uuid
from pathlib import Path


_translations = {}


def tr(source):
    return _translations.get(source, source)


class SelectionError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def command_environment(config):
    environment = dict(os.environ)
    tools = config.get("tools") if isinstance(config.get("tools"), dict) else {}
    paths = {name: path for name, path in tools.items()
             if name in {"node", "pnpm", "ffmpeg", "ffprobe"}
             and isinstance(path, str) and os.path.isabs(path)}
    allowed = list(dict.fromkeys(os.path.dirname(path) for path in paths.values()))
    preferred = config.get("toolDirectories")
    preferred = preferred if isinstance(preferred, list) else []
    directories = list(dict.fromkeys([value for value in preferred if value in allowed] + allowed))
    if directories:
        environment["PATH"] = os.pathsep.join(directories + [environment.get("PATH", "/usr/bin:/bin")])
    for name in ("ffmpeg", "ffprobe"):
        if name in paths:
            environment["MH_" + name.upper()] = paths[name]
    bridge_directory = config.get("bridgeDirectory")
    if isinstance(bridge_directory, str) and os.path.isabs(bridge_directory):
        environment["MH_BRIDGE_DIR"] = bridge_directory
    environment["MH_UI_LOCALE"] = os.environ.get("MH_UI_LOCALE", config.get("locale", "zh-CN"))
    return environment


def selected_target(application, management=False):
    if not application:
        raise SelectionError("RESOLVE_UNAVAILABLE", tr("达芬奇尚未连接。请打开工程后重试。"))
    manager = application.GetProjectManager()
    project = manager.GetCurrentProject()
    timeline = project.GetCurrentTimeline() if project else None
    if not timeline:
        raise SelectionError("NO_TIMELINE", tr("请打开时间线并选择一个 MotionHarness 片段。"))
    if project.IsRenderingInProgress():
        raise SelectionError("RESOLVE_BUSY", tr("达芬奇正在导出，请完成后重试。"))
    selected = timeline.GetSelectedClips() or []
    identifiers = sorted(item.GetUniqueId() for item in selected)
    videos = [item for item in selected if item.GetType().lower() == "video"]
    if len(videos) != 1:
        raise SelectionError("SELECTION_AMBIGUOUS", tr("请只选择一个 MotionHarness 视频片段。"))
    media = videos[0].GetMediaPoolItem()
    if not media:
        raise SelectionError("NOT_PLAIN_MEDIA", tr("所选片段没有普通视频素材。请先转换旧版生成器。"))
    encoded = (media.GetThirdPartyMetadata() or {}).get("motionharness.bridge") if media else None
    try:
        link = json.loads(encoded) if isinstance(encoded, str) else None
    except (ValueError, TypeError):
        link = None
    linked = isinstance(link, dict) and link.get("schemaVersion") == 1 and all(
        isinstance(link.get(key), str) and link[key] for key in ("bindingId", "sourceId", "artifactId")
    )
    if not linked and not management:
        raise SelectionError("NOT_LINKED", tr("所选视频未关联 MotionHarness 工程。"))
    database = manager.GetCurrentDatabase() if management else None
    if management and (not isinstance(database, dict) or not database):
        raise SelectionError("SCOPE_UNAVAILABLE", tr("无法确认当前工程位置，请检查达芬奇连接。"))
    current = manager.GetCurrentProject()
    active = current.GetCurrentTimeline() if current else None
    if not current or current.GetUniqueId() != project.GetUniqueId() or not active or active.GetUniqueId() != timeline.GetUniqueId() or sorted(
        item.GetUniqueId() for item in (active.GetSelectedClips() or [])
    ) != identifiers:
        raise SelectionError("SELECTION_CHANGED", tr("所选片段已改变，请重新点击。"))
    if management:
        if manager.GetCurrentDatabase() != database:
            raise SelectionError("SELECTION_CHANGED", tr("当前工程位置已改变，请重新点击。"))
        database_id = "sha256:" + hashlib.sha256(json.dumps(database, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()
        return {"selection": {"scope": {"databaseId": database_id, "projectId": project.GetUniqueId()},
                "timelineId": timeline.GetUniqueId(), "itemId": videos[0].GetUniqueId(), "mediaPoolItemId": media.GetUniqueId(),
                **({key: link[key] for key in ("bindingId", "sourceId", "artifactId")} if linked else {})}}
    return {"bindingId": link["bindingId"], "selection": {
        "projectId": project.GetUniqueId(), "mediaPoolItemId": media.GetUniqueId(),
        "sourceId": link["sourceId"], "artifactId": link["artifactId"]}}


def resolve_application():
    application = globals().get("resolve")
    if application:
        return application
    try:
        import DaVinciResolveScript
    except ImportError:
        # Installed SDK locations, as documented by the Resolve scripting API.
        sdk = "/Library/Application Support/Blackmagic Design/DaVinci Resolve/Developer/Scripting/Modules"
        if sys.platform == "darwin" and sdk not in sys.path:
            sys.path.append(sdk)
        import DaVinciResolveScript
    return DaVinciResolveScript.scriptapp("Resolve")


def main():
    config_path = Path(__HOTION_CONFIG_PATH_JSON__)
    status_path = Path(__HOTION_STATUS_PATH_JSON__)
    action = __HOTION_ACTION_JSON__
    global _translations
    _translations = {}
    repair = None
    try:
        config = json.loads(config_path.read_text(encoding="utf-8"))
        if not isinstance(config, dict):
            raise ValueError("invalid config")
    except (OSError, ValueError, TypeError):
        config = {}
        repair = tr("桥接安装配置缺失或损坏，请运行 mh bridge davinci install 修复组件。")
    if os.environ.get("MH_UI_LOCALE", config.get("locale", "zh-CN")).startswith("en"):
        try:
            translations = json.loads(Path(config["translationsPath"]).read_text(encoding="utf-8"))
            if isinstance(translations, dict):
                _translations = translations
        except (OSError, ValueError, TypeError, KeyError):
            pass
    if not status_path.is_absolute() or not status_path.is_file() or not os.access(status_path, os.X_OK):
        raise RuntimeError(tr("缺少 MotionHarness 状态窗口，请运行 mh bridge davinci install 修复组件。"))
    # The shared helper resolves the installed CLI launcher. Checking the old
    # platform-binary path here would incorrectly reject a completed npm upgrade.
    request = {}
    if isinstance(config.get("workspace"), str):
        request["workspace"] = config["workspace"]
    if repair:
        action = "error"
        request.update(code="INSTALL_MISSING", message=repair)
    else:
        try:
            request.update(selected_target(resolve_application(), management=action == "manage"))
        except SelectionError as error:
            action = "error"
            request.update(code=error.code, message=str(error))
        except (ImportError, AttributeError, RuntimeError):
            action = "error"
            request.update(code="SELECTION_UNAVAILABLE", message=tr("无法读取所选片段，请检查达芬奇脚本连接。"))
    if action == "update":
        request["idempotencyKey"] = str(uuid.uuid4())
    arguments = [str(status_path), "--config", str(config_path), "--action", action,
                 "--request", json.dumps(request, ensure_ascii=False)]
    subprocess.Popen(arguments, stdin=subprocess.DEVNULL,
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     env=command_environment(config), close_fds=True, start_new_session=True)
    print(request["message"] if action == "error" else tr("正在打开 MotionHarness 工程…") if action == "edit" else
          tr("正在读取所选 MotionHarness 片段…") if action == "manage" else
          tr("正在提交 MotionHarness 请求，状态窗口将显示进度。"))


if __name__ == "__main__":
    main()
