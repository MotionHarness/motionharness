import {readTemplateRuntime} from '@motionharness/project-format';
import {fixedTemplateUrl, HubError, isTemplatePurpose, isTemplateStyle, isTemplateId, matchesVersion, parseReusableSummary, type CommunityClient, type HomeCatalog, type MutationOptions, type ProjectType, type RequestOptions, type RuntimePreview, type SubmissionState, type TemplateCard, type TemplateFacets, type TemplatePurpose, type TemplateStyle} from '@motionharness/studio/template-community';
import {HomeRequestError, type AccountScope, type HomeRequest} from './studio-home-client.js';

export type ReviewReceipt = {
  id: string; templateId: string; title: string; state: 'published' | 'rejected';
  reason: string; isPublic: boolean; draftId?: string; read: boolean;
};

export type CreatorSubmission = {
  id: string;
  templateId: string;
  versionNumber: number;
  title: string;
  projectType: ProjectType | null;
  state: SubmissionState;
  license: string;
  attribution: string;
  purpose: TemplatePurpose;
  styles: TemplateStyle[];
  authorName: string | null;
  sourceSha256: string | null;
  createdAt: number;
  currentVersionId: string | null;
  templateVisibility: 'listed' | 'unlisted' | 'withdrawn' | null;
  withdrawnBy: 'author' | 'admin' | null;
  reviewReason: string | null;
  job: {phase: string; attempt: number; errorCode: string | null; retryable: boolean} | null;
};

export type StudioCommunityClient = CommunityClient & {
  publicAuthorName(options: RequestOptions): Promise<string | null | undefined>;
  reviewReceipts(options: RequestOptions): Promise<ReviewReceipt[]>;
  markReviewRead(id: string): Promise<void>;
  submissions(options: RequestOptions): Promise<{templateId: string; title: string; versionNumber: number; templateVisibility: CreatorSubmission['templateVisibility']}[]>;
  mySubmissions(options: RequestOptions): Promise<CreatorSubmission[]>;
  cancelSubmission(submissionId: string, options: MutationOptions): Promise<void>;
  retrySubmission(submissionId: string, options: MutationOptions): Promise<void>;
  withdrawTemplate(templateId: string, options: MutationOptions): Promise<void>;
  republishTemplate(templateId: string, options: MutationOptions): Promise<void>;
  deleteTemplate(templateId: string, options: MutationOptions): Promise<void>;
  deleteSubmission(submissionId: string, options: MutationOptions): Promise<void>;
};

function invalid(): never { throw new HubError('invalid_response'); }
const visibility = (value: unknown): CreatorSubmission['templateVisibility'] =>
  value === 'listed' || value === 'unlisted' || value === 'withdrawn' ? value : null;
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalid();
}
function text(value: unknown, limit = 10_000): string {
  return typeof value === 'string' && value.length <= limit ? value : invalid();
}
function id(value: unknown): string {
  const result = text(value, 128);
  return /^[A-Za-z0-9_-]+$/.test(result) ? result : invalid();
}
function publicId(value: unknown): string {
  const result = text(value, 8);
  return isTemplateId(result) ? result : invalid();
}
function count(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : invalid();
}
function digest(value: unknown): string {
  const result = text(value, 64);
  return /^[a-f0-9]{64}$/.test(result) ? result : invalid();
}
function bool(value: unknown): boolean { return typeof value === 'boolean' ? value : invalid(); }
function list<T>(value: unknown, parse: (item: unknown) => T): T[] {
  return Array.isArray(value) && value.length <= 5000 ? value.map(parse) : invalid();
}

