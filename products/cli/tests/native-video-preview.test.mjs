import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { access, copyFile, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { PNG } from 'pngjs';
import { execute, nativeFixture } from './native-harness.mjs';

test('optional saved-media playback completes silently without touching a Studio or changing the file', {timeout:90000}, async t=>{
 const f=await nativeFixture(t,'file-playback');
 const file=join(f.root,'encoded <clip> #.mp4');
 await copyFile(new URL('./fixtures/video-original.mp4',import.meta.url),file);
 const before=await readFile(file),project=join(f.root,'no-project');
 const info=await f.run('preview','--file',file,'--check-playback','--project',project);
 assert.equal(info.playback.completed,true);assert.equal(info.playback.started,true);
 assert.equal(info.playback.error,null);assert(info.playback.totalVideoFrames>0);
 assert.equal(info.playback.audioOutput,'suppressed');assert.equal(info.playback.listeningVerified,false);
 assert.equal(info.playback.visualQualityVerified,false);
 assert.deepEqual(await readFile(file),before);
 assert.deepEqual(await readdir(join(project,'.tmp/previews')),[],'temporary browser/page resources are released');
 await assert.rejects(access(f.env.MH_DAEMON_DIR),{code:'ENOENT'});
 await assert.rejects(f.run('preview','--time','0','--output',join(f.root,'frame.png'),'--check-playback'),/--file/);
 const audio=join(f.root,'audio.wav');
 await execute(process.env.MH_FFMPEG??'ffmpeg',['-v','error','-nostdin','-f','lavfi','-i','sine=duration=0.3','-c:a','pcm_s16le',audio],f.env,f.root);
 const audioCheck=await f.run('preview','--file',audio,'--check-playback','--project',project);
 assert.equal(audioCheck.playback.completed,true);assert.equal(audioCheck.playback.totalVideoFrames,0);
 const unsupported=join(f.root,'unsupported.avi');
 await execute(process.env.MH_FFMPEG??'ffmpeg',['-v','error','-nostdin','-f','lavfi','-i','color=c=red:s=64x48:d=0.3','-c:v','mpeg4',unsupported],f.env,f.root);
 await assert.rejects(f.run('preview','--file',unsupported,'--check-playback','--project',project),/Browser could not play this media/);
 assert.deepEqual(await readdir(join(project,'.tmp/previews')),[],'unsupported media also closes its browser');
 const invalidBrowser=join(f.root,'missing-browser');f.env.MH_BROWSER_PATH=invalidBrowser;
 await assert.rejects(f.run('preview','--file',file,'--check-playback','--project',project),/MH_BROWSER_PATH/);
 assert.deepEqual(await readdir(join(project,'.tmp/previews')),[],'failed browser startup releases the scratch directory');
});

test('cancelling a running file playback closes its isolated browser and preserves the media', {timeout:60000,skip:process.platform==='win32'}, async t=>{
  const f=await nativeFixture(t,'file-playback-cancel'),file=join(f.root,'long.wav'),project=join(f.root,'inspection');
  await execute(process.env.MH_FFMPEG??'ffmpeg',['-v','error','-nostdin','-f','lavfi','-i','sine=duration=20','-c:a','pcm_s16le',file],f.env,f.root);
  const original=await readFile(file),scratch=join(project,'.tmp/previews');
  const binary=process.env.MH_NATIVE_TEST_BINARY||fileURLToPath(new URL('../target/debug/MotionHarness',import.meta.url));
  const child=spawn(binary,['preview','--file',file,'--check-playback','--project',project],{env:f.env,stdio:['ignore','pipe','pipe']});
  let stderr='';child.stderr.on('data',chunk=>stderr+=chunk);child.stdout.resume();
  const done=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal}));});
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');await done.catch(()=>{});});
  const endpoint=await f.until(async()=>{
    for(const dir of await readdir(scratch).catch(()=>[]))for(const profile of await readdir(join(scratch,dir)).catch(()=>[])){
      if(!profile.startsWith('chrome-'))continue;
      const lines=await readFile(join(scratch,dir,profile,'DevToolsActivePort'),'utf8').catch(()=>null);
      if(lines){const [port,path]=lines.trim().split('\n');return `ws://127.0.0.1:${port}${path}`;}
    }
  },'inspection browser');
  const observer=await chromium.connectOverCDP(endpoint);t.after(()=>observer.close().catch(()=>{}));
  const page=await f.until(async()=>observer.contexts().flatMap(context=>context.pages()).find(page=>page.url().endsWith('playback.html')),'playback page');
  await page.waitForFunction(()=>window.playbackReceipt?.().started);
  child.kill('SIGINT');const result=await done;
  assert.notEqual(result.code,0);assert.match(stderr,/Media inspection cancelled/);
  assert.deepEqual(await readdir(scratch),[]);assert.deepEqual(await readFile(file),original);
  await assert.rejects(access(f.env.MH_DAEMON_DIR),{code:'ENOENT'});
});

