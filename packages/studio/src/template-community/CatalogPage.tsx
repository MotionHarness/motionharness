import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent} from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Flame,
  Heart,
  Search,
  Sparkles,
} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {ButtonGroup} from '@motionharness/ui/button-group';
import {CornerFrame} from '@motionharness/ui/decoration';
import {Dialog, DialogContent, DialogDescription, DialogTitle} from '@motionharness/ui/dialog';
import {Input} from '@motionharness/ui/input';
import {
  CatalogGridCard,
  SpotlightHeroCard,
  SpotlightRailItem,
} from './CatalogCards.js';
import {useCommunity, type CommunityMessage} from './context.js';
import type {DetailAccount} from './DetailPage.js';
import {useResource} from './hooks.js';
import {
  HubError,
  OperationKeys,
  type CommunityClient,
  type HomeCatalog,
  type ProjectType,
  type TemplateCard,
} from './model.js';
import {shouldHandleClientNavigation, type CommunityCatalogData} from './navigation.js';
import {Empty, ErrorNotice, Loading, PageHeading} from './shared.js';
import {
  isTemplatePurpose,
  isTemplateStyle,
  legacyCategoryPurpose,
  TEMPLATE_PURPOSES,
  TEMPLATE_STYLES,
  type CatalogSort,
  type TemplatePurpose,
  type TemplateStyle,
} from './taxonomy.js';

interface CatalogQuery {
  q: string;
  projectType?: ProjectType;
  purpose?: TemplatePurpose;
  styles: TemplateStyle[];
  sort: CatalogSort;
  featuredOnly: boolean;
  cursor?: string;
}

const CATALOG_PAGE_SIZE = 24;
const MAX_JUMP_STEPS = 10;
const REVALIDATE_COOLDOWN_MS = 30_000;

interface PageIndexState {
  sig: string;
  cursors: (string | undefined)[];
  exactLastPage: number | null;
}

type FavoritesState =
  | {kind: 'idle'; accountIdentity?: string}
  | {kind: 'loading'; accountIdentity?: string}
  | {kind: 'ready'; accountIdentity?: string; savedIds: ReadonlySet<string>}
  | {kind: 'error'; accountIdentity?: string; error: unknown};

function currentCatalogPath(): string {
  if (typeof location === 'undefined') return '/templates/';
  const url = new URL(location.href);
  url.searchParams.delete('error');
  return `${url.pathname}${url.search}`;
}

function buildPageTokens(
  currentPage: number,
  totalPages: number | null,
  discoveredPages: number,
  hasMoreAfterDiscovered: boolean,
): (number | 'ellipsis')[] {
  const maxShown = totalPages ?? discoveredPages;
  if (maxShown <= 0) return [];
  if (maxShown <= 7) {
    const pages: (number | 'ellipsis')[] = Array.from({length: maxShown}, (_, index) => index + 1);
    if (totalPages === null && hasMoreAfterDiscovered) pages.push('ellipsis');
    return pages;
  }
  const picked = new Set<number>([1, maxShown]);
  for (let page = currentPage - 1; page <= currentPage + 1; page += 1) {
    if (page >= 1 && page <= maxShown) picked.add(page);
  }
  if (currentPage <= 3) {
    picked.add(2);
    picked.add(3);
    picked.add(4);
  }
  if (currentPage >= maxShown - 2) {
    picked.add(maxShown - 1);
    picked.add(maxShown - 2);
    picked.add(maxShown - 3);
  }
  const sorted = [...picked].sort((a, b) => a - b);
  const tokens: (number | 'ellipsis')[] = [];
  for (let index = 0; index < sorted.length; index += 1) {
    const page = sorted[index];
    if (index > 0) {
      const gap = page - sorted[index - 1];
      if (gap === 2) tokens.push(sorted[index - 1] + 1);
      else if (gap > 2) tokens.push('ellipsis');
    }
    tokens.push(page);
  }
  if (totalPages === null && hasMoreAfterDiscovered) tokens.push('ellipsis');
  return tokens;
}

function queryFromUrl(): CatalogQuery {
  if (typeof location === 'undefined') return {q: '', styles: [], sort: 'latest', featuredOnly: false};
  const params = new URLSearchParams(location.search);
  const purpose = params.get('purpose');
  const projectType = params.get('projectType');
  const sort = params.get('sort');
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
  const put = (key: string, value: string | undefined) => (
    value ? url.searchParams.set(key, value) : url.searchParams.delete(key)
  );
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
  return JSON.stringify([
    query.q,
    query.projectType ?? '',
    query.purpose ?? '',
    [...query.styles].sort(),
    query.sort,
    query.featuredOnly,
  ]);
}

function catalogCacheKey(query: CatalogQuery): string {
  return JSON.stringify([querySignature(query), query.cursor ?? '']);
}

function FacetBar<Id extends string>({
  label,
  allLabel,
  items,
  counts,
  selected,
  telemetryId,
  onAll,
  onToggle,
}: {
  label: string;
  allLabel: string;
  items: readonly {id: Id; label: CommunityMessage}[];
  counts?: Partial<Record<Id, number>>;
  selected: readonly Id[];
  telemetryId: string;
  onAll: () => void;
  onToggle: (id: Id) => void;
}) {
  const {t} = useCommunity();
  const visible = items.filter(item => !counts || (counts[item.id] ?? 0) > 0 || selected.includes(item.id));
  return (
    <div className="hub-category-bar" role="group" aria-label={label}>
      <Button
        size="sm"
        variant={selected.length === 0 ? 'secondary' : 'ghost'}
        data-telemetry-id={telemetryId}
        aria-pressed={selected.length === 0}
        onClick={onAll}
      >
        {allLabel}
      </Button>
      {visible.map(item => (
        <Button
          key={item.id}
          size="sm"
          variant={selected.includes(item.id) ? 'secondary' : 'ghost'}
          data-telemetry-id={telemetryId}
          aria-pressed={selected.includes(item.id)}
          onClick={() => onToggle(item.id)}
        >
          {t(item.label)}
          {counts?.[item.id] ? <span className="hub-facet-count">{counts[item.id]}</span> : null}
        </Button>
      ))}
    </div>
  );
}

