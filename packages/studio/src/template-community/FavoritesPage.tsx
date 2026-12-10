import {useCallback, useEffect, useLayoutEffect, useState, type ReactNode} from 'react';
import {Bookmark} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {useCommunity} from './context.js';
import {useOperation, useResource} from './hooks.js';
import {HubError, type CommunityClient} from './model.js';
import {CatalogLink, CommunityHeading, Empty, ErrorNotice, Loading, TemplateTile} from './shared.js';

export function FavoritesPage({client, userId, heading, afterHeading}: {client: CommunityClient; userId: string; heading?: ReactNode; afterHeading?: ReactNode}) {
  const {t, viewCache, onViewReady} = useCommunity();
  const [cached] = useState(() => viewCache?.getFavorites(userId));
  const {resource, reload} = useResource(useCallback(async (signal: AbortSignal) => {
    const rows = await client.favorites({signal});
    if (rows.userId !== userId) throw new HubError('login_required', 401);
    viewCache?.setFavorites(userId, rows);
    return rows;
  }, [client, userId, viewCache]), false, false, cached ? {value: cached, skipFetch: true} : undefined);
  useLayoutEffect(() => {
    if (resource.kind !== 'loading') onViewReady?.();
  }, [resource.kind, onViewReady]);
  useEffect(() => viewCache?.subscribeFavorites?.(() => reload()), [viewCache, reload]);
  const operation = useOperation();
  async function remove(id: string) {
    const found = await operation.run(`favorite:${id}:false`, (signal, idempotencyKey) => client.favorite(id, false, {idempotencyKey, signal}));
    if (found === false) {
      viewCache?.patchFavorite(id, false);
      if (!viewCache?.subscribeFavorites) reload();
    }
  }
  return <>{heading ?? <CommunityHeading/>}
    {afterHeading}
    <p className="hub-muted hub-favorites-note">{t('收藏随账户同步，打开的是模板当前版本。已创建的本地工程不会自动更新。')}</p>
    {resource.kind === 'loading' && <Loading/>}
    {resource.kind === 'error' && <ErrorNotice error={resource.error} retry={reload}/>}
    {resource.kind === 'ready' && <>
      {!resource.value.items.length && !resource.value.unavailableTemplateIds.length && <Empty title={t('还没有收藏模板')}><CatalogLink/></Empty>}
      {!!resource.value.items.length&&<div className="hub-grid">{resource.value.items.map(template => <TemplateTile key={template.id} template={template}
        action={<Button variant="outline" data-telemetry-id="studio.community.favorites.remove-favorite" className="hub-button" disabled={operation.pending} onClick={() => void remove(template.id)}>
          <Bookmark size={14}/>{t('取消收藏')}
        </Button>}/>)}</div>}
      {resource.value.unavailableTemplateIds.length > 0 && <ul className="hub-unavailable-favorites">{resource.value.unavailableTemplateIds.map(id => <li key={id}>
        <span>{t('模板已停止公开')} <code>{id}</code></span>
        <Button variant="outline" data-telemetry-id="studio.community.favorites.remove-unavailable-favorite" className="hub-button" disabled={operation.pending} onClick={() => void remove(id)}>{t('取消收藏')}</Button>
      </li>)}</ul>}
    </>}
    {operation.error != null && <ErrorNotice error={operation.error}/>}
  </>;
}