test('saved-audio inspection reads WAV and MP3 without a project or video frames', { timeout: 60000 }, async t => {
  const f = await nativeFixture(t, 'audio-file-preview');
  const wav = join(f.root, 'source music.wav'), mp3 = join(f.root, 'source music.mp3');
  await execute(process.env.MH_FFMPEG ?? 'ffmpeg', ['-v', 'error', '-nostdin',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.8',
    '-ac', '2', '-c:a', 'pcm_s16le', wav], f.env, f.root);
  await execute(process.env.MH_FFMPEG ?? 'ffmpeg', ['-v', 'error', '-nostdin',
    '-i', wav, '-c:a', 'libmp3lame', mp3], f.env, f.root);
  const project = join(f.root, 'not-a-project');
  for (const file of [wav, mp3]) {
    const original = await readFile(file);
    const info = await f.run('preview', '--file', file, '--project', project);
    assert(info.duration >= 0.8 && info.duration < 1);
    assert.equal(info.bytes, original.length);
    assert.equal(info.audio, 'included');
    assert.equal(info.audioStreams[0].sampleRate, 48000);
    assert.equal(info.audioStreams[0].channels, 2);
    assert.equal(info.audioStreams[0].codec, file === wav ? 'pcm_s16le' : 'mp3');
    assert(Number.isFinite(info.audioLevel.meanDb) && info.audioLevel.meanDb <= info.audioLevel.peakDb);
    for (const key of ['width', 'height', 'fps', 'frameCount', 'videoCodec', 'frames', 'directory']) assert.equal(info[key], undefined);
    assert.deepEqual(await readFile(file), original);
  }
  for (const args of [
    ['--time', '0.2', '--output', join(f.root, 'audio.png')],
    ['--times', '[0.2]', '--contact-sheet', '--output-dir', join(f.root, 'audio-frames')],
  ]) {
    await assert.rejects(f.run('preview', '--file', wav, ...args, '--project', project), /audio only; omit --time and --times/);
  }
  const oldEncoder = f.env.MH_FFMPEG;
  f.env.MH_FFMPEG = join(f.root, 'missing-ffmpeg');
  const metadata = await f.run('preview', '--file', wav, '--project', project);
  assert.equal(metadata.duration, 0.8);
  assert.equal(metadata.audioLevel, null, 'metadata remains available without optional level analysis');
  if (oldEncoder === undefined) delete f.env.MH_FFMPEG; else f.env.MH_FFMPEG = oldEncoder;
  for (const path of [project, join(f.root, 'audio.png'), join(f.root, 'audio-frames'), f.env.MH_DAEMON_DIR]) {
    await assert.rejects(access(path), { code: 'ENOENT' });
  }
});

