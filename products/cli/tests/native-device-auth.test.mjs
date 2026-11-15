import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { spawn, execFile } from 'node:child_process';
import { chmod, link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const binary = process.env.MH_NATIVE_BINARY || fileURLToPath(new URL('../target/debug/MotionHarness', import.meta.url));
const deviceCode = 'D'.repeat(43);
const accessToken = `mh_cli_${'A'.repeat(43)}`;
const exec = promisify(execFile);
async function aclCommand(path, script) {
  const { PSModulePath, ...env } = process.env;
  const result = await exec('powershell.exe', ['-NoProfile', '-Command', `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new(); ${script}`], { env: { ...env, MH_TEST_ACL_PATH: path }, windowsHide: true });
  return result.stdout;
}
async function assertPrivate(path, mode) {
  if (process.platform !== 'win32') { assert.equal((await stat(path)).mode & 0o777, mode); return; }
  const acl = JSON.parse(await aclCommand(path, "$acl=Get-Acl -LiteralPath $env:MH_TEST_ACL_PATH; @{Owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value;User=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;Protected=$acl.AreAccessRulesProtected;Allowed=@($acl.Access | Where-Object {$_.AccessControlType -eq 'Allow'} | ForEach-Object {$_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value})} | ConvertTo-Json -Compress"));
  assert.equal(acl.Owner, acl.User);
  assert(acl.Allowed.length > 0);
  for (const sid of acl.Allowed) assert([acl.User, 'S-1-5-18', 'S-1-5-32-544'].includes(sid), `unexpected private-file principal ${sid}`);
  if (mode === 0o700) assert(acl.Protected, 'private directory disables inherited access');
}
async function publicRead(path, enabled) {
  if (process.platform !== 'win32') { await chmod(path, enabled ? 0o644 : 0o600); return; }
  await aclCommand(path, `$acl=Get-Acl -LiteralPath $env:MH_TEST_ACL_PATH; $rule=[Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-1-0'),[Security.AccessControl.FileSystemRights]::Read,[Security.AccessControl.AccessControlType]::Allow); $acl.${enabled ? 'AddAccessRule' : 'RemoveAccessRuleSpecific'}($rule); Set-Acl -LiteralPath $env:MH_TEST_ACL_PATH -AclObject $acl`);
}
async function fixture(t, responses = []) {
  const parent = join(root, '.tmp/device-auth/native'); await mkdir(parent, { recursive: true });
  const dir = await mkdtemp(join(parent, 'case-'));
  const state = { approved: false, revoked: false, starts: 0, polls: [], logoutFails: false, logoutCalls: 0, cancels: 0, responses: [...responses] };
  const server = createServer(async (req, res) => {
    let input = ''; for await (const bytes of req) input += bytes;
    const fields = new URLSearchParams(input);
    assert.equal(req.headers.cookie, undefined);
    const reply = (body, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.url === '/auth/device/code') {
      state.starts++; state.issued = false; assert.equal(fields.get('client_id'), 'mh-cli'); assert.equal(fields.get('scope'), 'hub');
      reply({ device_code: deviceCode, user_code: 'BCDF-GHJK', verification_uri: `${url}/device/`, verification_uri_complete: `${url}/device/?user_code=BCDF-GHJK`, expires_in: 600, interval: 1 });
    } else if (req.url === '/auth/device/token') {
      state.polls.push(Date.now()); assert.equal(fields.get('device_code'), deviceCode);
      assert.equal(fields.get('grant_type'), 'urn:ietf:params:oauth:grant-type:device_code');
      const action = state.responses.shift();
      if (action === 'disconnect') { req.socket.destroy(); return; }
      if (action === 'truncated') {
        state.issued = true; res.writeHead(200, { 'Content-Type': 'application/json' }); res.flushHeaders(); res.write('{"access_token":');
        await new Promise(resolve => setTimeout(resolve, 50)); res.destroy(); return;
      }
      if (action) { reply({ error: action }, 400); return; }
      if (state.issued) { reply({ error: 'invalid_grant' }, 400); return; }
      if (!state.approved) { reply({ error: 'authorization_pending' }, 400); return; }
      state.issued = true; state.revoked = false;
      if (state.delayReply) await new Promise(resolve => setTimeout(resolve, state.delayReply));
      reply({ access_token: accessToken, token_type: 'Bearer', expires_in: 30 * 86400, scope: 'hub', ...session });
    } else if (req.url === '/auth/cli/session') {
      assert.equal(req.headers.authorization, `Bearer ${accessToken}`);
      if (state.malformedSessionError) reply({ unexpected: 'proxy response' }, 401);
      else if (state.revoked) reply({ error: 'invalid_token' }, 401); else reply(session);
    } else if (req.url === '/auth/cli/logout') {
      state.logoutCalls++; assert.equal(req.headers.authorization, `Bearer ${accessToken}`);
      if (state.logoutFails) reply({ error: 'storage_unavailable' }, 503);
      else { state.revoked = true; reply({ status: 'signed_out' }); }
    } else if (req.url === '/auth/device/cancel') { state.cancels++; if (state.cancelFails) reply({ error: 'storage_unavailable' }, 503); else { state.revoked = true; reply({ status: 'cancelled' }); } }
    else reply({ error: 'not_found' }, 404);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://localhost:${server.address().port}`;
  const now = Math.floor(Date.now() / 1000);
  const session = { user: { id: 'mh-user', providerKey: 'google:test', displayName: 'Creator', email: 'creator@example.com' },
    credential: { id: 'credential-id', deviceName: 'Test CLI', createdAt: now, expiresAt: now + 30 * 86400, lastUsedAt: null, scope: 'hub' } };
  const env = { ...process.env, PATH: '/usr/bin:/bin', MH_AUTH_DIR: join(dir, 'auth'), MH_DAEMON_DIR: join(dir, 'daemon'),
    MH_API_BASE_URL: url, MH_NO_UPDATE_NOTIFIER: '1', MH_TELEMETRY_ENDPOINT: '', MH_TELEMETRY_DATA_DIR: join(dir, 'telemetry'), HOSTNAME: 'Test CLI' };
  const children = new Set();
  const start = args => {
    const child = spawn(binary, ['auth', ...args], { env, cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(child); child.once('close', () => children.delete(child)); return child;
  };
  const run = args => new Promise((resolve, reject) => {
    const child = start(args); let stdout = '', stderr = '';
    child.stdout.on('data', data => stdout += data); child.stderr.on('data', data => stderr += data);
    child.on('error', reject); child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr, data: stdout.trim() ? stdout.trim().split('\n').map(JSON.parse) : [] }));
  });
  const files = async () => (await readdir(env.MH_AUTH_DIR)).map(name => join(env.MH_AUTH_DIR, name));
  t.after(async () => {
    await Promise.all([...children].map(child => new Promise(resolve => { child.once('close', resolve); child.kill('SIGKILL'); })));
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  return { state, run, start, env, files, dir, url };
}

test('MotionHarness login resumes without Node/project/daemon, saves private credentials, and revokes remotely', { timeout: 30000 }, async t => {
  const f = await fixture(t);
  const login = await f.run(['login', '--no-wait']); assert.equal(login.code, 0, login.stderr);
  assert.equal(login.data[0].status, 'authorization_pending'); assert.equal(login.data[0].userCode, 'BCDF-GHJK');
  assert(!login.stdout.includes(deviceCode)); assert(!login.stdout.includes(accessToken));
  assert.equal((await f.run(['login', '--no-wait'])).code, 0); assert.equal(f.state.starts, 1);
  assert.equal((await f.run(['status'])).data[0].status, 'authorization_pending');
  const pending = (await f.files()).find(path => path.endsWith('.pending.json'));
  await assertPrivate(pending, 0o600); await assertPrivate(f.env.MH_AUTH_DIR, 0o700);
  f.state.approved = true; f.state.delayReply = 2000;
  const [first, second] = await Promise.all([f.run(['wait']), f.run(['wait'])]);
  for (const result of [first, second]) { assert.equal(result.code, 0, result.stderr); assert.equal(result.data.at(-1).status, 'signed_in'); assert(!result.stdout.includes(accessToken)); }
  assert.equal(f.state.polls.length, 1, 'concurrent waiters reserve a single poll');
  const saved = (await f.files()).find(path => path.endsWith('.json') && !path.endsWith('.pending.json'));
  assert.equal(JSON.parse(await readFile(saved)).access_token, accessToken);
  await assertPrivate(saved, 0o600);
  await assert.rejects(stat(join(f.dir, 'daemon')), { code: 'ENOENT' });
  assert.equal((await f.run(['status'])).data[0].user.displayName, 'Creator');
  f.state.logoutFails = true;
  const failed = await f.run(['logout']); assert.equal(failed.code, 1); assert.equal(JSON.parse(failed.stderr).error, 'service_unavailable');
  assert.equal(JSON.parse(await readFile(saved)).access_token, accessToken, 'unconfirmed revocation retains credentials for retry');
  f.state.logoutFails = false;
  assert.equal((await f.run(['logout'])).data[0].status, 'signed_out'); await assert.rejects(stat(saved), { code: 'ENOENT' });
  assert.equal((await f.run(['status'])).data[0].status, 'signed_out');
  assert.equal((await f.run(['login', '--no-wait'])).code, 0);
  assert.equal((await f.run(['logout'])).code, 0); assert.equal(f.state.cancels, 1);
});

// The protocol deliberately waits 6 + 12 seconds, in addition to transport
// timeouts and process startup; keep the bound above that complete budget.
test('polling honors slow_down and backs off after a network failure', { timeout: 60000 }, async t => {
  const f = await fixture(t, ['slow_down', 'disconnect']); f.state.approved = true;
  assert.equal((await f.run(['login', '--no-wait'])).code, 0);
  const result = await f.run(['wait']); assert.equal(result.code, 0, result.stderr);
  assert.equal(f.state.polls.length, 3);
  assert(f.state.polls[1] - f.state.polls[0] >= 5000, 'slow_down adds five seconds to the interval');
  assert(f.state.polls[2] - f.state.polls[1] >= 11000, 'network failure doubles the slowed interval');
  assert(!result.stdout.includes(deviceCode)); assert(!result.stdout.includes(accessToken));
});

for (const error of ['access_denied', 'expired_token', 'invalid_grant']) {
  test(`${error} stops polling with a structured error and permits a fresh authorization`, { timeout: 10000 }, async t => {
    const f = await fixture(t, [error]); assert.equal((await f.run(['login', '--no-wait'])).code, 0);
    const result = await f.run(['wait']); assert.equal(result.code, 1); assert.equal(JSON.parse(result.stderr).error, error);
    assert.equal(f.state.polls.length, 1); assert.equal((await f.run(['login', '--no-wait'])).code, 0); assert.equal(f.state.starts, 2);
    if (error !== 'access_denied') assert.equal(f.state.cancels, 1, 'cancel a possibly issued credential before forgetting its device code');
  });
}

test('remote revocation clears the invalid credential and permissive auth files are rejected', { timeout: 30000 }, async t => {
  const f = await fixture(t); f.state.approved = true;
  assert.equal((await f.run(['login'])).code, 0);
  const saved = (await f.files()).find(path => path.endsWith('.json'));
  await publicRead(saved, true); const insecure = await f.run(['status']); assert.equal(insecure.code, 1); assert.match(insecure.stderr, /private/); assert(!insecure.stderr.includes(accessToken));
  await publicRead(saved, false);
  f.state.malformedSessionError = true;
  assert.equal((await f.run(['status'])).code, 1); await stat(saved);
  assert.equal((await f.run(['login', '--no-wait'])).code, 1); await stat(saved);
  f.state.malformedSessionError = false; f.state.revoked = true;
  const revoked = await f.run(['status']); assert.equal(revoked.data[0].reason, 'revoked_or_expired'); await assert.rejects(stat(saved), { code: 'ENOENT' });
  const sentinel = join(f.dir, 'sentinel'); await writeFile(sentinel, JSON.stringify({ access_token: accessToken }), { mode: 0o600 });
  // Windows file symlinks require a system privilege; a hard link exercises the
  // same credential alias rejection without adding that test prerequisite.
  await (process.platform === 'win32' ? link(sentinel, saved) : symlink(sentinel, saved)); assert.equal((await f.run(['status'])).code, 1); assert.equal(JSON.parse(await readFile(sentinel)).access_token, accessToken);
});

test('interrupting wait retains pending authorization', { timeout: 10000 }, async t => {
  const f = await fixture(t); assert.equal((await f.run(['login', '--no-wait'])).code, 0);
  const child = f.start(['wait']);
  await new Promise(resolve => setTimeout(resolve, 100)); child.kill('SIGINT');
  await new Promise(resolve => child.on('close', resolve));
  assert((await f.files()).some(path => path.endsWith('.pending.json')));
  f.state.approved = true; assert.equal((await f.run(['wait'])).code, 0);
  const provider = await f.run(['login', '--provider', 'google']); assert.equal(provider.code, 1, 'provider selection belongs to the website');
});

test('expired pending flows retain their cancellation proof until the server confirms cleanup', { timeout: 10000 }, async t => {
  const f = await fixture(t); assert.equal((await f.run(['login', '--no-wait'])).code, 0);
  async function expire() {
    const path = (await f.files()).find(path => path.endsWith('.pending.json'));
    const pending = JSON.parse(await readFile(path)); pending.expires_at = Math.floor(Date.now() / 1000) - 1;
    await writeFile(path, JSON.stringify(pending)); return path;
  }
  let path = await expire(); assert.equal((await f.run(['status'])).data[0].reason, 'authorization_expired');
  await stat(path);
  f.state.cancelFails = true; assert.equal((await f.run(['wait'])).code, 1); await stat(path);
  f.state.cancelFails = false; assert.equal((await f.run(['login', '--no-wait'])).code, 0);
  assert.equal(f.state.starts, 2); path = await expire();
  const expired = await f.run(['wait']); assert.equal(JSON.parse(expired.stderr).error, 'expired_token');
  await assert.rejects(stat(path), { code: 'ENOENT' });
});

test('a truncated token reply backs off and revokes the issued credential before restarting', { timeout: 60000 }, async t => {
  const f = await fixture(t, ['truncated']); f.state.approved = true;
  assert.equal((await f.run(['login', '--no-wait'])).code, 0);
  const result = await f.run(['wait']); assert.equal(result.code, 1); assert.equal(JSON.parse(result.stderr).error, 'invalid_grant');
  assert.equal(f.state.polls.length, 2); assert(f.state.polls[1] - f.state.polls[0] >= 1000);
  assert.equal(f.state.cancels, 1); assert.equal(f.state.revoked, true);
  assert(!(await f.files()).some(path => path.endsWith('.json')));
  assert(!result.stderr.includes(accessToken));
});
