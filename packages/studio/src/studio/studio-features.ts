import { createContext, useContext } from 'react';

export interface StudioCommentAuthor {
  readonly name: string;
  readonly avatar?: string;
}

export interface StudioComments {
  author(markerId: string): StudioCommentAuthor | undefined;
  canEdit(markerId: string): boolean;
  canDelete(markerId: string): boolean;
  canResolve?(markerId: string): boolean;
  setResolved?(markerId: string, done: boolean): Promise<void>;
}

export interface StudioFeatures {
  readonly export: boolean;
  readonly checkpoints: boolean;
  readonly assets: boolean;
  readonly agent: boolean;
  readonly projectFiles: boolean;
  readonly editing: boolean;
  readonly layout: 'full' | 'review';
  readonly comments: StudioComments | null;
}

const defaults: StudioFeatures = Object.freeze({ export: true, checkpoints: true, assets: true, agent: true, projectFiles: true, editing: true, layout: 'full', comments: null });

export function studioFeatures(features?: Partial<StudioFeatures>): StudioFeatures {
  return features ? { ...defaults, ...features } : defaults;
}
export function markersEnabled(features: Pick<StudioFeatures, "agent" | "comments">): boolean { return features.agent || features.comments !== null; }

const Context = createContext(defaults);
export const StudioFeaturesProvider = Context.Provider;
export function useStudioFeatures(): StudioFeatures { return useContext(Context); }
