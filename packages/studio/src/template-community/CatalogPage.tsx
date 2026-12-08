import {useCallback, useLayoutEffect, useRef, useState, type ReactNode} from 'react';
import {ArrowLeft, ArrowRight, Flame, Search, Sparkles, X} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {ButtonGroup} from '@motionharness/ui/button-group';
import {Input} from '@motionharness/ui/input';
import {TEMPLATE_PURPOSES, TEMPLATE_STYLES, isTemplatePurpose, isTemplateStyle, legacyCategoryPurpose, type CatalogSort, type TemplatePurpose, type TemplateStyle} from './taxonomy.js';
import {useCommunity, type CommunityMessage} from './context.js';
import {useResource} from './hooks.js';
import type {CommunityClient, ProjectType} from './model.js';
import {CommunityHeading, Empty, ErrorNotice, Loading, TemplateTile} from './shared.js';

interface CatalogQuery {
  q: string;
  projectType?: ProjectType;
  purpose?: TemplatePurpose;
  styles: TemplateStyle[];
  sort: CatalogSort;
  featuredOnly: boolean;
  cursor?: string;
}

function queryFromUrl(): CatalogQuery {
  if (typeof location === 'undefined') return {q: '', styles: [], sort: 'latest', featuredOnly: false};
  const params = new URLSearchParams(location.search);
  const purpose = params.get('purpose'), projectType = params.get('projectType'), sort = params.get('sort');
  return {
    q: (params.get('q') ?? '').trim().slice(0, 200),
    projectType: projectType === 'standard' || projectType === 'pro' ? projectType : undefined,
    purpose: isTemplatePurpose(purpose) ? purpose : legacyCategoryPurpose(params.get('category')),
    styles: [...new Set((params.get('styles') ?? '').split(',').filter(isTemplateStyle))],
    sort: sort === 'hot' || sort === 'favorites' ? sort : 'latest',
    featuredOnly: params.get('featured') === 'true',
  };
}
function queryToUrl(query: CatalogQuery) {
  if (typeof location === 'undefined' || typeof history === 'undefined') return;
  const url = new URL(location.href);
  const put = (key: string, value: string | undefined) => value ? url.searchParams.set(key, value) : url.searchParams.delete(key);
  put('category', undefined);
  put('purpose', query.purpose);
  put('styles', query.styles.length ? query.styles.join(',') : undefined);
  put('projectType', query.projectType);
  put('sort', query.sort === 'latest' ? undefined : query.sort);
  put('featured', query.featuredOnly ? 'true' : undefined);
  put('q', query.q || undefined);
  if (url.href !== location.href) history.replaceState(history.state, '', url.pathname + url.search + url.hash);
}

function querySignature(query: CatalogQuery): string {
  return JSON.stringify([query.q, query.projectType ?? '', query.purpose ?? '', [...query.styles].sort(), query.sort, query.featuredOnly]);
}
function catalogCacheKey(query: CatalogQuery): string {
  return JSON.stringify([querySignature(query), query.cursor ?? '']);
}

