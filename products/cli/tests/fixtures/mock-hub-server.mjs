import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { join } from 'node:path';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const now = () => Math.floor(Date.now() / 1000);
const idAlphabet = '23456789abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
const publicId = () => 'R' + Array.from(randomBytes(7), value => idAlphabet[value % idAlphabet.length]).join('');

export async function createMockHubServer(t, f, {
  projectId = 'R9ipT3mn',
  buildIds = ['qXD96Wq4', 'qXD96Wq5', 'qXD96Wq6', 'qXD96Wq7'],
  templateId = 'qXD96Wq4',
  versionId = 'R9ipT3mn',
  userId = 'author',
  displayName = 'Author',
  providerKey = 'test:author',
  credentialPrefix = 'credential',
  userCode = 'ABCD-EFGH',
  authorized = true,
  refuseAuthorization = false,
  autoLogin = false,
  strictShareCreate = false,
  shareToken,
  includeSettingsDir = false,
  maxProjects = 1,
} = {}) {
  const state = {
    authorized,
    refuseAuthorization,
    generation: 0,
    owner: userId,
    project: null,
    builds: [],
    comments: [],
    uploads: [],
    completions: [],
    keys: [],
    share: null,
    passwordProtected: false,
    receipts: new Map(),
    calls: [],
    loseCreate: false,
    loseComplete: false,
    rejectMetadata: false,
    rejectTarget: null,
    uploaded: null,
    content: null,
    dropCounts: 0,
    downloads: 0,
    limit: 300 * 1024 * 1024,
  };
  let origin = '';

  const session = () => ({
    user: { id: state.owner, providerKey, displayName },
    credential: {
      id: credentialPrefix + (state.generation > 0 ? state.generation : ''),
      deviceName: 'Test CLI',
      createdAt: now(),
      expiresAt: now() + 3600,
      scope: 'hub',
    },
  });

  const projectView = () => ({
    ...state.project,
    share: state.share
      ? { active: true, createdAt: now(), passwordProtected: Boolean(state.passwordProtected) }
      : { active: false, createdAt: null, passwordProtected: false },
    currentBuild: [...state.builds].reverse().find(build => build.state === 'succeeded') ?? null,
    latestBuild: state.builds.at(-1) ?? null,
    openComments: state.comments.filter(item => item.state === 'open').length,
    closedComments: state.comments.filter(item => item.state === 'closed').length,
  });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const body = Buffer.concat(await Array.fromAsync(req));
    const reply = (value, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };

    if (path === '/v1/hub/capabilities') {
      return state.limit === null ? reply({ error: 'network_error' }, 503) : reply({ maxUploadBytes: state.limit });
    }
    if (path === '/auth/device/code') {
      state.generation++;
      return reply({
        device_code: 'd'.repeat(43),
        user_code: userCode,
        verification_uri: origin + '/device',
        verification_uri_complete: `${origin}/device?code=${userCode}`,
        expires_in: 600,
        interval: 1,
      });
    }
    if (path === '/auth/device/token') {
      if (state.refuseAuthorization) return reply({ error: 'access_denied' }, 400);
      if (!state.authorized) return reply({ error: 'authorization_pending' }, 400);
      return reply({
        access_token: 'mh_cli_' + state.generation.toString().padStart(43, 'x'),
        token_type: 'Bearer',
        expires_in: 3600,
        scope: 'hub',
        ...session(),
      });
    }
    if (path === '/auth/cli/session') {
      if (!state.authorized) return reply({ error: 'unauthorized' }, 401);
      return reply(session());
    }
    if (path === '/auth/cli/logout') return reply({ status: 'signed_out' });
    if (path === '/v1/hub/review-receipts') return reply({ items: [] });
    if (path === '/object') { res.writeHead(200); res.end(state.content); return; }
    if (path === '/upload') { state.uploads.push(body); state.uploaded = body; return reply({ uploaded: true }); }

    if (path === `/v1/hub/templates/${templateId}/versions/${versionId}/download`) {
      state.downloads++;
      return reply({ url: origin + '/object', sourceBytes: state.content.length, sourceSha256: sha(state.content), expiresAt: now() + 600 });
    }
    if (path === `/v1/hub/templates/${templateId}/favorite`) return reply({ saved: true });
    if (path === '/v1/hub/submissions') {
      if (req.method === 'GET') {
        return reply({ items: [...state.receipts].filter(([key]) => key.startsWith(state.owner + ':')).map(([, item]) => item) });
      }
      const key = req.headers['idempotency-key'];
      const input = JSON.parse(body);
      state.calls.push({ key, owner: state.owner, input });
      if (state.rejectMetadata) { state.rejectMetadata = false; return reply({ error: 'invalid_metadata', hint: 'Check license metadata' }, 400); }
      if (state.rejectTarget && input.templateId) {
        const { error, status } = state.rejectTarget;
        state.rejectTarget = null;
        return reply({ error, hint: 'Choose another target' }, status);
      }
      const identity = state.owner + ':' + key;
      if (!state.receipts.has(identity)) {
        state.receipts.set(identity, { id: publicId(), templateId, state: 'uploading', title: input.title, job: { phase: 'queued' } });
      }
      if (state.loseCreate) { state.loseCreate = false; state.dropCounts++; req.socket.destroy(); return; }
      return reply(state.receipts.get(identity));
    }
    const subMatch = /^\/v1\/hub\/submissions\/([^/]+)(?:\/(upload|complete|retry|cancel))?$/.exec(path);
    if (subMatch) {
      const item = [...state.receipts.values()].find(value => value.id === subMatch[1]);
      if (!item) return reply({ error: 'not_found' }, 404);
      if (subMatch[2] === 'upload') return reply({ url: origin + '/upload', method: 'PUT', headers: {}, expiresAt: now() + 300, maxBytes: 200 * 1024 * 1024 });
      if (subMatch[2] === 'complete') {
        item.state = 'pending_review';
        if (state.loseComplete) { state.loseComplete = false; state.dropCounts++; req.socket.destroy(); return; }
      }
      if (subMatch[2] === 'cancel') item.state = 'cancelled';
      return reply(item);
    }

    if (path === '/v1/hub/projects' && req.method === 'GET') {
      return reply({ items: state.project ? [projectView()] : [], maxProjects });
    }
    if (path === '/v1/hub/projects' && req.method === 'POST') {
      state.keys.push(req.headers['idempotency-key']);
      state.project ??= {
        id: projectId,
        ...JSON.parse(body),
        ownerUserId: state.owner,
        ownerName: displayName,
        commentsEnabled: true,
        createdAt: now(),
        updatedAt: now(),
      };
      return reply(projectView(), 201);
    }
    if (path === `/v1/hub/projects/${projectId}`) {
      if (req.method === 'DELETE') {
        state.project = null;
        state.builds = [];
        state.share = null;
        return reply({ deleted: true });
      }
      if (!state.project) return reply({ error: 'not_found' }, 404);
      if (req.method === 'PATCH') Object.assign(state.project, JSON.parse(body));
      return reply(projectView());
    }
    if (path === `/v1/hub/projects/${projectId}/builds` && req.method === 'POST') {
      state.keys.push(req.headers['idempotency-key']);
      const input = JSON.parse(body);
      const build = {
        id: buildIds[state.builds.length] ?? 'qXD96Wq9',
        projectId,
        number: state.builds.length + 1,
        state: 'uploading',
        projectType: state.project.projectType,
        sourceSha256: input.sourceSha256,
        uploadSha256: input.uploadSha256,
        closedComments: 0,
        createdAt: now(),
        finishedAt: null,
        job: null,
      };
      state.builds.push(build);
      return reply({ build, upload: { method: 'PUT', url: origin + '/upload', expiresAt: now() + 900, maxBytes: input.uploadBytes, headers: {} } }, 201);
    }
    const buildMatch = /^\/v1\/hub\/projects\/builds\/([^/]+)(\/complete)?$/.exec(path);
    if (buildMatch) {
      const item = state.builds.find(value => value.id === buildMatch[1]);
      if (buildMatch[2]) {
        if (body.length) state.completions.push(JSON.parse(body));
        assert.equal(sha(state.uploads.at(-1)), item.uploadSha256);
        item.state = 'processing';
        item.job = { id: 'job', state: 'queued', phase: 'queued', attempt: 1, errorCode: null, retryable: false };
        return reply(item, 202);
      }
      if (item.state === 'processing') {
        item.state = 'succeeded';
        item.finishedAt = now();
        item.job = { ...item.job, state: 'succeeded', phase: 'validate' };
        for (const c of state.comments.filter(value => value.state === 'open')) {
          c.state = 'closed';
          c.closedByBuildNumber = item.number;
          item.closedComments++;
        }
      }
      return reply({ ...item, diagnostics: [] });
    }
    if (path === `/v1/hub/projects/${projectId}/comments`) {
      const wanted = url.searchParams.get('state') ?? 'open';
      const items = state.comments.filter(item => item.state === wanted);
      return reply({ items, commentsEnabled: state.project?.commentsEnabled ?? true, markerSequence: state.comments.length });
    }
    if (path === `/v1/hub/projects/${projectId}/share`) {
      const payload = JSON.parse(body);
      if (payload.action === 'update_password') {
        state.passwordProtected = Boolean(payload.password);
        return reply({ share: { active: Boolean(state.share), createdAt: now(), passwordProtected: state.passwordProtected }, token: null, url: null });
      }
      if (strictShareCreate && payload.action === 'create' && state.share) {
        return reply({ error: 'share_exists', hint: 'The link is shown only once. Reset it to get a new link.' }, 409);
      }
      state.share = payload.action === 'revoke'
        ? null
        : (shareToken ? shareToken(state) : 'token-' + (state.builds.length + Math.random()));
      if (!(payload.action === 'reset' && payload.preservePassword && !payload.password)) {
        state.passwordProtected = Boolean(payload.password);
      }
      return reply({
        share: { active: Boolean(state.share), createdAt: state.share ? now() : null, passwordProtected: state.passwordProtected },
        token: state.share,
        url: state.share && `${origin}/s/${state.share}/`,
      });
    }
    return reply({ error: 'not_found', hint: 'Not found' }, 404);
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://localhost:' + server.address().port;
  t.after(() => new Promise(resolve => server.close(resolve)));
  Object.assign(f.env, {
    MH_AUTH_DIR: join(f.root, 'auth'),
    ...(includeSettingsDir ? { MH_SETTINGS_DIR: join(f.root, 'settings') } : {}),
    MH_API_BASE_URL: origin,
    MH_HUB_SITE_URL: origin,
  });

  const login = async () => {
    await f.run('auth', 'login', '--no-wait');
    return f.run('auth', 'wait');
  };
  if (autoLogin) await login();

  const comment = (id, marker, name = 'Client') => {
    const number = state.comments.length + 1;
    const item = {
      id,
      number,
      marker: { id, timeSpace: 'project', number, ...marker },
      author: { name, avatar: null },
      state: 'open',
      buildNumber: state.builds.length,
      closedByBuildNumber: null,
      agentComment: null,
      editable: false,
      deletable: true,
      createdAt: now(),
      updatedAt: now(),
      closedAt: null,
    };
    state.comments.push(item);
    return item;
  };

  return { state, origin, login, comment };
}
