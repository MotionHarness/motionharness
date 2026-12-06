import { createContext, useContext } from 'react';

/** Who wrote a review comment, as the embedding product shows them. */
export interface StudioCommentAuthor {
  readonly name: string;
  /** Image URL; omitted shows the name's initial. */
  readonly avatar?: string;
}

/**
 * Markers presented as review comments. The product stores them (through its project
 * session) and decides who may change them; Studio only reflects these answers.
 */
export interface StudioComments {
  author(markerId: string): StudioCommentAuthor | undefined;
  /** The viewer may change this comment's text, time or place. */
  canEdit(markerId: string): boolean;
  /** The viewer may delete this comment. */
  canDelete(markerId: string): boolean;
  /** The viewer may mark this comment complete/closed or reopen it. */
  canResolve?(markerId: string): boolean;
  /** Toggle this comment's completed/closed state. */
  setResolved?(markerId: string, done: boolean): Promise<void>;
}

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
  /**
   * Authoring edits: parameters, layers, keyframes, timing, canvas transforms, undo and
   * the project name. Off leaves viewing, selection, playback and markers (when enabled).
   */
  readonly editing: boolean;
  /** `review` shows only the picture, the comment list and the collapsed comment timeline. */
  readonly layout: 'full' | 'review';
  /** Present markers as review comments. Enables markers without the Agent features. */
  readonly comments: StudioComments | null;
}

const defaults: StudioFeatures = Object.freeze({ export: true, checkpoints: true, assets: true, agent: true, projectFiles: true, editing: true, layout: 'full', comments: null });

export function studioFeatures(features?: Partial<StudioFeatures>): StudioFeatures {
  return features ? { ...defaults, ...features } : defaults;
}
/** Markers are shown and edited for the Agent or as review comments. */
export function markersEnabled(features: Pick<StudioFeatures, "agent" | "comments">): boolean { return features.agent || features.comments !== null; }

const Context = createContext(defaults);
export const StudioFeaturesProvider = Context.Provider;
export function useStudioFeatures(): StudioFeatures { return useContext(Context); }
