import {readTemplateRuntime} from '@motionharness/project-format';
import {fixedTemplateUrl, HubError, isTemplateId, matchesVersion, type CommunityClient, type ProjectType, type RequestOptions, type RuntimePreview, type TemplateCard} from '@motionharness/studio/template-community';
import {HomeRequestError, type AccountScope, type HomeRequest} from './studio-home-client.js';

export type ReviewReceipt = {
  id: string; templateId: string; title: string; state: 'published' | 'rejected';
  reason: string; isPublic: boolean; draftId?: string; read: boolean;
};

export type StudioCommunityClient = CommunityClient & {
  publicAuthorName(options: RequestOptions): Promise<string | null | undefined>;
  reviewReceipts(options: RequestOptions): Promise<ReviewReceipt[]>;
  markReviewRead(id: string): Promise<void>;
  submissions(options: RequestOptions): Promise<{templateId: string; title: string; versionNumber: number}[]>;
};

function invalid(): never { throw new HubError('invalid_response'); }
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

/** Daemon calls for community browsing. The device credential never leaves the daemon. */
export function createStudioCommunityClient({request, scopeNow, site, apiOrigin}: {
  request: HomeRequest; scopeNow(): AccountScope; site: string; apiOrigin?: string;
}): StudioCommunityClient {
  const siteOrigin = new URL(site).origin;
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
    return {id:templateId, versionId, versionNumber:selected.versionNumber, title:selected.title,
      author:row.authorName == null ? '' : text(row.authorName,200), projectType:selected.projectType, coverUrl:url(row.coverUrl)};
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
    async catalog({q, projectType, cursor, signal}) {
      const row = await get('hub/catalog', {query:q, projectType, cursor}, signal);
      return {items:list(row.items,value=>card(record(value))), nextCursor:row.nextCursor == null ? null : text(row.nextCursor)};
    },
    async template({templateId, versionId, signal}) {
      const row = await get('hub/template', {templateId}, signal), latest = card(row);
      if (latest.id !== templateId) return invalid();
      if (!versionId || matchesVersion(versionId, latest)) {
        return {...latest, ...details(record(row.version)), latestVersionId:latest.versionId};
      }
      const historical = await get('hub/template-version', {templateId,versionId}, signal), selected = version(historical);
      if (!matchesVersion(versionId, {versionId:selected.id, versionNumber:selected.versionNumber}) || selected.templateId !== templateId) return invalid();
      return {...latest, ...details(historical), latestVersionId:latest.versionId,
        author:historical.authorName == null ? '' : text(historical.authorName,200),
        versionId:selected.id, versionNumber:selected.versionNumber, title:selected.title, projectType:selected.projectType,
        coverUrl:historical.coverUrl == null ? '' : url(historical.coverUrl)};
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
        return {templateId:publicId(entry.templateId), title:text(entry.title,200), versionNumber:count(entry.version)};
      });
    },
  };
}
