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

function cancelRaf(ref: {current: number | undefined}) {
  if (ref.current !== undefined && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(ref.current);
    ref.current = undefined;
  }
}

function useScrollPersistence(keyRef: {current: string}, initialKey: string, onPopState?: () => void) {
  const pendingRestoreRef = useRef<{key: string; y: number} | null>(null);
  const initializedRef = useRef(false);
  if (!initializedRef.current) {
    initializedRef.current = true;
    const saved = readNavSnapshot(initialKey);
    if (saved && saved.scrollY > 0) pendingRestoreRef.current = {key: initialKey, y: saved.scrollY};
  }
  const userInteractedRef = useRef(false);
  const restoreRafRef = useRef<number | undefined>(undefined);
  const scrollRafRef = useRef<number | undefined>(undefined);

  const cancelScrollRaf = useCallback(() => cancelRaf(scrollRafRef), []);
  const cancelPendingRestore = useCallback(() => {
    pendingRestoreRef.current = null;
    userInteractedRef.current = true;
    cancelRaf(restoreRafRef);
  }, []);
  const persistCurrentScroll = useCallback(() => {
    const activeKey = keyRef.current;
    if (pendingRestoreRef.current?.key === activeKey) return;
    writeNavSnapshot(activeKey, {scrollY: readWindowScrollY()});
  }, [keyRef]);
  const restoreNow = useCallback(() => {
    const pending = pendingRestoreRef.current;
    if (!pending || pending.key !== keyRef.current) return;
    pendingRestoreRef.current = null;
    userInteractedRef.current = false;
    applyInstantScroll(pending.y);
    if (typeof requestAnimationFrame === 'function') {
      cancelRaf(restoreRafRef);
      const {key: targetKey, y: targetY} = pending;
      restoreRafRef.current = requestAnimationFrame(() => {
        restoreRafRef.current = undefined;
        if (keyRef.current === targetKey && !userInteractedRef.current && Math.abs(readWindowScrollY() - targetY) > 2) {
          applyInstantScroll(targetY);
        }
      });
    }
  }, [keyRef]);
  const queueRestore = useCallback((key: string, y: number) => {
    userInteractedRef.current = false;
    pendingRestoreRef.current = {key, y};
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
      if (pendingRestoreRef.current?.key === keyRef.current || scrollRafRef.current !== undefined) return;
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
      if (pendingRestoreRef.current || restoreRafRef.current !== undefined) cancelPendingRestore();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (SCROLL_KEYS.has(event.key)) onUserIntent();
    };
    window.addEventListener('scroll', onScroll, {passive: true});
    window.addEventListener('wheel', onUserIntent, {passive: true});
    window.addEventListener('touchmove', onUserIntent, {passive: true});
    window.addEventListener('pointerdown', onUserIntent, {passive: true});
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pagehide', persistCurrentScroll);
    if (onPopState) window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('wheel', onUserIntent);
      window.removeEventListener('touchmove', onUserIntent);
      window.removeEventListener('pointerdown', onUserIntent);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pagehide', persistCurrentScroll);
      if (onPopState) window.removeEventListener('popstate', onPopState);
      cancelRaf(scrollRafRef);
      cancelRaf(restoreRafRef);
      if (previousRestoration !== undefined) {
        try {
          history.scrollRestoration = previousRestoration;
        } catch {
        }
      }
    };
  }, [keyRef, onPopState, persistCurrentScroll, cancelPendingRestore]);

  return {cancelScrollRaf, cancelPendingRestore, persistCurrentScroll, restoreNow, queueRestore};
}

export function useSpaNavigation(scope: string) {
  const [state, setState] = useState<{href: string; meta: NavEntryMeta}>(() => ({
    href: currentHref(),
    meta: ensureNavEntry(scope),
  }));
  const metaRef = useRef(state.meta);
  metaRef.current = state.meta;
  const keyRef = useRef(state.meta.key);
  keyRef.current = state.meta.key;
  const onPopStateRef = useRef<() => void>(() => {});
  const onPopState = useCallback(() => onPopStateRef.current(), []);
  const persistence = useScrollPersistence(keyRef, state.meta.key, onPopState);
  onPopStateRef.current = () => {
    persistence.cancelScrollRaf();
    const nextMeta = ensureNavEntry(scope);
    const saved = readNavSnapshot(nextMeta.key);
    persistence.queueRestore(nextMeta.key, saved?.scrollY ?? 0);
    metaRef.current = nextMeta;
    keyRef.current = nextMeta.key;
    setState({href: currentHref(), meta: nextMeta});
  };

  const push = useCallback((target: string) => {
    if (typeof location === 'undefined' || typeof history === 'undefined') return;
    persistence.cancelScrollRaf();
    const resolved = new URL(target, location.href);
    const nextHref = resolved.pathname + resolved.search + resolved.hash;
    const active = metaRef.current;

    if (nextHref === currentHref()) {
      const saved = readNavSnapshot(active.key);
      persistence.cancelPendingRestore();
      if (saved?.pagination?.cursor) {
        const freshMeta: NavEntryMeta = {key: randomUuid(), index: active.index, scope};
        try {
          history.replaceState(withNavEntryState(history.state, freshMeta), '', nextHref);
        } catch {
        }
        metaRef.current = freshMeta;
        keyRef.current = freshMeta.key;
        setState({href: nextHref, meta: freshMeta});
      } else {
        writeNavSnapshot(active.key, {scrollY: 0, pagination: null});
      }
      applyInstantScroll(0);
      return;
    }

    persistence.persistCurrentScroll();
    persistence.cancelPendingRestore();
    const nextMeta: NavEntryMeta = {key: randomUuid(), index: active.index + 1, scope};
    history.pushState(withNavEntryState(null, nextMeta), '', nextHref);
    metaRef.current = nextMeta;
    keyRef.current = nextMeta.key;
    setState({href: nextHref, meta: nextMeta});
    applyInstantScroll(0);
  }, [scope, persistence.cancelScrollRaf, persistence.cancelPendingRestore, persistence.persistCurrentScroll]);

  const goBack = useCallback(() => {
    persistence.cancelScrollRaf();
    persistence.persistCurrentScroll();
    if (typeof history !== 'undefined') history.back();
  }, [persistence.cancelScrollRaf, persistence.persistCurrentScroll]);

  const prepareCrossPageExit = useCallback((targetPath: string) => {
    persistence.persistCurrentScroll();
    markCrossPageHandoff(targetPath, metaRef.current.key);
  }, [persistence.persistCurrentScroll]);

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
    notifyViewReady: persistence.restoreNow,
    prepareCrossPageExit,
    paginationStore,
  };
}

export function useMpaListScrollRestore(scope: string, ready: boolean) {
  const keyRef = useRef<string>('');
  if (!keyRef.current) keyRef.current = ensureNavEntry(scope).key;
  const persistence = useScrollPersistence(keyRef, keyRef.current);

  useLayoutEffect(() => {
    if (ready) persistence.restoreNow();
  }, [ready, persistence.restoreNow]);

  const prepareExit = useCallback((targetPath: string) => {
    if (!keyRef.current) return;
    persistence.persistCurrentScroll();
    markCrossPageHandoff(targetPath, keyRef.current);
  }, [persistence.persistCurrentScroll]);

  return {prepareExit};
}
