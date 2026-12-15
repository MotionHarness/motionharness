import { packSdk } from './sdk-package-fixture.mjs';
import { spawn } from './verification-process.mjs';
import { cp, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./native-verification-driver.mjs', import.meta.url));
const temporary = join(tmpdir(), `mh-verifier-${process.pid}`);
const env = { ...process.env, MH_DAEMON_DIR: join(temporary, 'daemon'), MH_TELEMETRY_DATA_DIR: join(temporary, 'telemetry'), MH_TELEMETRY_ENDPOINT: '', MH_DEVICE_LIBRARY_PATH: process.env.MH_DEVICE_LIBRARY_PATH ?? join(temporary, 'device-assets') };

export function createVerifier() {
  let host;

  function command(program, args, cwd = process.cwd(), customEnv = env) {
    return new Promise((resolve, reject) => {
      const child = spawn(program, args, { cwd, env: customEnv, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      child.stdout.on('data', value => output += value);
      child.stderr.on('data', value => output += value);
      child.once('error', reject);
      child.once('exit', code => code === 0 ? resolve(output) : reject(new Error(output)));
    });
  }

  const run = async args => JSON.parse(await command(process.execPath, [cli, ...args]));

  async function prepareProject(root, project) {
    const sdkTarball = await packSdk(root);
    await run(["new", project, '--type', 'pro', '--sdk', 'file:./vendor/mh-sdk.tgz', "--no-install"]);
    await mkdir(join(project, 'vendor'));
    await cp(sdkTarball, join(project, 'vendor/mh-sdk.tgz'));
    await command('pnpm', ['install', '--ignore-workspace', '--ignore-scripts'], project);
  }

  async function until(check, label, timeout = 60000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 75));
    }
    throw new Error(`Timed out: ${label}`);
  }

  async function launch(directory) {
    host = spawn(process.execPath, [cli, "open", directory], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    host.stdout.on('data', value => output += value);
    host.stderr.on('data', value => output += value);
    let session;
    await until(() => {
      if (host.exitCode !== null) throw new Error(output);
      const line = output.split('\n').find(value => value.startsWith('{') && value.includes('project-opened'));
      if (line) {
        session = JSON.parse(line);
        return true;
      }
    }, 'host ready');
    return session;
  }

  async function stop() {
    if (!host || host.exitCode !== null) return;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        host.kill('SIGKILL');
        reject(new Error('Shutdown timeout'));
      }, 20000);
      host.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      host.kill('SIGTERM');
    });
  }

  return { command, run, prepareProject, until, launch, stop };
}
