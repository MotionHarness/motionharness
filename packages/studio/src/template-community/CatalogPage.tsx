import {useCallback, useState, type ReactNode} from 'react';
import {ArrowLeft, ArrowRight, Search} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {ButtonGroup} from '@motionharness/ui/button-group';
import {Input} from '@motionharness/ui/input';
import {useCommunity} from './context.js';
import {useResource} from './hooks.js';
import type {CommunityClient, ProjectType} from './model.js';
import {CoreCreatorApplicationLink, Empty, ErrorNotice, Loading, PageHeading, TemplateTile} from './shared.js';

export function CatalogPage({client, afterHeading}: {client: CommunityClient; afterHeading?: ReactNode}) {
  const {t} = useCommunity();
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState<{q: string; projectType?: ProjectType; cursor?: string}>({q: ''});
  const [previous, setPrevious] = useState<(string | undefined)[]>([]);
  const {resource, reload} = useResource(useCallback((signal: AbortSignal) => client.catalog({...query, signal}), [client, query]));
  function filter(projectType?: ProjectType) { setPrevious([]); setQuery({q: query.q, projectType}); }
  return <>
    <PageHeading title={<span className="hub-wordmark">Motion Hub</span>} description={t('在线查看动效，挑一个模板交给 Agent，在本地继续创作。')} action={<CoreCreatorApplicationLink/>}/>
    {afterHeading}
    <div className="hub-catalog-tools"><ButtonGroup className="hub-filters" variant="segmented" aria-label={t('模板类型')}>
      <Button size="sm" variant="ghost" data-telemetry-id="studio.community.catalog.filter-all" aria-pressed={!query.projectType} onClick={() => filter()}>{t('全部模板')}</Button>
      <Button size="sm" variant="ghost" data-telemetry-id="studio.community.catalog.filter-standard" aria-pressed={query.projectType === 'standard'} onClick={() => filter('standard')}>Standard</Button>
      <Button size="sm" variant="ghost" data-telemetry-id="studio.community.catalog.filter-pro" aria-pressed={query.projectType === 'pro'} onClick={() => filter('pro')}>Pro</Button>
    </ButtonGroup><form role="search" onSubmit={event => { event.preventDefault(); setPrevious([]); setQuery({...query, q: search.trim(), cursor: undefined}); }}>
      <label className="hub-search"><Search size={14} aria-hidden="true"/><Input type="search" data-telemetry-id="studio.community.catalog.search" aria-label={t('搜索模板')} placeholder={t('搜索模板')} maxLength={200} value={search} onChange={event => setSearch(event.target.value)}/></label>
      <Button variant="outline" data-telemetry-id="studio.community.catalog.submit-search" className="hub-button" type="submit">{t('搜索')}</Button>
    </form></div>
    {resource.kind === 'loading' && <Loading/>}
    {resource.kind === 'error' && <ErrorNotice error={resource.error} retry={reload}/>}
    {resource.kind === 'ready' && <>
      {resource.value.items.length === 0 ? <Empty title={t(query.q || query.projectType ? '没有找到符合条件的模板' : '还没有公开模板')}><p>{t('试试其他关键词，或投稿你的第一个作品。')}</p></Empty>
        : <div className="hub-grid">{resource.value.items.map(template => <TemplateTile key={template.versionId} template={template}/>)}</div>}
      {(previous.length > 0 || resource.value.nextCursor) && <nav className="hub-pagination" aria-label={t('模板分页')}>
        <Button variant="outline" data-telemetry-id="studio.community.catalog.page-previous" className="hub-button" disabled={!previous.length} onClick={() => {setQuery({...query, cursor: previous.at(-1)}); setPrevious(previous.slice(0, -1));}}><ArrowLeft size={14}/>{t('上一页')}</Button>
        <Button variant="outline" data-telemetry-id="studio.community.catalog.page-next" className="hub-button" disabled={!resource.value.nextCursor} onClick={() => {if (resource.value.nextCursor) {setPrevious([...previous, query.cursor]); setQuery({...query, cursor: resource.value.nextCursor});}}}>{t('下一页')}<ArrowRight size={14}/></Button>
      </nav>}
    </>}
  </>;
}
