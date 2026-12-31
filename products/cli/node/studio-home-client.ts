import { localizeMessage, type Locale } from '@motionharness/core/i18n';
import type { ProjectType } from '@motionharness/studio/template-community';

export type Copy = (zh: string, en: string) => string;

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
  theme?: 'dark' | 'light';
  locale?: 'zh-CN' | 'en' | null;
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
      const message = value?.message ?? value?.hint ?? value?.error?.message ?? (typeof value?.error === 'string' ? value.error : undefined) ?? `Studio request failed (${response.status})`;
      const code = typeof value?.errorCode === 'string' ? value.errorCode : /^([a-z][a-z0-9_]+):/.exec(message)?.[1];
      const prefix = `${code}: `;
      const text = action.startsWith('account/') && code && message.startsWith(prefix) ? message.slice(prefix.length) : message;
      throw new HomeRequestError(text,code,response.status);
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
  try {sessionStorage.setItem(key, JSON.stringify(value));} catch {}
}
export function errorMessage(error: unknown) {
  return error == null ? '' : error instanceof Error ? error.message : String(error);
}
export function errorText(error: unknown, locale?: Locale) { return localizeMessage(errorMessage(error), locale); }
export function formatBytes(value: number) {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GiB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MiB`;
}

export function authorizationEnded(error: unknown) {
  return error instanceof HomeRequestError && (
    error.code === 'access_denied' || error.code === 'expired_token' || error.code === 'invalid_grant'
  );
}

const codedErrors: Record<string, [string, string]> = {
  login_required: ['登录已失效，请重新登录后继续。', 'Your sign-in expired. Sign in again to continue.'],
  invalid_token: ['登录已失效，请重新登录后继续。', 'Your sign-in expired. Sign in again to continue.'],
  expired_token: ['登录已失效，请重新登录后继续。', 'Your sign-in expired. Sign in again to continue.'],
  account_changed: ['当前登录的账户已变化，请刷新页面后重试。', 'The signed-in account changed. Reload the page and try again.'],
  account_mismatch: ['这份投稿属于另一个账户。请切回原账户继续。', 'This submission belongs to another account. Switch back to that account to continue.'],
  auth_not_configured: ['登录服务暂未开放，请稍后再试。', 'Sign-in is not available yet. Try again later.'],
  public_name_required: ['请先在账户页设置公开作者名，再继续投稿。', 'Set your public author name on the account page, then continue.'],
  hub_disabled: ['模板社区暂未开放，请稍后再试。', 'The template community is not open yet. Try again later.'],
  hub_not_configured: ['模板服务尚未配置，请稍后再试。', 'The template service is not configured. Try again later.'],
  submissions_disabled: ['投稿暂时关闭，请稍后再试。', 'Submissions are closed for now. Try again later.'],
  network_error: ['无法连接模板服务，请检查网络后重试。', 'Cannot reach the template service. Check your connection and retry.'],
  invalid_response: ['服务返回的数据无法读取，请稍后重试。', 'The service returned data that could not be read. Try again later.'],
  service_unavailable: ['模板服务暂时不可用，请稍后重试。', 'The template service is temporarily unavailable. Try again later.'],
  storage_unavailable: ['模板服务暂时不可用，请稍后重试。', 'The template service is temporarily unavailable. Try again later.'],
  rate_limited: ['操作过于频繁，请稍后再试。', 'Too many requests. Try again later.'],
  submission_limit: ['进行中的投稿已达上限。请等待已有投稿处理完成后再试。', 'You reached the limit of active submissions. Wait for one to finish, then try again.'],
  daily_upload_limit: ['今日上传量已达上限，请明天再试。', 'You reached today’s upload limit. Try again tomorrow.'],
  invalid_purpose: ['请选择支持的模板用途。', 'Choose a supported template purpose.'],
  invalid_styles: ['请选择 1 到 3 个支持的模板风格。', 'Choose one to three supported template styles.'],
  invalid_title: ['模板标题无效，请修改后重试。', 'The template title is invalid. Edit it and retry.'],
  invalid_description: ['模板描述无效，请修改后重试。', 'The template description is invalid. Edit it and retry.'],
  invalid_license: ['许可无效，请修改后重试。', 'The license is invalid. Edit it and retry.'],
  invalid_attribution: ['署名信息无效，请修改后重试。', 'The attribution is invalid. Edit it and retry.'],
  invalid_metadata: ['投稿资料无效，请检查后重试。', 'The submission details are invalid. Check them and retry.'],
  template_withdrawn: ['所选模板已下架，不能再提交新版本。请将投稿方式改为「创建新模板」后重新投稿。', 'The selected template was withdrawn and cannot take new versions. Choose “Create a new template” and submit again.'],
  template_not_found: ['所选模板已不存在或不属于当前账户。请改选其他投稿方式后重新投稿。', 'The selected template no longer exists or belongs to another account. Choose another target and submit again.'],
  admin_withdrawn: ['此模板已由平台下架，无法自行重新上架。', 'This template was withdrawn by the platform and cannot be republished.'],
  not_found: ['内容不存在或已被删除，请刷新后重试。', 'The item no longer exists. Reload and try again.'],
  upload_too_large: ['投稿包超过上传上限，请缩小后重新投稿。', 'The package exceeds the upload limit. Reduce it and submit again.'],
  package_too_large: ['投稿包超过上传上限，请缩小后重新投稿。', 'The package exceeds the upload limit. Reduce it and submit again.'],
  archive_too_large: ['投稿包或解包后的运行文件超过大小上限，请缩小后重新投稿。', 'The package or its runtime files exceed the size limit. Reduce them and submit again.'],
  source_too_large: ['投稿包或解包后的运行文件超过大小上限，请缩小后重新投稿。', 'The package or its runtime files exceed the size limit. Reduce them and submit again.'],
  upload_expired: ['上传授权已过期，请重新提交。', 'The upload grant expired. Submit again.'],
  upload_digest_mismatch: ['上传期间投稿包发生了变化，请重新编译后再提交。', 'The package changed during upload. Compile it again and resubmit.'],
  source_digest_mismatch: ['上传期间投稿包发生了变化，请重新编译后再提交。', 'The package changed during upload. Compile it again and resubmit.'],
  archive_invalid: ['投稿包结构不完整，请重新编译后再提交。', 'The package is incomplete. Compile it again and resubmit.'],
  source_invalid: ['工程包无效或与工程类型不符，请重新编译后再提交。', 'The project package is invalid or does not match its type. Compile it again and resubmit.'],
  cover_invalid: ['封面图片无效，请重新截取封面。', 'The cover image is invalid. Capture the cover again.'],
  preview_video_failed: ['卡片预览视频生成失败，已保留当前草稿。请检查本机浏览器与视频编码环境后重试。', 'Failed to generate the card preview video. Your draft is preserved; check your local browser/encoder and retry.'],
  preview_video_required: ['服务端要求新投稿包含卡片预览视频，请升级 MotionHarness 后重试。', 'The server requires a card preview video for new submissions. Upgrade MotionHarness and retry.'],
  studio_runtime_required: ['服务端要求投稿包含在线 Studio 运行时，请升级 MotionHarness 并重新编译后重试。', 'The server requires an online Studio runtime for submissions. Upgrade MotionHarness, rebuild, and retry.'],
  preview_video_invalid: ['卡片预览视频校验失败，请重新编译后再提交。', 'The card preview video failed validation. Compile again and resubmit.'],
  invalid_build_manifest: ['本地编译信息不完整，请重新编译后再提交。', 'The local build details are incomplete. Compile again and resubmit.'],
  invalid_build_mode: ['本地编译信息不完整，请重新编译后再提交。', 'The local build details are incomplete. Compile again and resubmit.'],
  local_build_required: ['服务需要本地编译后的投稿包，请更新 MotionHarness 后重试。', 'The service needs a locally built package. Update MotionHarness and retry.'],
  local_build_disabled: ['服务暂不接受本地编译的投稿包，请稍后再试。', 'The service does not accept locally built packages right now. Try again later.'],
  version_conflict: ['投稿状态已更新，请刷新后核对再继续。', 'The submission changed. Reload and review it before continuing.'],
  candidate_conflict: ['投稿状态已更新，请刷新后核对再继续。', 'The submission changed. Reload and review it before continuing.'],
  idempotency_conflict: ['这次提交与之前的请求冲突，请刷新后重试。', 'This request conflicts with an earlier one. Reload and retry.'],
  object_changed: ['上传的文件已变化，请重新提交。', 'The uploaded file changed. Submit again.'],
  retry_unavailable: ['这次投稿当前不能重试，请刷新查看最新状态。', 'This submission cannot be retried now. Reload to see its latest state.'],
  reclaim_pending: ['上一次处理环境仍在清理，请稍后重试。', 'The previous processing environment is still being cleaned up. Try again later.'],
  draft_changed: ['投稿草稿已更新，请刷新后继续。', 'The submission draft changed. Reload to continue.'],
  draft_locked: ['这个版本已提交或正在等待回执，请恢复同一投稿或另建草稿。', 'This version was submitted or is awaiting a receipt. Resume it or create a separate draft.'],
  preparation_incomplete: ['请先完成当前工程的整理，再预览或投稿。', 'Finish preparing the project before previewing or submitting it.'],
  preparation_running: ['请等待 Agent 完成当前整理。', 'Wait for the agent to finish the current preparation.'],
  project_changed: ['工程有新改动，请打开最新预览重新确认。', 'The project changed. Open the current preview and confirm it again.'],
  project_unavailable: ['找不到这份草稿的工程目录，恢复后可以继续。', 'The project directory is unavailable. Restore it to continue.'],
  preview_required: ['请先完成预览核对，再锁定投稿包。', 'Preview and verify this version before locking the package.'],
  package_not_frozen: ['请先确认预览并锁定当前投稿包。', 'Confirm the preview and lock the current package first.'],
  review_result_required: ['上一版本有审核结果后才能准备新版本。', 'The previous version needs a review result before you prepare a new one.'],
  preview_failed: ['预览校验失败，请检查素材与场景后提交新版本。', 'Preview validation failed. Check the assets and scene, then submit a new version.'],
  build_failed: ['工程构建失败，请在本地修复后提交新版本。', 'The project did not build. Fix it locally and submit a new version.'],
  dependency_unavailable: ['工程依赖无法获取，请检查锁文件后提交新版本。', 'Project dependencies could not be fetched. Check the lockfile and submit a new version.'],
  project_limit: ['已达到当前账户的云端工程数量上限，请先删除旧的云端项目后再上传。', 'Cloud project limit reached. Delete an existing cloud project first, then upload again.'],
  build_limit: ['当前有其他云端构建正在处理中，请稍候再试。', 'Another cloud build is still processing. Please wait a moment and try again.'],
  build_conflict: ['检测到更新的云端构建版本，请刷新状态后重试。', 'A newer cloud build replaced this one. Refresh status and try again.'],
  share_exists: ['该项目已存在有效分享链接，请重新生成或刷新状态。', 'An active share link already exists. Regenerate or refresh status.'],
  invalid_share_password: ['访问密码格式无效，请使用 4~64 位不含控制字符的密码。', 'Invalid share password. Use 4–64 characters without control characters.'],
  cli_session_required: ['登录已失效，请重新登录后继续。', 'Your sign-in expired. Sign in again to continue.'],
  unauthorized: ['登录已失效，请重新登录后继续。', 'Your sign-in expired. Sign in again to continue.'],
  studio_unavailable: ['该构建暂不支持在线 Studio，请重新本地构建并上传。', 'This build does not support online Studio yet. Rebuild locally and upload again.'],
};

export function codedErrorMessage(code: string | undefined, copy: Copy) {
  return code && Object.hasOwn(codedErrors, code) ? copy(...codedErrors[code]) : undefined;
}

export function localizedError(error: unknown, copy: Copy, { showUnknownCode = true }: { showUnknownCode?: boolean } = {}) {
  const raw = typeof error === 'string' ? error : errorMessage(error);
  const code = typeof error === 'string'
    ? error
    : (error instanceof HomeRequestError ? error.code : undefined) ?? /^([a-z][a-z0-9_]+):/.exec(raw)?.[1];
  const matched = codedErrorMessage(code, copy);
  if (matched) return matched;
  if (showUnknownCode && code && typeof error !== 'string') {
    return copy(`操作未完成（错误代码 ${code}）。请刷新后重试；如果仍然出现，请把错误代码提供给 MotionHarness。`, errorText(error));
  }
  return typeof error === 'string' ? error : errorText(error);
}
