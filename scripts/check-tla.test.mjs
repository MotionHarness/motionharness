import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkResult, expectedViolation } from './check-tla.mjs';

test('negative controls require the intended violation and reject tool failures', () => {
  const expected = expectedViolation('\\* @expected-invariant NoStaleCommit\nINVARIANT NoStaleCommit');
  assert.deepEqual(expected, { kind: 'invariant', name: 'NoStaleCommit' });
  const output = 'Error: Invariant NoStaleCommit is violated.';
  assert.equal(checkResult({ code: 12, output }, expected), true);
  for (const code of [0, 11, 13, 14, 75, 150, 151, 153]) assert.equal(checkResult({ code, output }, expected), false);
  assert.equal(checkResult({ code: 12, output: 'Invariant TypeOK is violated.' }, expected), false);
  assert.equal(checkResult({ code: 12, output, timedOut: true }, expected), false);
  assert.equal(checkResult({ code: 12, output, signal: 'SIGKILL' }, expected), false);
});

test('temporal negative controls identify exactly one checked temporal property', () => {
  const config = '\\* @expected-temporal EventuallyUnlocked\nSPECIFICATION Spec\nPROPERTY EventuallyUnlocked\nINVARIANT TypeOK';
  const expected = expectedViolation(config);
  assert.deepEqual(expected, { kind: 'temporal', name: 'EventuallyUnlocked' });
  assert.equal(checkResult({ code: 13, output: 'Error: Temporal properties were violated.' }, expected), true);
  assert.equal(checkResult({ code: 77, output: 'Error: Temporal properties were violated.' }, expected), false);
  assert.throws(() => expectedViolation(config.replace('PROPERTY EventuallyUnlocked', 'PROPERTIES EventuallyUnlocked AnotherProperty')));
  assert.throws(() => expectedViolation(config.replace('PROPERTY EventuallyUnlocked', 'PROPERTY SomethingElse')));
  assert.throws(() => expectedViolation(config + '\n\\* @expected-invariant TypeOK'));
});

test('normal checks require both a successful exit and completed model checking', () => {
  assert.equal(expectedViolation('SPECIFICATION Spec\nINVARIANT TypeOK'), undefined);
  const output = 'Model checking completed. No error has been found.';
  assert.equal(checkResult({ code: 0, output }), true);
  assert.equal(checkResult({ code: 0, output: 'Parsing completed' }), false);
  assert.equal(checkResult({ code: 12, output }), false);
  assert.equal(checkResult({ code: 0, output, timedOut: true }), false);
});
