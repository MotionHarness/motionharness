import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent} from 'react';
import {randomUuid} from '@motionharness/core/browser-crypto';
import type {HomeCatalog, TemplateCard} from './model.js';

export interface CatalogPaginationState {
  querySignature: string;
  cursor?: string;
  previous: (string | undefined)[];
}

export interface CommunityPaginationStore {
  read(querySignature: string): {cursor?: string; previous: (string | undefined)[]} | undefined;
  write(state: CatalogPaginationState): void;
}

export interface CommunityCatalogData {
  items: TemplateCard[];
  nextCursor: string | null;
}

export interface CommunityFavoritesData {
  userId: string;
  items: TemplateCard[];
  unavailableTemplateIds: string[];
}

export interface CommunityViewCache {
  getHome(): HomeCatalog | undefined;
  setHome(data: HomeCatalog): void;
  getCatalog(key: string): CommunityCatalogData | undefined;
  setCatalog(key: string, data: CommunityCatalogData): void;
  getFavorites(userId: string): CommunityFavoritesData | undefined;
  setFavorites(userId: string, data: CommunityFavoritesData): void;
  patchFavorite(templateId: string, saved: boolean, favoriteCount?: number): void;
  subscribeFavorites?(listener: () => void): () => void;
  invalidateCatalog(): void;
  invalidateFavorites(): void;
  clear(): void;
}

export interface NavEntryMeta {
  key: string;
  index: number;
  scope: string;
}

export interface PersistedNavSnapshot {
  scrollY: number;
  pagination?: CatalogPaginationState;
  savedAt: number;
}

interface SnapshotStorePayload {
  order: string[];
  items: Record<string, PersistedNavSnapshot>;
}

interface CrossPageHandoffPayload {
  targetPath: string;
  sourceKey: string;
  at: number;
}

