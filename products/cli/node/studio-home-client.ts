export type Copy = (zh: string, en: string) => string;

export type Account = {accountId: string; name?: string; externalSourceLinksAllowed?: boolean};
export type Auth = {status: 'signed_out' | 'signed_in' | 'authorization_pending'; user?: {id:string; displayName?:string}; verificationUri?:string; verificationUriComplete?:string; userCode?:string; expiresAt?:number; interval?:number; browserOpened?:boolean; authorizationEpoch?:string|number; credential?:{id?:string}};
export type AccountScope = {accountId?: string; credentialId?:string; generation: number};
export type TemplateVersion = {
  id: string; version: number; title: string; description: string; license: string; attribution: string;
  projectType: 'standard' | 'pro' | null; externalSourceUrl?: string | null; sourceSha256?: string; manifestSha256?: string;
};
export type Template = {id: string; currentVersionId: string; coverUrl?: string; version: TemplateVersion};
export type Catalog = {items: Template[]; nextCursor?: string | null};
export type Handoff = {templateId: string; versionId: string; requirements: string; directory: string};
export const emptyHandoff: Handoff = {templateId:'',versionId:'',requirements:'',directory:''};

export type HomeState = {
  tutorialPending: boolean; hubUrl: string; version: string; hubEnabled?:boolean; handoff?:Handoff;
  recent: {directory: string; url: string; title?: string; template?:{templateId:string;versionId:string;link:string}}[];
};
export type HomeRequest = <T>(action: string, body?: Record<string, unknown>, signal?: AbortSignal) => Promise<T>;

export function createHomeRequest(base: string, fetcher = fetch): HomeRequest {
  const url = new URL(base, location.href);
  if (url.origin !== location.origin || !/^\/home\/[\w-]+\/api\/?$/.test(url.pathname)) throw new Error('Invalid Studio homepage endpoint');
  const reads = new Set(['state','account/status','hub/catalog','hub/template','hub/favorites','hub/me','hub/submissions','publish/list','publish/get','publish/status','handoff/get']);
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
      throw new Error(value?.message ?? value?.hint ?? value?.error?.message ?? (typeof value?.error === 'string' ? value.error : undefined) ?? 'Studio request failed ('+response.status+')');
    }
    return value;
  };
}

const safeId = /^[\w-]+$/;
export function templateLink(hubUrl: string, templateId: string, versionId: string) {
  if (!safeId.test(templateId) || !safeId.test(versionId)) throw new Error('Invalid template version');
  const url = new URL('templates/t/'+encodeURIComponent(templateId)+'/', new URL('/', hubUrl));
  if (!webUrl(url.href)) throw new Error('Invalid Hub address');
  url.searchParams.set('version', versionId);
  return url.href;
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

export function clipboardText(copy: Copy, link: string, requirements: string, directory?: string) {
  const task = requirements.trim() || copy('[填写你要做的修改]', '[Describe your requested changes]');
  if (directory) return copy(
    `请在已创建的 MotionHarness 工程目录中继续创作：\n${directory}\n模板版本：${link}\n\n我的需求：\n${task}`,
    `Please work in this existing MotionHarness project directory:\n${directory}\nTemplate version: ${link}\n\nMy requirements:\n${task}`);
  return copy(
    `请为我在一个独立的新目录创建 MotionHarness 工程。用 mh hub import "${link}" --directory "<新工程的绝对路径>" 导入固定版本。不要修改当前目录或已有工程。请先告诉我新工程的路径，再按以下需求创作。\n\n我的需求：\n${task}`,
    `Create a MotionHarness project in a separate new directory. Import the pinned version with mh hub import "${link}" --directory "<absolute path for the new project>". Leave the current directory and existing projects alone. Tell me the new project path, then implement the following.\n\nMy requirements:\n${task}`);
}

export function readStored<T>(key: string, fallback: T): T {
  try { const value = sessionStorage.getItem(key); return value ? JSON.parse(value) as T : fallback; } catch {return fallback;}
}
export function writeStored(key: string, value: unknown) {
  try {sessionStorage.setItem(key, JSON.stringify(value));} catch {/* Storage is optional. */}
}
export function errorText(error: unknown) {return error instanceof Error ? error.message : String(error);}
