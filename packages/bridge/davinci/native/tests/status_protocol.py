"""Exercise the status process without a window or a Resolve connection."""

import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path


def main():
    repository = Path(__file__).resolve().parents[5]
    executable = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else repository / ".tmp/bridge-davinci/native/build/MotionHarnessBridge"
    scratch = repository / ".tmp/bridge-davinci/native"
    scratch.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="status-protocol-", dir=scratch) as directory:
        root = Path(directory)
        fake_cli = root / "fake-mh.py"
        fake_cli.write_text("#!" + sys.executable + "\n" + """import json, os, sys, time
from pathlib import Path
root = Path(__file__).parent
operation = sys.argv[3] + '-' + sys.argv[4] if sys.argv[3] in ('entry', 'legacy') else sys.argv[3]
request = json.loads(sys.argv[sys.argv.index('--json') + 1])
assert os.environ.get('MH_BRIDGE_DIR') == str(root / 'components')
assert os.environ['PATH'].split(':')[:2] == [str(root / 'encoder tools'), str(root / 'node tools')]
assert '/unlisted' not in os.environ['PATH']
assert os.environ['MH_FFMPEG'] == str(root / 'encoder tools/ffmpeg')
assert os.environ['MH_FFPROBE'] == str(root / 'encoder tools/ffprobe')
assert 'UNEXPECTED_CREDENTIAL' not in os.environ
with (root / 'calls.jsonl').open('a') as log:
    log.write(json.dumps({'operation': operation, 'request': request}) + '\\n')
if request.get('wait'):
    time.sleep(1)
if request.get('closeStreams'):
    os.close(1)
    os.close(2)
    time.sleep(15)
elif request.get('fail'):
    failure = {'code': 'RESOLVE_UNAVAILABLE', 'message': 'Resolve is unavailable'}
    if request['fail'] in ('validation', 'flat-validation'):
        failure = {'code': 'VERSION_CONFLICT', 'stage': 'validation', 'retryable': False,
                   'message': '源定位版本已改变。', 'details': {}, 'nextStep': '重新读取预期版本。'}
    if request['fail'] == 'string':
        failure = 'Cannot open /Users/test/private/source.mov\\nInternal stack should not be visible'
    print('diagnostic preamble', file=sys.stderr)
    print(json.dumps(failure if request['fail'] == 'flat-validation' else {'ok': False, 'error': failure}), file=sys.stderr)
    sys.exit(1)
elif operation == 'update':
    print(json.dumps({'ok': True, 'data': {'taskId': 'test-task', 'phase': 'queued'}}))
elif operation == 'task':
    if request.get('taskId') == 'failed-proxy-task':
        job = {'id': 'failed-proxy-task', 'taskId': 'failed-proxy-task', 'operation': 'update',
               'request': {'bindingId': 'test', 'idempotencyKey': 'proxy-request'}, 'phase': 'failed',
               'cancelRequested': False, 'progress': {'completed': 0, 'total': 1, 'stage': 'failed'},
               'results': [], 'journal': {'validationTarget': 'test'},
               'error': {'code': 'PROXY_UNSUPPORTED', 'message': '素材已关联代理，当前自动替换路径尚未验收。',
                         'stage': 'validation', 'retryable': False, 'details': {}, 'nextStep': '检查请求参数并重试。'}}
        print(json.dumps({'ok': True, request['wrapper']: job} if request.get('wrapper') else job))
        sys.exit(0)
    path = root / 'counter'
    value = int(path.read_text()) if path.exists() else 0
    path.write_text(str(value + 1))
    print(json.dumps({'id': 'test-task', 'operation': 'update', 'request': {'bindingId': 'test'}, 'progress': {'completed': value, 'total': 4},
                      'phase': ['rendering', 'validating', 'applying', 'completed'][min(value, 3)], 'error': None}))
elif operation == 'doctor' and request.get('repairConnection'):
    assert set(request) <= {'workspace', 'repairConnection'}
    print(json.dumps({'repaired': True, 'connected': True, 'restartResolveRequired': False}))
elif operation == 'status':
    status = {'installed': True, 'connected': True, 'bindings': [], 'binding': None, 'activeTask': None}
    status.update(request.get('status', {}))
    print(json.dumps(status))
elif operation == 'legacy-entry':
    clicked = request['clicked']
    selected = {'scope': {'databaseId': 'db', 'projectId': clicked['projectId']},
                'timelineId': clicked['timelineId'], 'itemId': clicked['itemId'],
                'mediaPoolItemId': 'media', 'artifactId': 'artifact',
                'bindingId': request['bindingId'], 'sourceId': request['sourceId']}
    if clicked['itemId'] == 'backend-mismatch':
        selected['itemId'] = 'changed-after-click'
    print(json.dumps({'resolved': True, 'action': 'manage' if request['action'] == 'more' else 'edit',
                      'request': {'bindingId': request['bindingId'], 'selection': selected}}))
elif operation == 'entry-inspect':
    selected = request.get('selection', {})
    if request.get('currentSelection'):
        deadline = time.monotonic() + 5
        while (root / 'capture-hold').exists() and time.monotonic() < deadline:
            time.sleep(.02)
        if (root / 'capture-response.json').exists():
            print((root / 'capture-response.json').read_text())
            sys.exit(0)
        selected = {'scope': {'databaseId': 'db', 'projectId': 'captured-project'}, 'timelineId': 'captured-timeline',
                    'itemId': 'captured-item', 'mediaPoolItemId': 'captured-media'}
    print(json.dumps({'selection': selected, 'title': 'Test title', 'status': 'source-missing',
                      'message': '找不到源工程，请重新定位。', 'scopeLabel': 'Captured project / current timeline',
                      'actions': {'relink': {'enabled': True}, 'edit': {'enabled': False}, 'update': {'enabled': False}}, 'history': []}))
else:
    print(json.dumps({'ok': True, 'data': {'opened': True}}))
""", encoding="utf-8")
        fake_cli.chmod(0o755)
        config = root / "config.json"
        config.write_text(json.dumps({"ofxSourceProtocol": 1, "ofxSelectionReviewProtocol": 1, "cliPath": str(fake_cli), "workspace": str(root / "workspace"),
                                      "bridgeDirectory": str(root / "components"),
                                      "tools": {"node": str(root / "node tools/node"), "ffmpeg": str(root / "encoder tools/ffmpeg"),
                                                "ffprobe": str(root / "encoder tools/ffprobe"), "ignored": "/unlisted/tool"},
                                      "toolDirectories": ["/unlisted", str(root / "encoder tools")],
                                      "environment": {"UNEXPECTED_CREDENTIAL": "never inherited from config"}}), encoding="utf-8")
        base = [str(executable), "--headless", "--config", str(config)]
        environment = {**os.environ, "PATH": "/usr/bin:/bin"}
        request = json.dumps({"bindingId": "binding with spaces and `literal` $value"})
        first = subprocess.Popen(base + ["--action", "update", "--request", request],
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=environment)
        try:
            for _ in range(60):
                if (root / "calls.jsonl").exists():
                    break
                time.sleep(0.05)
            duplicate = subprocess.run(base + ["--action", "update", "--request", request],
                                       capture_output=True, text=True, timeout=10, env=environment)
            output, error_output = first.communicate(timeout=15)
            failed = subprocess.run(base + ["--action", "edit", "--request", json.dumps({"fail": True})],
                                    capture_output=True, text=True, timeout=10, env=environment)
            calls = [json.loads(line) for line in (root / "calls.jsonl").read_text().splitlines()]
            assert first.returncode == 0, (output, error_output)
            assert json.loads(output)["phase"] == "completed"
            assert duplicate.returncode == 0 and json.loads(duplicate.stdout)["duplicate"]
            assert [call["operation"] for call in calls] == ["update", "task", "task", "task", "task", "edit"]
            assert calls[0]["request"]["bindingId"] == json.loads(request)["bindingId"]
            assert calls[0]["request"]["idempotencyKey"]
            assert failed.returncode == 1 and json.loads(failed.stdout)["error"]["code"] == "RESOLVE_UNAVAILABLE"
            def invoke(action, request, extra=None):
                result = subprocess.run(base + (extra or []) + ["--action", action, "--request", json.dumps(request)],
                                        capture_output=True, text=True, timeout=5, env=environment)
                return result.returncode, json.loads(result.stdout)

            saved_config = config.read_text()
            upgraded = json.loads(saved_config)
            upgraded['cliPath'] = str(root / 'removed-old-native-cli')
            upgraded['cliLauncher'] = {'executable': sys.executable, 'script': str(fake_cli)}
            config.write_text(json.dumps(upgraded))
            code, upgraded_edit = invoke('edit', {})
            assert code == 0 and upgraded_edit['data']['opened'], upgraded_edit
            code, repaired = invoke('repair', {})
            assert code == 0 and repaired['repaired'] and not repaired['restartResolveRequired'], repaired
            assert '已修复' in repaired['statusMessage'], repaired
            config.write_text(saved_config)

            for wrapper in (None, 'result', 'data'):
                code, result = invoke('task', {'taskId': 'failed-proxy-task', **({'wrapper': wrapper} if wrapper else {})})
                task = result[wrapper] if wrapper else result
                assert code == 1 and task.get('phase') == 'failed' and task.get('id') == 'failed-proxy-task', result
                assert task['error']['code'] == 'PROXY_UNSUPPORTED' and task['journal']['validationTarget'] == 'test'
                assert result['statusMessage'] == task['error']['message'], result
                assert result.get('ok') is not False, 'a known failed task was rewritten into a request/transport failure'

            code, result = invoke("error", {"code": "INSTALL_MISSING", "message": "请运行 mh bridge davinci install 修复组件。"},
                                  ["--config", str(root / "missing-native-config.json")])
            assert code == 1 and result["error"]["code"] == "INSTALL_MISSING"
            assert "mh bridge davinci install" in result["statusMessage"]
            code, validation = invoke("edit", {"fail": "validation"})
            assert code == 1 and validation['error']['code'] == 'VERSION_CONFLICT'
            assert validation['error']['stage'] == 'validation' and validation['error']['retryable'] is False
            code, flat_validation = invoke("edit", {"fail": "flat-validation"})
            assert code == 1 and flat_validation['error'] == validation['error'], flat_validation
            code, error = invoke("edit", {"fail": "string"})
            assert code == 1 and error["error"]["code"] == "REQUEST_FAILED"
            assert "/Users/" not in error["statusMessage"] and "Internal stack" not in error["statusMessage"]
            assert "Cannot open" in error["statusMessage"]
            started = time.monotonic()
            code, error = invoke("edit", {"closeStreams": True}, ["--timeout-ms", "250"])
            assert code == 1 and error["error"]["code"] == "OUTCOME_UNKNOWN"
            assert time.monotonic() - started < 3, "EOF bypassed the overall deadline"
            statuses = [
                ({"installed": False}, 1, "尚未安装"),
                ({"connected": False, "reason": "Resolve 未连接"}, 1, "Resolve 未连接"),
                ({}, 1, "未找到此片段的关联"),
                ({"binding": {"id": "test", "state": "ready-preview"}}, 0, "预览视频已关联"),
                ({"binding": {"id": "test", "state": "stale"}}, 0, "工程已修改"),
                ({"binding": {"id": "test", "state": "source-missing"}}, 1, "找不到源工程"),
                ({"activeTask": {"id": "render-only", "phase": "completed", "operation": "render", "results": []}}, 0, "视频已生成，尚未更新到达芬奇"),
                ({"activeTask": {"id": "adopt-only", "phase": "completed", "operation": "adopt", "results": []}}, 0, "视频已准备，尚未更新到达芬奇"),
                ({"activeTask": {"id": "source-copy", "phase": "completed", "operation": "duplicate", "results": []}}, 0, "独立副本已创建"),
                ({"activeTask": {"id": "repaired", "phase": "completed", "operation": "restore", "request": {"associationOnly": True}}}, 0, "工程关联已修复"),
            ]
            for status, expected, message in statuses:
                code, result = invoke("status", {"status": status})
                assert code == expected and message in result["statusMessage"], result
            target = {'scope': {'databaseId': 'db', 'projectId': 'project'}, 'timelineId': 'timeline', 'itemId': 'item', 'mediaPoolItemId': 'media'}
            before_management = len((root / 'calls.jsonl').read_text().splitlines())
            code, managed = invoke('manage', {'selection': target})
            assert code == 0 and managed['actions']['relink']['enabled']
            assert '重新定位' in managed['statusMessage']
            management_calls = [json.loads(line) for line in (root / 'calls.jsonl').read_text().splitlines()[before_management:]]
            assert len(management_calls) == 1 and management_calls[0]['operation'] == 'entry-inspect'
            assert management_calls[0]['request']['selection'] == target
            review = {'captureSelection': True, 'entryWindowId': '5C25B0D5-4B17-45B8-B6EC-77D619D1EB6B'}
            before = len((root / 'calls.jsonl').read_text().splitlines())
            code, result = invoke('manage', review)
            calls = [json.loads(line) for line in (root / 'calls.jsonl').read_text().splitlines()[before:]]
            assert code == 0 and result['selection']['itemId'] == 'captured-item', result
            assert calls == [{'operation': 'entry-inspect', 'request': {'currentSelection': True, 'workspace': str(root / 'workspace')}}], calls
            before = len((root / 'calls.jsonl').read_text().splitlines())
            for key in ('selection', 'ofxSource', 'bindingId', 'sourceId', 'idempotencyKey', 'currentSelection', 'taskId', 'extra'):
                code, result = invoke('manage', {**review, key: {}})
                assert code == 1 and result['error']['code'] == 'INVALID_REQUEST', result
            for invalid in ({**review, 'captureSelection': False}, {**review, 'captureSelection': 1},
                            {**review, 'entryWindowId': 'not-a-uuid'}, {'entryWindowId': review['entryWindowId']}):
                code, result = invoke('manage', invalid)
                assert code == 1 and result['error']['code'] == 'INVALID_REQUEST', result
            code, result = invoke('edit', review)
            assert code == 1 and result['error']['code'] == 'INVALID_REQUEST', result
            unsupported = root / 'no-review-config.json'
            unsupported.write_text(json.dumps({key: value for key, value in json.loads(config.read_text()).items() if key != 'ofxSelectionReviewProtocol'}))
            code, result = invoke('manage', review, ['--config', str(unsupported)])
            assert code == 1 and result['error']['code'] == 'INSTALL_INCOMPATIBLE', result
            assert len((root / 'calls.jsonl').read_text().splitlines()) == before, 'invalid review reached the CLI'
            for response in ({'ok': False, 'error': {'code': 'SELECTION_UNAVAILABLE', 'message': '请选择一个片段'}},
                             {'title': 'Missing identity', 'actions': {'edit': {'enabled': True}, 'update': {'enabled': True}}}):
                (root / 'capture-response.json').write_text(json.dumps(response))
                code, result = invoke('manage', review)
                assert code == 1, result
            (root / 'capture-response.json').unlink()
            before = len((root / 'calls.jsonl').read_text().splitlines())
            (root / 'capture-hold').touch()
            reviewing = subprocess.Popen(base + ['--action', 'manage', '--request', json.dumps(review)],
                                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=environment)
            try:
                for _ in range(100):
                    if len((root / 'calls.jsonl').read_text().splitlines()) > before:
                        break
                    time.sleep(.02)
                for _ in range(10):
                    code, duplicate = invoke('manage', review)
                    assert code == 0 and duplicate.get('duplicate'), duplicate
                assert len((root / 'calls.jsonl').read_text().splitlines()) == before + 1, 'duplicate review re-read selection or submitted a task'
                (root / 'capture-hold').unlink()
                output, errors = reviewing.communicate(timeout=5)
                assert reviewing.returncode == 0, (output, errors)
            finally:
                (root / 'capture-hold').unlink(missing_ok=True)
                if reviewing.poll() is None:
                    reviewing.kill()
                    reviewing.wait()
            legacy = {'workspaceKey': 'sha256:' + 'a' * 64, 'bindingId': 'binding', 'sourceId': 'source',
                      'workspace': str(root / 'workspace'), 'clicked': {'projectId': 'project', 'timelineId': 'timeline', 'itemId': 'item'}}
            for old_action, next_operation in [('edit', 'edit'), ('more', 'entry-inspect')]:
                before = len((root / 'calls.jsonl').read_text().splitlines())
                code, result = invoke('legacy', {**legacy, 'action': old_action})
                routed = [json.loads(line) for line in (root / 'calls.jsonl').read_text().splitlines()[before:]]
                assert code == 0, result
                assert [call['operation'] for call in routed] == ['legacy-entry', next_operation], routed
                target = routed[1]['request']['selection']
                assert target['scope']['projectId'] == 'project' and target['timelineId'] == 'timeline' and target['itemId'] == 'item'
                assert target['bindingId'] == 'binding' and target['sourceId'] == 'source'
                assert routed[1]['request']['workspace'] == legacy['workspace']
                assert 'workspaceKey' not in routed[1]['request'] and 'clicked' not in routed[1]['request']
                if old_action == 'more':
                    assert 'artifactId' not in target  # Management reads the latest version of the fixed instance.
                    assert result['actions']['relink']['enabled'] and '重新定位' in result['statusMessage']
                else:
                    assert target['artifactId'] == 'artifact'
            before = len((root / 'calls.jsonl').read_text().splitlines())
            missing_click = {**legacy, 'action': 'edit'}
            del missing_click['clicked']
            code, result = invoke('legacy', missing_click)
            assert code == 1 and result['error']['code'] == 'SELECTION_UNAVAILABLE'
            assert len((root / 'calls.jsonl').read_text().splitlines()) == before
            code, result = invoke('legacy', {**legacy, 'action': 'more', 'clicked': {**legacy['clicked'], 'itemId': 'backend-mismatch'}})
            assert code == 1 and result['error']['code'] == 'INVALID_RESPONSE'
            rejected = [json.loads(line) for line in (root / 'calls.jsonl').read_text().splitlines()[before:]]
            assert [call['operation'] for call in rejected] == ['legacy-entry'], rejected
            source_path = "/media/source ' ` $ .mov"
            before = len((root / 'calls.jsonl').read_text().splitlines())
            code, _ = invoke("edit", {"ofxSource": {"path": source_path}})
            calls = [json.loads(line) for line in (root / 'calls.jsonl').read_text().splitlines()[before:]]
            assert code == 0 and calls[0]['request']['ofxSource']['path'] == source_path
            for request in ({"ofxSource": {"path": "relative.mov"}}, {"ofxSource": {"path": source_path}, "selection": {}}, {"ofxSource": {"path": source_path, "bindingId": "old"}}):
                code, result = invoke("edit", request)
                assert code == 1 and result["error"]["code"] == "INVALID_REQUEST"
            source_target = subprocess.Popen(base + ["--action", "edit", "--request", json.dumps({"ofxSource": {"path": source_path}, "wait": True})], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=environment)
            try:
                time.sleep(.1)
                code, coalesced = invoke("edit", {"ofxSource": {"path": source_path}})
                assert code == 0 and coalesced.get("duplicate"), coalesced
                code, independent = invoke("edit", {"ofxSource": {"path": "/media/another.mov"}})
                assert code == 0 and not independent.get("duplicate"), independent
                source_target.communicate(timeout=3)
            finally:
                if source_target.poll() is None:
                    source_target.kill()
                    source_target.wait()
            other_target = subprocess.Popen(base + ["--action", "edit", "--request", json.dumps({"bindingId": "target-a", "wait": True})],
                                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=environment)
            try:
                for _ in range(40):
                    if '"bindingId": "target-a"' in (root / "calls.jsonl").read_text():
                        break
                    time.sleep(.025)
                code, independent = invoke("edit", {"bindingId": "target-b"})
                assert code == 0 and not independent.get("duplicate"), independent
                code, coalesced = invoke("edit", {"bindingId": "target-a"})
                assert code == 0 and coalesced.get("duplicate"), coalesced
                other_target.communicate(timeout=3)
            finally:
                if other_target.poll() is None:
                    other_target.kill()
                    other_target.wait()
        finally:
            if first.poll() is None:
                first.kill()
                first.wait()
    print("Status protocol passed: deduplication, argv, clean-PATH tool whitelist, task polling, stderr errors, EOF timeout, connection and binding states.")


if __name__ == "__main__":
    main()
