import { randomUuid } from '@motionharness/core/browser-crypto';
import type {TemplateRenderContext} from '@motionharness/project-format';
import type {CatalogSort, TemplateFacets, TemplatePurpose, TemplateStyle} from './taxonomy.js';

export type ProjectType = 'standard' | 'pro';
export type SubmissionState = 'uploading' | 'processing' | 'pending_review' | 'published' | 'rejected' | 'failed' | 'cancelled';
export type RequestOptions = {signal?: AbortSignal};
export type MutationOptions = RequestOptions & {idempotencyKey: string};

export interface TemplateReusableSummary {
  width?: number;
  height?: number;
  duration?: number;
  fps?: number;
  editableParams?: string[];
  components?: string[];
}

export function parseReusableSummary(value: unknown): TemplateReusableSummary | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  const out: TemplateReusableSummary = {};
  if (typeof row.width === 'number' && Number.isSafeInteger(row.width) && row.width > 0) out.width = row.width;
  if (typeof row.height === 'number' && Number.isSafeInteger(row.height) && row.height > 0) out.height = row.height;
  if (typeof row.duration === 'number' && Number.isFinite(row.duration) && row.duration > 0) out.duration = row.duration;
  if (typeof row.fps === 'number' && Number.isFinite(row.fps) && row.fps > 0) out.fps = row.fps;
  const readTags = (raw: unknown): string[] | undefined => {
    if (!Array.isArray(raw)) return undefined;
    const tags: string[] = [];
    for (const item of raw) {
      if (typeof item !== 'string') continue;
      const cleaned = item.trim().slice(0, 80);
      if (cleaned) tags.push(cleaned);
      if (tags.length >= 24) break;
    }
    return tags.length > 0 ? tags : undefined;
  };
  const editableParams = readTags(row.editableParams);
  if (editableParams) out.editableParams = editableParams;
  const components = readTags(row.components);
  if (components) out.components = components;
  return Object.keys(out).length > 0 ? out : undefined;
}

export interface TemplateCard {
  id: string;
  versionId: string;
  versionNumber: number;
  title: string;
  author: string;
  projectType: ProjectType;
  coverUrl: string;
  previewVideoUrl?: string;
  purpose?: TemplatePurpose;
  styles?: TemplateStyle[];
  featured?: boolean;
  favoriteCount?: number;
  reusable?: TemplateReusableSummary;
}

export interface HomeCatalog {
  weeklyHot: TemplateCard[];
  featured: TemplateCard[];
  hasMoreFeatured: boolean;
  facets?: TemplateFacets;
}

export interface TemplateDetail extends TemplateCard {
  description: string;
  license: string;
  attribution: string;
  externalSourceUrl: string | null;
  sourceSha256: string;
  runtimeManifestSha256: string;
  latestVersionId?: string;
  studioAvailable?: boolean;
}

export interface RuntimePreview {
  context: TemplateRenderContext;
  runtimeBase: string;
  versionId: string;
  manifestSha256: string;
}

export interface CommunityClient {
  catalog(input: RequestOptions & {projectType?: ProjectType; purpose?: TemplatePurpose; styles?: TemplateStyle[]; sort?: CatalogSort; featured?: boolean; q?: string; cursor?: string; limit?: number}): Promise<{items: TemplateCard[]; nextCursor: string | null}>;
  home(options: RequestOptions): Promise<HomeCatalog>;
  template(input: RequestOptions & {templateId: string; versionId?: string}): Promise<TemplateDetail>;
  experienceRuntime(input: RequestOptions & {templateId: string; versionId: string; sourceSha256: string; manifestSha256: string}): Promise<RuntimePreview>;
  download(input: {templateId: string; versionId: string; sourceSha256: string}, options: MutationOptions): Promise<{url: string}>;
  favorites(options: RequestOptions): Promise<{userId: string; items: TemplateCard[]; unavailableTemplateIds: string[]}>;
  favorite(templateId: string, saved: boolean, options: MutationOptions): Promise<boolean>;
}

export class HubError extends Error {
  constructor(public readonly code: string, public readonly status = 0) { super(code); this.name = 'HubError'; }
}

export class OperationKeys {
  private keys = new Map<string, string>();
  for(content: string): string {
    let key = this.keys.get(content);
    if (!key) { key = randomUuid(); this.keys.set(content, key); }
    return key;
  }
}