const SNAPSHOT_STORAGE_KEY = 'mh.community.nav.snapshots.v1';
const HANDOFF_STORAGE_KEY = 'mh.community.nav.handoff.v1';
const MAX_SNAPSHOTS = 24;
const MAX_CATALOG_CACHE = 24;
const HANDOFF_TTL_MS = 15_000;
const SCROLL_KEYS = new Set(['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' ']);

export function shouldHandleClientNavigation(
  event: Pick<MouseEvent | ReactMouseEvent, 'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'defaultPrevented'>,
): boolean {
  return !event.defaultPrevented
    && event.button === 0
    && !event.metaKey
    && !event.ctrlKey
    && !event.shiftKey
    && !event.altKey;
}

function patchCardFavorite(items: TemplateCard[], templateId: string, saved: boolean, favoriteCount?: number): TemplateCard[] {
  let changed = false;
  const next = items.map(item => {
    if (item.id !== templateId) return item;
    const updatedCount = typeof favoriteCount === 'number'
      ? Math.max(0, favoriteCount)
      : typeof item.favoriteCount === 'number'
        ? Math.max(0, item.favoriteCount + (saved ? 1 : -1))
        : item.favoriteCount;
    if (updatedCount === item.favoriteCount) return item;
    changed = true;
    return {...item, favoriteCount: updatedCount};
  });
  return changed ? next : items;
}

export function createCommunityViewCache(): CommunityViewCache {
  let home: HomeCatalog | undefined;
  const catalog = new Map<string, CommunityCatalogData>();
  let favorites: CommunityFavoritesData | undefined;
  const favoriteListeners = new Set<() => void>();

  return {
    getHome: () => home,
    setHome(data) {
      home = data;
    },
    getCatalog: key => catalog.get(key),
    setCatalog(key, data) {
      if (catalog.has(key)) catalog.delete(key);
      catalog.set(key, data);
      while (catalog.size > MAX_CATALOG_CACHE) {
        const oldest = catalog.keys().next().value;
        if (oldest === undefined) break;
        catalog.delete(oldest);
      }
    },
    getFavorites: userId => (favorites && favorites.userId === userId ? favorites : undefined),
    setFavorites(_userId, data) {
      favorites = data;
    },
    patchFavorite(templateId, saved, favoriteCount) {
      if (home) {
        const weeklyHot = patchCardFavorite(home.weeklyHot, templateId, saved, favoriteCount);
        const featured = patchCardFavorite(home.featured, templateId, saved, favoriteCount);
        if (weeklyHot !== home.weeklyHot || featured !== home.featured) {
          home = {...home, weeklyHot, featured};
        }
      }
      for (const [key, entry] of catalog) {
        const items = patchCardFavorite(entry.items, templateId, saved, favoriteCount);
        if (items !== entry.items) catalog.set(key, {...entry, items});
      }
      favorites = undefined;
      for (const listener of favoriteListeners) listener();
    },
    subscribeFavorites(listener) {
      favoriteListeners.add(listener);
      return () => {
        favoriteListeners.delete(listener);
      };
    },
    invalidateCatalog() {
      home = undefined;
      catalog.clear();
    },
    invalidateFavorites() {
      favorites = undefined;
    },
    clear() {
      home = undefined;
      catalog.clear();
      favorites = undefined;
    },
  };
}

function normalizePath(path: string): string {
  const trimmed = path.replace(/\/+$/, '');
  return trimmed || '/';
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function readNavEntry(state: unknown, scope: string): NavEntryMeta | undefined {
  if (!isObjectRecord(state)) return undefined;
  const raw = state.__mhNav;
  if (!isObjectRecord(raw)) return undefined;
  if (typeof raw.key !== 'string' || !raw.key) return undefined;
  if (typeof raw.index !== 'number' || !Number.isInteger(raw.index) || raw.index < 0) return undefined;
  if (raw.scope !== scope) return undefined;
  return {key: raw.key, index: raw.index, scope};
}

export function withNavEntryState(state: unknown, meta: NavEntryMeta): Record<string, unknown> {
  return isObjectRecord(state) ? {...state, __mhNav: meta} : {__mhNav: meta};
}

export function ensureNavEntry(scope: string): NavEntryMeta {
  if (typeof history === 'undefined' || typeof location === 'undefined') {
    return {key: randomUuid(), index: 0, scope};
  }
  const existing = readNavEntry(history.state, scope);
  if (existing) return existing;
  const created: NavEntryMeta = {key: randomUuid(), index: 0, scope};
  try {
    history.replaceState(withNavEntryState(history.state, created), '', location.pathname + location.search + location.hash);
  } catch {
  }
  return created;
}

function readSnapshotStore(): SnapshotStorePayload {
  try {
    const raw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(SNAPSHOT_STORAGE_KEY) : null;
    if (!raw) return {order: [], items: {}};
    const parsed: unknown = JSON.parse(raw);
    if (!isObjectRecord(parsed) || !Array.isArray(parsed.order) || !isObjectRecord(parsed.items)) {
      return {order: [], items: {}};
    }
    const order = parsed.order.filter((item): item is string => typeof item === 'string');
    const items: Record<string, PersistedNavSnapshot> = {};
    for (const key of order) {
      const entry = parsed.items[key];
      if (!isObjectRecord(entry) || typeof entry.scrollY !== 'number' || typeof entry.savedAt !== 'number') continue;
      let pagination: CatalogPaginationState | undefined;
      if (isObjectRecord(entry.pagination) && typeof entry.pagination.querySignature === 'string' && Array.isArray(entry.pagination.previous)) {
        const previous = entry.pagination.previous.map(value => (typeof value === 'string' ? value : undefined));
        const cursor = typeof entry.pagination.cursor === 'string' ? entry.pagination.cursor : undefined;
        pagination = {querySignature: entry.pagination.querySignature, cursor, previous};
      }
      items[key] = {scrollY: Math.max(0, entry.scrollY), pagination, savedAt: entry.savedAt};
    }
    return {order: order.filter(key => key in items), items};
  } catch {
    return {order: [], items: {}};
  }
}

function writeSnapshotStore(store: SnapshotStorePayload): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.setItem(SNAPSHOT_STORAGE_KEY, JSON.stringify(store));
  } catch {
  }
}

export function readNavSnapshot(key: string): PersistedNavSnapshot | undefined {
  return readSnapshotStore().items[key];
}

export function writeNavSnapshot(key: string, patch: {scrollY?: number; pagination?: CatalogPaginationState | null}): void {
  const store = readSnapshotStore();
  const current = store.items[key];
  const nextPagination = patch.pagination === null ? undefined : (patch.pagination ?? current?.pagination);
  const nextScrollY = patch.scrollY !== undefined ? Math.max(0, patch.scrollY) : (current?.scrollY ?? 0);
  store.items[key] = {scrollY: nextScrollY, pagination: nextPagination, savedAt: Date.now()};
  store.order = [...store.order.filter(item => item !== key), key];
  while (store.order.length > MAX_SNAPSHOTS) {
    const oldest = store.order.shift();
    if (oldest) delete store.items[oldest];
  }
  writeSnapshotStore(store);
}

export function markCrossPageHandoff(targetPath: string, sourceKey: string): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    const payload: CrossPageHandoffPayload = {targetPath: normalizePath(targetPath), sourceKey, at: Date.now()};
    sessionStorage.setItem(HANDOFF_STORAGE_KEY, JSON.stringify(payload));
  } catch {
  }
}

