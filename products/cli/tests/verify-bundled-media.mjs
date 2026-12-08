import { spawn } from 'node:child_process';
import { resolve, join } from 'node:path';
import { mkdir, readFile } from 'node:fs/promises';

const [binary, proof] = process.argv.slice(2);
if (!binary || !proof) throw new Error('Usage: node verify-bundled-media.mjs <mh-binary> <proof-directory>');
const root = resolve(proof), executable = resolve(binary);
await mkdir(root, { recursive: true });
const env = { ...process.env, MH_CACHE_DIR: join(root, 'cache'), MH_TELEMETRY_DATA_DIR: join(root, 'telemetry'), MH_TELEMETRY_ENDPOINT: '', MH_NO_BROWSER: '1' };
delete env.MH_FFMPEG; delete env.MH_FFPROBE;
function run(program, args, capture = false) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { env, windowsHide: true, stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'] });
    let output = '';
    if (capture) child.stdout.on('data', bytes => output += bytes);
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve(output) : reject(new Error(`${program} failed (${code})`)));
  });
}
const doctor = JSON.parse(await run(executable, ['doctor', '--output-format', 'json'], true));
if (doctor.resources?.source !== 'embedded' || doctor.cli?.identityError) throw new Error('Media validation requires a healthy embedded native package');
const resources = doctor.resources.root;
const sourcesDir = doctor.mediaTools?.sources ?? join(resources, 'licenses/media');
const metadata = JSON.parse(await readFile(join(sourcesDir, 'build.json'), 'utf8'));
if (!metadata.license.includes('GNU General Public License') || metadata.license.includes('Lesser General Public License')) throw new Error('Unexpected media license');
Object.assign(env, {
  MH_NATIVE_TEST_BINARY: executable,
  MH_NATIVE_TEST_DIAGNOSTICS_DIR: join(root,'diagnostics'),
  MH_NATIVE_TEST_SDK: join(resources, 'node/sdk-candidate.tgz'),
  MH_NATIVE_TEST_CLI_PACKAGE: join(resources, 'package.json'),
  MH_BUNDLED_FFMPEG: doctor.mediaTools.ffmpeg, MH_BUNDLED_FFPROBE: doctor.mediaTools.ffprobe,
  MH_FFMPEG: doctor.mediaTools.ffmpeg, MH_FFPROBE: doctor.mediaTools.ffprobe,
  SWIFT_MODULECACHE_PATH: join(root, 'swift-cache'), CLANG_MODULE_CACHE_PATH: join(root, 'clang-cache'),
});
await run(process.execPath, ['--test', '--test-concurrency=1', ...(process.env.MH_MEDIA_TEST_FOCUS==='format-picker'?['--test-name-pattern=Studio exposes the format picker']:[]), ...['native-http-bodies', 'native-audio', 'native-bundled-encoders', 'native-export-formats', 'native-prores'].map(name => `products/cli/tests/${name}.test.mjs`)]);
