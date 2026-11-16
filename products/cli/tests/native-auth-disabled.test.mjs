import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const binary = process.env.MH_AUTH_DISABLED_BINARY;
test('a no-auth binary rejects every account command without touching credentials', { skip: !binary, timeout: 15000 }, async t => {
  const parent = fileURLToPath(new URL('../../../.tmp/device-auth/disabled/', import.meta.url));
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(join(parent, 'case-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const auth = join(root, 'auth'); await mkdir(auth);
  const credential = join(auth, 'existing.json'); await writeFile(credential, 'existing-credential-must-remain-untouched');
  const env = { ...process.env, MH_AUTH_DIR: auth, MH_API_BASE_URL: 'http://localhost:1', MH_NO_UPDATE_NOTIFIER: '1', MH_TELEMETRY_ENDPOINT: '', MH_TELEMETRY_DATA_DIR: join(root, 'telemetry'), MH_DAEMON_DIR: join(root, 'daemon') };
  const run = args => new Promise((resolve, reject) => {
    const child = spawn(binary, args, { env, cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', data => stdout += data); child.stderr.on('data', data => stderr += data);
    child.on('error', reject); child.on('close', code => resolve({ code, stdout, stderr }));
  });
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