export function consumeCrossPageHandoff(expectedPath: string): boolean {
  if (typeof history !== 'undefined' && isObjectRecord(history.state) && history.state.__mhCrossBack === true) {
    return true;
  }
  try {
    if (typeof sessionStorage === 'undefined') return false;
    const raw = sessionStorage.getItem(HANDOFF_STORAGE_KEY);
    if (!raw) return false;
    const parsed: unknown = JSON.parse(raw);
    if (!isObjectRecord(parsed) || typeof parsed.targetPath !== 'string' || typeof parsed.at !== 'number') {
      sessionStorage.removeItem(HANDOFF_STORAGE_KEY);
      return false;
    }
    const fresh = Date.now() - parsed.at <= HANDOFF_TTL_MS;
    if (!fresh) {
      sessionStorage.removeItem(HANDOFF_STORAGE_KEY);
      return false;
    }
    if (parsed.targetPath !== normalizePath(expectedPath)) return false;
    sessionStorage.removeItem(HANDOFF_STORAGE_KEY);
    if (typeof history !== 'undefined' && typeof location !== 'undefined') {
      const nextState = isObjectRecord(history.state) ? {...history.state, __mhCrossBack: true} : {__mhCrossBack: true};
      history.replaceState(nextState, '', location.pathname + location.search + location.hash);
    }
    return true;
  } catch {
    return false;
  }
}

function currentHref(): string {
  return typeof location === 'undefined' ? '/' : location.pathname + location.search + location.hash;
}

function readWindowScrollY(): number {
  return typeof window === 'undefined' ? 0 : Math.max(0, window.scrollY);
}

function applyInstantScroll(top: number): void {
  if (typeof window === 'undefined' || typeof window.scrollTo !== 'function') return;
  try {
    window.scrollTo({top, behavior: 'instant' as ScrollBehavior});
  } catch {
    window.scrollTo(0, top);
  }
}