export function CatalogPage({client, afterHeading}: {client: CommunityClient; afterHeading?: ReactNode}) {
  const {t, viewCache, paginationStore, onViewReady} = useCommunity();
  const [initialState] = useState(() => {
    const base = queryFromUrl();
    const saved = paginationStore?.read(querySignature(base));
    const query: CatalogQuery = saved ? {...base, cursor: saved.cursor} : base;
    return {
      query,
      previous: saved?.previous ?? [],
      cachedHome: viewCache?.getHome(),
      cachedCatalog: viewCache?.getCatalog(catalogCacheKey(query)),
    };
  });
  const [query, setQuery] = useState<CatalogQuery>(() => initialState.query);
  const [search, setSearch] = useState(() => initialState.query.q);
  const [previous, setPrevious] = useState<(string | undefined)[]>(() => initialState.previous);
  const catalogRef = useRef<HTMLElement>(null);
  const filtered = !!(query.q || query.projectType || query.purpose || query.styles.length || query.featuredOnly);
  const loadHome = useCallback(async (signal: AbortSignal) => {
    const value = await client.home({signal});
    viewCache?.setHome(value);
    return value;
  }, [client, viewCache]);
  const loadCatalog = useCallback(async (signal: AbortSignal) => {
    const value = await client.catalog({
      projectType: query.projectType, purpose: query.purpose, styles: query.styles.length ? query.styles : undefined, sort: query.sort, featured: query.featuredOnly || undefined, q: query.q, cursor: query.cursor, signal,
    });
    viewCache?.setCatalog(catalogCacheKey(query), value);
    return value;
  }, [client, query, viewCache]);
  const home = useResource(loadHome, false, false, initialState.cachedHome ? {value: initialState.cachedHome, skipFetch: true} : undefined);
  const catalog = useResource(loadCatalog, false, true, initialState.cachedCatalog ? {value: initialState.cachedCatalog, skipFetch: true} : undefined);
  const viewReady = home.resource.kind !== 'loading' && catalog.resource.kind !== 'loading';
  useLayoutEffect(() => {
    if (viewReady) onViewReady?.();
  }, [viewReady, onViewReady]);

  function scrollToCatalog() {
    catalogRef.current?.scrollIntoView?.({behavior: 'smooth', block: 'start'});
  }
  function update(patch: Partial<CatalogQuery>, scroll = false) {
    setPrevious([]);
    setQuery(current => {
      const next = {...current, ...patch, cursor: undefined};
      queryToUrl(next);
      paginationStore?.write({querySignature: querySignature(next), cursor: undefined, previous: []});
      return next;
    });
    if (scroll) scrollToCatalog();
  }
  function changePage(nextCursor: string | undefined, nextPrevious: (string | undefined)[]) {
    setPrevious(nextPrevious);
    setQuery(current => {
      const next = {...current, cursor: nextCursor};
      paginationStore?.write({querySignature: querySignature(next), cursor: nextCursor, previous: nextPrevious});
      return next;
    });
    scrollToCatalog();
  }

  return <>
    <CommunityHeading/>
    {afterHeading}
    {home.resource.kind === 'loading' ? <Loading/> : <>
    {home.resource.kind === 'ready' && <>
      {home.resource.value.weeklyHot.length > 0 && <section className="hub-home-section" aria-labelledby="hub-weekly-hot-heading">
        <div className="hub-section-head">
          <h2 id="hub-weekly-hot-heading"><Flame size={17} aria-hidden="true"/>{t('本周热门')}</h2>
          <Button variant="ghost" size="sm" data-telemetry-id="studio.community.catalog.view-hot" className="hub-section-more" onClick={() => update({sort: 'hot', featuredOnly: false}, true)}>
            {t('查看最热')}<ArrowRight size={14} aria-hidden="true"/>
          </Button>
        </div>
        <div className="hub-grid">{home.resource.value.weeklyHot.map(item => <TemplateTile key={item.versionId} template={item}/>)}</div>
      </section>}
      {home.resource.value.featured.length > 0 && <section className="hub-home-section" aria-labelledby="hub-featured-heading">
        <div className="hub-section-head">
          <h2 id="hub-featured-heading"><Sparkles size={17} aria-hidden="true"/>{t('编辑精选')}</h2>
          {home.resource.value.hasMoreFeatured && <Button variant="ghost" size="sm" data-telemetry-id="studio.community.catalog.view-featured" className="hub-section-more" onClick={() => update({featuredOnly: true}, true)}>
            {t('查看全部精选')}<ArrowRight size={14} aria-hidden="true"/>
          </Button>}
        </div>
        <div className="hub-grid">{home.resource.value.featured.map(item => <TemplateTile key={item.versionId} template={item}/>)}</div>
      </section>}
    </>}

    <section ref={catalogRef} className="hub-home-section hub-catalog-section" aria-labelledby="hub-catalog-heading">
      <div className="hub-section-head">
        <h2 id="hub-catalog-heading">{t(query.featuredOnly ? '编辑精选' : !filtered && query.sort === 'latest' ? '最新投稿' : '全部模板')}</h2>
        {query.featuredOnly && <Button variant="outline" size="sm" data-telemetry-id="studio.community.catalog.leave-featured" className="hub-button" onClick={() => update({featuredOnly: false})}>
          <X size={14} aria-hidden="true"/>{t('退出精选筛选')}
        </Button>}
      </div>
      <FacetBar label={t('模板用途')} allLabel={t('全部')} items={TEMPLATE_PURPOSES} counts={home.resource.kind === 'ready' ? home.resource.value.facets?.purposes : undefined}
        selected={query.purpose ? [query.purpose] : []} telemetryId="studio.community.catalog.purpose" onAll={() => update({purpose: undefined})} onToggle={id => update({purpose: query.purpose === id ? undefined : id})}/>
      <FacetBar label={t('模板风格')} allLabel={t('全部')} items={TEMPLATE_STYLES} counts={home.resource.kind === 'ready' ? home.resource.value.facets?.styles : undefined}
        selected={query.styles} telemetryId="studio.community.catalog.style" onAll={() => update({styles: []})}
        onToggle={id => update({styles: query.styles.includes(id) ? query.styles.filter(item => item !== id) : [...query.styles, id]})}/>
      <div className="hub-catalog-tools">
        <div className="hub-catalog-tool-groups">
          {!query.featuredOnly && <ButtonGroup className="hub-filters" variant="segmented" aria-label={t('排序方式')}>
            <Button size="sm" variant="ghost" data-telemetry-id="studio.community.catalog.sort-latest" aria-pressed={query.sort === 'latest'} onClick={() => update({sort: 'latest'})}>{t('最新')}</Button>
            <Button size="sm" variant="ghost" data-telemetry-id="studio.community.catalog.sort-hot" aria-pressed={query.sort === 'hot'} onClick={() => update({sort: 'hot'})}>{t('最热')}</Button>
            <Button size="sm" variant="ghost" data-telemetry-id="studio.community.catalog.sort-favorites" aria-pressed={query.sort === 'favorites'} onClick={() => update({sort: 'favorites'})}>{t('最多收藏')}</Button>
          </ButtonGroup>}
          <ButtonGroup className="hub-filters" variant="segmented" aria-label={t('模板类型')}>
            <Button size="sm" variant="ghost" data-telemetry-id="studio.community.catalog.filter-all" aria-pressed={!query.projectType} onClick={() => update({projectType: undefined})}>{t('全部类型')}</Button>
            <Button size="sm" variant="ghost" data-telemetry-id="studio.community.catalog.filter-standard" aria-pressed={query.projectType === 'standard'} onClick={() => update({projectType: 'standard'})}>Standard</Button>
            <Button size="sm" variant="ghost" data-telemetry-id="studio.community.catalog.filter-pro" aria-pressed={query.projectType === 'pro'} onClick={() => update({projectType: 'pro'})}>Pro</Button>
          </ButtonGroup>
        </div>
        <form role="search" onSubmit={event => { event.preventDefault(); update({q: search.trim()}); }}>
          <label className="hub-search"><Search size={14} aria-hidden="true"/><Input type="search" data-telemetry-id="studio.community.catalog.search" aria-label={t('搜索模板')} placeholder={t('搜索模板')} maxLength={200} value={search} onChange={event => setSearch(event.target.value)}/></label>
          <Button variant="outline" data-telemetry-id="studio.community.catalog.submit-search" className="hub-button" type="submit">{t('搜索')}</Button>
        </form>
      </div>
      {catalog.resource.kind === 'loading' && <Loading/>}
      {catalog.resource.kind === 'error' && <ErrorNotice error={catalog.resource.error} retry={catalog.reload}/>}
      {catalog.resource.kind === 'ready' && (() => {
        const {items, nextCursor} = catalog.resource.value;
        const refreshing = Boolean(catalog.resource.refreshing);
        return <>
          {items.length === 0
            ? <Empty title={t(filtered ? '没有找到符合条件的模板' : '还没有公开模板')}><p>{t('试试其他关键词，或投稿你的第一个作品。')}</p></Empty>
            : <div className={refreshing ? 'hub-grid hub-grid--refreshing' : 'hub-grid'} aria-busy={refreshing || undefined}>{items.map(item => <TemplateTile key={item.versionId} template={item}/>)}</div>}
          {(previous.length > 0 || nextCursor) && <nav className="hub-pagination" aria-label={t('模板分页')}>
            <Button variant="outline" data-telemetry-id="studio.community.catalog.page-previous" className="hub-button" disabled={!previous.length || refreshing} onClick={() => changePage(previous.at(-1), previous.slice(0, -1))}><ArrowLeft size={14}/>{t('上一页')}</Button>
            <Button variant="outline" data-telemetry-id="studio.community.catalog.page-next" className="hub-button" disabled={!nextCursor || refreshing} onClick={() => {if (nextCursor) changePage(nextCursor, [...previous, query.cursor]);}}>{t('下一页')}<ArrowRight size={14}/></Button>
          </nav>}
        </>;
      })()}
    </section>
    </>}
  </>;
}

function FacetBar<Id extends string>({label, allLabel, items, counts, selected, telemetryId, onAll, onToggle}: {
  label: string; allLabel: string; items: readonly {id: Id; label: CommunityMessage}[]; counts?: Partial<Record<Id, number>>;
  selected: readonly Id[]; telemetryId: string; onAll: () => void; onToggle: (id: Id) => void;
}) {
  const {t} = useCommunity();
  const visible = items.filter(item => !counts || (counts[item.id] ?? 0) > 0 || selected.includes(item.id));
  return <div className="hub-category-bar" role="group" aria-label={label}>
    <Button size="sm" variant={selected.length === 0 ? 'secondary' : 'ghost'} data-telemetry-id={telemetryId} aria-pressed={selected.length === 0} onClick={onAll}>{allLabel}</Button>
    {visible.map(item => <Button key={item.id} size="sm" variant={selected.includes(item.id) ? 'secondary' : 'ghost'} data-telemetry-id={telemetryId}
      aria-pressed={selected.includes(item.id)} onClick={() => onToggle(item.id)}>{t(item.label)}{counts?.[item.id] ? <span className="hub-facet-count">{counts[item.id]}</span> : null}</Button>)}
  </div>;
}
