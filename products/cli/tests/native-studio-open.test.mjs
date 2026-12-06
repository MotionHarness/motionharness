import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { nativeFixture } from './native-harness.mjs';

// The PATH shim replaces xdg-open. macOS launches /usr/bin/open by absolute
// path, so there these tests would open real browser tabs and see no launches.
const OPENER_SHIM = process.platform === 'linux';
async function recordBrowserLaunches(f, exitCode = 0) {
  const bin = join(f.root, 'bin'), launches = join(f.root, 'launches');
  await mkdir(bin);
  await writeFile(join(bin, process.platform === 'darwin' ? 'open' : 'xdg-open'),
    `#!/bin/sh\nprintf "%s\\n" "$1" >> "$MH_TEST_BROWSER_LAUNCHES"\nexit ${exitCode}\n`, {mode:0o755});
  f.env.PATH = `${bin}:${f.env.PATH}`;
  f.env.MH_TEST_BROWSER_LAUNCHES = launches;
  return async () => {
    try { return (await readFile(launches, 'utf8')).trim().split('\n'); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  };
}

test('starting publication preparation keeps the original project in its existing Studio session', {timeout:120000, skip:!OPENER_SHIM}, async t => {
  const f = await nativeFixture(t, 'publishing-project-open');
  const launches = await recordBrowserLaunches(f);
  f.env.MH_SETTINGS_DIR = join(f.root, 'settings');
  const source = join(f.root, 'source');
  await f.run('new', source);
  const original = await f.run('open', source);
  delete f.env.MH_NO_BROWSER;
  const home = await f.run('studio', 'home', '--no-browser');
  const openedDraft = await fetch(original.sessionUrl+'/api/studio/publish/create', {
    method:'POST', headers:{'content-type':'application/json'}, body:'{}',
  });
  const publication = await openedDraft.json();
  assert.equal(openedDraft.ok, true, JSON.stringify(publication));
  const draftId = new URL(publication.homeUrl).searchParams.get('draft');
  const draft = await f.run('hub', 'draft', 'get', '--json', JSON.stringify({id:draftId}));
  assert.equal(draft.directory, source);
  const response = await fetch(new URL('api/publish/start-preparation', home.url), {
    method:'POST', headers:{'content-type':'application/json'},
    body:JSON.stringify({id:draft.id, revision:draft.revision, label:'Prepare template', prompt:'Review this project.'}),
  });
  const preparation = await response.json();
  assert.equal(response.ok, true, JSON.stringify(preparation));
  assert.deepEqual(await launches(), []);

  const browser = await chromium.launch({executablePath:findBrowserExecutable(), headless:true});
  t.after(() => browser.close());
  const explicit = f.run('open', source, '--browser');
  explicit.catch(() => {});
  await f.until(async () => (await launches()).length === 1, 'explicitly open the original project');
  const page = await browser.newPage();
  await page.goto((await launches())[0]);
  const session = await explicit;
  assert.equal(session.browser.status, 'opened');
  assert.equal(session.directory, source);
  assert.equal(session.sessionId, original.sessionId);
  const markers = await f.run('marker', 'list', '--project', source);
  assert.equal(markers.markers[0].id, preparation.preparationStatus.markerId);
  assert.equal((await launches()).length, 1);

  const originalUrl = page.url();
  await page.goto(publication.homeUrl);
  await page.getByRole('button', {name:/^Back to project$|^回到工程$/}).click();
  await page.waitForURL(originalUrl);
  assert.equal(browser.contexts()[0].pages().length, 1);
  assert.equal((await launches()).length, 1);

  await page.goBack();
  await page.getByRole('button', {name:/^Back to publishing workspace$|^回到工作台$/}).click();
  await page.getByRole('heading', {name:/^Publishing workspace$|^投稿工作台$/}).waitFor();
  assert.equal(new URL(page.url()).searchParams.has('draft'), false);
  const savedDraft = await f.run('hub', 'draft', 'get', '--json', JSON.stringify({id:draftId}));
  assert.equal(savedDraft.preparationStatus.markerId, preparation.preparationStatus.markerId);
});

for (const kind of ['standard', 'pro']) test(`${kind} background preparation stays headless and normal opening preserves the user page`, {timeout:150000, skip:!OPENER_SHIM}, async t => {
  const f = await nativeFixture(t, `auto-open-${kind}`);
  const launches = await recordBrowserLaunches(f);
  let project, sourcePath, source;
  if (kind === 'pro') {
    source = `import {defineComponent,defineComposition} from '@motionharness/sdk';const Scene=defineComponent({id:'scene',parameters:{},component:()=> <div style={{width:64,height:48,background:'red'}}/>});export default defineComposition({id:'open',component:Scene,width:64,height:48,duration:2,fps:10});`;
    project = (await f.project('project', source)).directory;
    sourcePath = join(project, 'src/project.tsx');
    await f.run('close', project);
  } else {
    project = join(f.root, 'project');
    await f.run('new', project);
    await writeFile(join(project, 'mh.json'), JSON.stringify({version:3,projectType:'standard',runtimeVersion:1,entry:'src/scene.js',width:64,height:48,duration:2,fps:10}));
    source = `export default function({root}) {root.style.background='red';return {prepareFrame(){},dispose(){root.replaceChildren();}};}`;
    sourcePath = join(project, 'src/scene.js');
    await writeFile(sourcePath, source);
  }
  assert.deepEqual(await launches(), [], 'scaffolding and opted-out preparation do not open a page');
  // The daemon was started with MH_NO_BROWSER=1. Each CLI call must carry its
  // own preference, including implicit preparation without an open command.
  delete f.env.MH_NO_BROWSER;
  for (const args of [
    ['render', 'plan', '--json', '{"duration":0.2}'],
    ['preview', '--time', '0.5', '--output', join(f.root, 'cold-preview.png')],
    ['render', join(f.root, 'cold-export.png'), '--json', '{"start":0.5}'],
  ]) {
    await f.run(...args, '--project', project);
    assert.deepEqual(await launches(), [], `${args[0]} must not open Studio on first preparation, without an environment opt-out`);
    await f.until(async () => {
      try { await f.run('close', project); return true; }
      catch (error) {
        if (!error.message.includes('Project is active; retry after the current operation finishes')) throw error;
        return false;
      }
    }, 'background capture heartbeat settles before closing the cold fixture');
  }
  const states = await Promise.all(Array.from({length:3}, () => f.run('inspect', '--project', project)));
  assert.equal((await launches()).length, 1, 'concurrent preparation opens one page without waiting for attachment');
  assert(states.every(state => state.buildId === states[0].buildId));
  const session = await f.run('open', project);
  const browser = await chromium.launch({executablePath:findBrowserExecutable(),headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto((await launches())[0]);
  const clients = () => f.run('studio', 'sessions', '--project', project);
  const work = await f.until(async () => (await clients()).sessions.find(client => client.purpose === 'interactive' && client.state?.playback), 'automatically opened Studio');
  assert.equal(work.state.playback.playing, false, 'a newly opened Studio starts paused');
  assert.equal((await f.run('open', project, '--browser')).browser.clientId, work.clientId);
  await writeFile(sourcePath, source.replace("'red'", "'blue'"));
  const preview = await f.run('preview', '--time', '0.5', '--output', join(f.root, 'preview.png'), '--project', project);
  assert.notEqual(preview.buildId, states[0].buildId);
  const exported = await f.run('render', join(f.root, 'export.png'), '--json', '{"start":0.5}', '--project', project);
  assert.equal(exported.saved, true);
  assert.equal(page.isClosed(), false);
  await f.until(async () => (await clients()).sessions.some(client => client.clientId === work.clientId && client.state?.buildId === preview.buildId), 'original page displays updated work');
  assert.equal((await f.run('status', '--project', project)).sessionId, session.sessionId);
  assert.equal((await launches()).length, 1, 'edits, hot reload and export preserve the existing page');
  await page.close();
  // Preview keeps its own capture page warm; it is never a user-facing Studio tab.
  await f.until(async () => !(await clients()).sessions.some(client => client.purpose === 'interactive'), 'user closes the page');
  await f.run('inspect', '--project', project);
  await f.run('preview', '--time', '0.5', '--output', join(f.root, 'after-close.png'), '--project', project);
  assert.equal((await launches()).length, 1, 'later commands respect a closed user tab');
  const manual = f.run('open', project, '--browser');
  manual.catch(() => {});
  await f.until(async () => (await launches()).length === 2, 'explicit reopening');
  const reopened = await browser.newPage();
  await reopened.goto(session.url);
  assert.equal((await manual).browser.status, 'opened');
});

test('automatic opening waits for successful preparation and reuses an existing page after opt-out', {timeout:120000, skip:!OPENER_SHIM}, async t => {
  const f = await nativeFixture(t, 'auto-open-ready');
  const launches = await recordBrowserLaunches(f);
  const project = join(f.root, 'project');
  await f.run('new', project);
  const scene = join(project, 'src/scene.js'), source = await readFile(scene, 'utf8');
  await writeFile(scene, 'export default function( {');
  delete f.env.MH_NO_BROWSER;
  await assert.rejects(f.run('inspect', '--project', project));
  assert.deepEqual(await launches(), [], 'failed preparation does not open a browser');
  await writeFile(scene, source);
  f.env.MH_NO_BROWSER = '1';
  const session = await f.run('open', project);
  assert.deepEqual(await launches(), [], 'opt-out also works with an already running daemon');
  const browser = await chromium.launch({executablePath:findBrowserExecutable(),headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(session.url);
  const work = await f.until(async () => (await f.run('studio', 'sessions', '--project', project)).sessions.find(client => client.state?.playback), 'existing Studio');
  delete f.env.MH_NO_BROWSER;
  assert.deepEqual((await f.run('open', project)).browser, {status:'reused',clientId:work.clientId,visibility:await page.evaluate(()=>document.visibilityState)});
  assert.deepEqual(await launches(), [], 'existing interactive page suppresses automatic opening');
});

test('automatic browser launch failure preserves the prepared project and does not retry on each command', {timeout:120000, skip:!OPENER_SHIM}, async t => {
  const f = await nativeFixture(t, 'auto-open-failed');
  const launches = await recordBrowserLaunches(f, 1);
  const project = join(f.root, 'project');
  await f.run('new', project);
  delete f.env.MH_NO_BROWSER;
  const session = await f.run('open', project);
  assert.equal(session.browser.status, 'failed');
  assert(session.browser.error.includes(session.url));
  assert((await f.run('inspect', '--project', project)).buildId);
  assert.equal((await f.run('render', join(f.root, 'export.png'), '--project', project)).saved, true);
  assert.equal((await launches()).length, 1);

  let fallback;
  await assert.rejects(f.run('open', project, '--browser'), error => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, '');
    fallback = JSON.parse(error.stderr);
    assert.equal(fallback.errorCode, 'studio_browser_unavailable');
    assert.equal(fallback.url, session.url);
    assert.equal(fallback.retry, undefined);
    return true;
  });
  assert.equal((await launches()).length, 2);
  const browser = await chromium.launch({executablePath:findBrowserExecutable(),headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  assert.equal((await page.goto(fallback.url)).status(), 200);
  await page.locator('main[data-preview-current="true"]').waitFor();
  const recovered = await f.run('open', project, '--browser');
  assert.equal(recovered.sessionId, session.sessionId);
  assert.equal(recovered.browser.status, 'reused');
  assert.equal((await launches()).length, 2);
});

test('an accepted launch request does not claim a Studio page has connected', {timeout:120000, skip:!OPENER_SHIM}, async t => {
  const f = await nativeFixture(t, 'auto-open-unattached');
  const launches = await recordBrowserLaunches(f);
  const project = join(f.root, 'project');
  await f.run('new', project);
  delete f.env.MH_NO_BROWSER;
  const session = await f.run('open', project);
  assert.deepEqual(await launches(), [session.url]);
  assert.deepEqual((await f.run('studio', 'sessions', '--project', project)).sessions, []);
  assert.equal(session.browser.status, 'opening');
});

test('a working round reports its Studio link once and background commands keep the Studio session', {timeout:150000}, async t => {
  const f = await nativeFixture(t, 'round-link');
  const project = join(f.root, 'project');
  await f.run('new', project);
  const scene = join(project, 'src/scene.js'), source = await readFile(scene, 'utf8');
  const first = await f.run('inspect', '--project', project);
  assert.match(first.studio.url, /^http:\/\/127\.0\.0\.1:\d+\/projects\/project\/[^/]+$/);
  assert.equal((await f.run('status', '--project', project)).running, false, 'an unused background session is released');
  assert.equal((await f.run('inspect', '--project', project)).studio, undefined, 'the round outlives its sessions');
  const session = await f.run('open', project);
  assert.equal(session.studio, undefined, 'open returns the Studio URLs itself');
  assert.equal(session.url, first.studio.url, 'the link is the stable project entry');

  const browser = await chromium.launch({executablePath:findBrowserExecutable(), headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(session.url);
  const clients = () => f.run('studio', 'sessions', '--project', project);
  const work = await f.until(async () => (await clients()).sessions.find(client => client.purpose === 'interactive' && client.state?.playback), 'interactive Studio');
  const commands = [0, 1].flatMap(round => [
    ['inspect'],
    ['preview', '--time', '0.5', '--output', join(f.root, `preview-${round}.png`)],
    ['render', join(f.root, `export-${round}.png`), '--json', '{"start":0.5}'],
  ]);
  for (const [index, args] of commands.entries()) {
    await writeFile(scene, `${source}\n// edit ${index}\n`);
    const receipt = await f.run(...args, '--project', project);
    assert.equal(receipt.studio, undefined, `${args[0]} does not repeat the link`);
    assert.equal((await f.run('status', '--project', project)).sessionId, session.sessionId, `${args[0]} keeps the Studio session`);
  }
  assert((await clients()).sessions.some(client => client.clientId === work.clientId), 'the user page stays attached');
  await page.close();
  for (let index = 0; index < 2; index++) {
    await writeFile(scene, `${source}\n// after close ${index}\n`);
    await f.run('inspect', '--project', project);
    assert.equal((await f.run('status', '--project', project)).sessionId, session.sessionId, 'a closed tab keeps its reconnect grace');
  }
});

for (const kind of ['standard', 'pro']) test(`${kind} repeated browser open reuses the interactive Studio and ignores capture pages`, { timeout: 120000 }, async t => {
  const f = await nativeFixture(t, `open-${kind}`);
  let project;
  if (kind === 'pro') {
    project = (await f.project('project', `import {defineComponent,defineComposition} from '@motionharness/sdk';const Scene=defineComponent({id:'scene',parameters:{},component:()=> <div style={{width:64,height:48,background:'red'}}/>});export default defineComposition({id:'open',component:Scene,width:64,height:48,duration:2,fps:10});`)).directory;
  } else {
    project = join(f.root, 'project');
    await f.run('new', project);
    await writeFile(join(project, 'mh.json'), JSON.stringify({version:3,projectType:'standard',runtimeVersion:1,entry:'src/scene.js',width:64,height:48,duration:2,fps:10}));
  }
  const session = await f.run('open', project);
  const browser = await chromium.launch({ executablePath: findBrowserExecutable(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(session.url);
  const clients = () => f.run('studio', 'sessions', '--project', project);
  const work = await f.until(async () => (await clients()).sessions.find(client => client.purpose === 'interactive' && client.state?.playback), 'interactive Studio');
  const capture = await browser.newPage();
  await capture.goto(`${session.url}?telemetry=preview`);
  await f.until(async () => (await clients()).sessions.some(client => client.purpose === 'capture' && client.state?.playback), 'capture Studio');
  const receipts = await Promise.all(Array.from({length:3}, () => f.run('open', project, '--browser')));
  for (const receipt of receipts) {
    assert.equal(receipt.sessionId, session.sessionId);
    assert.deepEqual(receipt.browser, {status:'reused',clientId:work.clientId,visibility:await page.evaluate(()=>document.visibilityState)});
  }
  const seek = await f.run('studio', 'control', '--project', project, '--json', JSON.stringify({operation:{type:'playback',operation:{type:'seek',time:0.6}}}));
  assert.equal(seek.clientId, work.clientId);
  assert.equal(seek.state.playback.time, 0.6);
  assert.equal((await f.run('studio', 'play', '--project', project)).state.playback.playing, true);
  const paused = await f.run('studio', 'pause', '--project', project);
  assert.equal(paused.state.playback.playing, false);
  const simpleSeek = await f.run('studio', 'seek', '0.75', '--project', project);
  assert.equal(simpleSeek.clientId, work.clientId);
  assert.equal(simpleSeek.state.playback.time, 0.75);
  assert.equal(simpleSeek.state.playback.playing, false);
  const other = await browser.newPage();
  await other.goto(session.url);
  await f.until(async () => (await clients()).sessions.filter(client => client.purpose === 'interactive' && client.state?.playback).length === 2, 'second interactive Studio');
  assert.equal((await f.run('open', project, '--browser')).browser.status, 'multiple');
  await assert.rejects(f.run('studio', 'control', '--project', project, '--json', JSON.stringify({operation:{type:'playback',operation:{type:'seek',time:0.8}}})), /Multiple Studios/);
  for (const args of [['seek', '0.9'], ['play'], ['pause']]) {
    await assert.rejects(f.run('studio', ...args, '--project', project), /Multiple Studios/);
  }
  const targeted = await f.run('studio', 'seek', '0.9', '--client', work.clientId, '--project', project);
  assert.equal(targeted.clientId, work.clientId);
  assert.equal(targeted.state.playback.time, 0.9);
  const otherClient = (await clients()).sessions.find(client => client.purpose === 'interactive' && client.clientId !== work.clientId);
  assert.equal(otherClient.state.playback.time, 0);
  assert.equal((await f.run('studio', 'pause', '--client', otherClient.clientId, '--project', project)).clientId, otherClient.clientId);
  assert.equal((await clients()).sessions.length, 3);
});

// A controlled platform opener lets this test delay attachment without opening
// an actual desktop window or adding a production test hook.
test('first concurrent browser opens wait for one delayed interactive page before seek', { timeout:120000, skip:!OPENER_SHIM }, async t => {
  const f = await nativeFixture(t, 'open-delayed');
  const launches = await recordBrowserLaunches(f);
  const project = join(f.root, 'project');
  await f.run('new', project);
  const requests = Array.from({length:3}, () => f.run('open', project, '--browser'));
  // Observe rejection immediately if setup fails before awaiting the receipts.
  const completed = Promise.all(requests);
  completed.catch(() => {});
  let settled = false;
  completed.then(() => { settled = true; }, () => { settled = true; });
  const url = await f.until(async () => {
    return (await launches())[0];
  }, 'platform open request');
  const browser = await chromium.launch({executablePath:findBrowserExecutable(),headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  assert.equal(settled, false, 'open must wait while the browser has not attached');
  await page.goto(url);
  const receipts = await completed;
  assert.equal((await launches()).length, 1);
  assert.equal(receipts.filter(receipt => receipt.browser.status === 'opened').length, 1);
  const ids = new Set(receipts.map(receipt => receipt.browser.clientId));
  assert.equal(ids.size, 1);
  assert(!ids.has(undefined));
  const seek = await f.run('studio','control','--project',project,'--json',JSON.stringify({operation:{type:'playback',operation:{type:'seek',time:0.6}}}));
  assert.equal(seek.clientId, receipts[0].browser.clientId);
  assert.equal(seek.state.playback.time, 0.6);
});