export function CatalogPage({
  client,
  account,
  externalSyncSeq = 0,
}: {
  client: CommunityClient;
  account?: DetailAccount;
  externalSyncSeq?: number;
}) {
  const {
    t,
    href,
    navigate,
    headingAction,
    viewCache,
    paginationStore,
    onViewReady,
    onFavoriteChange,
    renderLogin,
    requestLogin,
  } = useCommunity();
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
  const [pageIndex, setPageIndex] = useState<PageIndexState>(() => ({
    sig: querySignature(initialState.query),
    cursors: [...initialState.previous, initialState.query.cursor],
    exactLastPage: null,
  }));
  const [jumpInput, setJumpInput] = useState('');
  const [jumping, setJumping] = useState(false);
  const [jumpNotice, setJumpNotice] = useState<string | null>(null);
  const [selectedSpotlightIndex, setSelectedSpotlightIndex] = useState(0);
  const [loginReturnTo, setLoginReturnTo] = useState<string | null>(() => (
    typeof location !== 'undefined' && new URLSearchParams(location.search).has('error') ? currentCatalogPath() : null
  ));
  const accountIdentity = account === undefined
    ? undefined
    : JSON.stringify([account?.userId ?? null, account?.identityKey ?? null]);
  const [favoritesReload, setFavoritesReload] = useState(0);
  const [favoritesState, setFavoritesState] = useState<FavoritesState>(() => {
    if (!account) return {kind: 'idle', accountIdentity};
    const cached = account.userId ? viewCache?.getFavorites(account.userId) : undefined;
    if (cached) {
      return {kind: 'ready', accountIdentity, savedIds: new Set(cached.items.map(item => item.id))};
    }
    return {kind: 'loading', accountIdentity};
  });
  const [favoriteCountOverrides, setFavoriteCountOverrides] = useState<ReadonlyMap<string, {count: number; gen: number}>>(() => new Map());
  const [pendingFavoriteIds, setPendingFavoriteIds] = useState<ReadonlySet<string>>(() => new Set());
  const [favoriteError, setFavoriteError] = useState<unknown | null>(null);
  const [homeOverride, setHomeOverride] = useState<{seq: number; value: HomeCatalog} | null>(null);
  const [catalogOverride, setCatalogOverride] = useState<{seq: number; key: string; data: CommunityCatalogData} | null>(null);
  const catalogRef = useRef<HTMLElement>(null);
  const mountedRef = useRef(true);
  const jumpAbortRef = useRef<AbortController | null>(null);
  const revalidateControllerRef = useRef<AbortController | null>(null);
  const favoriteControllersRef = useRef<Map<string, AbortController>>(new Map());
  const favoriteOpKeysRef = useRef(new OperationKeys());
  const favoriteOverrideGenRef = useRef(0);
  const savedToggleGenRef = useRef<Map<string, number>>(new Map());
  const accountEpochRef = useRef(0);
  const prevAccountIdentityRef = useRef<string | undefined>(accountIdentity);
  const accountRef = useRef(account);
  accountRef.current = account;
  const accountIdentityRef = useRef(accountIdentity);
  accountIdentityRef.current = accountIdentity;
  const homeReqSeqRef = useRef(0);
  const catalogReqSeqRef = useRef(0);
  const lastRevalidateAtRef = useRef(Date.now());
  const prevExternalSyncSeqRef = useRef(externalSyncSeq);
  const queryRef = useRef(query);
  queryRef.current = query;
  const previousRef = useRef(previous);
  previousRef.current = previous;

  const currentSig = querySignature(query);
  const currentCacheKey = catalogCacheKey(query);
  const currentPage = previous.length + 1;
  const anyFiltered = Boolean(query.q || query.projectType || query.purpose || query.styles.length > 0 || query.featuredOnly);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      jumpAbortRef.current?.abort();
      jumpAbortRef.current = null;
      revalidateControllerRef.current?.abort();
      revalidateControllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (prevAccountIdentityRef.current !== accountIdentity) {
      prevAccountIdentityRef.current = accountIdentity;
      accountEpochRef.current += 1;
      for (const controller of favoriteControllersRef.current.values()) controller.abort();
      favoriteControllersRef.current.clear();
      favoriteOpKeysRef.current = new OperationKeys();
      savedToggleGenRef.current.clear();
      setPendingFavoriteIds(new Set());
      setFavoriteError(null);
      setFavoriteCountOverrides(new Map());
    }
    if (!account) {
      setFavoritesState({kind: 'idle', accountIdentity});
      return;
    }
    if (favoritesReload === 0 && account.userId) {
      const cached = viewCache?.getFavorites(account.userId);
      if (cached) {
        setFavoritesState({
          kind: 'ready',
          accountIdentity,
          savedIds: new Set(cached.items.map(item => item.id)),
        });
        return;
      }
    }
    const controller = new AbortController();
    setFavoritesState({kind: 'loading', accountIdentity});
    void (async () => {
      try {
        const rows = await client.favorites({signal: controller.signal});
        if (controller.signal.aborted) return;
        if (account.userId && rows.userId !== account.userId) {
          throw new HubError('login_required', 401);
        }
        if (account.userId) viewCache?.setFavorites(account.userId, rows);
        setFavoritesState({
          kind: 'ready',
          accountIdentity,
          savedIds: new Set(rows.items.map(item => item.id)),
        });
      } catch (error) {
        if (!controller.signal.aborted) {
          setFavoritesState({kind: 'error', accountIdentity, error});
        }
      }
    })();
    return () => {
      controller.abort();
    };
  }, [account, accountIdentity, client, favoritesReload, viewCache]);

  const favoritesReady = Boolean(account)
    && favoritesState.kind === 'ready'
    && favoritesState.accountIdentity === accountIdentity;
  const savedFavoriteIds = favoritesReady ? favoritesState.savedIds : undefined;
  const favoritesLoadError = Boolean(account)
    && favoritesState.kind === 'error'
    && favoritesState.accountIdentity === accountIdentity
    ? favoritesState.error
    : null;
  const favoriteDisabled = account === undefined || (Boolean(account) && !favoritesReady);

  const openLogin = useCallback((returnTo = currentCatalogPath()) => {
    if (requestLogin) requestLogin();
    else if (renderLogin) setLoginReturnTo(returnTo);
  }, [renderLogin, requestLogin]);

  const clearStaleCountOverrides = useCallback((items: readonly TemplateCard[], beforeGen: number) => {
    if (!items.length) return;
    const ids = new Set(items.map(item => item.id));
    setFavoriteCountOverrides(current => {
      let changed = false;
      const next = new Map(current);
      for (const id of ids) {
        const entry = next.get(id);
        if (entry && entry.gen < beforeGen && !favoriteControllersRef.current.has(id)) {
          next.delete(id);
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, []);

  const handleToggleFavorite = useCallback(async (template: TemplateCard) => {
    if (account === undefined) return;
    if (account === null) {
      openLogin(currentCatalogPath());
      return;
    }
    if (!favoritesReady || favoriteControllersRef.current.has(template.id)) return;
    const currentlySaved = Boolean(savedFavoriteIds?.has(template.id));
    const nextSaved = !currentlySaved;
    const baseCount = favoriteCountOverrides.get(template.id)?.count
      ?? (typeof template.favoriteCount === 'number' ? template.favoriteCount : 0);
    const epoch = accountEpochRef.current;
    const controller = new AbortController();
    favoriteControllersRef.current.set(template.id, controller);
    viewCache?.invalidateFavorites();
    setFavoriteError(null);
    setPendingFavoriteIds(current => {
      const next = new Set(current);
      next.add(template.id);
      return next;
    });
    try {
      const idempotencyKey = favoriteOpKeysRef.current.for(`favorite:${template.id}:${nextSaved}`);
      const confirmed = await client.favorite(template.id, nextSaved, {
        idempotencyKey,
        signal: controller.signal,
      });
      if (controller.signal.aborted || accountEpochRef.current !== epoch) return;
      const nextCount = Math.max(0, baseCount + ((confirmed ? 1 : 0) - (currentlySaved ? 1 : 0)));
      const gen = ++favoriteOverrideGenRef.current;
      savedToggleGenRef.current.set(template.id, gen);
      if (mountedRef.current) {
        setFavoritesState(current => {
          if (current.kind !== 'ready' || current.accountIdentity !== accountIdentity) return current;
          const nextIds = new Set(current.savedIds);
          if (confirmed) nextIds.add(template.id);
          else nextIds.delete(template.id);
          return {...current, savedIds: nextIds};
        });
        setFavoriteCountOverrides(current => {
          const next = new Map(current);
          next.set(template.id, {count: nextCount, gen});
          return next;
        });
      }
      if (onFavoriteChange) onFavoriteChange(template.id, confirmed, nextCount);
      else viewCache?.patchFavorite(template.id, confirmed, nextCount);
    } catch (error) {
      if (mountedRef.current && !controller.signal.aborted && accountEpochRef.current === epoch) {
        setFavoriteError(error);
      }
    } finally {
      if (favoriteControllersRef.current.get(template.id) === controller) {
        favoriteControllersRef.current.delete(template.id);
      }
      if (mountedRef.current && !controller.signal.aborted && accountEpochRef.current === epoch) {
        setPendingFavoriteIds(current => {
          if (!current.has(template.id)) return current;
          const next = new Set(current);
          next.delete(template.id);
          return next;
        });
      }
    }
  }, [account, accountIdentity, client, favoriteCountOverrides, favoritesReady, onFavoriteChange, openLogin, savedFavoriteIds, viewCache]);

  const loadHome = useCallback(async (signal: AbortSignal) => {
    const seq = ++homeReqSeqRef.current;
    const fetchGen = ++favoriteOverrideGenRef.current;
    const value = await client.home({signal});
    if (seq === homeReqSeqRef.current) {
      lastRevalidateAtRef.current = Date.now();
      viewCache?.setHome(value);
      clearStaleCountOverrides([...value.weeklyHot, ...value.featured], fetchGen);
      setHomeOverride({seq, value});
    }
    return {seq, value};
  }, [clearStaleCountOverrides, client, viewCache]);

  const loadCatalog = useCallback(async (signal: AbortSignal) => {
    const key = catalogCacheKey(query);
    const cached = viewCache?.getCatalog(key);
    const seq = ++catalogReqSeqRef.current;
    if (cached) {
      setCatalogOverride(current => (current && current.seq > seq ? current : {seq, key, data: cached}));
      return {seq, key, data: cached};
    }
    const fetchGen = ++favoriteOverrideGenRef.current;
    const data = await client.catalog({
      projectType: query.projectType,
      purpose: query.purpose,
      styles: query.styles.length ? query.styles : undefined,
      sort: query.sort,
      featured: query.featuredOnly || undefined,
      q: query.q,
      cursor: query.cursor,
      signal,
    });
    if (seq === catalogReqSeqRef.current) {
      lastRevalidateAtRef.current = Date.now();
      viewCache?.setCatalog(key, data);
      clearStaleCountOverrides(data.items, fetchGen);
      setCatalogOverride({seq, key, data});
    }
    return {seq, key, data};
  }, [clearStaleCountOverrides, client, query, viewCache]);

  const revalidateCatalog = useCallback(async (force: boolean) => {
    const now = Date.now();
    if (!force && now - lastRevalidateAtRef.current < REVALIDATE_COOLDOWN_MS) return;
    revalidateControllerRef.current?.abort();
    const controller = new AbortController();
    revalidateControllerRef.current = controller;
    lastRevalidateAtRef.current = now;

    const currentQuery = queryRef.current;
    const isFirstPage = previousRef.current.length === 0 && !currentQuery.cursor;
    const key = catalogCacheKey(currentQuery);
    const homeSeq = ++homeReqSeqRef.current;
    const catalogSeq = isFirstPage ? ++catalogReqSeqRef.current : null;
    const revalidateGen = ++favoriteOverrideGenRef.current;
    const activeAccount = accountRef.current;
    const activeAccountIdentity = accountIdentityRef.current;
    const revalidateAccountEpoch = accountEpochRef.current;
    let freshHome: HomeCatalog | undefined;
    let freshCatalog: CommunityCatalogData | undefined;

    const homeTask = client.home({signal: controller.signal})
      .then(value => {
        if (controller.signal.aborted || homeSeq !== homeReqSeqRef.current) return;
        freshHome = value;
        lastRevalidateAtRef.current = Date.now();
        viewCache?.setHome(value);
        clearStaleCountOverrides([...value.weeklyHot, ...value.featured], revalidateGen);
        setHomeOverride({seq: homeSeq, value});
      })
      .catch(() => {});

    const catalogTask = isFirstPage && catalogSeq !== null
      ? client.catalog({
        projectType: currentQuery.projectType,
        purpose: currentQuery.purpose,
        styles: currentQuery.styles.length ? currentQuery.styles : undefined,
        sort: currentQuery.sort,
        featured: currentQuery.featuredOnly || undefined,
        q: currentQuery.q,
        cursor: undefined,
        signal: controller.signal,
      })
        .then(data => {
          if (controller.signal.aborted || catalogSeq !== catalogReqSeqRef.current) return;
          freshCatalog = data;
          lastRevalidateAtRef.current = Date.now();
          viewCache?.setCatalog(key, data);
          clearStaleCountOverrides(data.items, revalidateGen);
          setPageIndex({
            sig: querySignature(currentQuery),
            cursors: data.nextCursor
              ? [...previousRef.current, currentQuery.cursor, data.nextCursor]
              : [...previousRef.current, currentQuery.cursor],
            exactLastPage: data.nextCursor ? null : previousRef.current.length + 1,
          });
          setCatalogOverride({seq: catalogSeq, key, data});
        })
        .catch(() => {})
      : Promise.resolve();

    const favoritesTask = activeAccount && typeof client.favorites === 'function'
      ? client.favorites({signal: controller.signal})
        .then(rows => {
          if (controller.signal.aborted || accountEpochRef.current !== revalidateAccountEpoch) return;
          if (activeAccount.userId && rows.userId !== activeAccount.userId) return;
          if (activeAccount.userId) viewCache?.setFavorites(activeAccount.userId, rows);
          setFavoritesState(current => {
            if (current.accountIdentity !== activeAccountIdentity) return current;
            const nextIds = new Set(rows.items.map(item => item.id));
            if (current.kind === 'ready') {
              for (const [id, gen] of savedToggleGenRef.current) {
                if (gen > revalidateGen) {
                  if (current.savedIds.has(id)) nextIds.add(id);
                  else nextIds.delete(id);
                }
              }
              for (const pendingId of favoriteControllersRef.current.keys()) {
                if (current.savedIds.has(pendingId)) nextIds.add(pendingId);
                else nextIds.delete(pendingId);
              }
            }
            return {kind: 'ready', accountIdentity: activeAccountIdentity, savedIds: nextIds};
          });
        })
        .catch(() => {})
      : Promise.resolve();

    await Promise.all([homeTask, catalogTask, favoritesTask]);
    if (!controller.signal.aborted && (freshHome || freshCatalog)) {
      const keepHome = homeSeq === homeReqSeqRef.current ? (freshHome ?? viewCache?.getHome()) : viewCache?.getHome();
      const keepCatalog = catalogSeq !== null && catalogSeq === catalogReqSeqRef.current ? freshCatalog : undefined;
      if (catalogSeq === null || catalogSeq === catalogReqSeqRef.current) {
        viewCache?.invalidateCatalog();
        if (keepHome) viewCache?.setHome(keepHome);
        if (keepCatalog) viewCache?.setCatalog(key, keepCatalog);
      }
    }
    if (revalidateControllerRef.current === controller) {
      revalidateControllerRef.current = null;
    }
  }, [clearStaleCountOverrides, client, viewCache]);

  useEffect(() => {
    if (externalSyncSeq === prevExternalSyncSeqRef.current) return;
    prevExternalSyncSeqRef.current = externalSyncSeq;
    void revalidateCatalog(true);
  }, [externalSyncSeq, revalidateCatalog]);

  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void revalidateCatalog(false);
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) void revalidateCatalog(false);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [revalidateCatalog]);

  const home = useResource(
    loadHome,
    false,
    false,
    initialState.cachedHome ? {value: {seq: 0, value: initialState.cachedHome}, skipFetch: true} : undefined,
  );
  const catalog = useResource(
    loadCatalog,
    false,
    true,
    initialState.cachedCatalog
      ? {value: {seq: 0, key: catalogCacheKey(initialState.query), data: initialState.cachedCatalog}, skipFetch: true}
      : undefined,
  );

  const resourceHome = home.resource.kind === 'ready' ? home.resource.value : undefined;
  const homeData = homeOverride && (!resourceHome || homeOverride.seq >= resourceHome.seq)
    ? homeOverride.value
    : resourceHome?.value;
  const homeLoading = !homeData && home.resource.kind === 'loading';

  const resourceCatalog = catalog.resource.kind === 'ready' ? catalog.resource.value : undefined;
  const matchedCatalogOverride = catalogOverride && catalogOverride.key === currentCacheKey ? catalogOverride : undefined;
  const useCatalogOverride = Boolean(
    matchedCatalogOverride && (
      !resourceCatalog
      || resourceCatalog.key !== currentCacheKey
      || matchedCatalogOverride.seq >= resourceCatalog.seq
    ),
  );
  const activeCatalogData = useCatalogOverride ? matchedCatalogOverride!.data : resourceCatalog?.data;
  const catalogStale = !useCatalogOverride && Boolean(resourceCatalog && resourceCatalog.key !== currentCacheKey);
  const catalogLoading = !activeCatalogData && catalog.resource.kind === 'loading';
  const catalogError = !activeCatalogData && catalog.resource.kind === 'error' ? catalog.resource.error : null;
  const catalogResourceRefreshing = catalog.resource.kind === 'ready' && Boolean(catalog.resource.refreshing);
  const settledCatalog = activeCatalogData && !catalogStale && (useCatalogOverride || !catalogResourceRefreshing)
    ? activeCatalogData
    : undefined;

  const viewReady = !homeLoading && !catalogLoading;
  useLayoutEffect(() => {
    if (viewReady) onViewReady?.();
  }, [viewReady, onViewReady]);

  useEffect(() => {
    if (!settledCatalog) return;
    const nextCursor = settledCatalog.nextCursor;
    setPageIndex(current => {
      const baseCursors = current.sig === currentSig ? [...current.cursors] : [...previous, query.cursor];
      for (let index = 0; index < previous.length; index += 1) baseCursors[index] = previous[index];
      baseCursors[currentPage - 1] = query.cursor;
      let exactLastPage = current.sig === currentSig ? current.exactLastPage : null;
      if (nextCursor) {
        const previousNextCursor = current.sig === currentSig ? current.cursors[currentPage] : undefined;
        const boundaryChanged = previousNextCursor !== undefined && previousNextCursor !== nextCursor;
        baseCursors[currentPage] = nextCursor;
        if (boundaryChanged) {
          baseCursors.length = currentPage + 1;
          exactLastPage = null;
        } else if (exactLastPage !== null && exactLastPage <= currentPage) {
          exactLastPage = null;
        }
      } else {
        baseCursors.length = currentPage;
        exactLastPage = currentPage;
      }
      if (
        current.sig === currentSig
        && current.exactLastPage === exactLastPage
        && current.cursors.length === baseCursors.length
        && current.cursors.every((item, index) => item === baseCursors[index])
      ) {
        return current;
      }
      return {sig: currentSig, cursors: baseCursors, exactLastPage};
    });
  }, [currentPage, currentSig, previous, query.cursor, settledCatalog]);

  const nextCursorChanged = Boolean(
    settledCatalog
    && pageIndex.sig === currentSig
    && settledCatalog.nextCursor
    && pageIndex.cursors[currentPage] !== undefined
    && pageIndex.cursors[currentPage] !== settledCatalog.nextCursor,
  );

  const effectiveCursors = useMemo(() => {
    const base = pageIndex.sig === currentSig ? [...pageIndex.cursors] : [...previous, query.cursor];
    for (let index = 0; index < previous.length; index += 1) base[index] = previous[index];
    base[currentPage - 1] = query.cursor;
    if (settledCatalog) {
      if (settledCatalog.nextCursor) {
        base[currentPage] = settledCatalog.nextCursor;
        if (nextCursorChanged) base.length = currentPage + 1;
      } else {
        base.length = currentPage;
      }
    }
    return base;
  }, [currentPage, currentSig, nextCursorChanged, pageIndex, previous, query.cursor, settledCatalog]);

  const effectiveExactLastPage = settledCatalog && !settledCatalog.nextCursor
    ? currentPage
    : nextCursorChanged
      ? null
      : pageIndex.sig === currentSig
        ? pageIndex.exactLastPage
        : null;

  function cancelJump() {
    if (jumpAbortRef.current) {
      jumpAbortRef.current.abort();
      jumpAbortRef.current = null;
    }
    setJumping(false);
  }

  function scrollToCatalog() {
    catalogRef.current?.scrollIntoView?.({behavior: 'smooth', block: 'start'});
  }

  function update(patch: Partial<CatalogQuery>, scroll = false) {
    cancelJump();
    setJumpNotice(null);
    setFavoriteError(null);
    setJumpInput('');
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
    cancelJump();
    setJumpNotice(null);
    setFavoriteError(null);
    setJumpInput('');
    setPrevious(nextPrevious);
    setQuery(current => {
      const next = {...current, cursor: nextCursor};
      paginationStore?.write({querySignature: querySignature(next), cursor: nextCursor, previous: nextPrevious});
      return next;
    });
    scrollToCatalog();
  }

  async function goToPage(rawTarget: number, totalPages: number | null) {
    const parsed = Math.floor(rawTarget);
    if (!Number.isFinite(parsed) || parsed < 1) return;
    setJumpNotice(null);
    const clamped = totalPages !== null ? Math.min(parsed, totalPages) : parsed;
    if (clamped === currentPage) {
      setJumpInput('');
      return;
    }
    if (clamped - 1 < effectiveCursors.length) {
      changePage(effectiveCursors[clamped - 1], effectiveCursors.slice(0, clamped - 1));
      return;
    }
    if (effectiveExactLastPage !== null) {
      const bounded = Math.min(clamped, effectiveExactLastPage);
      if (bounded === currentPage) {
        setJumpInput('');
        return;
      }
      changePage(effectiveCursors[bounded - 1], effectiveCursors.slice(0, bounded - 1));
      return;
    }
    cancelJump();
    const controller = new AbortController();
    jumpAbortRef.current = controller;
    setJumping(true);
    const target = Math.min(clamped, effectiveCursors.length + MAX_JUMP_STEPS);
    const cursors = [...effectiveCursors];
    const walkQuery = {...query};
    let exactEnd: number | null = null;
    try {
      while (cursors.length < target) {
        const stepCursor = cursors[cursors.length - 1];
        const stepKey = catalogCacheKey({...walkQuery, cursor: stepCursor});
        let stepData = viewCache?.getCatalog(stepKey);
        if (!stepData) {
          stepData = await client.catalog({
            projectType: walkQuery.projectType,
            purpose: walkQuery.purpose,
            styles: walkQuery.styles.length ? walkQuery.styles : undefined,
            sort: walkQuery.sort,
            featured: walkQuery.featuredOnly || undefined,
            q: walkQuery.q,
            cursor: stepCursor,
            signal: controller.signal,
          });
          viewCache?.setCatalog(stepKey, stepData);
        }
        if (controller.signal.aborted) return;
        if (!stepData.nextCursor) {
          exactEnd = cursors.length;
          break;
        }
        cursors.push(stepData.nextCursor);
      }
      if (controller.signal.aborted) return;
      const finalPage = exactEnd ?? Math.min(target, cursors.length);
      setPageIndex({sig: currentSig, cursors, exactLastPage: exactEnd});
      if (finalPage < clamped && exactEnd === null) {
        setJumpNotice(t('单次最多跨越 {0} 页，已跳转至第 {1} 页。', [MAX_JUMP_STEPS, finalPage]));
      }
      if (finalPage === currentPage) {
        setJumpInput('');
        return;
      }
      setJumpInput('');
      setPrevious(cursors.slice(0, finalPage - 1));
      setQuery(current => {
        const next = {...current, cursor: cursors[finalPage - 1]};
        paginationStore?.write({
          querySignature: querySignature(next),
          cursor: cursors[finalPage - 1],
          previous: cursors.slice(0, finalPage - 1),
        });
        return next;
      });
      scrollToCatalog();
    } catch {
      if (!controller.signal.aborted) {
        setJumpNotice(t('翻页请求失败，请稍后重试。'));
      }
    } finally {
      if (jumpAbortRef.current === controller) {
        jumpAbortRef.current = null;
        setJumping(false);
      }
    }
  }

  const purposeCounts = homeData?.facets?.purposes;
  const styleCounts = homeData?.facets?.styles;
  const totalListedCount = useMemo(() => {
    if (!purposeCounts) return 0;
    return Object.values(purposeCounts).reduce((sum, count) => sum + (count ?? 0), 0);
  }, [purposeCounts]);

  const estimatedTotalItems = useMemo(() => {
    if (!anyFiltered) return totalListedCount > 0 ? totalListedCount : null;
    const singlePurposeOnly = Boolean(
      query.purpose && !query.styles.length && !query.projectType && !query.featuredOnly && !query.q,
    );
    if (singlePurposeOnly && query.purpose) {
      const count = purposeCounts?.[query.purpose];
      return count && count > 0 ? count : null;
    }
    const singleStyleOnly = Boolean(
      query.styles.length === 1 && !query.purpose && !query.projectType && !query.featuredOnly && !query.q,
    );
    if (singleStyleOnly) {
      const count = styleCounts?.[query.styles[0]];
      return count && count > 0 ? count : null;
    }
    return null;
  }, [anyFiltered, purposeCounts, query.featuredOnly, query.projectType, query.purpose, query.q, query.styles, styleCounts, totalListedCount]);

  const knownTotalPages = useMemo(() => {
    if (effectiveExactLastPage !== null) return effectiveExactLastPage;
    if (estimatedTotalItems !== null) {
      return Math.max(Math.ceil(estimatedTotalItems / CATALOG_PAGE_SIZE), effectiveCursors.length);
    }
    return null;
  }, [effectiveCursors.length, effectiveExactLastPage, estimatedTotalItems]);

  const spotlightItems = useMemo(
    () => (homeData?.weeklyHot ?? []).slice(0, 4).map(item => {
      const override = favoriteCountOverrides.get(item.id)?.count;
      return override === undefined ? item : {...item, favoriteCount: override};
    }),
    [favoriteCountOverrides, homeData?.weeklyHot],
  );
  const featuredItems = useMemo(
    () => (homeData?.featured ?? []).slice(0, 4).map(item => {
      const override = favoriteCountOverrides.get(item.id)?.count;
      return override === undefined ? item : {...item, favoriteCount: override};
    }),
    [favoriteCountOverrides, homeData?.featured],
  );
  const showSpotlight = Boolean(homeData) && spotlightItems.length > 0;
  const showFeatured = Boolean(homeData) && featuredItems.length > 0;
  const activeHeroIndex = selectedSpotlightIndex < spotlightItems.length ? selectedSpotlightIndex : 0;
  const activeHero = spotlightItems[activeHeroIndex];
  const loginOpen = Boolean(loginReturnTo && account === null && renderLogin);

  const sectionHeading = t(query.featuredOnly ? '编辑精选' : !anyFiltered && query.sort === 'latest' ? '最新投稿' : '全部模板');

  const favoritesLink = (
    <Button
      variant="outline"
      asChild
      data-telemetry-id="studio.community.view-favorites"
      className="hub-button hub-web-heading-favorites"
      data-telemetry-region="hub.heading"
    >
      <a
        data-telemetry-id="studio.community.view-favorites"
        href={href('/templates/favorites/')}
        onClick={navigate ? event => {
          if (!shouldHandleClientNavigation(event)) return;
          event.preventDefault();
          navigate('/templates/favorites/');
        } : undefined}
      >
        <Heart size={15} strokeWidth={1.7} aria-hidden="true"/>
        <span>{t('我的收藏')}</span>
      </a>
    </Button>
  );

  return (
    <div className="hub-web-catalog">
      <PageHeading
        title={<span className="hub-wordmark">Motion Hub</span>}
        action={
          <div className="hub-web-heading-actions">
            {favoritesLink}
            {headingAction}
          </div>
        }
      />

      {homeLoading ? <Loading/> : (
        <>
          {showSpotlight && activeHero && (
            <section
              className="hub-home-section hub-web-spotlight"
              data-telemetry-region="hub.weekly-hot"
              aria-labelledby="hub-weekly-hot-heading"
            >
              <div className="hub-web-spotlight-head">
                <h2 id="hub-weekly-hot-heading" className="hub-web-spotlight-title">
                  <Flame size={16} aria-hidden="true"/>
                  <span>{t('本周热门')}</span>
                </h2>
                <Button
                  variant="ghost"
                  size="sm"
                  data-telemetry-id="studio.community.catalog.view-hot"
                  className="hub-section-more hub-web-spotlight-more"
                  onClick={() => update({sort: 'hot', featuredOnly: false}, true)}
                >
                  {t('查看最热')}<ArrowRight size={13} strokeWidth={1.7} aria-hidden="true"/>
                </Button>
              </div>

              <div className={spotlightItems.length === 1 ? 'hub-web-bento hub-web-bento--single' : 'hub-web-bento'}>
                <SpotlightHeroCard key={activeHero.versionId} template={activeHero}/>
                {spotlightItems.length > 1 && (
                  <div className="hub-web-rail-list" data-count={spotlightItems.length}>
                    {spotlightItems.map((item, index) => (
                      <SpotlightRailItem
                        key={item.versionId}
                        template={item}
                        selected={index === activeHeroIndex}
                        onSelect={() => setSelectedSpotlightIndex(index)}
                      />
                    ))}
                  </div>
                )}
              </div>
            </section>
          )}

          {showFeatured && (
            <section
              className="hub-home-section hub-web-featured"
              data-telemetry-region="hub.featured"
              aria-labelledby="hub-featured-heading"
            >
              <div className="hub-web-featured-head">
                <h2 id="hub-featured-heading" className="hub-web-spotlight-title">
                  <Sparkles size={16} aria-hidden="true"/>
                  <span>{t('编辑精选')}</span>
                </h2>
                {homeData?.hasMoreFeatured && (
                  <Button
                    variant="ghost"
                    size="sm"
                    data-telemetry-id="studio.community.catalog.view-featured"
                    className="hub-section-more hub-web-spotlight-more hub-web-featured-more"
                    onClick={() => update({featuredOnly: true}, true)}
                  >
                    {t('查看全部精选')}<ArrowRight size={13} strokeWidth={1.7} aria-hidden="true"/>
                  </Button>
                )}
              </div>

              <div className="hub-grid hub-web-featured-grid">
                {featuredItems.map((item, index) => (
                  <CatalogGridCard
                    key={item.versionId}
                    template={item}
                    rank={index + 1}
                    favoriteSaved={Boolean(savedFavoriteIds?.has(item.id))}
                    favoriteCount={favoriteCountOverrides.get(item.id)?.count ?? item.favoriteCount}
                    favoritePending={pendingFavoriteIds.has(item.id)}
                    favoriteDisabled={favoriteDisabled}
                    onToggleFavorite={() => void handleToggleFavorite(item)}
                  />
                ))}
              </div>
            </section>
          )}

          <section ref={catalogRef} className="hub-home-section hub-catalog-section" aria-labelledby="hub-catalog-heading">
            <div className="hub-section-head">
              <h2 id="hub-catalog-heading">{sectionHeading}</h2>
            </div>
            <FacetBar
              label={t('模板用途')}
              allLabel={t('全部')}
              items={TEMPLATE_PURPOSES}
              counts={purposeCounts}
              selected={query.purpose ? [query.purpose] : []}
              telemetryId="studio.community.catalog.purpose"
              onAll={() => update({purpose: undefined})}
              onToggle={id => update({purpose: query.purpose === id ? undefined : id})}
            />
            <FacetBar
              label={t('模板风格')}
              allLabel={t('全部')}
              items={TEMPLATE_STYLES}
              counts={styleCounts}
              selected={query.styles}
              telemetryId="studio.community.catalog.style"
              onAll={() => update({styles: []})}
              onToggle={id => update({
                styles: query.styles.includes(id)
                  ? query.styles.filter(item => item !== id)
                  : [...query.styles, id],
              })}
            />
            <div className="hub-catalog-tools">
              <div className="hub-catalog-tool-groups">
                <ButtonGroup className="hub-filters" variant="segmented" aria-label={t('排序方式')}>
                  <Button
                    size="sm"
                    variant="ghost"
                    data-telemetry-id="studio.community.catalog.sort-latest"
                    aria-pressed={!query.featuredOnly && query.sort === 'latest'}
                    onClick={() => update({sort: 'latest', featuredOnly: false})}
                  >
                    {t('最新')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    data-telemetry-id="studio.community.catalog.sort-hot"
                    aria-pressed={!query.featuredOnly && query.sort === 'hot'}
                    onClick={() => update({sort: 'hot', featuredOnly: false})}
                  >
                    {t('最热')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    data-telemetry-id="studio.community.catalog.sort-favorites"
                    aria-pressed={!query.featuredOnly && query.sort === 'favorites'}
                    onClick={() => update({sort: 'favorites', featuredOnly: false})}
                  >
                    {t('最多收藏')}
                  </Button>
                </ButtonGroup>
                <ButtonGroup className="hub-filters" variant="segmented" aria-label={t('模板类型')}>
                  <Button
                    size="sm"
                    variant="ghost"
                    data-telemetry-id="studio.community.catalog.filter-all"
                    aria-pressed={!query.projectType}
                    onClick={() => update({projectType: undefined})}
                  >
                    {t('全部类型')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    data-telemetry-id="studio.community.catalog.filter-standard"
                    aria-pressed={query.projectType === 'standard'}
                    onClick={() => update({projectType: 'standard'})}
                  >
                    Standard
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    data-telemetry-id="studio.community.catalog.filter-pro"
                    aria-pressed={query.projectType === 'pro'}
                    onClick={() => update({projectType: 'pro'})}
                  >
                    Pro
                  </Button>
                </ButtonGroup>
                <Button
                  size="sm"
                  variant="outline"
                  data-telemetry-id="website.catalog.filter-featured"
                  aria-pressed={query.featuredOnly}
                  className="hub-web-featured-toggle"
                  onClick={() => update({featuredOnly: !query.featuredOnly})}
                >
                  <Sparkles size={13} strokeWidth={1.7} aria-hidden="true"/>
                  <span>{t('编辑精选')}</span>
                </Button>
              </div>
              <form role="search" onSubmit={event => { event.preventDefault(); update({q: search.trim()}); }}>
                <label className="hub-search">
                  <Search size={14} aria-hidden="true"/>
                  <Input
                    type="search"
                    data-telemetry-id="studio.community.catalog.search"
                    aria-label={t('搜索模板')}
                    placeholder={t('搜索模板')}
                    maxLength={200}
                    value={search}
                    onChange={event => setSearch(event.target.value)}
                  />
                </label>
                <Button variant="outline" data-telemetry-id="studio.community.catalog.submit-search" className="hub-button" type="submit">{t('搜索')}</Button>
              </form>
            </div>

            {favoritesLoadError != null && (
              <div className="hub-web-favorite-error">
                <ErrorNotice error={favoritesLoadError} retry={() => setFavoritesReload(value => value + 1)}/>
              </div>
            )}
            {favoriteError != null && (
              <div className="hub-web-favorite-error">
                <ErrorNotice error={favoriteError}/>
              </div>
            )}
            {catalogLoading && <Loading/>}
            {catalogError != null && <ErrorNotice error={catalogError} retry={catalog.reload}/>}
            {activeCatalogData && (() => {
              const catalogData = activeCatalogData;
              const items = catalogData.items;
              const nextCursor = catalogStale ? effectiveCursors[currentPage] ?? null : catalogData.nextCursor;
              const refreshing = (!useCatalogOverride && catalogResourceRefreshing) || catalogStale;
              const pagingBusy = refreshing || jumping;
              const pageTokens = buildPageTokens(
                currentPage,
                knownTotalPages,
                effectiveCursors.length,
                Boolean(nextCursor) || effectiveExactLastPage === null,
              );
              const parsedJump = Number(jumpInput);
              const canSubmitJump = Boolean(jumpInput) && Number.isInteger(parsedJump) && parsedJump >= 1 && !pagingBusy;
              const handleJumpSubmit = (event: FormEvent<HTMLFormElement>) => {
                event.preventDefault();
                if (!canSubmitJump) return;
                void goToPage(parsedJump, knownTotalPages);
              };
              return (
                <>
                  {items.length === 0 ? (
                    <Empty title={t(anyFiltered ? '没有找到符合条件的模板' : '还没有公开模板')}>
                      <p>{t('试试其他关键词，或投稿你的第一个作品。')}</p>
                    </Empty>
                  ) : (
                    <div
                      className={pagingBusy ? 'hub-grid hub-web-grid hub-grid--refreshing' : 'hub-grid hub-web-grid'}
                      aria-busy={pagingBusy || undefined}
                    >
                      {items.map(item => (
                        <CatalogGridCard
                          key={item.versionId}
                          template={item}
                          favoriteSaved={Boolean(savedFavoriteIds?.has(item.id))}
                          favoriteCount={favoriteCountOverrides.get(item.id)?.count ?? item.favoriteCount}
                          favoritePending={pendingFavoriteIds.has(item.id)}
                          favoriteDisabled={favoriteDisabled}
                          onToggleFavorite={() => void handleToggleFavorite(item)}
                        />
                      ))}
                    </div>
                  )}
                  {(previous.length > 0 || nextCursor) && (
                    <nav className="hub-pagination hub-web-pagination" aria-label={t('模板分页')} aria-busy={jumping || undefined}>
                      <Button
                        variant="outline"
                        size="sm"
                        data-telemetry-id="studio.community.catalog.page-previous"
                        className="hub-button hub-web-page-step"
                        disabled={!previous.length || pagingBusy}
                        onClick={() => changePage(previous.at(-1), previous.slice(0, -1))}
                      >
                        <ArrowLeft size={14} aria-hidden="true"/>{t('上一页')}
                      </Button>
                      <div className="hub-web-page-list">
                        {pageTokens.map((token, index) => (
                          token === 'ellipsis' ? (
                            <span key={`ellipsis-${index}`} className="hub-web-page-ellipsis" aria-hidden="true">…</span>
                          ) : (
                            <button
                              key={token}
                              type="button"
                              className="hub-web-page-num"
                              data-telemetry-id="website.catalog.page-number"
                              aria-label={t('第 {0} 页', [token])}
                              aria-current={token === currentPage ? 'page' : undefined}
                              disabled={pagingBusy}
                              onClick={() => void goToPage(token, knownTotalPages)}
                            >
                              {token}
                            </button>
                          )
                        ))}
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        data-telemetry-id="studio.community.catalog.page-next"
                        className="hub-button hub-web-page-step"
                        disabled={!nextCursor || pagingBusy}
                        onClick={() => { if (nextCursor) changePage(nextCursor, [...previous, query.cursor]); }}
                      >
                        {t('下一页')}<ArrowRight size={14} aria-hidden="true"/>
                      </Button>
                      <span className="hub-web-page-sep" aria-hidden="true"/>
                      <form className="hub-web-page-jump" onSubmit={handleJumpSubmit}>
                        <span className="hub-web-page-jump-label">{t('跳至')}</span>
                        <input
                          type="text"
                          inputMode="numeric"
                          pattern="[0-9]*"
                          data-telemetry-id="website.catalog.page-jump-input"
                          className="hub-web-page-input"
                          value={jumpInput}
                          placeholder={String(currentPage)}
                          aria-label={t('跳转到指定页码')}
                          disabled={pagingBusy}
                          onChange={event => {
                            setJumpNotice(null);
                            setJumpInput(event.target.value.replace(/\D/g, '').slice(0, 4));
                          }}
                        />
                        <span className="hub-web-page-jump-label">
                          {knownTotalPages !== null ? t('/ {0} 页', [knownTotalPages]) : t('页')}
                        </span>
                        <button
                          type="submit"
                          className="hub-web-page-go"
                          data-telemetry-id="website.catalog.page-jump"
                          disabled={!canSubmitJump}
                        >
                          {t('跳转')}
                        </button>
                      </form>
                    </nav>
                  )}
                  {jumpNotice && <p className="hub-web-page-notice" role="alert">{jumpNotice}</p>}
                </>
              );
            })()}
          </section>
        </>
      )}
      {renderLogin && (
        <Dialog open={loginOpen} onOpenChange={open => { if (!open) setLoginReturnTo(null); }}>
          <CornerFrame asChild tone="neutral" surface>
            <DialogContent className="hub-login-dialog" closeLabel={t('关闭')}>
              <DialogTitle className="sr-only">{t('登录后继续')}</DialogTitle>
              <DialogDescription className="sr-only">{t('登录你的 MotionHarness 账户以继续操作。')}</DialogDescription>
              {loginReturnTo && renderLogin(loginReturnTo)}
            </DialogContent>
          </CornerFrame>
        </Dialog>
      )}
    </div>
  );
}
