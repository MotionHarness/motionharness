import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPlan } from './workspace.mjs';
test('new workflow schedules semantic composition E2Es after build owners', () => {
  const plan = createPlan('check', ['--capture']);
  assert.equal(plan[0].id, 'turbo');
  assert(plan[0].argv.includes('@motionharness/ui#build'));
  assert(plan[0].argv.includes('@motionharness/ui#typecheck'));
  assert(plan[0].argv.includes('@motionharness/ui#test:run'));
  const config = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).motionharnessWorkspace;
  for (const item of [...config.browser, ...config.capture]) assert(plan.some(task => task.id === item.id));
  assert.equal(plan[0].argv.includes('@motionharness/website#build'), config.members.includes('products/website'));
  assert(!JSON.stringify(plan).includes('build:dev-client'));
  assert(!createPlan('test', ['--suite=shared']).some(task => task.id === 'test:cli'));
  assert(createPlan('test', ['--suite=cli']).some(task => task.id === 'test:cli'));
  assert.throws(() => createPlan('test', ['--suite=unknown']));
});
