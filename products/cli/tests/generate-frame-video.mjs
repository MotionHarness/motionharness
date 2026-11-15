import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

// A deterministic original, generated with the existing encoder. This is media
// test input, not a replacement for the real Element Capture export tests.
const output = resolve(process.argv[2] ?? 'products/cli/tests/fixtures/frame-colors.mp4');
const bundled = await build({ entryPoints: ['packages/renderer/src/mp4-encoder.ts'], bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'FixtureEncoder' });
const server = createServer((request, response) => {
  response.setHeader('Content-Type', request.url === '/encoder.js' ? 'text/javascript' : 'text/html');
  response.end(request.url === '/encoder.js' ? bundled.outputFiles[0].text : '<!doctype html><script src="/encoder.js"></script>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable() });
  const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 120;
    const context = canvas.getContext('2d');
    const encoder = await FixtureEncoder.createMhMp4Encoder(canvas, { fps: 30, quality: 'high', codecs: ['avc'], unsupportedMessage: 'AVC unavailable' });
    for (let frame = 0; frame < 30; frame++) {
      const red = Math.round(frame / 30 * 255); context.fillStyle = `rgb(${red},0,${255 - red})`; context.fillRect(0, 0, 160, 120);
      await encoder.source.add(frame / 30, 1 / 30);
    }
    await encoder.output.finalize(); return [...new Uint8Array(encoder.target.buffer)];
  });
  await writeFile(output, Buffer.from(bytes)); console.log(JSON.stringify({ output, frames: 30, fps: 30, width: 160, height: 120, bytes: bytes.length }));
} finally { await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
