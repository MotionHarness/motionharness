import {readTemplateRuntime} from '@motionharness/project-format';
import {HubError, type HubClient, type MutationOptions, type ProjectType, type RequestOptions, type RuntimePreview, type Submission, type SubmissionDiagnostics, type TemplateCard, type TemplateDetail, type UploadGrant} from './model.js';

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HubError('invalid_response');
  return value as Record<string, unknown>;
}
function text(value: unknown, max = 10000): string {
  if (typeof value !== 'string' || value.length > max) throw new HubError('invalid_response');
  return value;
}
function id(value: unknown): string {
  const result = text(value, 128);
  if (!/^[A-Za-z0-9_-]+$/.test(result)) throw new HubError('invalid_response');
  return result;
}
function number(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new HubError('invalid_response');
  return value;
}
function bool(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new HubError('invalid_response');
  return value;
}
function member<const T extends string>(value: unknown, choices: readonly T[]): T {
  const result = choices.find(choice => choice === value);
  if (result === undefined) throw new HubError('invalid_response');
  return result;
}
function nullable<T>(value: unknown, parse: (value: unknown) => T): T | null { return value == null ? null : parse(value); }
function digest(value: unknown): string {
  const result = text(value, 64);
  if (!/^[a-f0-9]{64}$/.test(result)) throw new HubError('invalid_response');
  return result;
}
function diagnosticCode(value: unknown): string {
  const result = text(value, 100);
  if (!/^[a-z][a-z0-9_]*$/.test(result)) throw new HubError('invalid_response');
  return result;
}
function projectType(value: unknown): ProjectType {
  if (value === 'standard' || value === 'pro') return value;
  throw new HubError('invalid_response');
}
function array<T>(value: unknown, parse: (value: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > 5000) throw new HubError('invalid_response');
  return value.map(parse);
}
function parseWebUrl(value: unknown, allowLoopback: boolean): string {
  const raw = text(value, 8192);
  let url: URL;
  try { url = new URL(raw); } catch { throw new HubError('invalid_response'); }
  const local = allowLoopback && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((!local && url.protocol !== 'https:') || url.username || url.password || url.hash) throw new HubError('invalid_response');
  return url.href;
}

