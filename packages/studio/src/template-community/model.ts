import type {TemplateFile, TemplateRenderContext} from '@motionharness/project-format';

export type ProjectType = 'standard' | 'pro';
export type SubmissionState = 'uploading' | 'processing' | 'pending_review' | 'published' | 'rejected' | 'failed' | 'cancelled';
export type JobPhase = 'source' | 'prepare' | 'build' | 'validate' | 'artifacts' | 'done';
export interface SubmissionJob {
  id: string;
  state: 'queued' | 'leased' | 'succeeded' | 'failed' | 'cancelled';
  phase: JobPhase;
  attempt: number;
  errorCode: string | null;
  retryable: boolean;
}
export interface SubmissionDiagnostics {
  submissionId: string;
  items: {attempt: number; phase: JobPhase; code: string; exitCode: number | null; message: string | null; createdAt: number}[];
}
export type RequestOptions = {signal?: AbortSignal};
export type MutationOptions = RequestOptions & {csrfToken?: string; idempotencyKey: string};

export interface TemplateCard {
  id: string;
  versionId: string;
  versionNumber: number;
  title: string;
  author: string;
  projectType: ProjectType;
  coverUrl: string;
}

export interface TemplateDetail extends TemplateCard {
  description: string;
  license: string;
  attribution: string;
  externalSourceUrl: string | null;
  sourceSha256: string;
  runtimeManifestSha256: string;
  latestVersionId?: string;
  /** Compatibility field for the former online editor; the current website is read-only. */
  studioAvailable: boolean;
}

export interface Submission {
  id: string;
  templateId: string;
  versionNumber: number;
  title: string;
  description: string;
  license: string;
  attribution: string;
  externalSourceUrl: string | null;
  projectType: ProjectType | null;
  state: SubmissionState;
  createdAt: number;
  sourceSha256: string | null;
  runtimeManifestSha256: string | null;
  sourceBytes: number | null;
  sourceFileName: string | null;
  currentVersionId: string | null;
  reviewReason: string | null;
  job: SubmissionJob | null;
}

export interface RuntimePreview {
  context: TemplateRenderContext;
  files: TemplateFile[];
  runtimeBase: string;
  versionId: string;
  manifestSha256: string;
  expiresAt: number;
}

export interface UploadGrant {
  method: 'PUT';
  url: string;
  expiresAt: number;
  maxBytes: number;
  headers: Record<string, string>;
}

export interface SubmissionInput {
  templateId: string | null;
  title: string;
  description: string;
  license: string;
  attribution: string;
  externalSourceUrl?: string;
  sourceBytes: number;
  sourceSha256: string;
}

export interface ReviewInput {
  decision: 'approve' | 'reject';
  reason: string;
  sourceSha256: string;
  runtimeManifestSha256: string;
  expectedCurrentVersionId: string | null;
  expectedExternalSourceUrl?: string | null;
}

/** Both hosts use these validated view models. */
export interface HubClient {
  capabilities(options: RequestOptions): Promise<{submissionsEnabled: boolean; maxUploadBytes: number}>;
  catalog(input: RequestOptions & {projectType?: ProjectType; q?: string; cursor?: string}): Promise<{items: TemplateCard[]; nextCursor: string | null}>;
  template(input: RequestOptions & {templateId: string; versionId?: string}): Promise<TemplateDetail>;
  /** Requires a signed-in account; each call issues a new two-hour experience capability. */
  experienceRuntime(input: RequestOptions & {templateId: string; versionId: string; sourceSha256: string; manifestSha256: string}): Promise<RuntimePreview>;
  download(input: {templateId: string; versionId: string; sourceSha256: string}, options: MutationOptions): Promise<{url: string; expiresAt: number}>;
  me(options: RequestOptions): Promise<{userId: string; roles: string[]; externalSourceLinksAllowed: boolean}>;
  favorites(options: RequestOptions): Promise<{userId: string; items: TemplateCard[]; unavailableTemplateIds: string[]}>;
  favorite(templateId: string, saved: boolean, options: MutationOptions): Promise<boolean>;
  externalSourcePolicy(options: RequestOptions): Promise<boolean>;
  setExternalSourcePolicy(enabled: boolean, options: MutationOptions): Promise<boolean>;
  removeExternalSource(versionId: string, options: MutationOptions): Promise<void>;
  submissions(options: RequestOptions): Promise<Submission[]>;
  submission(input: RequestOptions & {id: string}): Promise<Submission>;
  diagnostics(input: RequestOptions & {id: string}): Promise<SubmissionDiagnostics>;
  createSubmission(input: SubmissionInput, options: MutationOptions): Promise<Submission>;
  uploadGrant(id: string, options: MutationOptions): Promise<UploadGrant>;
  complete(id: string, options: MutationOptions): Promise<Submission>;
  cancel(id: string, options: MutationOptions): Promise<Submission>;
  retry(id: string, options: MutationOptions): Promise<Submission>;
  reviews(options: RequestOptions): Promise<Submission[]>;
  reviewPreview(input: RequestOptions & {id: string; sourceSha256: string; manifestSha256: string}): Promise<RuntimePreview>;
  decide(id: string, input: ReviewInput, options: MutationOptions): Promise<{submission: Submission; madeCurrent: boolean}>;
  withdraw(templateId: string, options: MutationOptions): Promise<{status: 'withdrawn'}>;
}

export class HubError extends Error {
  constructor(public readonly code: string, public readonly status = 0) { super(code); this.name = 'HubError'; }
}

/** The same operation keeps its key across duplicate clicks and lost responses. */
export class OperationKeys {
  private keys = new Map<string, string>();
  for(content: string): string {
    let key = this.keys.get(content);
    if (!key) { key = crypto.randomUUID(); this.keys.set(content, key); }
    return key;
  }
}
