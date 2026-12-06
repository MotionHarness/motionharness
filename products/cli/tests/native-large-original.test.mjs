import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, readFile, readdir } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { nativeFixture } from './native-harness.mjs';

async function writeWave(path, seconds, gain) {
  const sampleRate = 48000;
  const bytesPerSecond = sampleRate * 4;
  const dataBytes = bytesPerSecond * seconds;
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(bytesPerSecond, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataBytes, 40);
  const tone = Buffer.alloc(bytesPerSecond);
  for (let frame = 0; frame < sampleRate; frame++) {
    const sample = Math.round(gain * Math.sin(2 * Math.PI * 440 * frame / sampleRate));
    tone.writeInt16LE(sample, frame * 4);
    tone.writeInt16LE(sample, frame * 4 + 2);
  }
  const file = await open(path, 'wx');
  try {
    await file.writeFile(Buffer.concat([header, tone]));
    await file.truncate(header.length + dataBytes);
  } finally { await file.close(); }
  return hashFile(path);
}

async function hashFile(path) {
  const digest = createHash('sha256');
  for await (const bytes of createReadStream(path)) digest.update(bytes);
  return digest.digest('hex');
}

test('Pro imports and replaces 81 MB WAV originals in CLI and Studio, and keeps audible audio after VMG reopen', { timeout: 210000 }, async t => {
  const fixture = await nativeFixture(t, 'large-original');
  const project = await fixture.project('pro');
  const run = (...args) => fixture.run(...args, '--project', project.directory);
  const cliWave = join(fixture.root, 'cli original.wav');
  const studioWave = join(fixture.root, 'studio original.wav');
  const replacement = join(fixture.root, 'replacement 135 MB.wav');
  const [cliHash, studioHash, replacementHash] = await Promise.all([
    writeWave(cliWave, 422, 12000), writeWave(studioWave, 422, 9000), writeWave(replacement, 705, 6000),
  ]);
  const imported = await run('asset', 'import', cliWave, '--label', 'Voice');
  assert.equal(imported.reference.$asset, cliHash);
  const info = await run('asset', 'info', cliHash);
  assert.equal(info.bytes, 81024044);
  assert.equal(info.duration, 422);
  assert.equal(info.streams[0].sampleRate, 48000);

  const initial = await run('inspect', '--view', 'full');
  await run('audio', 'edit', '--json', JSON.stringify({ operation:'add', ownerId:initial.document.rootInstanceId, asset:cliHash, duration:1 }));
  const replaced = await run('asset', 'replace-file', cliHash, replacement);
  assert.equal(replaced.reference.$asset, replacementHash);
  assert((await run('asset', 'usage', replacementHash)).usages.some(item => item.kind === 'parameter'));

  const browser = await chromium.launch({headless:true, executablePath:findBrowserExecutable()});
  try {
    const page = await browser.newPage({locale:'zh-CN', viewport:{width:1440,height:1000}});
    const protocol = await page.context().newCDPSession(page);
    const selectFile = async (selector, filename) => {
      await page.locator(selector).waitFor({ state:'attached' });
      const {root} = await protocol.send('DOM.getDocument');
      const {nodeId} = await protocol.send('DOM.querySelector', {nodeId:root.nodeId, selector});
      assert(nodeId, 'Studio file input is present');
      await protocol.send('DOM.setFileInputFiles', {nodeId, files:[filename]});
    };
    await page.goto(project.url);
    await page.locator('[data-telemetry-id="toolrail.assets"]').click();
    const submit = async (route, select) => {
      const sent = page.waitForResponse(response => response.url().endsWith(`/api/assets/${route}`) && response.request().method() === 'POST');
      sent.catch(() => {});
      await select();
      const response = await sent;
      assert.equal(response.status(), 200, response.ok() ? undefined : await response.text());
      assert.match(response.request().headers()['content-type'], /^multipart\/form-data; boundary=/);
    };
    // Select a disk file by path. Playwright can otherwise send the entire fixture over CDP.
    await submit('import', () => selectFile('[data-telemetry-id="components.assets.asset-center.input.001"]', studioWave));
    await page.getByText('已导入 1 个素材', {exact:true}).waitFor();
    await page.getByTestId(`asset-${studioHash}`).waitFor();
    const replace = page.getByTestId(`asset-${replacementHash}`).locator('[data-telemetry-id="components.assets.asset-center.button.012"]');
    await submit('library-replace', async () => {
      await Promise.all([page.waitForEvent('filechooser'), replace.click()]);
      await selectFile('[data-telemetry-id="components.assets.asset-center.input.002"]', studioWave);
    });
    await page.getByText(/已替换 1 处参数引用/).waitFor();
    assert((await run('asset', 'usage', studioHash)).usages.some(item => item.kind === 'parameter'));
    const thumbnail = join(fixture.root, 'voice.png');
    await run('asset', 'thumbnail', studioHash, '--output', thumbnail);
    assert.equal((await readFile(thumbnail)).toString('ascii',1,4),'PNG');
  } finally { await browser.close(); }

  const mix = join(fixture.root, 'mix.wav');
  await run('render', mix, '--json', '{"duration":0.25}');
  const rendered = await readFile(mix);
  assert.equal(rendered.toString('ascii',0,4),'RIFF');
  assert(rendered.subarray(128).some(byte => byte !== 0));
  const archive = join(fixture.root, 'originals.vmg');
  await run('pack', archive);
  const reopened = join(fixture.root, 'reopened');
  await fixture.run('unpack', archive, reopened);
  const copied = join(fixture.root, 'reopened-mix.wav');
  await fixture.run('render', copied, '--project', reopened, '--json', '{"duration":0.25}');
  assert.deepEqual(await readFile(copied), rendered);
});

