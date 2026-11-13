"""Menu target and launch checks using the public SDK shape, without Resolve."""

import json
import hashlib
import os
import tempfile
from pathlib import Path
from unittest.mock import patch


class Media:
    def __init__(self, linked=True):
        self.linked = linked

    def GetUniqueId(self):
        return "media-video"

    def GetThirdPartyMetadata(self):
        return {"motionharness.bridge": json.dumps({"schemaVersion": 1, "bindingId": "binding-video",
                "sourceId": "source-video", "artifactId": "artifact-video"})} if self.linked else {}


class Item:
    def __init__(self, kind="video", identifier="video", linked=True):
        self.kind, self.identifier, self.media = kind, identifier, Media(linked)

    def GetType(self):
        return self.kind

    def GetUniqueId(self):
        return self.identifier

    def GetMediaPoolItem(self):
        return self.media


class Timeline:
    def __init__(self, selected, changes=False):
        self.selected, self.changes, self.reads = selected, changes, 0

    def GetUniqueId(self):
        return "timeline"

    def GetSelectedClips(self):
        self.reads += 1
        return [] if self.changes and self.reads > 1 else self.selected


class Resolve:
    def __init__(self, selected, changes=False):
        self.timeline = Timeline(selected, changes)

    def GetProjectManager(self):
        return self

    def GetCurrentProject(self):
        return self

    def GetCurrentDatabase(self):
        return {"DbType": "Disk", "DbName": "isolated test"}

    def GetCurrentTimeline(self):
        return self.timeline

    def GetUniqueId(self):
        return "project"

    def IsRenderingInProgress(self):
        return False


