import { createHash } from 'node:crypto';
import { chmod, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const component = fileURLToPath(new URL('../../../../packages/bridge/davinci', import.meta.url));

// Fixtures contain inert native resources and always install into disposable
// directories. These files must never launch a native app or authorization flow.
export async function completePackageFixture(directory, label = 'fixture') {
  const manifest = JSON.parse(await readFile(join(component, 'bridge-manifest.json'), 'utf8'));
  for (const entry of manifest.files) {
    await mkdir(dirname(join(directory, entry.path)), { recursive: true });
    await copyFile(join(component, entry.path), join(directory, entry.path));
  }
  const helper = `#!/bin/sh\n# ${label}\nexit 91\n`;
  const resources = [
    ['resources/MotionHarnessBridge.app/Contents/MacOS/MotionHarnessBridge', helper, true],
    ['resources/MotionHarnessBridge.app/Contents/Info.plist', '<plist><dict/></plist>\n', false],
    ['resources/HotionHarness.ofx.bundle/Contents/MacOS/HotionHarness.ofx', `inert OFX ${label}\n`, true],
    ['resources/HotionHarness.ofx.bundle/Contents/Info.plist', '<plist><dict/></plist>\n', false],
    ['resources/MotionHarnessInstall', '#!/bin/sh\nexit 91\n', true],
  ];
  for (const [path, bytes, executable] of resources) {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), bytes);
    await chmod(join(directory, path), executable ? 0o755 : 0o644);
    manifest.files = manifest.files.filter(entry => entry.path !== path);
    manifest.files.push({ path, sha256: createHash('sha256').update(bytes).digest('hex'), executable });
  }
  await writeFile(join(directory, 'bridge-manifest.json'), JSON.stringify(manifest));
  return manifest;
}
