import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { nativeFixture } from './native-harness.mjs';

// Exercise the current TypeScript connection against a real native HTTP host
// without rebuilding shared dist files or mocking registration/report routes.
async function moduleFromSource(name) {
  // Bundle local imports such as frame-commit.ts; a data: URL cannot resolve relative paths.
  const entry = fileURLToPath(new URL(`../../../packages/studio/src/studio/${name}.ts`, import.meta.url));
  const { outputFiles: [output] } = await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' });
  return import(`data:text/javascript;base64,${Buffer.from(output.contents).toString('base64')}`);
}

test('shared HTTP connection registers viewers and fences delayed operations across remounts', { timeout: 120000 }, async t => {
  const fixture = await nativeFixture(t, 'studio-attachments');
  const host = await fixture.project('project');
  const api = `${host.url}${host.api}`;
  const { createProjectSession } = await moduleFromSource('project-session');
  const { createStudioTransport } = await moduleFromSource('transport');
  const attachments = [];
  const connection = createProjectSession({ id: host.sessionId, pollInterval: 25,
    transport: createStudioTransport(api, async (url, options) => {
      if (url.endsWith('/studio/attach')) attachments.push(JSON.parse(options.body));
      return fetch(url, options);
    }),
    content: { loadBuild: async () => { throw new Error('No rendering needed for protocol verification'); }, assetUrl: () => '', downloadProject: async () => new Blob(), exportArtifactUrl: () => '' },
  });
  const json = async (path, body) => {
    const response = await fetch(`${api}/${path}`, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.ok, true, JSON.stringify(result));
    return result;
  };
  let detachOne, detachTwo, detachAgain;
  try {
    const current = await connection.refresh();
    const makeView = clientId => {
      let revision = 0, time = 0;
      // A real view acknowledges a seek after presenting that saved frame; this one presents it at once.
      const frame = () => ({ buildId: current.buildId, generation: current.generation, revision: current.document.revision, time });
      return { clientId,
        read: () => ({ revision, buildId: current.buildId, documentRevision: current.document.revision, generation: current.generation, locked: false, preview: { displayed: frame() }, playback: { time } }),
        dispatch(command) { time = command.operation.operation.time; revision++; },
      };
    };
    const first = makeView('shared-first'), second = makeView('shared-second');
    detachOne = connection.attachView(first); detachTwo = connection.attachView(second);
    await fixture.until(async () => (await json('studio/sessions')).sessions.length === 2, 'two explicitly attached views');
    const oldAttachment = attachments.find(value => value.clientId === first.clientId);
    const control = time => json('studio/control', { clientId: first.clientId, operation: { type: 'playback', operation: { type: 'seek', time } } });
    assert.equal((await control(0.5)).state.playback.time, 0.5);
    assert.equal(second.read().playback.time, 0);
    detachOne();
    // Match React effect reconnect: attach immediately, before release has
    // necessarily arrived at the host, with the same logical view identity.
    const again = makeView(first.clientId);
    detachAgain = connection.attachView(again);
    await fixture.until(async () => attachments.filter(value => value.clientId === first.clientId).length === 2 && (await json('studio/sessions')).sessions.some(view => view.clientId === first.clientId && view.state.revision === 0), 'reattached view resets transient state');
    await json('clients/release', oldAttachment);
    const staleReport = await fetch(`${api}/studio/report`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: first.clientId, attachmentId: oldAttachment.attachmentId, state: first.read() }) });
    assert.equal(staleReport.status, 409);
    const staleAttach = await fetch(`${api}/studio/attach`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(oldAttachment) });
    assert.equal(staleAttach.status, 409);
    assert.equal((await json('studio/sessions')).sessions.length, 2);
    assert.equal((await control(1)).state.playback.time, 1);
    assert.equal(again.read().playback.time, 1);
    assert.equal(second.read().playback.time, 0);
  } finally {
    detachOne?.(); detachTwo?.(); detachAgain?.();
    await fixture.until(async () => (await json('studio/sessions')).sessions.length === 0, 'view releases');
    connection.dispose();
  }
});
