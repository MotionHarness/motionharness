import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runProcess, tempTestDir } from './native-harness.mjs';

const binary = process.env.MH_AUTH_DISABLED_BINARY;
test('a no-auth binary rejects every account command without touching credentials', { skip: !binary, timeout: 15000 }, async t => {
  const root = await tempTestDir(t, 'case-', 'device-auth/disabled');
  const auth = join(root, 'auth'); await mkdir(auth);
  const credential = join(auth, 'existing.json'); await writeFile(credential, 'existing-credential-must-remain-untouched');
  const env = { ...process.env, MH_AUTH_DIR: auth, MH_API_BASE_URL: 'http://localhost:1', MH_NO_UPDATE_NOTIFIER: '1', MH_TELEMETRY_ENDPOINT: '', MH_TELEMETRY_DATA_DIR: join(root, 'telemetry'), MH_DAEMON_DIR: join(root, 'daemon') };
  const run = args => runProcess(binary, args, { env, cwd: root });
  const help = await run(['--help']); assert.equal(help.code, 0); assert.doesNotMatch(help.stdout, /^\s+auth(?:\s|$)/m);
  for (const command of ['login', 'wait', 'status', 'logout']) {
    const result = await run(['auth', command]);
    assert.equal(result.code, 1); assert.match(result.stderr, /unrecognized subcommand 'auth'/);
  }
  assert.doesNotMatch(help.stdout, /^\s+hub(?:\s|$)/m);
  for (const command of ['submit', 'import', 'draft', 'status', 'list', 'retry', 'cancel']) {
    const result = await run(['hub', command]);
    assert.equal(result.code, 1); assert.match(result.stderr, /unrecognized subcommand 'hub'/);
  }
  for (const args of [[], ['--list'], ['--reference', 'pro']]) {
    const guide = await run(['skill', ...args]);
    assert.equal(guide.code, 0); assert.doesNotMatch(guide.stdout, /--reference hub/);
  }
  const hubGuide = await run(['skill', '--reference', 'hub']);
  assert.equal(hubGuide.code, 1); assert.match(hubGuide.stderr, /not available in this build/);
  assert.deepEqual(await readdir(auth), ['existing.json']);
  assert.equal(await readFile(credential, 'utf8'), 'existing-credential-must-remain-untouched');
});