def main():
    repository = Path(__file__).resolve().parents[5]
    scratch = repository / ".tmp/bridge-davinci/native"
    scratch.mkdir(parents=True, exist_ok=True)
    template = (repository / "packages/bridge/davinci/resources/menu-entry.py").read_text()
    with tempfile.TemporaryDirectory(prefix="menu-selection-", dir=scratch) as directory:
        root = Path(directory)
        executable = root / "fake-executable"
        executable.write_text("not invoked")
        executable.chmod(0o755)
        helper = root / "fake-status"
        helper.write_text("not invoked")
        helper.chmod(0o755)
        config = root / "config.json"
        config.write_text(json.dumps({"cliPath": str(executable), "statusExecutable": str(helper),
                                      "workspace": str(root / "workspace"), "bridgeDirectory": str(root / "components"),
                                      "tools": {"node": str(root / "node bin/node"), "ffmpeg": str(root / "ffmpeg bin/ffmpeg")},
                                      "toolDirectories": ["/unlisted", str(root / "ffmpeg bin")],
                                      "environment": {"UNEXPECTED_CREDENTIAL": "do not inherit"}}))
        namespace = {"__name__": "menu_under_test"}
        exec(compile(template.replace("__HOTION_CONFIG_PATH_JSON__", json.dumps(str(config)))
                     .replace("__HOTION_STATUS_PATH_JSON__", json.dumps(str(helper)))
                     .replace("__HOTION_ACTION_JSON__", json.dumps("update")), "menu-entry.py", "exec"), namespace)
        selected = namespace["selected_target"]
        target = selected(Resolve([Item(), Item("audio", "audio")]))
        assert target == {"bindingId": "binding-video", "selection": {"projectId": "project", "mediaPoolItemId": "media-video",
                         "sourceId": "source-video", "artifactId": "artifact-video"}}
        managed = selected(Resolve([Item(linked=False), Item("audio", "audio")]), management=True)
        database_id = "sha256:" + hashlib.sha256(json.dumps(Resolve([]).GetCurrentDatabase(), sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()
        assert managed == {"selection": {"scope": {"databaseId": database_id, "projectId": "project"}, "timelineId": "timeline", "itemId": "video", "mediaPoolItemId": "media-video"}}
        linked_management = selected(Resolve([Item()]), management=True)["selection"]
        assert linked_management == {**managed["selection"], "bindingId": "binding-video", "sourceId": "source-video", "artifactId": "artifact-video"}
        changed_management = Resolve([Item()])
        changed_management.GetCurrentDatabase = iter([{"DbType": "Disk", "DbName": "first"}, {"DbType": "Disk", "DbName": "second"}]).__next__
        try:
            selected(changed_management, management=True)
            raise AssertionError("Changed database accepted")
        except namespace["SelectionError"] as error:
            assert error.code == "SELECTION_CHANGED"
        for host, code in [(Resolve([]), "SELECTION_AMBIGUOUS"),
                           (Resolve([Item(), Item(identifier="other")]), "SELECTION_AMBIGUOUS"),
                           (Resolve([Item(linked=False)]), "NOT_LINKED"),
                           (Resolve([Item()], changes=True), "SELECTION_CHANGED")]:
            try:
                selected(host)
                raise AssertionError("Unsafe selection accepted")
            except namespace["SelectionError"] as error:
                assert error.code == code
        calls = []
        with patch("subprocess.Popen", lambda args, **kwargs: calls.append((args, kwargs))), patch.dict(os.environ, {"PATH": "/usr/bin:/bin"}):
            namespace["resolve"] = Resolve([Item(), Item("audio", "audio")])
            namespace["main"]()
            namespace["resolve"] = Resolve([Item(linked=False)])
            namespace["main"]()
        assert len(calls) == 2
        arguments, options = calls[0]
        request = json.loads(arguments[-1])
        assert request["bindingId"] == "binding-video" and request["selection"] == target["selection"]
        assert request["idempotencyKey"] and arguments[arguments.index("--action") + 1] == "update"
        assert options["env"]["PATH"].split(":")[:2] == [str(root / "ffmpeg bin"), str(root / "node bin")]
        assert options["env"]["MH_FFMPEG"] == str(root / "ffmpeg bin/ffmpeg")
        assert "/unlisted" not in options["env"]["PATH"] and "UNEXPECTED_CREDENTIAL" not in options["env"]
        assert calls[1][0][calls[1][0].index("--action") + 1] == "error"
        assert json.loads(calls[1][0][-1])["code"] == "NOT_LINKED"
        management = {"__name__": "management_under_test", "resolve": Resolve([Item(linked=False)])}
        exec(compile(template.replace("__HOTION_CONFIG_PATH_JSON__", json.dumps(str(config)))
                     .replace("__HOTION_STATUS_PATH_JSON__", json.dumps(str(helper)))
                     .replace("__HOTION_ACTION_JSON__", json.dumps("manage")), "menu-entry.py", "exec"), management)
        with patch("subprocess.Popen", lambda args, **kwargs: calls.append((args, kwargs))):
            management["main"]()
        assert calls[-1][0][calls[-1][0].index("--action") + 1] == "manage"
        assert json.loads(calls[-1][0][-1])["selection"] == managed["selection"]
        saved_config = config.read_text()
        english_config = json.loads(saved_config)
        english_config.update(locale="en", translationsPath=str(repository / "packages/bridge/davinci/src/i18n/en.json"))
        config.write_text(json.dumps(english_config))
        with patch("subprocess.Popen", lambda args, **kwargs: calls.append((args, kwargs))), patch.dict(os.environ, {"MH_UI_LOCALE": "en"}):
            namespace["resolve"] = Resolve([Item(linked=False)])
            namespace["main"]()
        assert json.loads(calls[-1][0][-1])["message"] == "The selected video is not linked to a MotionHarness project."
        assert calls[-1][1]["env"]["MH_UI_LOCALE"] == "en"
        config.write_text(saved_config)
        original_resolve = namespace["resolve_application"]
        def forbidden_resolve():
            raise AssertionError("Installation failure must not inspect or mutate Resolve")
        namespace["resolve_application"] = forbidden_resolve
        try:
            for broken in [None, "{not-json", "[]"]:
                if broken is None:
                    config.unlink(missing_ok=True)
                else:
                    config.write_text(broken)
                before = len(calls)
                with patch("subprocess.Popen", lambda args, **kwargs: calls.append((args, kwargs))):
                    namespace["main"]()
                assert len(calls) == before + 1
                args, options = calls[-1]
                assert args[0] == str(helper) and args[args.index("--action") + 1] == "error"
                failure = json.loads(args[-1])
                assert failure["code"] == "INSTALL_MISSING" and "mh bridge davinci install" in failure["message"]
                assert "selection" not in failure and "idempotencyKey" not in failure
        finally:
            config.write_text(saved_config)
            namespace["resolve_application"] = original_resolve
        # The helper, not this menu, resolves the upgraded npm launcher.
        upgraded = json.loads(saved_config)
        upgraded['cliPath'] = str(root / 'removed-platform-binary')
        config.write_text(json.dumps(upgraded))
        namespace['resolve'] = Resolve([Item()])
        with patch('subprocess.Popen', lambda args, **kwargs: calls.append((args, kwargs))):
            namespace['main']()
        assert calls[-1][0][calls[-1][0].index('--action') + 1] == 'update'

    print("Menu selection passed: unique video plus linked audio, identity snapshot, race rejection, visible preflight errors, tool environment.")


if __name__ == "__main__":
    main()
