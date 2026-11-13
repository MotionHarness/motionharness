import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { nativeFixture } from './native-harness.mjs';

test('saved projects reopen after incomplete configuration and restore checkpoints without losing unfinished work', { timeout: 180000 }, async t => {
  const f = await nativeFixture(t, 'config-recovery');
  for (const projectType of ['standard', 'pro']) {
    const directory = join(f.root, projectType);
    if (projectType === 'standard') {
      await f.run('new', directory);
      await f.run('open', directory);
    } else await f.project(projectType);
    const originalConfig = await readFile(join(directory, 'mh.json'), 'utf8');
    const checkpoint = (await f.run('checkpoint', 'create', 'Runnable version', '--project', directory)).checkpoint;
    const failures = projectType === 'standard' ? ['mh.json'] : ['mh.json', 'package.json'];
    for (const filename of failures) {
      await f.run('close', directory);
      const incomplete = '{"unfinished":';
      await writeFile(join(directory, filename), incomplete);
      await f.run('open', directory);
      const state = await f.run('inspect', '--view', 'full', '--project', directory);
      assert.equal(state.projectType, projectType);
      assert.equal(state.sourceCurrent, false);
      assert.match(state.error, /JSON|EOF|parse|expected/i);
      assert.equal(await readFile(join(directory, filename), 'utf8'), incomplete);
      assert.equal(state.history.entries[0].id, checkpoint.id);
      await assert.rejects(f.run('checkpoint', 'create', 'Do not bless recovery', '--project', directory), /current|runnable|source/i);
      const restored = await f.run('checkpoint', 'restore', checkpoint.id, '--project', directory);
      assert.equal(restored.state.sourceCurrent, true);
      assert.equal(await readFile(join(directory, 'mh.json'), 'utf8'), originalConfig);
      const recovery = join(f.root, `${projectType}-${filename}-unfinished`);
      await f.run('checkpoint', 'recover-work', recovery, '--project', directory);
      assert.equal(await readFile(join(recovery, filename), 'utf8'), incomplete);
    }
  }
});
