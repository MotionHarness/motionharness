import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { createVerifier } from './verification-harness.mjs';

const root = resolve(process.argv[2] ?? '.tmp/history-seek-verification');
await mkdir(root, { recursive: true });
process.env.TMPDIR = root;
const project = join(root, 'project');
const { prepareProject, launch, stop, until } = createVerifier();
let session, browser;

try {
  await prepareProject(root, project);
  session = await launch(project);
  const request = async (route, body) => {
    const response = await fetch(`${session.url}${session.api}/${route}`, body === undefined ? undefined : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const value = await response.json();
    assert.equal(response.status, 200, JSON.stringify(value));
    return value;
  };
  const live = () => request('state');
  await until(async () => (await live()).sourceCurrent, 'source ready');
  let state = await live();
  const ids = [];
  for (const title of ['First', 'Second', 'Third']) {
    state = await request('rename', {
      title, origin: 'studio', expectedRevision: state.document.revision, expectedBuildId: state.buildId,
    });
    ids.push(state.editHistory.at(-1).id);
  }
  const latestRevision = state.document.revision;
  browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable() });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } }), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(session.url + '/?lang=en');
  await page.getByRole('heading', { name: 'MotionHarness Studio', exact: true }).waitFor();
  await page.locator('[data-telemetry-id="dock.history"]').click();
  await page.getByRole('button', { name: `Undo to edit ${ids[0]}`, exact: true }).click();
  await until(async () => (await live()).document.title === 'First', 'history UI undo');
  state = await live();
  assert.equal(state.document.title, 'First');
  assert.equal(state.document.revision, latestRevision + 1);
  assert.deepEqual(state.undoHistory, { undo: 1, redo: 2 });
  await page.getByRole('button', { name: `Redo to edit ${ids[2]}`, exact: true }).click();
  await until(async () => (await live()).document.title === 'Third', 'history UI redo');
  state = await live();
  assert.equal(state.document.title, 'Third');
  assert.equal(state.document.revision, latestRevision + 2);
  assert.deepEqual(state.undoHistory, { undo: 3, redo: 0 });
  for (const body of [
    { id: ids[0], expectedRevision: latestRevision, expectedBuildId: state.buildId },
    { id: ids[0], expectedRevision: state.document.revision },
    { id: 'missing', expectedRevision: state.document.revision, expectedBuildId: state.buildId },
  ]) {
    const response = await fetch(`${session.url}${session.api}/history/seek`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal(response.ok, false, 'invalid seek must be rejected');
    const unchanged = await live();
    assert.deepEqual(unchanged.document, state.document);
    assert.deepEqual(unchanged.editHistory, state.editHistory);
    assert.deepEqual(unchanged.undoHistory, state.undoHistory);
  }
  await page.screenshot({ path: join(root, 'history.png') });
  assert.deepEqual(errors, []);
  await browser.close(); browser = undefined;
  await stop();
  session = await launch(project);
  await until(async () => (await live()).sourceCurrent, 'restored source ready');
  assert.equal((await live()).document.title, 'Third');
  assert.equal((await live()).document.revision, latestRevision + 2);
  process.stdout.write('History seek passed: atomic undo/redo, stale request rejection and reopen persistence.\n');
} finally {
  await browser?.close();
  await stop();
}
