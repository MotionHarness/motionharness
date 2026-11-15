import {ArrowRight, RefreshCw} from 'lucide-react';
import type {ReactNode} from 'react';
import {useCommunity, type CommunityMessage} from './context.js';
import {HubError, type ProjectType, type SubmissionState} from './model.js';

const errors: Record<string, CommunityMessage> = {
  hub_not_configured: '模板服务尚未配置。请稍后再来。',
  hub_disabled: '模板社区暂未开放。请稍后再来。',
  submissions_disabled: '投稿暂时关闭，已有投稿仍可查看。',
  network_error: '无法连接模板服务，请检查网络后重试。',
  invalid_response: '服务返回的数据无法读取，请稍后重试。',
  runtime_invalid: '运行文件清单校验失败，暂时无法体验此版本。',
  source_mismatch: '源码摘要与此版本不一致，请刷新页面。',
  login_required: '登录已过期，请刷新页面后重新登录。',
  auth_not_configured: '登录服务暂未开放，请稍后再试。',
  csrf_failed: '登录状态已变化，请刷新页面后重试。',
  admin_required: '此账户没有管理权限。',
  external_source_links_disabled: '目前不允许投稿外部来源链接。已保留草稿，可以移除链接后重试。',
  invalid_external_source_url: '请输入不含登录凭据的公开 HTTPS 链接，或留空。',
  favorites_limit: '收藏已满。请移除一个模板后再试。',
  reviewer_required: '此账户没有审核权限。',
  not_found: '此内容不存在或已停止公开。',
  template_withdrawn: '此模板已下架，无法继续分发。',
  version_conflict: '当前版本已变化。请刷新候选并重新审核。',
  candidate_conflict: '候选产物已变化。请刷新候选并重新审核。',
  idempotency_conflict: '提交内容与此前请求不一致，请刷新投稿状态。',
  reclaim_pending: '上次处理仍在结束中，请稍后再试。',
  retry_unavailable: '此投稿当前不能重试，请刷新进度。',
  upload_too_large: '工程包超过服务允许的大小，请缩小后重新投稿。',
  upload_expired: '上传授权已过期，请重新上传。',
  upload_failed: '上传未完成，请检查网络后重试。',
  upload_interrupted: '本次传输已停止。服务端投稿尚未取消，你可以继续提交或取消投稿。',
  archive_invalid: '工程包无效，请在 MotionHarness 中重新打包。',
  dependency_unavailable: '工程依赖无法获取，请检查锁文件后提交新版本。',
  build_failed: '工程构建失败，请在本地修复后提交新版本。',
  preview_failed: '预览校验失败，请检查素材与场景后提交新版本。',
  lease_expired: '处理任务已过期，可在服务允许后重试。',
  rate_limited: '请求过于频繁，请稍后再试。',
  studio_rate_limited: '此账户本小时的使用次数已达上限，请稍后再试。',
  experience_rate_limited: '此账户本小时的使用次数已达上限，请稍后再试。',
  download_rate_limited: '此账户本小时的使用次数已达上限，请稍后再试。',
  too_many_sessions: '同时打开的模板 Studio 过多，请关闭其他页面或稍后再试。',
  studio_unavailable: '该模板暂不支持在线 Studio。',
  capability_expired: '访问授权已过期，请重新开始。',
};

export function errorCode(error: unknown): string {
  if (error instanceof HubError) return error.code;
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : '';
}
export function hubErrorMessage(error: unknown): CommunityMessage {
  const code = errorCode(error);
  return Object.hasOwn(errors, code) ? errors[code] : '模板服务暂时不可用，请稍后重试。';
}

/** Starts a browser download of a granted `.vmg` without sending a referrer. */
export function saveDownload(url: string, versionId: string) {
  const anchor = document.createElement('a'); anchor.href = url; anchor.rel = 'noreferrer'; anchor.referrerPolicy = 'no-referrer'; anchor.download = `MotionHarness-${versionId}.vmg`;
  document.body.append(anchor); anchor.click(); anchor.remove();
}

export function ErrorNotice({error, retry}: {error: unknown; retry?: () => void}) {
  const {t} = useCommunity();
  const code = errorCode(error);
  return <div className="hub-error" role="alert"><p>{t(hubErrorMessage(error))}</p>
    {code && <code>{code}</code>}{retry && <button data-telemetry-id="studio.community.shared.retry" className="hub-button" onClick={retry}><RefreshCw size={14}/>{t('重新加载')}</button>}</div>;
}

export function Loading() {
  const {t} = useCommunity();
  return <div className="hub-loading" role="status"><RefreshCw size={18}/>{t('正在加载模板…')}</div>;
}
export function Empty({title, children}: {title: string; children?: ReactNode}) {
  return <div className="hub-empty"><span className="hub-empty-mark" aria-hidden="true">◫</span><h2>{title}</h2>{children}</div>;
}
export function TypeBadge({type}: {type: ProjectType | null}) {
  const {t} = useCommunity();
  return <span className="hub-type" data-type={type ?? 'unknown'}>{type === 'pro' ? 'Pro' : type === 'standard' ? 'Standard' : t('识别中')}</span>;
}
export const stateMessages: Record<SubmissionState, CommunityMessage> = {
  uploading: '等待上传', processing: '处理中', pending_review: '待人工审核', failed: '处理失败', rejected: '未通过审核', published: '已发布', cancelled: '已取消',
};
const phaseMessages: Record<string, CommunityMessage> = {
  queued: '排队中', prepare: '校验原始工程', preparing: '校验原始工程', input: '固定原始工程', dependencies: '准备依赖',
  build: '构建动效', building: '构建动效', validate: '验证预览与文件', validating: '验证预览与文件', screenshot: '生成封面',
  reclaiming: '结束上次处理', completed: '处理完成', pending_review: '待人工审核',
};
export function Phase({phase}: {phase: string}) {
  const {t} = useCommunity();
  return <span>{Object.hasOwn(phaseMessages, phase) ? t(phaseMessages[phase]) : t('服务正在处理')} <code className="hub-phase-code">{phase}</code></span>;
}
export function PageHeading({eyebrow, title, description, action}: {eyebrow: string; title: string; description: string; action?: ReactNode}) {
  return <div className="hub-heading"><div><span className="hub-eyebrow"><i/>{eyebrow}</span><h1>{title}</h1><p>{description}</p></div>{action}</div>;
}
export function CatalogLink() {
  const {t, href} = useCommunity();
  return <a href={href('/templates/')} className="hub-text-link">{t('浏览模板')}<ArrowRight size={14}/></a>;
}
export function formatTime(time: number): string {
  return `${Math.floor(time / 60).toString().padStart(2, '0')}:${Math.floor(time % 60).toString().padStart(2, '0')}.${Math.floor(time % 1 * 10)}`;
}