test('Pro serves byte ranges and inspects a large MP4 whose track metadata is near the end', { timeout: 125000 }, async t => {
  const fixture = await nativeFixture(t, 'large-mp4');
  const project = await fixture.project('pro');
  const run = (...args) => fixture.run(...args, '--project', project.directory);
  const small = await readFile(new URL('./fixtures/video-original.mp4', import.meta.url));
  const ftypEnd = small.readUInt32BE(0);
  const moovEnd = ftypEnd + small.readUInt32BE(ftypEnd);
  assert.equal(small.toString('ascii',ftypEnd+4,ftypEnd+8), 'moov');
  assert.equal(small.toString('ascii',moovEnd+4,moovEnd+8), 'mdat');
  const padding = 160_000_000;
  const free = Buffer.from([0,0,0,0,0x66,0x72,0x65,0x65]);
  free.writeUInt32BE(padding);
  const path = join(fixture.root, 'video metadata at end.mp4');
  // Keep the sample offsets in the fixture valid while adding a sparse box
  // before a copy of its track index. This forces metadata reads past 160 MB.
  const file = await open(path, 'wx');
  try {
    const leading = Buffer.from(small);
    leading.write('free', ftypEnd+4);
    await file.writeFile(Buffer.concat([leading,free]));
    await file.write(small.subarray(ftypEnd,moovEnd), 0, moovEnd-ftypEnd, small.length+padding);
  } finally { await file.close(); }
  const reference = (await run('asset','import',path)).reference;
  assert.equal(reference.$asset, await hashFile(path));
  assert.equal(reference.kind, 'video');
  const movieIndex = small.subarray(ftypEnd,moovEnd);
  const size = small.length+padding+movieIndex.length;
  const original = project.url + project.api + '/assets/' + reference.$asset;
  const [head, first, last, invalid] = await Promise.all([
    fetch(original,{method:'HEAD'}),
    fetch(original,{headers:{Range:'bytes=0-15'}}),
    fetch(original,{headers:{Range:`bytes=-${movieIndex.length}`}}),
    fetch(original,{headers:{Range:`bytes=${size}-`}}),
  ]);
  assert.equal(head.status,200);
  assert.equal(Number(head.headers.get('content-length')),size);
  assert.equal(head.headers.get('accept-ranges'),'bytes');
  assert.equal((await head.arrayBuffer()).byteLength,0);
  assert.equal(first.status,206);
  assert.equal(first.headers.get('content-range'),`bytes 0-15/${size}`);
  assert.deepEqual(Buffer.from(await first.arrayBuffer()),small.subarray(0,16));
  assert.equal(last.status,206);
  assert.equal(last.headers.get('content-range'),`bytes ${size-movieIndex.length}-${size-1}/${size}`);
  assert.deepEqual(Buffer.from(await last.arrayBuffer()),movieIndex);
  assert.equal(invalid.status,416);
  assert.equal(invalid.headers.get('content-range'),`bytes */${size}`);
  assert.equal((await invalid.arrayBuffer()).byteLength,0);

  const info = await run('asset','info',reference.$asset);
  assert.equal(info.bytes,size);
  assert(info.width>0 && info.height>0 && info.duration>0);
  const thumbnail = join(fixture.root,'video.png');
  await run('asset','thumbnail',reference.$asset,'--output',thumbnail);
  assert.equal((await readFile(thumbnail)).toString('ascii',1,4),'PNG');
});

