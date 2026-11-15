import {useCallback} from 'react';
import {Bookmark} from 'lucide-react';
import {useCommunity} from './context.js';
import {useOperation, useResource} from './hooks.js';
import {HubError, type HubClient} from './model.js';
import {templateLink} from './routes.js';
import {CatalogLink, Empty, ErrorNotice, Loading, PageHeading, TypeBadge} from './shared.js';

export function FavoritesPage({client, userId, csrfToken}: {client: HubClient; userId: string; csrfToken?: string}) {
  const {t, href} = useCommunity();
  const {resource, reload} = useResource(useCallback(async (signal: AbortSignal) => {
    const rows = await client.favorites({signal});
    if (rows.userId !== userId) throw new HubError('login_required', 401);
    return rows;
  }, [client, userId]));
  const operation = useOperation();
  async function remove(id: string) {
    const found = await operation.run(`favorite:${id}:false`, (signal, idempotencyKey) => client.favorite(id, false, {csrfToken, idempotencyKey, signal}));
    if (found === false) reload();
  }
  return <><PageHeading eyebrow="MotionHarness / Favorites" title={t('我的收藏')} description={t('收藏随账号同步，打开的是模板当前版本。已创建的本地工程不会自动更新。')}/>
    {resource.kind === 'loading' && <Loading/>}
    {resource.kind === 'error' && <ErrorNotice error={resource.error} retry={reload}/>}
    {resource.kind === 'ready' && <>
      {!resource.value.items.length && !resource.value.unavailableTemplateIds.length && <Empty title={t('还没有收藏模板')}><CatalogLink/></Empty>}
      <div className="hub-grid">{resource.value.items.map(template => <article key={template.id}>
        <a className="hub-template-card" href={href(templateLink(template.id, template.versionId))}>
          <div className="hub-cover"><img src={template.coverUrl} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer"/></div>
          <div className="hub-card-title"><h2>{template.title}</h2><TypeBadge type={template.projectType}/></div>
        </a>
        <button data-telemetry-id="studio.community.favorites.remove-favorite" className="hub-button" disabled={operation.pending} onClick={() => void remove(template.id)}><Bookmark size={14}/>{t('取消收藏')}</button>
      </article>)}</div>
      {resource.value.unavailableTemplateIds.length > 0 && <ul className="hub-unavailable-favorites">{resource.value.unavailableTemplateIds.map(id => <li key={id}>
        <span>{t('模板已停止公开')} <code>{id}</code></span>
        <button data-telemetry-id="studio.community.favorites.remove-unavailable-favorite" className="hub-button" disabled={operation.pending} onClick={() => void remove(id)}>{t('取消收藏')}</button>
      </li>)}</ul>}
    </>}
    {operation.error != null && <ErrorNotice error={operation.error}/>}
  </>;
}
