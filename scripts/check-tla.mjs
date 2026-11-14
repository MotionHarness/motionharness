import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const specifications = join(root, 'specs/tla');
const version = '1.7.4';
const checksum = '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88';
const download = `https://github.com/tlaplus/tlaplus/releases/download/v${version}/tla2tools.jar`;

/** Negative controls must fail on the intended property, not on syntax or tooling. */
export function expectedViolation(config) {
  const annotations = [...config.matchAll(/^\\\* @expected-(invariant|temporal) ([A-Za-z][A-Za-z0-9_]*)\s*$/gm)];
  if (annotations.length > 1) throw new Error('Each negative control must identify exactly one expected violation');
  if (!annotations.length) return undefined;
  const [, kind, name] = annotations[0];
  if (kind === 'temporal') {
    const clean = config.replace(/\\\*[^\n]*/g, '');
    const blocks = [...clean.matchAll(/\bPROPERT(?:Y|IES)\b([\s\S]*?)(?=\b(?:CONSTANTS?|INVARIANTS?|INIT|NEXT|SPECIFICATION|CHECK_DEADLOCK|SYMMETRY|CONSTRAINTS?|VIEW|ALIAS|POSTCONDITION)\b|$)/g)];
    const properties = blocks.flatMap(block => block[1].trim().split(/\s+/)).filter(Boolean);
    if (properties.length !== 1 || properties[0] !== name) throw new Error(`Temporal negative control must check only PROPERTY ${name}`);
  }
  return { kind, name };
}

export function checkResult({ code, signal, timedOut, output }, expected) {
  if (timedOut || signal) return false;
  if (!expected) return code === 0 && output.includes('Model checking completed. No error has been found.');
  if (expected.kind === 'invariant') return code === 12 && output.includes(`Invariant ${expected.name} is violated`);
  return code === 13 && output.includes('Temporal properties were violated');
}

async function toolJar() {
  const directory = join(root, '.tmp/tla-tools');
  await mkdir(directory, { recursive: true });
  const jar = join(directory, `tla2tools-${version}.jar`);
  const valid = bytes => createHash('sha256').update(bytes).digest('hex') === checksum;
  try {
    if (!valid(await readFile(jar))) throw new Error(`TLC checksum mismatch: remove ${jar} and retry`);
    return jar;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  console.log(`Downloading pinned TLA+ tools ${version} into .tmp/tla-tools`);
  const response = await fetch(download, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`TLC download failed: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!valid(bytes)) throw new Error('Downloaded TLC checksum does not match the pinned release');
  const temporary = `${jar}.${process.pid}.pending`;
  try { await writeFile(temporary, bytes, { flag: 'wx' }); await rename(temporary, jar); }
  finally { await rm(temporary, { force: true }); }
  return jar;
}

function javaExecutable() {
  const candidates = process.env.TLA_JAVA ? [process.env.TLA_JAVA] : [
    ...(process.env.JAVA_HOME ? [join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')] : []),
    'java',
    ...(process.platform === 'darwin' ? ['/opt/homebrew/opt/openjdk@17/bin/java', '/opt/homebrew/opt/openjdk/bin/java', '/usr/local/opt/openjdk@17/bin/java'] : []),
  ];
  for (const candidate of candidates) {
    if (spawnSync(candidate, ['-version'], { timeout: 5000, stdio: 'ignore' }).status === 0) return candidate;
  }
  throw new Error('Java runtime unavailable. Install Java 17+ or set TLA_JAVA to its executable path.');
}

function run(java, args, cwd, timeoutMs) {
  return new Promise((resolveResult, reject) => {
    let output = '', timedOut = false;
    const child = spawn(java, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', data => { output += data; });
    child.stderr.on('data', data => { output += data; });
    const timeout = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.once('close', (code, signal) => { clearTimeout(timeout); resolveResult({ code, signal, timedOut, output }); });
  });
}

export async function main(args = process.argv.slice(2)) {
  const files = (await readdir(specifications)).sort();
  const modules = files.filter(name => name.endsWith('.tla')).map(name => name.slice(0, -4));
  if (args.includes('--list')) {
    if (args.length !== 1) throw new Error('--list does not accept module names');
    console.log(modules.join('\n')); return;
  }
  for (const name of args) if (!modules.includes(name)) throw new Error(`Unknown TLA+ model ${name}. Use --list.`);
  const selected = args.length ? [...new Set(args)] : modules;
  if (!selected.length) throw new Error('No TLA+ models found');
  const timeoutMs = Number(process.env.TLA_TIMEOUT_MS ?? 180_000);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error('TLA_TIMEOUT_MS must be a positive integer');
  const java = javaExecutable(), jar = await toolJar();
  const directory = join(root, '.tmp/tla-review/runs');
  await mkdir(directory, { recursive: true });
  const report = await mkdtemp(join(directory, 'check-'));
  const checks = [];
  for (const module of selected) {
    const configs = files.filter(name => name === `${module}.cfg` || name.startsWith(`${module}.`) && name.endsWith('.cfg'));
    if (!configs.includes(`${module}.cfg`)) throw new Error(`${module} needs a normal ${module}.cfg`);
    for (const config of configs) {
      const expected = expectedViolation(await readFile(join(specifications, config), 'utf8'));
      if (config === `${module}.cfg` && expected) throw new Error(`${module}.cfg must be a positive model check`);
      checks.push({ module, config, expected });
    }
  }
  const jobs = Number(process.env.TLA_JOBS ?? Math.max(1, Math.min(availableParallelism(), Math.floor(totalmem() / 2 ** 31))));
  if (!Number.isSafeInteger(jobs) || jobs < 1) throw new Error('TLA_JOBS must be a positive integer');
  // Positive checks explore complete state spaces; named positive variants
  // usually widen the bounds (StandardAudioLayout.restore dominates), so
  // they start first and the short negative controls fill the other workers.
  const variant = check => !check.expected && check.config !== `${check.module}.cfg`;
  const queue = [...checks.filter(variant), ...checks.filter(check => !check.expected && !variant(check)), ...checks.filter(check => check.expected)];
  let failed = false, checked = 0;
  const worker = async () => {
    for (let check = queue.shift(); check; check = queue.shift()) {
      const { module, config, expected } = check;
      const work = join(report, config.slice(0, -4));
      await mkdir(work);
      // TLC can generate trace modules beside its input. Run copies in .tmp so
      // failures never leave generated files in the specification directory.
      for (const file of files.filter(name => name.endsWith('.tla'))) await copyFile(join(specifications, file), join(work, file));
      await copyFile(join(specifications, config), join(work, config));
      const result = await run(java, ['-XX:+UseParallelGC', '-Xmx1g', `-Djava.io.tmpdir=${work}`,
        '-cp', jar, 'tlc2.TLC', '-workers', '1', '-fp', '0', '-metadir', join(work, 'states'),
        '-config', config, `${module}.tla`], work, timeoutMs);
      await writeFile(join(work, 'tlc.log'), result.output);
      const success = checkResult(result, expected);
      const states = result.output.match(/([\d,]+) states generated, ([\d,]+) distinct states found/);
      console.log(`${success ? 'PASS' : 'FAIL'} ${config}${expected ? ` (expected ${expected.name} counterexample)` : ''}${states ? `: ${states[2]} states` : ''}`);
      if (!success) { failed = true; console.error(result.timedOut ? `Timed out after ${timeoutMs} ms` : result.output.slice(-5000)); }
      checked++;
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, worker));
  console.log(`${checked} checks with ${jobs} parallel TLC processes; logs: ${report}`);
  if (failed) throw new Error('TLA+ checks failed; inspect the local logs');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
