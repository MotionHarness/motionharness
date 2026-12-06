import { afterEach, expect, it, vi } from 'vitest';
import { getLocale, setLocale, t, localize, localizeMessage, subscribeLocale } from '../src/i18n/index.js';

afterEach(() => setLocale('zh-CN'));

it('uses Chinese by default and formats complete messages without changing their values', () => {
  expect(getLocale()).toBe('zh-CN');
  expect(t('已重命名为“{0}”', ['导出 MP4'])).toBe('已重命名为“导出 MP4”');
  setLocale('en');
  expect(t('已重命名为“{0}”', ['导出 MP4'])).toBe('Renamed to “导出 MP4”');
  expect(t('第 {0} 行“{1}”必须是数字', [3, 'Revenue'])).toBe('“Revenue” in row 3 must be a number');
  expect(t('质量')).toBe('Mass');
  expect(t('export.quality')).toBe('Quality');
  expect(localize('选择灯组')).toBe('Choose light group');
  expect(localize('My custom label')).toBe('My custom label');
});

it('updates subscribers only when the supported locale changes', () => {
  const listener = vi.fn(), unsubscribe = subscribeLocale(listener);
  setLocale('en'); setLocale('en');
  expect(listener).toHaveBeenCalledTimes(1);
  setLocale('fr' as 'en');
  expect(getLocale()).toBe('en');
  unsubscribe(); setLocale('zh-CN');
  expect(listener).toHaveBeenCalledTimes(1);
});

it('relocalizes retained status and history messages while preserving names', () => {
  const chinese = t('已导入 {0} 个素材，可在组件菜单中使用', [3]);
  setLocale('en');
  const english = localizeMessage(chinese);
  expect(english).toBe('Imported 3 assets; available in the component menu');
  expect(localizeMessage('已重命名为“导出 MP4”')).toBe('Renamed to “导出 MP4”');
  expect(localizeMessage('Third-party error: unknown')).toBe('Third-party error: unknown');
  setLocale('zh-CN');
  expect(localizeMessage(english)).toBe(chinese);
});

it('resolves locale deterministically and isolates simultaneous host translators',async()=>{
 const {resolveLocale,createTranslator}=await import('../src/i18n/index.js');
 expect(resolveLocale({requested:'en',stored:'zh-CN',languages:['zh-TW']})).toBe('en');
 expect(resolveLocale({requested:'invalid',stored:'en',languages:['zh-TW']})).toBe('en');
 expect(resolveLocale({languages:['fr','zh-Hant']})).toBe('zh-CN');
 const english=createTranslator('en'),chinese=createTranslator('zh-CN');
 setLocale('en');expect(chinese.t('导出 MP4')).toBe('导出 MP4');setLocale('zh-CN');expect(english.t('导出 MP4')).toBe('Export MP4');
 expect(english.t('已重命名为“{0}”',['<b>{1}</b>'])).toBe('Renamed to “<b>{1}</b>”');
 expect(english.t('已重命名为“{0}”')).toContain('{0}');
 expect(english.t('constructor' as any)).toBe('constructor');expect(english.t('__proto__' as any)).toBe('__proto__');
 expect(english.localizeMessage('已重命名为“导出 MP4”')).toBe('Renamed to “导出 MP4”');
 expect(english.formatNumber(1234.5)).toBe('1,234.5');expect(english.formatDate(new Date('2026-01-02T00:00:00Z'),{timeZone:'UTC',year:'numeric',month:'2-digit',day:'2-digit'})).toBe('01/02/2026');
 expect(()=>createTranslator('fr' as any)).toThrow(/Unsupported/);
});

it('keeps empty statuses empty even when a dictionary entry has an empty translation', () => {
  for (const locale of ['zh-CN', 'en'] as const) {
    expect(localize('', locale)).toBe('');
    expect(localizeMessage('', locale)).toBe('');
    expect(localizeMessage('\n', locale)).toBe('\n');
  }
});

