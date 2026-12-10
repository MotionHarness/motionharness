// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {StudioThemeProvider} from '@motionharness/studio/local';
import {StudioHome} from '../node/studio-home.js';
import type {HomeRequest} from '../node/studio-home-client.js';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  history.replaceState(null, '', '/home/tok123/?tab=community&view=catalog');
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  history.replaceState(null, '', '/');
});

it('navigates between catalog and template detail in-place and restores scroll and pagination on back', async () => {
  let currentY = 0;
  Object.defineProperty(window, 'scrollY', {configurable: true, get: () => currentY});
  const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation((arg1: unknown, arg2?: number) => {
    currentY = typeof arg1 === 'object' && arg1 && 'top' in arg1 ? Number((arg1 as {top?: number}).top ?? 0) : Number(arg2 ?? 0);
  });

  const wireCard1 = {
    id: 'qXD96Wq4', currentVersionId: 'R9ipT3mn', authorName: 'A', coverUrl: 'https://preview.example/1.png',
    version: {id: 'R9ipT3mn', templateId: 'qXD96Wq4', version: 1, title: 'Studio Page One', projectType: 'standard', state: 'published'},
  };
  const wireCard2 = {
    id: 'Lm4kP2qa', currentVersionId: 'Zp8nW4kv', authorName: 'B', coverUrl: 'https://preview.example/2.png',
    version: {id: 'Zp8nW4kv', templateId: 'Lm4kP2qa', version: 3, title: 'Studio Page Two', projectType: 'pro', state: 'published'},
  };
  const wireDetail2 = {
    ...wireCard2,
    version: {
      ...wireCard2.version,
      description: 'Detail body', license: 'MIT', attribution: '', externalSourceUrl: null,
      sourceSha256: 'a'.repeat(64), manifestSha256: 'b'.repeat(64),
    },
  };

  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({status: 'signed_out'}), {status: 200, headers: {'content-type': 'application/json'}})));

  const catalogRequests: Record<string, unknown>[] = [];
  const request = (async (action: string, body: Record<string, unknown> = {}) => {
    if (action === 'state') {
      return {recent: [], defaultParent: '/workspace/projects', hubEnabled: true, hubUrl: 'https://motionharness.top', hubApiOrigin: 'https://api.motionharness.top', theme: 'dark', locale: 'zh-CN'};
    }
    if (action === 'account/status') return {status: 'signed_out'};
    if (action === 'handoff/get') return null;
    if (action === 'hub/home') return {weeklyHot: [], featured: [], hasMoreFeatured: false};
    if (action === 'hub/catalog') {
      if (body.limit !== undefined) return {items: [], nextCursor: null};
      catalogRequests.push(body);
      return body.cursor === 'p2' ? {items: [wireCard2], nextCursor: null} : {items: [wireCard1], nextCursor: 'p2'};
    }
    if (action === 'hub/template') return wireDetail2;
    return {};
  }) as unknown as HomeRequest;

  render(<StudioThemeProvider initialTheme="dark" persist={false}><StudioHome request={request}/></StudioThemeProvider>);
  await screen.findByText('Studio Page One');

  fireEvent.click(screen.getByRole('button', {name: '下一页'}));
  await screen.findByText('Studio Page Two');
  expect(catalogRequests).toHaveLength(2);

  currentY = 960;
  fireEvent.click(screen.getByText('Studio Page Two').closest('a')!);
  const backLink = await screen.findByRole('link', {name: '返回'});
  expect(location.search).toContain('view=detail');
  expect(location.search).toContain('template=Lm4kP2qa');
  expect(currentY).toBe(0);

  const snapshots = JSON.parse(sessionStorage.getItem('mh.community.nav.snapshots.v1') ?? '{}') as {order?: string[]};
  const catalogEntryKey = snapshots.order?.[0] ?? '';
  const backSpy = vi.spyOn(history, 'back').mockImplementation(() => {
    history.replaceState({__mhNav: {key: catalogEntryKey, index: 0, scope: 'studio-home'}}, '', '/home/tok123/?tab=community&view=catalog');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });

  fireEvent.click(backLink);
  expect(backSpy).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(screen.getByText('Studio Page Two')).toBeTruthy());
  expect(scrollToSpy).toHaveBeenLastCalledWith({top: 960, behavior: 'instant'});
  expect(catalogRequests).toHaveLength(2);
});

it('keeps favorites navigation local and opens device authorization dialog on signed-out card favorite', async () => {
  const wireCard = {
    id: 'qXD96Wq4', currentVersionId: 'R9ipT3mn', authorName: 'A', coverUrl: 'https://preview.example/1.png', favoriteCount: 2,
    version: {id: 'R9ipT3mn', templateId: 'qXD96Wq4', version: 1, title: 'Local Catalog Card', projectType: 'standard', state: 'published'},
  };

  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({status: 'signed_out'}), {status: 200, headers: {'content-type': 'application/json'}})));

  const request = (async (action: string, body: Record<string, unknown> = {}) => {
    if (action === 'state') {
      return {recent: [], defaultParent: '/workspace/projects', hubEnabled: true, hubUrl: 'https://motionharness.top', hubApiOrigin: 'https://api.motionharness.top', theme: 'dark', locale: 'zh-CN'};
    }
    if (action === 'account/status') return {status: 'signed_out'};
    if (action === 'handoff/get') return null;
    if (action === 'hub/home') return {weeklyHot: [], featured: [], hasMoreFeatured: false};
    if (action === 'hub/catalog') {
      if (body.limit !== undefined) return {items: [], nextCursor: null};
      return {items: [wireCard], nextCursor: null};
    }
    return {};
  }) as unknown as HomeRequest;

  const initialOrigin = location.origin;
  render(<StudioThemeProvider initialTheme="dark" persist={false}><StudioHome request={request}/></StudioThemeProvider>);
  await screen.findByText('Local Catalog Card');

  const favButton = await screen.findByRole('button', {name: '收藏模板 (2)'}) as HTMLButtonElement;
  await waitFor(() => expect(favButton.disabled).toBe(false));
  fireEvent.click(favButton);
  await screen.findByText('MotionHarness 账户');
  expect(screen.getByRole('button', {name: '在浏览器中登录 / 注册'})).toBeTruthy();

  fireEvent.keyDown(document, {key: 'Escape'});
  await waitFor(() => expect(screen.queryByText('MotionHarness 账户')).toBeNull());

  const favoritesLink = screen.getByRole('link', {name: '我的收藏'}) as HTMLAnchorElement;
  const resolvedFavUrl = new URL(favoritesLink.href);
  expect(resolvedFavUrl.origin).toBe(initialOrigin);
  expect(resolvedFavUrl.searchParams.get('tab')).toBe('favorites');

  fireEvent.click(favoritesLink);
  await screen.findByText('登录后查看收藏');
  expect(location.origin).toBe(initialOrigin);
  expect(new URLSearchParams(location.search).get('tab')).toBe('favorites');
});
