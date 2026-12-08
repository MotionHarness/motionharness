import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseBuildOptions } from './build-options.mjs';
import { selectReleasePlatforms } from './platform.mjs';

test('native builds enable auth by default and accept an explicit build-only opt-out', () => {
  assert.deepEqual(parseBuildOptions([]), { candidate: false, authEnabled: true, outputDirectory: undefined });
  for (const args of [['--no-auth', '--candidate', '--out', '.tmp/no-auth'], ['--out', '.tmp/no-auth', '--candidate', '--no-auth']]) {
    assert.deepEqual(parseBuildOptions(args), { candidate: true, authEnabled: false, outputDirectory: '.tmp/no-auth' });
  }
});

test('npm assembly accepts no-auth while preserving its public-build and output requirements', () => {
  const options = { allowCandidate: false, requireOutput: true };
  assert.equal(parseBuildOptions(['--no-auth', '--out', '.tmp/npm'], options).authEnabled, false);
  assert.equal(parseBuildOptions(['--out', '.tmp/npm'], options).authEnabled, true);
  assert.throws(() => parseBuildOptions(['--candidate', '--out', '.tmp/npm'], options), /--candidate/);
  assert.throws(() => parseBuildOptions(['--no-auth'], options), /--out is required/);
});

test('malformed build switches fail before assembly begins', () => {
  for (const args of [['--auth'], ['--no-auth', '--no-auth'], ['--candidate', '--candidate'], ['--out'], ['--out', '--no-auth'], ['--out', 'one', '--out', 'two'], ['unexpected']]) {
    assert.throws(() => parseBuildOptions(args), Error);
  }
});

test('npm releases default to all platforms and can select one native platform', () => {
  const options = { requireOutput: true, allowPlatforms: true };
  const args = ['--out', '.tmp/npm'];
  const supported = ['darwin-arm64', 'darwin-x64', 'win32-x64', 'linux-x64', 'linux-arm64'];
  assert.deepEqual(parseBuildOptions(args, options).platforms, supported);
  for (const id of supported) {
    assert.deepEqual(parseBuildOptions([...args, '--platforms', id], options).platforms, [id]);
  }
  assert.deepEqual(parseBuildOptions([...args, '--platforms', 'win32-x64,darwin-arm64'], options).platforms, ['darwin-arm64', 'win32-x64']);
  assert.throws(() => parseBuildOptions([...args, '--platforms', 'darwin-arm64']), /Unsupported release option/);
});

test('invalid platform selections and builds on an omitted platform fail before assembly', () => {
  const options = { allowPlatforms: true };
  for (const args of [['--platforms'], ['--platforms', '--out'], ['--platforms', 'linux-riscv64'], ['--platforms', 'darwin-arm64,'], ['--platforms', 'darwin-arm64,darwin-arm64'], ['--platforms', 'darwin-arm64', '--platforms', 'win32-x64']]) {
    assert.throws(() => parseBuildOptions(args, options), /--platforms/);
  }
  assert.throws(() => selectReleasePlatforms(['darwin-arm64'], 'win32-x64'), /built platform win32-x64 must be included/);
  assert.throws(() => selectReleasePlatforms(['win32-x64'], 'darwin-arm64'), /built platform darwin-arm64 must be included/);
});

test('npm assembly validates optional custom publish registries', () => {
  const options = { requireOutput: true, allowRegistry: true };
  assert.equal(parseBuildOptions(['--out', '.tmp/npm', '--registry', 'http://127.0.0.1:4873'], options).registry, 'http://127.0.0.1:4873/');
  assert.equal(parseBuildOptions(['--out', '.tmp/npm'], options).registry, undefined);
  for (const args of [
    ['--out', '.tmp/npm', '--registry'],
    ['--out', '.tmp/npm', '--registry', 'ftp://example.com'],
    ['--out', '.tmp/npm', '--registry', 'http://user:pass@127.0.0.1:4873'],
    ['--out', '.tmp/npm', '--registry', 'http://127.0.0.1:4873?a=1'],
    ['--out', '.tmp/npm', '--registry', 'http://a:1', '--registry', 'http://b:2'],
  ]) {
    assert.throws(() => parseBuildOptions(args, options), /--registry/);
  }
  assert.throws(() => parseBuildOptions(['--out', '.tmp/npm', '--registry', 'http://127.0.0.1:4873'], { requireOutput: true }), /Unsupported release option/);
});

test('build options support pipeline acceleration flags and target-platform cross-compilation', () => {
  assert.deepEqual(
    parseBuildOptions(['--skip-workspace-build', '--skip-doctor', '--bundle-media', '--target-platform', 'darwin-x64', '--out', '.tmp/cross']),
    {
      candidate: false,
      authEnabled: true,
      outputDirectory: '.tmp/cross',
      skipWorkspaceBuild: true,
      skipDoctor: true,
      bundleMedia: true,
      targetPlatform: 'darwin-x64',
    },
  );
  for (const args of [
    ['--skip-workspace-build', '--skip-workspace-build'],
    ['--skip-doctor', '--skip-doctor'],
    ['--bundle-media', '--bundle-media'],
    ['--target-platform'],
    ['--target-platform', 'linux-riscv64'],
    ['--target-platform', 'darwin-x64', '--target-platform', 'darwin-arm64'],
  ]) {
    assert.throws(() => parseBuildOptions(args), Error);
  }
});