test('A Pro project can open with a large WAV imported in its source', { timeout: 125000 }, async t => {
  const fixture = await nativeFixture(t, 'large-source-original');
  const path = join(fixture.root, 'source.wav');
  const hash = await writeWave(path,422,10000);
  const source = `import {defineComponent,defineComposition} from '@motionharness/sdk';
import original from './original.wav';
export const originals={original};
const Scene=defineComponent({id:'source',parameters:{},component(){return <div style={{width:64,height:48,background:'#258'}}/>;}});
export default defineComposition({id:'source',component:Scene,width:64,height:48,duration:1,fps:10});`;
  const project = await fixture.project('pro', source, {'src/original.wav':await readFile(path)});
  const run = (...args) => fixture.run(...args, '--project', project.directory);
  assert((await run('asset','usage',hash)).usages.some(item => item.kind === 'source'));
  const output = join(fixture.root, 'preview.png');
  const receipt = await run('preview','--time','.2','--output',output);
  assert(receipt.displayed);
  assert.equal((await readFile(output)).toString('ascii',1,4),'PNG');
});

function beginUpload(project, input) {
  const boundary = 'motionharness-test-boundary';
  const prefix = `--${boundary}\r\nContent-Disposition: form-data; name="metadata"\r\n\r\n${JSON.stringify(input)}\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="original.wav"\r\n\r\n`;
  const suffix = `\r\n--${boundary}--\r\n`;
  const upload = request(project.url + project.api + '/assets/import', { method:'POST', headers:{ 'Content-Type':`multipart/form-data; boundary=${boundary}` } });
  const response = new Promise((resolve,reject) => {
    upload.once('error',reject);
    upload.once('response',async reply => {
      try {
        const chunks = [];
        for await (const chunk of reply) chunks.push(chunk);
        resolve({ status:reply.statusCode, body:JSON.parse(Buffer.concat(chunks).toString()) });
      } catch (error) { reject(error); }
    });
  });
  upload.write(prefix);
  return { upload, response, finish: bytes => { upload.write(bytes); upload.end(suffix); } };
}

test('Interrupted and stale Pro original uploads discard staging without changing the project', { timeout: 100000 }, async t => {
  const fixture = await nativeFixture(t, 'original-upload-abort');
  const project = await fixture.project('pro');
  const document = join(project.directory, 'document.json');
  const initial = await readFile(document, 'utf8');
  const state = await (await fetch(project.url + project.api + '/state')).json();
  const input = { name:'original.wav', expectedRevision:state.document.revision, expectedBuildId:state.buildId };
  const hasStaging = async () => (await readdir(project.scratch)).some(name => name.startsWith('original-upload-'));
  const interrupted = beginUpload(project, input);
  const disconnected = assert.rejects(interrupted.response);
  try {
    interrupted.upload.write(Buffer.alloc(65536));
    await fixture.until(hasStaging, 'upload is staged');
  } finally { interrupted.upload.destroy(); }
  await disconnected;
  await fixture.until(async () => !await hasStaging(), 'staging removed after disconnect');
  assert.equal(await readFile(document, 'utf8'), initial);

  const sample = join(fixture.root, 'stale.wav');
  const hash = await writeWave(sample, 1, 6000);
  const bytes = await readFile(sample);
  const stale = beginUpload(project, input);
  stale.response.catch(() => {});
  try {
    stale.upload.write(bytes.subarray(0,65536));
    await fixture.until(hasStaging, 'stale upload is still arriving');
    await fixture.run('project','rename','Edited during upload','--project',project.directory);
    const edited = await readFile(document, 'utf8');
    stale.finish(bytes.subarray(65536));
    const refused = await stale.response;
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /Document changed/);
    assert.equal(await readFile(document, 'utf8'), edited);
    assert(!(await readdir(join(project.directory,'.mh','objects'))).includes(hash));
    await fixture.until(async () => !await hasStaging(), 'stale upload discarded');
  } finally { stale.upload.destroy(); }
});
