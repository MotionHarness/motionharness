import { releasePlatforms, selectReleasePlatforms } from './platform.mjs';

export function parseBuildOptions(args, { allowCandidate = true, requireOutput = false, allowPlatforms = false, allowRegistry = false } = {}) {
  let candidate = false, authEnabled = true, outputDirectory, platformIds, registry;
  let skipWorkspaceBuild = false, skipDoctor = false, bundleMedia = false, targetPlatform;
  for (let index = 0; index < args.length; index++) {
    const option = args[index];
    if (option === '--candidate') {
      if (!allowCandidate || candidate) throw new Error('Unsupported or repeated --candidate option');
      candidate = true;
    } else if (option === '--no-auth') {
      if (!authEnabled) throw new Error('Repeated --no-auth option');
      authEnabled = false;
    } else if (option === '--skip-workspace-build') {
      if (skipWorkspaceBuild) throw new Error('Repeated --skip-workspace-build option');
      skipWorkspaceBuild = true;
    } else if (option === '--skip-doctor') {
      if (skipDoctor) throw new Error('Repeated --skip-doctor option');
      skipDoctor = true;
    } else if (option === '--bundle-media') {
      if (bundleMedia) throw new Error('Repeated --bundle-media option');
      bundleMedia = true;
    } else if (option === '--target-platform') {
      const value = args[++index];
      if (targetPlatform !== undefined || !value || !Object.hasOwn(releasePlatforms, value)) {
        throw new Error(`--target-platform requires one of: ${Object.keys(releasePlatforms).join(', ')}`);
      }
      targetPlatform = value;
    } else if (option === '--out') {
      const value = args[++index];
      if (outputDirectory !== undefined || !value || value.startsWith('--')) throw new Error('--out requires one new output directory');
      outputDirectory = value;
    } else if (option === '--platforms' && allowPlatforms) {
      const value = args[++index];
      if (platformIds !== undefined || !value || value.startsWith('--')) throw new Error('--platforms requires one comma-separated platform list');
      platformIds = value.split(',');
    } else if (option === '--registry' && allowRegistry) {
      const value = args[++index];
      if (registry !== undefined || !value || value.startsWith('--')) throw new Error('--registry requires one HTTP or HTTPS registry URL');
      let parsed;
      try { parsed = new URL(value); } catch { throw new Error('--registry requires one HTTP or HTTPS registry URL'); }
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
        throw new Error('--registry must be an HTTP or HTTPS URL without credentials, query or fragment');
      }
      registry = parsed.href;
    } else throw new Error(`Unsupported release option: ${option}`);
  }
  if (requireOutput && outputDirectory === undefined) throw new Error('--out is required');
  return {
    candidate,
    authEnabled,
    outputDirectory,
    ...(skipWorkspaceBuild ? { skipWorkspaceBuild } : {}),
    ...(skipDoctor ? { skipDoctor } : {}),
    ...(bundleMedia ? { bundleMedia } : {}),
    ...(targetPlatform !== undefined ? { targetPlatform } : {}),
    ...(allowPlatforms ? { platforms: selectReleasePlatforms(platformIds) } : {}),
    ...(allowRegistry && registry !== undefined ? { registry } : {}),
  };
}
