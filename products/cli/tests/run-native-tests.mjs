import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { run } from '../../../scripts/pnpm-process.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const tests = (await readdir(new URL('./', import.meta.url))).filter(name => name.startsWith('native-') && name.endsWith('.test.mjs')).sort();
await run(process.execPath, ['--test', '--test-concurrency=1', ...tests.map(name => `tests/${name}`), 'tests/sdk-reference.test.mjs', 'tests/telemetry.test.mjs'], { cwd: root });
