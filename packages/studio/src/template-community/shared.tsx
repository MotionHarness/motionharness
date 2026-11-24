import {ArrowRight, ArrowUpRight, ChevronRight, LayoutGrid, RefreshCw} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {CornerFrame} from '@motionharness/ui/decoration';
import type {ReactNode} from 'react';
import {useCommunity, type CommunityMessage} from './context.js';
import {HubError, type ProjectType, type SubmissionState, type TemplateCard} from './model.js';
import {templateLink} from './routes.js';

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
  public_name_required: '请在账户页设置公开作者名，然后继续投稿。',
  external_source_links_disabled: '外部链接由运营配置。投稿资料已保留，请重试。',
  invalid_external_source_url: '请输入不含登录凭据的公开 HTTPS 链接，或留空。',
  favorites_limit: '收藏已满。请移除一个模板后再试。',
  not_found: '此内容不存在或已停止公开。',
  template_withdrawn: '此内容不存在或已停止公开。',
  upload_too_large: '工程包超过服务允许的大小，请缩小后重新投稿。',
  rate_limited: '请求过于频繁，请稍后再试。',
  experience_rate_limited: '此账户本小时的使用次数已达上限，请稍后再试。',
  download_rate_limited: '此账户本小时的使用次数已达上限，请稍后再试。',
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
    {code && <code>{code}</code>}{retry && <Button variant="outline" data-telemetry-id="studio.community.shared.retry" className="hub-button" onClick={retry}><RefreshCw size={14}/>{t('重新加载')}</Button>}</div>;
}

export function Loading() {
  const {t} = useCommunity();
  return <div className="hub-loading" role="status"><RefreshCw size={18}/>{t('正在加载模板…')}</div>;
}
export function Empty({title, children}: {title: string; children?: ReactNode}) {
  return <div className="hub-empty"><span className="hub-empty-mark" aria-hidden="true"><LayoutGrid size={22}/></span><h2>{title}</h2>{children}</div>;
}
export function TypeBadge({type}: {type: ProjectType | null}) {
  const {t} = useCommunity();
  return <span className="hub-type" data-type={type ?? 'unknown'}>{type === 'pro' ? 'Pro' : type === 'standard' ? 'Standard' : t('识别中')}</span>;
}
export const stateMessages: Record<SubmissionState, CommunityMessage> = {
  uploading: '等待上传', processing: '处理中', pending_review: '待人工审核', failed: '处理失败', rejected: '未通过审核', published: '已发布', cancelled: '已取消',
};
export function PageHeading({title, description, action}: {title: ReactNode; description?: string; action?: ReactNode}) {
  return <header className="hub-heading"><div><h1>{title}</h1>{description&&<p>{description}</p>}</div>{action}</header>;
}

export function CoreCreatorApplicationLink() {
  const {t} = useCommunity();
  return <Button variant="secondary" data-telemetry-id="studio.community.apply-core-creator" asChild><a className="hub-button" target="_blank" rel="noopener noreferrer"
    href="https://ecnm69st746d.feishu.cn/share/base/form/shrcnPfKRgKSP0gy8clsnizlOVg">
    {t('核心模板创作者申请')}<ArrowUpRight size={15} aria-hidden="true"/>
  </a></Button>;
}

export function TemplateTile({template, action}: {template: TemplateCard; action?: ReactNode}) {
  const {href} = useCommunity();
  return <CornerFrame asChild tone="neutral">
    <article className="hub-template-tile">
      <a className="hub-template-card" href={href(templateLink(template.id, template.versionNumber))}>
        <div className="hub-cover"><img src={template.coverUrl} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer"/></div>
        <div className="hub-card-body">
          <div className="hub-card-title"><h2 title={template.title}>{template.title}</h2><ChevronRight size={16} aria-hidden="true"/></div>
          <div className="hub-card-meta"><TypeBadge type={template.projectType}/>{template.author&&<span className="hub-card-author" title={template.author}>{template.author}</span>}</div>
        </div>
      </a>
      {action&&<div className="hub-card-actions">{action}</div>}
    </article>
  </CornerFrame>;
}
export function CatalogLink() {
  const {t, href} = useCommunity();
  return <a href={href('/templates/')} className="hub-text-link">{t('浏览模板')}<ArrowRight size={14}/></a>;
}
export function formatTime(time: number): string {
  return `${Math.floor(time / 60).toString().padStart(2, '0')}:${Math.floor(time % 60).toString().padStart(2, '0')}.${Math.floor(time % 1 * 10)}`;
}