it('localizes recent layer, clipboard, timing, and canvas controls without changing user names',()=>{
 setLocale('en');
 expect(t('保存')).toBe('Save');expect(t('复制')).toBe('Duplicate');expect(t('已复制')).toBe('Copied');
 expect(t('展开{0}属性轨道',['我的图层'])).toBe('Expand 我的图层 parameter tracks');
 expect(t('调整{0}锚点',['我的图层'])).toBe('Adjust 我的图层 anchor');
 expect(t('调整{0}角点 {1}',['我的图层',2])).toBe('Adjust 我的图层 corner 2');
 expect(t('图层已变化，请关闭后重新命名。')).toBe('The layer changed. Close this dialog and try renaming again.');
});

it('keeps cached dynamic notices locale-specific and preserves unknown content after eviction',()=>{
 const notice='已重命名为“导出 MP4”',unknown='Author content: Ω\nNot a catalog message';
 expect(localizeMessage(notice,'en')).toBe('Renamed to “导出 MP4”');
 expect(localizeMessage(notice,'zh-CN')).toBe(notice);
 expect(localizeMessage(unknown,'en')).toBe(unknown);
 for(let index=0;index<600;index++)localizeMessage(`unknown-${index}-${'x'.repeat(512)}`,'en');
 expect(localizeMessage(notice,'en')).toBe('Renamed to “导出 MP4”');
 expect(localizeMessage(notice,'zh-CN')).toBe(notice);
 expect(localizeMessage(unknown,'en')).toBe(unknown);
});

it('localizes runtime wrappers and native error prefixes without translating identifiers or stacks',()=>{
 const message='Preview failed; retaining the last valid frame: Frame preparation failed: Error: Original unavailable: Load failed.mp4 (404)\r\n    at draw (Failed to fetch.tsx:12:3)';
 const translated=localizeMessage(message,'zh-CN');
 expect(translated).toBe('预览失败，已保留最后一帧有效画面：帧准备失败：Error: 素材原件不可用：Load failed.mp4（404）\r\n    at draw (Failed to fetch.tsx:12:3)');
 expect(localizeMessage(translated,'en')).toBe(message);
 expect(localizeMessage('Load failed.mp4 (404)','zh-CN')).toBe('Load failed.mp4 (404)');
 expect(t('{0}（{1}）',['Play / pause','Space'],'en')).toBe('Play / pause (Space)');
 expect(localizeMessage('Computed Load failed failed: WebGL2 is unavailable','zh-CN')).toBe('计算项 Load failed 执行失败：当前环境不支持 WebGL2');
 expect(localizeMessage('GPU shader compilation failed: Unknown instance: shaderSource','zh-CN')).toBe('GPU 着色器编译失败：Unknown instance: shaderSource');
});

it('localizes batch context and aggregate causes while retaining unknown third-party diagnostics',()=>{
 expect(localizeMessage("Batch operation 2 failed: Field '标题' must be a finite number: Expected a finite number",'zh-CN')).toBe('第 2 项批量操作失败: 字段“标题”必须是有限数值: 需要有限数值');
 expect(localizeMessage('Frame preparation failed: WebGL2 is unavailable; Frame preparation timed out','zh-CN')).toBe('帧准备失败：当前环境不支持 WebGL2; 帧准备超时');
 expect(localizeMessage('Error: Export renderer stopped making progress','zh-CN')).toBe('Error: 导出渲染器长时间没有进展');
 expect(localizeMessage('StudioRequestError: Document changed; inspect the latest values before editing','zh-CN')).toBe('StudioRequestError: 作品数据已变化；请检查最新值后再编辑');
 expect(localizeMessage('Third-party error: Unknown instance: my source','zh-CN')).toBe('Third-party error: Unknown instance: my source');
 expect(localizeMessage('已重命名为“Load failed\nFailed to fetch”','en')).toBe('Renamed to “Load failed\nFailed to fetch”');
});

it('bounds deeply wrapped errors and preserves their full diagnostic text',()=>{
 const message='Error: '.repeat(1000)+'Failed to fetch';
 expect(localizeMessage(message,'zh-CN')).toBe(message);
});