export function useSpaNavigation(scope: string) {
  const [state, setState] = useState<{href: string; meta: NavEntryMeta}>(() => ({
    href: currentHref(),
    meta: ensureNavEntry(scope),
  }));
  const metaRef = useRef(state.meta);
  metaRef.current = state.meta;

  const pendingRestoreRef = useRef<{key: string; y: number} | null>(null);
  const initializedRef = useRef(false);
  if (!initializedRef.current) {
    initializedRef.current = true;
    const saved = readNavSnapshot(state.meta.key);
    if (saved && saved.scrollY > 0) {
      pendingRestoreRef.current = {key: state.meta.key, y: saved.scrollY};
    }
  }

  const userInteractedRef = useRef(false);
  const restoreRafRef = useRef<number | undefined>(undefined);
  const scrollRafRef = useRef<number | undefined>(undefined);

  const cancelScrollRaf = useCallback(() => {
    if (scrollRafRef.current !== undefined && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = undefined;
    }
  }, []);

  const cancelPendingRestore = useCallback(() => {
    pendingRestoreRef.current = null;
    userInteractedRef.current = true;
    if (restoreRafRef.current !== undefined && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(restoreRafRef.current);
      restoreRafRef.current = undefined;
    }
  }, []);

  const persistCurrentScroll = useCallback(() => {
    const activeKey = metaRef.current.key;
    if (pendingRestoreRef.current && pendingRestoreRef.current.key === activeKey) return;
    writeNavSnapshot(activeKey, {scrollY: readWindowScrollY()});
  }, []);

  const notifyViewReady = useCallback(() => {
    const pending = pendingRestoreRef.current;
    if (!pending || pending.key !== metaRef.current.key) return;
    pendingRestoreRef.current = null;
    userInteractedRef.current = false;
    applyInstantScroll(pending.y);
    if (typeof requestAnimationFrame === 'function') {
      if (restoreRafRef.current !== undefined && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(restoreRafRef.current);
      }
      const targetKey = pending.key;
      const targetY = pending.y;
      restoreRafRef.current = requestAnimationFrame(() => {
        restoreRafRef.current = undefined;
        if (metaRef.current.key === targetKey && !userInteractedRef.current && Math.abs(readWindowScrollY() - targetY) > 2) {
          applyInstantScroll(targetY);
        }
      });
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof history === 'undefined') return;
    let previousRestoration: ScrollRestoration | undefined;
    try {
      previousRestoration = history.scrollRestoration;
      history.scrollRestoration = 'manual';
    } catch {
    }

    const onScroll = () => {
      if (pendingRestoreRef.current && pendingRestoreRef.current.key === metaRef.current.key) return;
      if (scrollRafRef.current !== undefined) return;
      if (typeof requestAnimationFrame === 'function') {
        scrollRafRef.current = requestAnimationFrame(() => {
          scrollRafRef.current = undefined;
          persistCurrentScroll();
        });
      } else {
        persistCurrentScroll();
      }
    };
    const onUserScrollIntent = () => {
      if (pendingRestoreRef.current || restoreRafRef.current !== undefined) cancelPendingRestore();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (SCROLL_KEYS.has(event.key) && (pendingRestoreRef.current || restoreRafRef.current !== undefined)) {
        cancelPendingRestore();
      }
    };
    const onPageHide = () => {
      persistCurrentScroll();
    };
    const onPopState = () => {
      cancelScrollRaf();
      const nextMeta = ensureNavEntry(scope);
      const nextHref = currentHref();
      const saved = readNavSnapshot(nextMeta.key);
      userInteractedRef.current = false;
      pendingRestoreRef.current = {key: nextMeta.key, y: saved?.scrollY ?? 0};
      metaRef.current = nextMeta;
      setState({href: nextHref, meta: nextMeta});
    };

    window.addEventListener('scroll', onScroll, {passive: true});
    window.addEventListener('wheel', onUserScrollIntent, {passive: true});
    window.addEventListener('touchmove', onUserScrollIntent, {passive: true});
    window.addEventListener('pointerdown', onUserScrollIntent, {passive: true});
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('wheel', onUserScrollIntent);
      window.removeEventListener('touchmove', onUserScrollIntent);
      window.removeEventListener('pointerdown', onUserScrollIntent);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('popstate', onPopState);
      if (scrollRafRef.current !== undefined && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = undefined;
      }
      if (restoreRafRef.current !== undefined && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(restoreRafRef.current);
        restoreRafRef.current = undefined;
      }
      if (previousRestoration !== undefined) {
        try {
          history.scrollRestoration = previousRestoration;
        } catch {
        }
      }
    };
  }, [scope, persistCurrentScroll, cancelPendingRestore, cancelScrollRaf]);

  const push = useCallback((target: string) => {
    if (typeof location === 'undefined' || typeof history === 'undefined') return;
    cancelScrollRaf();
    const resolved = new URL(target, location.href);
    const nextHref = resolved.pathname + resolved.search + resolved.hash;
    const active = metaRef.current;
    const sameUrl = nextHref === currentHref();

    if (sameUrl) {
      const saved = readNavSnapshot(active.key);
      cancelPendingRestore();
      if (saved?.pagination?.cursor) {
        const freshMeta: NavEntryMeta = {key: randomUuid(), index: active.index, scope};
        try {
          history.replaceState(withNavEntryState(history.state, freshMeta), '', nextHref);
        } catch {
        }
        metaRef.current = freshMeta;
        setState({href: nextHref, meta: freshMeta});
      } else {
        writeNavSnapshot(active.key, {scrollY: 0, pagination: null});
      }
      applyInstantScroll(0);
      return;
    }

    persistCurrentScroll();
    cancelPendingRestore();
    const nextMeta: NavEntryMeta = {key: randomUuid(), index: active.index + 1, scope};
    history.pushState(withNavEntryState(null, nextMeta), '', nextHref);
    metaRef.current = nextMeta;
    setState({href: nextHref, meta: nextMeta});
    applyInstantScroll(0);
  }, [scope, persistCurrentScroll, cancelPendingRestore, cancelScrollRaf]);

  const goBack = useCallback(() => {
    cancelScrollRaf();
    persistCurrentScroll();
    if (typeof history !== 'undefined') history.back();
  }, [persistCurrentScroll, cancelScrollRaf]);

  const prepareCrossPageExit = useCallback((targetPath: string) => {
    persistCurrentScroll();
    markCrossPageHandoff(targetPath, metaRef.current.key);
  }, [persistCurrentScroll]);

  const paginationStore = useMemo<CommunityPaginationStore>(() => ({
    read(querySignature) {
      const pagination = readNavSnapshot(metaRef.current.key)?.pagination;
      if (!pagination || pagination.querySignature !== querySignature) return undefined;
      return {cursor: pagination.cursor, previous: pagination.previous};
    },
    write(pagination) {
      writeNavSnapshot(metaRef.current.key, {pagination});
    },
  }), []);

  return {
    href: state.href,
    entryKey: state.meta.key,
    canGoBack: state.meta.index > 0,
    push,
    goBack,
    notifyViewReady,
    prepareCrossPageExit,
    paginationStore,
  };
}

