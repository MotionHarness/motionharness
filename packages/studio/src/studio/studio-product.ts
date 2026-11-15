import { createContext, useContext } from 'react';

/**
 * The product embedding Studio. `local` is the CLI workbench with every feature;
 * `template` is the online template Studio, whose browser host keeps edits in a
 * local draft and supports neither files, exports nor an Agent.
 */
export type StudioProduct = 'local' | 'template' | 'publication-preview';

export interface StudioFeatures {
  /** Video export: the export button, status and panel. */
  readonly export: boolean;
  /** Creating and restoring Checkpoints. Session edit history stays available. */
  readonly checkpoints: boolean;
  /** Importing, replacing and choosing originals (asset center and asset pickers). */
  readonly assets: boolean;
  /** Agent notes, AI markers, marker sync and Pro handoff requests. */
  readonly agent: boolean;
  /** New, open, import, reopen and save-as of project files. */
  readonly projectFiles: boolean;
  /** Product extensions beside the project menu and export (software update, DaVinci). */
  readonly hostExtensions: boolean;
  /** The beta community invitation in the top bar. */
  readonly community: boolean;
  /** Persistent notice in the top bar explaining where work is kept. */
  readonly notice?: string;
}

const local: StudioFeatures = { export: true, checkpoints: true, assets: true, agent: true, projectFiles: true, hostExtensions: true, community: true };
const template: StudioFeatures = {
  export: false, checkpoints: false, assets: false, agent: false, projectFiles: false, hostExtensions: false, community: false,
  notice: '修改保存在本浏览器，仅用于预览',
};

export function studioFeatures(product: StudioProduct = 'local'): StudioFeatures {
  if(product==='publication-preview')return { ...template, notice:'发布副本预览 · 只读' };
  return product === 'template' ? template : local;
}

const Context = createContext<StudioFeatures>(local);
export const StudioFeaturesProvider = Context.Provider;
/** Components outside a Studio (tests, the guide page) see the local feature set. */
export function useStudioFeatures(): StudioFeatures { return useContext(Context); }