function sourceUrl(value: unknown): string {
  const raw = text(value, 2048);
  let url: URL;
  try { url = new URL(raw); } catch { throw new HubError('invalid_response'); }
  if (!raw.startsWith('https://') || url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.')) throw new HubError('invalid_response');
  return url.href;
}

export function readSubmission(value: unknown): Submission {
  const row = object(value);
  const wire: Omit<Submission, 'versionNumber' | 'runtimeManifestSha256' | 'sourceBytes' | 'sourceFileName'> & {
    version: number; manifestSha256: string | null;
  } = {
    id: id(row.id), templateId: id(row.templateId), version: number(row.version),
    title: text(row.title, 200), description: text(row.description), license: text(row.license, 1000), attribution: text(row.attribution, 2000),
    externalSourceUrl: nullable(row.externalSourceUrl, sourceUrl),
    projectType: nullable(row.projectType, projectType), state: member(row.state, ['uploading', 'processing', 'pending_review', 'failed', 'rejected', 'published', 'cancelled']), createdAt: number(row.createdAt),
    sourceSha256: nullable(row.sourceSha256, digest), manifestSha256: nullable(row.manifestSha256, digest),
    currentVersionId: nullable(row.currentVersionId, id), reviewReason: nullable(row.reviewReason, text),
    job: nullable(row.job, value => {
      const job = object(value);
      return {id: id(job.id), state: member(job.state, ['queued', 'leased', 'succeeded', 'failed', 'cancelled']), phase: member(job.phase, ['source', 'prepare', 'build', 'validate', 'artifacts', 'done']), attempt: number(job.attempt), errorCode: nullable(job.errorCode, diagnosticCode), retryable: bool(job.retryable)};
    }),
  };
  const {version, manifestSha256, ...metadata} = wire;
  return {...metadata, versionNumber: version, runtimeManifestSha256: manifestSha256, sourceBytes: nullable(row.sourceBytes, number), sourceFileName: nullable(row.sourceFileName, text)};
}
function published(value: unknown, webUrl: (value: unknown) => string): Omit<TemplateDetail, 'studioAvailable'> {
  const row = object(value), version = readSubmission(row.version);
  id(row.ownerUserId);
  if (id(row.id) !== version.templateId || id(row.currentVersionId) !== version.id || version.state !== 'published' || !version.sourceSha256 || !version.runtimeManifestSha256 || !version.projectType) throw new HubError('invalid_response');
  return {
    id: id(row.id), versionId: version.id, versionNumber: version.versionNumber,
    title: version.title, author: row.authorName == null ? '' : text(row.authorName, 200),
    projectType: version.projectType, coverUrl: webUrl(row.coverUrl),
    description: version.description, license: version.license, attribution: version.attribution, externalSourceUrl: version.externalSourceUrl,
    sourceSha256: version.sourceSha256, runtimeManifestSha256: version.runtimeManifestSha256,
  };
}

export type HubTransportOptions = RequestOptions & {
  private?: boolean; mutation?: MutationOptions; body?: unknown; post?: boolean;
};
export type HubTransport = (path: string, options?: HubTransportOptions) => Promise<unknown>;

/** Hosts authenticate requests; both hosts use the same wire decoder and preview checks. */
export function createHubClient({request, siteOrigin, apiOrigin, allowLoopback = false}: {
  request: HubTransport;
  siteOrigin: string;
  apiOrigin?: string;
  allowLoopback?: boolean;
}): HubClient {
  const webUrl = (value: unknown) => parseWebUrl(value, allowLoopback);
  const publishedRow = (value: unknown) => published(value, webUrl);
  const mutate = (path: string, options: MutationOptions, body: unknown = {}) => request(path, {mutation: options, signal: options.signal, body});
  const versionPath = (templateId: string, versionId: string) => `/templates/${encodeURIComponent(templateId)}/versions/${encodeURIComponent(versionId)}`;

  /** Runtime files are served only under a capability path on the separate preview origin. */
  function capabilityBase(value: unknown, kind: 'review' | 'experience'): string {
    const runtimeBase = webUrl(value), base = new URL(runtimeBase);
    const match = new RegExp(`^/${kind}/([A-Za-z0-9_-]{1,128})/$`).exec(base.pathname);
    if (!match || base.search || base.origin === siteOrigin || base.origin === apiOrigin || base.origin === globalThis.location?.origin) throw new HubError('runtime_invalid');
    return runtimeBase;
  }
  async function runtime(path: string, input: RequestOptions & {versionId: string; sourceSha256: string; manifestSha256: string}, kind: 'review' | 'experience'): Promise<RuntimePreview> {
    const row = object(await request(path, {...input, private: true}));
    const wire = {manifest: row.manifest, manifestSha256: digest(row.manifestSha256), baseUrl: text(row.baseUrl, 8192), entryUrl: webUrl(row.entryUrl), expiresAt: number(row.expiresAt)};
    const manifestSha256 = wire.manifestSha256;
    if (manifestSha256 !== input.manifestSha256) throw new HubError('candidate_conflict', 409);
    let parsed;
    try { parsed = readTemplateRuntime(wire.manifest, {sourceSha256: input.sourceSha256}); }
    catch { throw new HubError('runtime_invalid'); }
    const runtimeBase = capabilityBase(wire.baseUrl, kind);
    if (wire.entryUrl !== new URL(parsed.entry, runtimeBase).href) throw new HubError('runtime_invalid');
    const {files, ...context} = parsed;
    return {context, files, runtimeBase, versionId: input.versionId, manifestSha256, expiresAt: wire.expiresAt};
  }

  return {
    async capabilities(options) {
      const row = object(await request('/capabilities', options));
      if (!bool(row.enabled)) throw new HubError('hub_disabled');
      return {submissionsEnabled: bool(row.submissionsEnabled), maxUploadBytes: number(row.maxUploadBytes)};
    },
    async catalog(input) {
      const query = new URLSearchParams();
      if (input.projectType) query.set('projectType', input.projectType);
      if (input.q) query.set('q', input.q);
      if (input.cursor) query.set('cursor', input.cursor);
      const row = object(await request(`/templates?${query}`, input));
      const items: TemplateCard[] = array(row.items, publishedRow);
      return {items, nextCursor: nullable(row.nextCursor, text)};
    },
    async template(input) {
      const row = object(await request(`/templates/${encodeURIComponent(input.templateId)}`, input));
      // A backend that predates the field offers no Studio.
      const current: TemplateDetail = {...publishedRow(row), latestVersionId: id(row.currentVersionId), studioAvailable: row.studioAvailable == null ? false : bool(row.studioAvailable)};
      if (current.id !== input.templateId) throw new HubError('invalid_response');
      if (!input.versionId || input.versionId === current.versionId) return current;
      const historical = object(await request(versionPath(input.templateId, input.versionId), input));
      const version = readSubmission(historical);
      if (version.id !== input.versionId || version.templateId !== current.id || version.state !== 'published' || !version.projectType || !version.sourceSha256 || !version.runtimeManifestSha256) throw new HubError('invalid_response');
      return {...current, versionId: version.id, versionNumber: version.versionNumber, title: version.title, projectType: version.projectType,
        description: version.description, license: version.license, attribution: version.attribution, externalSourceUrl: version.externalSourceUrl,
        sourceSha256: version.sourceSha256, runtimeManifestSha256: version.runtimeManifestSha256, coverUrl: nullable(historical.coverUrl, webUrl) ?? ''};
    },
    experienceRuntime(input) { return runtime(`${versionPath(input.templateId, input.versionId)}/runtime`, input, 'experience'); },
    async download(input, options) {
      const row = object(await mutate(`${versionPath(input.templateId, input.versionId)}/download`, options));
      if (digest(row.sourceSha256) !== input.sourceSha256) throw new HubError('source_mismatch');
      return {url: webUrl(row.url), expiresAt: number(row.expiresAt)};
    },
    async me(options) {
      const row = object(await request('/me', {...options, private: true}));
      return {userId: id(row.userId), roles: array(row.roles, value => text(value, 100)), externalSourceLinksAllowed: row.externalSourceLinksAllowed == null ? false : bool(row.externalSourceLinksAllowed)};
    },
    async favorites(options) {
      const row = object(await request('/favorites', {...options, private: true}));
      return {userId: id(row.userId), items: array(row.items, publishedRow), unavailableTemplateIds: array(row.unavailableTemplateIds, id)};
    },
    async favorite(templateId, saved, options) {
      return bool(object(await mutate(`/templates/${encodeURIComponent(templateId)}/favorite`, options, {saved})).saved);
    },
    async externalSourcePolicy(options) {
      return bool(object(await request('/admin/external-source-links', {...options, private: true})).enabled);
    },
    async setExternalSourcePolicy(enabled, options) {
      return bool(object(await mutate('/admin/external-source-links', options, {enabled})).enabled);
    },
    async removeExternalSource(versionId, options) {
      object(await mutate(`/admin/versions/${encodeURIComponent(versionId)}/external-source-link/remove`, options));
    },
    async submissions(options) { return array(object(await request('/submissions', {...options, private: true})).items, readSubmission); },
    async submission(input) { return readSubmission(await request(`/submissions/${encodeURIComponent(input.id)}`, {...input, private: true})); },
    async diagnostics(input) {
      const row = object(await request(`/submissions/${encodeURIComponent(input.id)}/diagnostics`, {...input, private: true}));
      const wire: SubmissionDiagnostics = {submissionId: id(row.submissionId), items: array(row.items, value => {
        const item = object(value), exitCode = item.exitCode;
        if (exitCode !== null && (typeof exitCode !== 'number' || !Number.isSafeInteger(exitCode))) throw new HubError('invalid_response');
        return {attempt: number(item.attempt), phase: member(item.phase, ['source', 'prepare', 'build', 'validate', 'artifacts', 'done']), code: diagnosticCode(item.code), exitCode,
          message: nullable(item.message, value => text(value, 4096)), createdAt: number(item.createdAt)};
      })};
      if (wire.submissionId !== input.id) throw new HubError('invalid_response');
      return wire;
    },
    async createSubmission(input, options) { const body = input; return readSubmission(await mutate('/submissions', options, body)); },
    async uploadGrant(id, options): Promise<UploadGrant> {
      const row = object(await mutate(`/submissions/${encodeURIComponent(id)}/upload`, options));
      if (row.method !== 'PUT') throw new HubError('invalid_response');
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(object(row.headers))) {
        if (!/^(?:content-type|content-md5|x-cos-[a-z0-9-]+)$/i.test(name)) throw new HubError('invalid_upload_headers');
        headers[name] = text(value, 8192);
      }
      const wire: UploadGrant = {method: 'PUT', url: webUrl(row.url), expiresAt: number(row.expiresAt), maxBytes: number(row.maxBytes), headers};
      return wire;
    },
    async complete(id, options) { return readSubmission(await mutate(`/submissions/${encodeURIComponent(id)}/complete`, options)); },
    async cancel(id, options) { return readSubmission(await mutate(`/submissions/${encodeURIComponent(id)}/cancel`, options)); },
    async retry(id, options) { return readSubmission(await mutate(`/submissions/${encodeURIComponent(id)}/retry`, options)); },
    async reviews(options) { return array(object(await request('/reviews', {...options, private: true})).items, readSubmission); },
    reviewPreview(input) { return runtime(`/reviews/${encodeURIComponent(input.id)}/preview`, {...input, versionId: input.id}, 'review'); },
    async decide(id, input, options) {
      const {runtimeManifestSha256: manifestSha256, ...rest} = input;
      const body = {...rest, manifestSha256};
      const row = object(await mutate(`/reviews/${encodeURIComponent(id)}/decision`, options, body));
      return {submission: readSubmission(row.submission), madeCurrent: bool(row.madeCurrent)};
    },
    async withdraw(templateId, options) {
      const row = object(await mutate(`/templates/${encodeURIComponent(templateId)}/withdraw`, options));
      if (row.status !== 'withdrawn') throw new HubError('invalid_response');
      return {status: 'withdrawn'};
    },
  };
}
