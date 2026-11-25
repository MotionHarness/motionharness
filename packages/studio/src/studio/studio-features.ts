import { createContext, useContext } from 'react';

/** Optional authoring capabilities supplied by the embedding product. */
export interface StudioFeatures {
  /** Video export: action, status and settings. */
  readonly export: boolean;
  /** Creating and restoring Checkpoints. Session edit history stays available. */
  readonly checkpoints: boolean;
  /** Importing, replacing and choosing originals. Asset playback is unaffected. */
  readonly assets: boolean;
  /** Agent notes, AI markers, marker sync and Pro handoff requests. */
  readonly agent: boolean;
  /** New, open, import, reopen and save-as of project files. */
  readonly projectFiles: boolean;
}

const defaults: StudioFeatures = Object.freeze({ export: true, checkpoints: true, assets: true, agent: true, projectFiles: true });

export function studioFeatures(features?: Partial<StudioFeatures>): StudioFeatures {
  return features ? { ...defaults, ...features } : defaults;
}

const Context = createContext(defaults);
export const StudioFeaturesProvider = Context.Provider;
export function useStudioFeatures(): StudioFeatures { return useContext(Context); }
