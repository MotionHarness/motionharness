export { repositoryUrl } from '../../../scripts/repository.mjs';

export const releasePlatforms=Object.freeze({
  'darwin-arm64': {os:'darwin',cpu:'arm64',target:'aarch64-apple-darwin',filename:'MotionHarness-darwin-arm64',binary:'MotionHarness',sceneBuilderLibrary:'libmh_scene_builder.dylib',typecheckerPackage:'@typescript/typescript-darwin-arm64',typecheckerBinary:'tsc',description:'macOS arm64'},
  'darwin-x64': {os:'darwin',cpu:'x64',target:'x86_64-apple-darwin',filename:'MotionHarness-darwin-x64',binary:'MotionHarness',sceneBuilderLibrary:'libmh_scene_builder.dylib',typecheckerPackage:'@typescript/typescript-darwin-x64',typecheckerBinary:'tsc',description:'macOS Intel x64'},
  'win32-x64': {os:'win32',cpu:'x64',target:'x86_64-pc-windows-msvc',filename:'MotionHarness-win32-x64.exe',binary:'MotionHarness.exe',sceneBuilderLibrary:'mh_scene_builder.dll',typecheckerPackage:'@typescript/typescript-win32-x64',typecheckerBinary:'tsc.exe',description:'Windows x64'},
  'linux-x64': {os:'linux',cpu:'x64',libc:'glibc',target:'x86_64-unknown-linux-gnu',filename:'MotionHarness-linux-x64',binary:'MotionHarness',sceneBuilderLibrary:'libmh_scene_builder.so',typecheckerPackage:'@typescript/typescript-linux-x64',typecheckerBinary:'tsc',description:'Linux x64 (glibc)'},
  'linux-arm64': {os:'linux',cpu:'arm64',libc:'glibc',target:'aarch64-unknown-linux-gnu',filename:'MotionHarness-linux-arm64',binary:'MotionHarness',sceneBuilderLibrary:'libmh_scene_builder.so',typecheckerPackage:'@typescript/typescript-linux-arm64',typecheckerBinary:'tsc',description:'Linux arm64 (glibc)'},
});
export function releasePlatform(os=process.platform,cpu=process.arch) {
  const platform=releasePlatforms[`${os}-${cpu}`];
  if (!platform) throw new Error(`Unsupported CLI release platform: ${os}-${cpu}`);
  return platform;
}

export function assertNativeArchitecture(bytes, { os, cpu }) {
  if (os === 'win32') {
    const pe = bytes.length >= 64 ? bytes.readUInt32LE(0x3c) : -1;
    if (pe < 64 || pe + 26 > bytes.length || bytes.readUInt16LE(0) !== 0x5a4d || bytes.readUInt32LE(pe) !== 0x4550 || bytes.readUInt16LE(pe + 4) !== 0x8664 || bytes.readUInt16LE(pe + 24) !== 0x20b) {
      throw new Error('The CLI is not an actual x64 PE executable');
    }
  } else if (os === 'linux') {
    const machine = cpu === 'arm64' ? 183 : 62;
    if (bytes.length < 64 || bytes.readUInt32BE(0) !== 0x7f454c46 || bytes[4] !== 2 || bytes[5] !== 1 || ![2, 3].includes(bytes.readUInt16LE(16)) || bytes.readUInt16LE(18) !== machine) {
      throw new Error(`The CLI is not an actual ${cpu} ELF executable`);
    }
  } else {
    const type = cpu === 'arm64' ? 0x0100000c : 0x01000007;
    if (bytes.length < 8 || bytes.readUInt32LE(0) !== 0xfeedfacf || bytes.readUInt32LE(4) !== type) {
      throw new Error(`The CLI is not an actual ${cpu} Mach-O executable`);
    }
  }
}

export function selectReleasePlatforms(ids = Object.keys(releasePlatforms), requiredPlatform) {
  const supported = Object.keys(releasePlatforms);
  if (!Array.isArray(ids) || ids.length === 0 || ids.some(id => !supported.includes(id))) {
    throw new Error(`--platforms requires a comma-separated selection from: ${supported.join(', ')}.`);
  }
  if (new Set(ids).size !== ids.length) throw new Error('--platforms must not repeat a platform');
  if (requiredPlatform && !ids.includes(requiredPlatform)) {
    throw new Error(`The built platform ${requiredPlatform} must be included in --platforms. Build on a selected platform's machine.`);
  }
  return supported.filter(id => ids.includes(id));
}
