import type { ProjectType } from '@motionharness/studio/template-community';

export type Copy = (zh: string, en: string) => string;

export type Account = {accountId: string; name?: string; externalSourceLinksAllowed?: boolean};
export type Auth = {status: 'signed_out' | 'signed_in' | 'authorization_pending'; user?: {id:string; displayName?:string|null; username?:string|null; avatarUrl?:string|null}; verificationUri?:string; verificationUriComplete?:string; userCode?:string; expiresAt?:number; interval?:number; browserOpened?:boolean; authorizationEpoch?:string|number; credential?:{id?:string}};
export type AccountScope = {accountId?: string; credentialId?:string; generation: number};
export function updateAccountScope(scope: AccountScope, previous: Auth | undefined, next: Auth | undefined): AccountScope {
  const accountId = next?.status === 'signed_in' ? next.user?.id : undefined;
  const credentialId = accountId ? next?.credential?.id : undefined;
  const sameAuthorization = (previous?.authorizationEpoch ?? scope.credentialId) === (next?.authorizationEpoch ?? credentialId);
  if (scope.accountId === accountId && scope.credentialId === credentialId && sameAuthorization) return scope;
  return {accountId, credentialId, generation: scope.generation + 1};
}

export type Handoff = {templateId: string; versionId: string; directory: string};
export const emptyHandoff: Handoff = {templateId:'',versionId:'',directory:''};

export type RecentProject = {
  directory: string;
  url: string;
  title?: string;
  projectType?: ProjectType | null;
  previewUrl?: string;
  lastOpenedAt?: number;
  pinned?: boolean;
  isOpen?: boolean;
  hasGit?: boolean;
  template?: { templateId: string; versionId: string; link: string } | null;
};

export type HomeState = {
  tutorialPending: boolean; hubUrl: string; hubApiOrigin?:string|null; version: string; hubEnabled?:boolean; handoff?:Handoff;
  recent: RecentProject[];
};
export type HomeRequest = <T>(action: string, body?: Record<string, unknown>, signal?: AbortSignal) => Promise<T>;

export class HomeRequestError extends Error {
  constructor(message:string, readonly code?:string, readonly status=0) { super(message); }
}

export function createHomeRequest(base: string, fetcher = fetch): HomeRequest {
  const url = new URL(base, location.href);
  if (url.origin !== location.origin || !/^\/home\/[\w-]+\/api\/?$/.test(url.pathname)) throw new Error('Invalid Studio homepage endpoint');
  const reads = new Set(['state','account/status','hub/catalog','hub/home','hub/template','hub/template-version','hub/favorites','hub/me','hub/submissions','publish/list','publish/get','publish/status','cloud/list','handoff/get']);
  return async (action, body = {}, signal) => {
    if (!/^[a-z/-]+$/.test(action) || action.includes('//')) throw new Error('Invalid Studio action');
    const resource = new URL(url.pathname.replace(/\/$/, '')+'/'+action, url);
    const read = reads.has(action);
    if (read) for (const [key,value] of Object.entries(body)) if (value != null) resource.searchParams.set(key,String(value));
    const response = await fetcher(resource, read ? {signal,cache:'no-store'} : {
      method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body), signal, cache:'no-store',
    });
    const value = await response.json();
    if (!response.ok || value?.ok === false) {
      const message = value?.message ?? value?.hint ?? value?.error?.message ?? (typeof value?.error === 'string' ? value.error : undefined) ?? 'Studio request failed ('+response.status+')';
      const code = typeof value?.errorCode === 'string' ? value.errorCode : /^([a-z][a-z0-9_]+):/.exec(message)?.[1];
      throw new HomeRequestError(message,code,response.status);
    }
    return value;
  };
}

export function webUrl(value?: string | null) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.username || url.password) return undefined;
    return url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)) ? url.href : undefined;
  } catch {return undefined;}
}

export function localUrl(value: string) {
  const url = new URL(value, location.origin);
  if (url.origin !== location.origin || url.username || url.password) throw new Error('Invalid local Studio address');
  return url;
}

export function readStored<T>(key: string, fallback: T): T {
  try { const value = sessionStorage.getItem(key); return value ? JSON.parse(value) as T : fallback; } catch {return fallback;}
}
export function writeStored(key: string, value: unknown) {
  try {sessionStorage.setItem(key, JSON.stringify(value));} catch {/* Storage is optional. */}
}
export function errorText(error: unknown) {return error instanceof Error ? error.message : String(error);}