export function useMpaListScrollRestore(scope: string, ready: boolean) {
  const entryRef = useRef<NavEntryMeta | null>(null);
  if (!entryRef.current) entryRef.current = ensureNavEntry(scope);
  const pendingYRef = useRef<number | null>(null);
  const initializedRef = useRef(false);
  if (!initializedRef.current) {
    initializedRef.current = true;
    const saved = readNavSnapshot(entryRef.current.key);
    if (saved && saved.scrollY > 0) pendingYRef.current = saved.scrollY;
  }
  const userInteractedRef = useRef(false);
  const restoreRafRef = useRef<number | undefined>(undefined);
  const scrollRafRef = useRef<number | undefined>(undefined);

  const persistCurrentScroll = useCallback(() => {
    if (!entryRef.current || pendingYRef.current !== null) return;
    writeNavSnapshot(entryRef.current.key, {scrollY: readWindowScrollY()});
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof history === 'undefined') return;
    let previousRestoration: ScrollRestoration | undefined;
    try {
      previousRestoration = history.scrollRestoration;
      history.scrollRestoration = 'manual';
    } catch {
    }
    const cancel = () => {
      pendingYRef.current = null;
      userInteractedRef.current = true;
      if (restoreRafRef.current !== undefined && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(restoreRafRef.current);
        restoreRafRef.current = undefined;
      }
    };
    const onScroll = () => {
      if (pendingYRef.current !== null) return;
      if (scrollRafRef.current !== undefined) return;
      if (typeof requestAnimationFrame === 'function') {
        scrollRafRef.current = requestAnimationFrame(() => {
          scrollRafRef.current = undefined;
          persistCurrentScroll();
        });
      } else {
        persistCurrentScroll();
      }
    };
    const onUserIntent = () => {
      if (pendingYRef.current !== null || restoreRafRef.current !== undefined) cancel();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (SCROLL_KEYS.has(event.key) && (pendingYRef.current !== null || restoreRafRef.current !== undefined)) cancel();
    };
    const onPageHide = () => persistCurrentScroll();

    window.addEventListener('scroll', onScroll, {passive: true});
    window.addEventListener('wheel', onUserIntent, {passive: true});
    window.addEventListener('touchmove', onUserIntent, {passive: true});
    window.addEventListener('pointerdown', onUserIntent, {passive: true});
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('wheel', onUserIntent);
      window.removeEventListener('touchmove', onUserIntent);
      window.removeEventListener('pointerdown', onUserIntent);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pagehide', onPageHide);
      if (scrollRafRef.current !== undefined && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(scrollRafRef.current);
      }
      if (restoreRafRef.current !== undefined && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(restoreRafRef.current);
      }
      if (previousRestoration !== undefined) {
        try {
          history.scrollRestoration = previousRestoration;
        } catch {
        }
      }
    };
  }, [persistCurrentScroll]);

  useLayoutEffect(() => {
    if (!ready || pendingYRef.current === null) return;
    const targetY = pendingYRef.current;
    pendingYRef.current = null;
    userInteractedRef.current = false;
    applyInstantScroll(targetY);
    if (typeof requestAnimationFrame === 'function') {
      restoreRafRef.current = requestAnimationFrame(() => {
        restoreRafRef.current = undefined;
        if (!userInteractedRef.current && Math.abs(readWindowScrollY() - targetY) > 2) {
          applyInstantScroll(targetY);
        }
      });
    }
  }, [ready]);

  const prepareExit = useCallback((targetPath: string) => {
    if (!entryRef.current) return;
    persistCurrentScroll();
    markCrossPageHandoff(targetPath, entryRef.current.key);
  }, [persistCurrentScroll]);

  return {prepareExit};
}
