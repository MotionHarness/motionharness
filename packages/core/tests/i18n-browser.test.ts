// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let i18n: typeof import('../src/i18n/index.js');

beforeEach(async () => {
  vi.resetModules();
  localStorage.clear();
  history.replaceState(null, '', '/');
  document.documentElement.removeAttribute('lang');
  vi.spyOn(window, 'addEventListener');
  i18n = await import('../src/i18n/index.js');
});

afterEach(() => {
  for (const [type, listener, options] of vi.mocked(window.addEventListener).mock.calls) {
    window.removeEventListener(type, listener, options);
  }
  vi.restoreAllMocks();
});

function browserLanguages(languages: string[], language = languages[0] ?? '') {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages);
  vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);
}

it.each([
  { languages: ['en-US', 'zh-CN'], expected: 'en' },
  { languages: ['en-GB'], expected: 'en' },
  { languages: ['zh-Hant-TW', 'en-US'], expected: 'zh-CN' },
  { languages: ['fr-FR', 'en-GB', 'zh-CN'], expected: 'en' },
  { languages: ['fr-FR', 'de-DE'], expected: 'zh-CN' },
])('uses the first supported browser preference in $languages on first visit', ({ languages, expected }) => {
  browserLanguages(languages);
  expect(i18n.getLocale()).toBe('zh-CN');
  expect(document.documentElement.lang).toBe('');
  i18n.initializeBrowserI18n();
  expect(i18n.getLocale()).toBe(expected);
  expect(document.documentElement.lang).toBe(expected);
  expect(i18n.t('导出 MP4')).toBe(expected === 'en' ? 'Export MP4' : '导出 MP4');
  expect(localStorage.getItem(i18n.localeStorageKey)).toBeNull();
});

it('uses navigator.language when the browser preference list is empty', () => {
  browserLanguages([], 'en-US');
  i18n.initializeBrowserI18n();
  expect(i18n.getLocale()).toBe('en');
});

it('preserves a saved choice over browser preferences and an invalid URL override', () => {
  browserLanguages(['en-US']);
  localStorage.setItem(i18n.localeStorageKey, 'zh-CN');
  history.replaceState(null, '', '?lang=fr');
  i18n.initializeBrowserI18n();
  expect(i18n.getLocale()).toBe('zh-CN');
  expect(localStorage.getItem(i18n.localeStorageKey)).toBe('zh-CN');
});

it('applies and remembers a supported URL override before browser or saved preferences', () => {
  browserLanguages(['zh-CN']);
  localStorage.setItem(i18n.localeStorageKey, 'zh-CN');
  history.replaceState(null, '', '?lang=en');
  i18n.initializeBrowserI18n();
  expect(i18n.getLocale()).toBe('en');
  expect(document.documentElement.lang).toBe('en');
  expect(localStorage.getItem(i18n.localeStorageKey)).toBe('en');
});

it('detects browser language and keeps manual switching when storage is blocked', () => {
  browserLanguages(['en-US']);
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Storage disabled'); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage disabled'); });
  i18n.initializeBrowserI18n();
  expect(i18n.getLocale()).toBe('en');
  i18n.setLocale('zh-CN');
  i18n.initializeBrowserI18n();
  expect(i18n.getLocale()).toBe('zh-CN');
  expect(document.documentElement.lang).toBe('zh-CN');
});

it('keeps cross-tab choices and restores the browser default when a preference is removed', () => {
  browserLanguages(['en-US']);
  i18n.initializeBrowserI18n();
  i18n.setLocale('zh-CN');
  expect(localStorage.getItem(i18n.localeStorageKey)).toBe('zh-CN');
  localStorage.removeItem(i18n.localeStorageKey);
  const listener = vi.fn();
  const unsubscribe = i18n.subscribeLocale(listener);
  window.dispatchEvent(new StorageEvent('storage', { key: i18n.localeStorageKey, newValue: null }));
  expect(i18n.getLocale()).toBe('en');
  expect(document.documentElement.lang).toBe('en');
  expect(listener).toHaveBeenCalledOnce();
  window.dispatchEvent(new StorageEvent('storage', { key: i18n.localeStorageKey, newValue: 'zh-CN' }));
  expect(i18n.getLocale()).toBe('zh-CN');
  window.dispatchEvent(new StorageEvent('storage', { key: null }));
  expect(i18n.getLocale()).toBe('en');
  unsubscribe();
});

it('notifies pre-mounted observers at initialization and isolates observer failures',()=>{
 browserLanguages(['en-US']);const observer=vi.fn();i18n.subscribeLocale(()=>{throw new Error('broken view');});i18n.subscribeLocale(observer);
 i18n.initializeBrowserI18n();expect(observer).toHaveBeenCalledOnce();
 history.replaceState(null,'','?lang=en');
 vi.spyOn(history,'replaceState').mockImplementation(()=>{throw new Error('embedded host');});
 i18n.setLocale('zh-CN');expect(observer).toHaveBeenCalledTimes(2);expect(document.documentElement.lang).toBe('zh-CN');
});
it('ignores unrelated session storage changes',()=>{
 browserLanguages(['en-US']);i18n.initializeBrowserI18n();
 window.dispatchEvent(new StorageEvent('storage',{key:i18n.localeStorageKey,newValue:'zh-CN',storageArea:sessionStorage}));
 expect(i18n.getLocale()).toBe('en');
});
it('keeps an explicit URL override when host locale preferences arrive', () => {
 browserLanguages(['zh-CN']);
 history.replaceState(null, '', '?lang=en');
 i18n.initializeBrowserI18n();
 i18n.applyHostLocale(null);
 expect(i18n.getLocale()).toBe('en');
 expect(document.documentElement.lang).toBe('en');
 i18n.applyHostLocale('zh-CN');
 expect(i18n.getLocale()).toBe('en');
 history.replaceState(null, '', '/');
 i18n.applyHostLocale('zh-CN');
 expect(i18n.getLocale()).toBe('zh-CN');
 browserLanguages(['en-US']);
 i18n.applyHostLocale(null);
 expect(i18n.getLocale()).toBe('en');
 expect(localStorage.getItem(i18n.localeStorageKey)).toBeNull();
});