export function createStudioCommunityClient({request, scopeNow, site, apiOrigin}: {
  request: HomeRequest; scopeNow(): AccountScope; site: string; apiOrigin?: string;
}): StudioCommunityClient {
  let siteOrigin = '';
  try { siteOrigin = site ? new URL(site).origin : ''; } catch { siteOrigin = ''; }
  const allowLoopback = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(siteOrigin);
  function url(value: unknown, external = false): string {
    const raw = text(value, external ? 2048 : 8192);
    let parsed: URL;
    try { parsed = new URL(raw); } catch { return invalid(); }
    const loopback = allowLoopback && parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
    if (parsed.username || parsed.password || (external
      ? !raw.startsWith('https://') || parsed.protocol !== 'https:' || !parsed.hostname.includes('.')
      : parsed.hash || (parsed.protocol !== 'https:' && !loopback))) return invalid();
    return parsed.href;
  }
  function version(value: unknown) {
    const row = record(value), projectType = row.projectType;
    if (row.state !== 'published' || (projectType !== 'standard' && projectType !== 'pro')) return invalid();
    return {id:publicId(row.id), templateId:publicId(row.templateId), versionNumber:count(row.version), title:text(row.title,200),
      projectType:projectType as ProjectType};
  }
  function details(row: Record<string, unknown>) {
    return {description:text(row.description), license:text(row.license,1000), attribution:text(row.attribution,2000),
      externalSourceUrl:row.externalSourceUrl == null ? null : url(row.externalSourceUrl,true),
      sourceSha256:digest(row.sourceSha256), runtimeManifestSha256:digest(row.manifestSha256)};
  }
  function card(row: Record<string, unknown>): TemplateCard {
    const selected = version(row.version), templateId = publicId(row.id), versionId = publicId(row.currentVersionId);
    if (templateId !== selected.templateId || versionId !== selected.id) return invalid();
    const reusable = parseReusableSummary(row.reusable);
    return {id:templateId, versionId, versionNumber:selected.versionNumber, title:selected.title,
      author:row.authorName == null ? '' : text(row.authorName,200), projectType:selected.projectType, coverUrl:url(row.coverUrl),
      ...(row.previewVideoUrl == null ? {} : {previewVideoUrl:url(row.previewVideoUrl)}),
      ...(reusable ? {reusable} : {}),
      ...curation(row)};
  }
  function curation(row: Record<string, unknown>): Pick<TemplateCard, 'purpose' | 'styles' | 'featured' | 'favoriteCount'> {
    return {
      ...(row.purpose == null ? {} : isTemplatePurpose(row.purpose) ? {purpose:row.purpose} : invalid()),
      ...(row.styles == null ? {} : {styles:list(row.styles,value=>isTemplateStyle(value) ? value : invalid())}),
      ...(row.featured == null ? {} : {featured:bool(row.featured)}),
      ...(row.favoriteCount == null ? {} : {favoriteCount:count(row.favoriteCount)}),
    };
  }
  function facets(row: Record<string, unknown>): TemplateFacets {
    const counts = <Id extends string>(value: unknown, known: (id: unknown) => id is Id) => {
      const out: Partial<Record<Id, number>> = {};
      for (const [id, n] of Object.entries(record(value))) { if (!known(id)) invalid(); out[id] = count(n); }
      return out;
    };
    return {purposes:counts(row.purposes,isTemplatePurpose), styles:counts(row.styles,isTemplateStyle)};
  }
  async function get(action: string, body: Record<string, unknown>, signal?: AbortSignal, authenticated = false) {
    const scope = scopeNow();
    if (authenticated && (!scope.accountId || !scope.credentialId)) throw new HubError('login_required', 401);
    try {
      const value = await request<unknown>(action, authenticated ? {...body, accountId: scope.accountId, credentialId: scope.credentialId} : body, signal);
      if (authenticated && scopeNow().generation !== scope.generation) throw new HubError('login_required', 401);
      return record(value);
    } catch (cause) {
      if (cause instanceof HubError || signal?.aborted) throw cause;
      if (cause instanceof HomeRequestError) throw new HubError(cause.code ?? 'service_unavailable', cause.status);
      throw new HubError('network_error');
    }
  }
  return {
    async catalog({q, projectType, purpose, styles, sort, featured, cursor, limit, signal}) {
      const row = await get('hub/catalog', {query:q, projectType, purpose, styles:styles?.join(','), sort, featured:featured ? 'true' : undefined, cursor, limit:limit === undefined ? undefined : String(limit)}, signal);
      return {items:list(row.items,value=>card(record(value))), nextCursor:row.nextCursor == null ? null : text(row.nextCursor)};
    },
    async home({signal}): Promise<HomeCatalog> {
      const row = await get('hub/home', {}, signal);
      return {weeklyHot:list(row.weeklyHot,value=>card(record(value))), featured:list(row.featured,value=>card(record(value))), hasMoreFeatured:bool(row.hasMoreFeatured), ...(row.facets == null ? {} : {facets:facets(record(row.facets))})};
    },
    async template({templateId, versionId, signal}) {
      const row = await get('hub/template', {templateId}, signal), latest = card(row);
      if (latest.id !== templateId) return invalid();
      const studioAvailable = row.studioAvailable === true;
      if (!versionId || matchesVersion(versionId, latest)) {
        return {...latest, ...details(record(row.version)), latestVersionId:latest.versionId, studioAvailable};
      }
      const historical = await get('hub/template-version', {templateId,versionId}, signal), selected = version(historical);
      if (!matchesVersion(versionId, {versionId:selected.id, versionNumber:selected.versionNumber}) || selected.templateId !== templateId) return invalid();
      const historicalReusable = parseReusableSummary(historical.reusable);
      const {reusable: _latestReusable, ...baseLatest} = latest;
      return {...baseLatest, ...details(historical), latestVersionId:latest.versionId, studioAvailable,
        author:historical.authorName == null ? '' : text(historical.authorName,200),
        versionId:selected.id, versionNumber:selected.versionNumber, title:selected.title, projectType:selected.projectType,
        coverUrl:historical.coverUrl == null ? '' : url(historical.coverUrl),
        ...(historicalReusable ? {reusable:historicalReusable} : {}),
        ...(historical.previewVideoUrl == null ? {} : {previewVideoUrl:url(historical.previewVideoUrl)})};
    },
    async experienceRuntime({templateId, versionId, sourceSha256, manifestSha256, signal}): Promise<RuntimePreview> {
      const row = await get('hub/preview', {templateId,versionId}, signal, true);
      if (digest(row.manifestSha256) !== manifestSha256) throw new HubError('runtime_invalid', 409);
      const runtimeBase = url(row.baseUrl), base = new URL(runtimeBase);
      if (!/^\/experience\/[A-Za-z0-9_-]{1,128}\/$/.test(base.pathname) || base.search ||
          [siteOrigin, apiOrigin, location.origin].includes(base.origin)) throw new HubError('runtime_invalid');
      let parsed;
      try { parsed = readTemplateRuntime(row.manifest, {sourceSha256}); }
      catch { throw new HubError('runtime_invalid'); }
      if (url(row.entryUrl) !== new URL(parsed.entry, base).href) throw new HubError('runtime_invalid');
      const {files: _files, ...context} = parsed;
      return {context, runtimeBase, versionId, manifestSha256};
    },
    async download({templateId, versionId, sourceSha256}, {signal}) {
      const link = fixedTemplateUrl(templateId, versionId, siteOrigin);
      const row = await get('hub/download', {link}, signal, true);
      if (digest(row.sourceSha256) !== sourceSha256) throw new HubError('source_mismatch');
      return {url:url(row.url)};
    },
    async publicAuthorName({signal}) {
      const row = await get('hub/me', {}, signal, true);
      if (id(row.userId) !== scopeNow().accountId) return invalid();
      return row.publicName == null ? row.publicName : text(row.publicName,80);
    },
    async favorites({signal}) {
      const row = await get('hub/favorites', {}, signal, true);
      return {userId:id(row.userId), items:list(row.items,value=>card(record(value))), unavailableTemplateIds:list(row.unavailableTemplateIds,publicId)};
    },
    async favorite(templateId, saved, {signal}) {
      return bool((await get('hub/favorite', {templateId,saved}, signal, true)).saved);
    },
    async reviewReceipts({signal}) {
      const row = await get('hub/submissions', {includeReviewReceipts: true}, signal, true);
      const read = new Set(list(row.readReviewIds ?? [], publicId));
      const draftIds = row.localDrafts == null ? {} : record(row.localDrafts);
      return list(row.items, record).flatMap((entry): ReviewReceipt[] => {
        const state = entry.state;
        if (state !== 'published' && state !== 'rejected') return [];
        const submission = publicId(entry.id);
        return [{
          id: submission, templateId: publicId(entry.templateId), title: text(entry.title, 200), state,
          reason: entry.reviewReason == null ? '' : text(entry.reviewReason, 4000),
          isPublic: state === 'published' && entry.currentVersionId != null,
          draftId: draftIds[submission] == null ? undefined : id(draftIds[submission]),
          read: read.has(submission),
        }];
      });
    },
    async markReviewRead(submission) {
      await get('hub/review-read', {id: submission}, undefined, true);
    },
    async submissions({signal}) {
      const row = await get('hub/submissions', {}, signal, true);
      return list(row.items, value => {
        const entry = record(value);
        return {templateId:publicId(entry.templateId), title:text(entry.title,200), versionNumber:count(entry.version), templateVisibility:visibility(entry.templateVisibility)};
      });
    },
    async mySubmissions({signal}) {
      const states = new Set<SubmissionState>(['uploading', 'processing', 'pending_review', 'published', 'rejected', 'failed', 'cancelled']);
      const row = await get('hub/submissions', {}, signal, true);
      return list(row.items, (value): CreatorSubmission => {
        const entry = record(value);
        const state = text(entry.state, 32) as SubmissionState;
        if (!states.has(state)) return invalid();
        const projectType = entry.projectType == null ? null : entry.projectType === 'standard' || entry.projectType === 'pro' ? entry.projectType : invalid();
        const rawJob = entry.job == null ? null : record(entry.job);
        const job = rawJob ? {
          phase: text(rawJob.phase, 64),
          attempt: count(rawJob.attempt),
          errorCode: rawJob.errorCode == null ? null : text(rawJob.errorCode, 128),
          retryable: rawJob.retryable === true,
        } : null;
        return {
          id: publicId(entry.id),
          templateId: publicId(entry.templateId),
          versionNumber: count(entry.version),
          title: text(entry.title, 200),
          projectType,
          state,
          license: text(entry.license, 1000),
          attribution: entry.attribution == null ? '' : text(entry.attribution, 2000),
          purpose: entry.purpose == null ? 'other' : isTemplatePurpose(entry.purpose) ? entry.purpose : invalid(),
          styles: entry.styles == null ? [] : list(entry.styles, value => isTemplateStyle(value) ? value : invalid()),
          authorName: entry.authorName == null ? null : text(entry.authorName, 200),
          sourceSha256: entry.sourceSha256 == null ? null : digest(entry.sourceSha256),
          createdAt: count(entry.createdAt),
          currentVersionId: entry.currentVersionId == null ? null : publicId(entry.currentVersionId),
          templateVisibility: visibility(entry.templateVisibility),
          withdrawnBy: entry.withdrawnBy === 'author' || entry.withdrawnBy === 'admin' ? entry.withdrawnBy : null,
          reviewReason: entry.reviewReason == null ? null : text(entry.reviewReason, 4000),
          job,
        };
      });
    },
    async cancelSubmission(submissionId, {signal, idempotencyKey}) {
      await get('hub/submission-cancel', {id: submissionId, idempotencyKey}, signal, true);
    },
    async retrySubmission(submissionId, {signal, idempotencyKey}) {
      await get('hub/submission-retry', {id: submissionId, idempotencyKey}, signal, true);
    },
    async withdrawTemplate(templateId, {signal, idempotencyKey}) {
      await get('hub/template-withdraw', {templateId, idempotencyKey}, signal, true);
    },
    async republishTemplate(templateId, {signal, idempotencyKey}) {
      await get('hub/template-republish', {templateId, idempotencyKey}, signal, true);
    },
    async deleteTemplate(templateId, {signal, idempotencyKey}) {
      await get('hub/template-delete', {templateId, idempotencyKey}, signal, true);
    },
    async deleteSubmission(submissionId, {signal, idempotencyKey}) {
      await get('hub/submission-delete', {id: submissionId, idempotencyKey}, signal, true);
    },
  };
}
