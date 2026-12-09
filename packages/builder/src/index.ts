export { buildReactComposition, type ExposedModule, type ReactCompositionBuild } from './composition.js';
export { buildCompositionPlatform } from './composition-platform.js';
export { buildStandardProject } from './standard.js';
export {
  BUILD_ARTIFACT_VERSION,
  RUNTIME_ENTRY_VERSION,
  VITE_BUILDER_VERSION,
  buildSceneArtifact,
  computeProjectSourceHash,
  verifyProjectSdkCompatibility,
} from './artifact.js';
