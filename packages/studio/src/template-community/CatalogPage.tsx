import {useCallback, useRef, useState, type ReactNode} from 'react';
import {ArrowLeft, ArrowRight, Flame, Search, Sparkles, X} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {ButtonGroup} from '@motionharness/ui/button-group';
import {Input} from '@motionharness/ui/input';
import {TEMPLATE_CATEGORIES, isTemplateCategory, type CatalogSort, type TemplateCategory} from './categories.js';
import {useCommunity} from './context.js';
import {useResource} from './hooks.js';
import type {CommunityClient, ProjectType} from './model.js';
import {CommunityHeading, Empty, ErrorNotice, Loading, TemplateTile} from './shared.js';

interface CatalogQuery {
  q: string;
  projectType?: ProjectType;
  category?: TemplateCategory;
  sort: CatalogSort;
  featuredOnly: boolean;
  cursor?: string;
}

// The filters live in the page URL, so a category link (from a detail page) or a reload keeps them.
function queryFromUrl(): CatalogQuery {
  if (typeof location === 'undefined') return {q: '', sort: 'latest', featuredOnly: false};
  const params = new URLSearchParams(location.search);
  const category = params.get('category'), projectType = params.get('projectType'), sort = params.get('sort');
  return {
    q: (params.get('q') ?? '').trim().slice(0, 200),
    projectType: projectType === 'standard' || projectType === 'pro' ? projectType : undefined,
    category: isTemplateCategory(category) ? category : undefined,
    sort: sort === 'hot' || sort === 'favorites' ? sort : 'latest',
    featuredOnly: params.get('featured') === 'true',
  };
}
function queryToUrl(query: CatalogQuery) {
  if (typeof location === 'undefined' || typeof history === 'undefined') return;
  const url = new URL(location.href);
  const put = (key: string, value: string | undefined) => value ? url.searchParams.set(key, value) : url.searchParams.delete(key);
  put('category', query.category);
  put('projectType', query.projectType);
  put('sort', query.sort === 'latest' ? undefined : query.sort);
  put('featured', query.featuredOnly ? 'true' : undefined);
  put('q', query.q || undefined);
  if (url.href !== location.href) history.replaceState(history.state, '', url.pathname + url.search + url.hash);
}

/** The template catalog: this week's trending and the editors' picks, then every template by category, sort, type and search. */
export function CatalogPage({client, afterHeading}: {client: CommunityClient; afterHeading?: ReactNode}) {
  const {t} = useCommunity();
  const [query, setQuery] = useState(queryFromUrl);
  const [search, setSearch] = useState(() => query.q);
  const [previous, setPrevious] = useState<(string | undefined)[]>([]);
  const catalogRef = useRef<HTMLElement>(null);
  const filtered = !!(query.q || query.projectType || query.category || query.featuredOnly);
  const home = useResource(useCallback((signal: AbortSignal) => client.home({signal}), [client]));
  const catalog = useResource(useCallback((signal: AbortSignal) => client.catalog({
    projectType: query.projectType, category: query.category, sort: query.sort, featured: query.featuredOnly || undefined, q: query.q, cursor: query.cursor, signal,
  }), [client, query]));

  function update(patch: Partial<CatalogQuery>, scroll = false) {
    setPrevious([]);
    setQuery(current => { const next = {...current, ...patch, cursor: undefined}; queryToUrl(next); return next; });
    if (scroll) catalogRef.current?.scrollIntoView({behavior: 'smooth', block: 'start'});
  }

  return <>
    <CommunityHeading/>
    {afterHeading}
    {/* if the front page cannot load, its sections stay hidden: the catalog below reports the service state once */}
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
      <div className="hub-category-bar" role="group" aria-label={t('模板分类')}>
        <Button size="sm" variant={!query.category ? 'secondary' : 'ghost'} data-telemetry-id="studio.community.catalog.category" aria-pressed={!query.category} onClick={() => update({category: undefined})}>{t('全部')}</Button>
        {TEMPLATE_CATEGORIES.map(item => <Button key={item.id} size="sm" variant={query.category === item.id ? 'secondary' : 'ghost'} data-telemetry-id="studio.community.catalog.category"
          aria-pressed={query.category === item.id} onClick={() => update({category: item.id})}>{t(item.label)}</Button>)}
      </div>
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
        return <>
          {items.length === 0
            ? <Empty title={t(filtered ? '没有找到符合条件的模板' : '还没有公开模板')}><p>{t('试试其他关键词，或投稿你的第一个作品。')}</p></Empty>
            : <div className="hub-grid">{items.map(item => <TemplateTile key={item.versionId} template={item}/>)}</div>}
          {(previous.length > 0 || nextCursor) && <nav className="hub-pagination" aria-label={t('模板分页')}>
            <Button variant="outline" data-telemetry-id="studio.community.catalog.page-previous" className="hub-button" disabled={!previous.length} onClick={() => {setQuery({...query, cursor: previous.at(-1)}); setPrevious(previous.slice(0, -1));}}><ArrowLeft size={14}/>{t('上一页')}</Button>
            <Button variant="outline" data-telemetry-id="studio.community.catalog.page-next" className="hub-button" disabled={!nextCursor} onClick={() => {if (nextCursor) {setPrevious([...previous, query.cursor]); setQuery({...query, cursor: nextCursor});}}}>{t('下一页')}<ArrowRight size={14}/></Button>
          </nav>}
        </>;
      })()}
    </section>
  </>;
}