test('saved-video preview reads the encoded file without opening a project', { timeout: 120000 }, async t => {
  const f = await nativeFixture(t, 'video-preview');
  const video = join(f.root, 'encoded video.mp4');
  await execute(process.env.MH_FFMPEG ?? 'ffmpeg', ['-v', 'error', '-nostdin', '-filter_complex_threads', '1',
    '-f', 'lavfi', '-i', 'color=c=red:s=64x48:r=10:d=1',
    '-f', 'lavfi', '-i', 'color=c=blue:s=64x48:r=10:d=1',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map', '[v]', '-map', '2:a',
    '-c:v', 'mpeg4', '-q:v', '2', '-c:a', 'aac', '-threads', '1', video], f.env, f.root);
  const project = join(f.root, 'broken-project');
  // Matroska retains the same streams but does not declare a container frame count.
  const uncounted = join(f.root, 'uncounted.mkv');
  await execute(process.env.MH_FFMPEG ?? 'ffmpeg', ['-v', 'error', '-nostdin', '-i', video,
    '-map', '0', '-c', 'copy', uncounted], f.env, f.root);
  const rotated = [];
  for (const angle of [90, -90, 180]) {
    const file = join(f.root, `rotated-${angle}.mp4`);
    await execute(process.env.MH_FFMPEG ?? 'ffmpeg', ['-v', 'error', '-nostdin', '-display_rotation', String(angle),
      '-i', video, '-map', '0', '-c', 'copy', file], f.env, f.root);
    rotated.push({file, angle, width:angle===180 ? 64 : 48, height:angle===180 ? 48 : 64});
  }
  await mkdir(project);
  await writeFile(join(project, 'mh.json'), 'invalid project configuration');
  const preview = (...args) => f.run('preview', '--file', video, ...args, '--project', project);

  const oldEncoder = f.env.MH_FFMPEG;
  f.env.MH_FFMPEG = join(f.root, 'missing-ffmpeg');
  const info = await preview();
  const unknownCount = await f.run('preview', '--file', uncounted, '--project', project);
  for (const rotation of rotated) {
    const details = await f.run('preview', '--file', rotation.file, '--project', project);
    assert.equal(details.encodedWidth, 64); assert.equal(details.encodedHeight, 48);
    assert.equal(details.width, rotation.width); assert.equal(details.height, rotation.height);
    assert.equal(details.rotation, (rotation.angle+360)%360);
  }
  if (oldEncoder === undefined) delete f.env.MH_FFMPEG; else f.env.MH_FFMPEG = oldEncoder;
  assert.equal(info.width, 64); assert.equal(info.height, 48); assert.equal(info.fps, 10);
  assert.equal(info.duration, 2); assert.equal(info.audio, 'included');
  assert.equal(info.frameCount, 20); assert.equal(info.bytes, (await stat(video)).size);
  assert.equal(unknownCount.frameCount, null); assert.equal(unknownCount.bytes, (await stat(uncounted)).size);
  assert.equal(info.audioStreams[0].channels, 1); assert.equal(info.audioStreams[0].sampleRate, 48000);
  assert.equal(info.frames, undefined);
  assert.equal(info.audioLevel, null, 'audio levels are optional when FFmpeg is unavailable');
  await assert.rejects(access(join(project, '.tmp')), { code: 'ENOENT' });

  for (const rotation of rotated) {
    const output = join(f.root, `rotated-${rotation.angle}.png`);
    const image = await f.run('preview', '--file', rotation.file, '--time', '0.2', '--output', output, '--project', project);
    const decoded = PNG.sync.read(await readFile(output));
    assert.equal(image.width, rotation.width); assert.equal(image.height, rotation.height);
    assert.equal(decoded.width, image.width); assert.equal(decoded.height, image.height);
  }
  const manifestOf = async receipt => {
    for (const key of ['manifest', 'requestedTimes']) assert.equal(receipt[key], undefined);
    const directory = resolve(receipt.directory), manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'));
    assert.deepEqual(receipt.frames, manifest.frames.map(frame => ({ time: frame.time, file: basename(frame.output) })));
    if (receipt.contactSheet) assert.equal(join(directory, receipt.contactSheet), manifest.contactSheet.output);
    return manifest;
  };
  const rotationBatch = await manifestOf(await f.run('preview', '--file', rotated[0].file, '--times', '[0.2,1.2]', '--contact-sheet', '--project', project));
  for (const frame of rotationBatch.frames) {
    const decoded = PNG.sync.read(await readFile(frame.output));
    assert.equal(frame.width, decoded.width); assert.equal(frame.height, decoded.height);
    assert.equal(frame.width, 48); assert.equal(frame.height, 64);
  }
  const rotatedSheet = PNG.sync.read(await readFile(rotationBatch.contactSheet.output));
  assert.equal(rotationBatch.contactSheet.width, rotatedSheet.width);
  assert.equal(rotationBatch.contactSheet.height, rotatedSheet.height);

  const single = join(f.root, 'single.png');
  await preview('--time', '0.2', '--output', single);
  const directory = join(f.root, 'frames');
  const brief = await preview('--times', '[1.2,0.2,1.2]', '--contact-sheet', '--columns', '2', '--output-dir', directory);
  assert.equal(brief.complete, true); assert.equal(brief.fps, 10);
  assert(Number.isFinite(brief.audioLevel.peakDb) && brief.audioLevel.meanDb <= brief.audioLevel.peakDb, 'the sine track reports its level');
  const receipt = await manifestOf(brief);
  assert.deepEqual(receipt.requestedTimes, [1.2, 0.2, 1.2]);
  assert.equal(receipt.manifest, join(directory, 'manifest.json'));
  const pixel = async file => {
    const image = PNG.sync.read(await readFile(file));
    return [...image.data.subarray((10 * image.width + 10) * 4, (10 * image.width + 10) * 4 + 3)];
  };
  assert((await pixel(single))[0] > 240);
  assert((await pixel(receipt.frames[0].output))[2] > 240);
  assert((await pixel(receipt.frames[1].output))[0] > 240);
  assert.deepEqual(await readFile(receipt.frames[0].output), await readFile(receipt.frames[2].output));
  const sheet = PNG.sync.read(await readFile(receipt.contactSheet.output));
  assert.equal(sheet.width, 960); assert.equal(sheet.height, 784);
  // The white label strip contains dark time text, above the decoded frame.
  let dark = 0;
  for (let y = 0; y < 32; y++) for (let x = 0; x < 120; x++) {
    const i = (y * sheet.width + x) * 4;
    if (sheet.data[i] < 80 && sheet.data[i + 1] < 80 && sheet.data[i + 2] < 80) dark++;
  }
  assert(dark > 20);
  const singleSheet = await manifestOf(await preview('--times', '[0.2]', '--contact-sheet'));
  assert.equal(PNG.sync.read(await readFile(singleSheet.contactSheet.output)).width, 480);

  const partial = join(f.root, 'partial');
  await assert.rejects(preview('--times', '[0.2,1.99]', '--contact-sheet', '--output-dir', partial), /No decoded video frame/);
  const incomplete = JSON.parse(await readFile(join(partial, 'manifest.json'), 'utf8'));
  assert.equal(incomplete.complete, false); assert.equal(incomplete.frames.length, 1);
  await assert.rejects(access(join(partial, 'contact-sheet.png')), { code: 'ENOENT' });

  const protectedFrame = await readFile(single);
  await assert.rejects(preview('--time', '1.2', '--output', single), /choose a new output path/);
  assert.deepEqual(await readFile(single), protectedFrame);
  await assert.rejects(preview('--times', '[0.2]', '--output-dir', directory), /already exists/);
  for (const times of ['[]', '[0,-1]', '[2]', '[null]', 'oops', '[1,3]']) {
    const invalid = join(f.root, 'invalid-frames');
    await assert.rejects(preview('--times', times, '--output-dir', invalid));
    await assert.rejects(access(invalid), { code: 'ENOENT' });
  }
  for (const args of [['--contact-sheet'], ['--time', '0.2'], ['--output', single]]) await assert.rejects(preview(...args));
  const corrupt = join(f.root, 'corrupt.mp4'); await writeFile(corrupt, 'broken');
  await assert.rejects(f.run('preview', '--file', corrupt), /ffprobe[\s\S]*failed/);
  const oldProbe = f.env.MH_FFPROBE;
  f.env.MH_FFPROBE = join(f.root, 'missing-ffprobe');
  await assert.rejects(preview(), /MH_FFPROBE/);
  if (oldProbe === undefined) delete f.env.MH_FFPROBE; else f.env.MH_FFPROBE = oldProbe;
  assert.equal((await f.run('daemon', 'status')).running, false);
});
