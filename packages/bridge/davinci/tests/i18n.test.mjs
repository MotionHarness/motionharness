import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { bridgeName, bridgeText, bridgeMessage } from '../dist/i18n.js';
import { readSidebarGuide } from '../dist/sidebar-guide.js';

const root = fileURLToPath(new URL('..', import.meta.url));

test('every native UI label has an English translation; serialized names remain separate', async () => {
  const catalog = JSON.parse(await readFile(new URL('../src/i18n/en.json', import.meta.url), 'utf8'));
  for (const name of ['entry.mm', 'status.mm', 'management.hpp']) {
    const source = await readFile(new URL('../native/' + name, import.meta.url), 'utf8');
    for (const [, literal] of source.matchAll(/bridge(?:Text|Label)\(@?"([^"\n]*)"\)/g)) {
      assert(Object.hasOwn(catalog, literal), `Missing English translation in ${name}: ${literal}`);
      assert(!/[\u4e00-\u9fff]/u.test(catalog[literal]), `Chinese leaked into English: ${literal}`);
    }
  }
  assert.equal(bridgeName('zh-CN'), 'MotionHarness 桥接组件');
  assert.equal(bridgeName('en'), 'MotionHarness Bridge Component');
  assert.equal(bridgeText('用户工程名', 'en'), '用户工程名');
  assert.equal(bridgeMessage('将影响当前达芬奇工程中此素材的 {0} 处引用。', [3], 'en'), 'This affects all 3 uses of this media in the current DaVinci Resolve project.');
});

test('illustrated sidebar guides are self-contained and follow the requested Studio locale', async () => {
  for (const locale of ['zh-CN', 'en']) {
    const result = await readSidebarGuide(root, true, locale);
    assert.match(result.html, /<style>[\s\S]*#ff6a1a/);
    assert.doesNotMatch(result.html, /<link[^>]*stylesheet/);
    assert(result.html.includes(`lang="${locale}"`));
    assert(result.html.includes(bridgeName(locale)));
    assert(!result.html.includes('Hotion'));
    assert(!/<script|<img|https?:\/\//u.test(result.html));
    if (locale === 'en') {
      assert(!/[\u4e00-\u9fff]/u.test(result.html));
      assert(!/[\u4e00-\u9fff]/u.test(result.alternative));
    }
  }
});
