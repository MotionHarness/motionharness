import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createServer as createViteServer } from 'vite';
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBrowserExecutable } from './browser-executable.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = resolve(process.argv[2] ?? resolve(root, '.tmp/studio-controls'));
await mkdir(output, { recursive: true });
await build({
  entryPoints: { controls: resolve(root, 'packages/studio/fixtures/controls.tsx'), ui: resolve(root, 'packages/ui/fixtures/foundation.tsx'), notices: resolve(root, 'packages/studio/fixtures/notices.tsx'), 'ui-notices': resolve(root, 'packages/ui/fixtures/notices.tsx'), glass: resolve(root, 'packages/studio/fixtures/glass.tsx'), 'style-library': resolve(root, 'packages/studio/fixtures/style-library.tsx') },
  outdir: output, bundle: true, format: 'esm', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"', __MH_PERF__: 'false' },
});
const studioHtml = (await readFile(resolve(root, 'packages/studio/fixtures/controls.html'), 'utf8'))
  .replace('</head>', '<link rel="stylesheet" href="/controls.css"></head>').replace('src="./controls.tsx"', 'src="/controls.js"');
const uiHtml = (await readFile(resolve(root, 'packages/ui/fixtures/index.html'), 'utf8'))
  .replace('</head>', '<link rel="stylesheet" href="/ui.css"></head>').replace('src="./foundation.tsx"', 'src="/ui.js"');
const noticeHtml = (await readFile(resolve(root, 'packages/studio/fixtures/notices.html'), 'utf8'))
  .replace('</head>', '<link rel="stylesheet" href="/notices.css"></head>').replace('src="./notices.tsx"', 'src="/notices.js"');
const uiNoticeHtml = (await readFile(resolve(root, 'packages/ui/fixtures/notices.html'), 'utf8'))
  .replace('</head>', '<link rel="stylesheet" href="/ui-notices.css"></head>').replace('src="./notices.tsx"', 'src="/ui-notices.js"');
const studioStylesHtml = (await readFile(resolve(root, 'packages/studio/fixtures/style-library.html'), 'utf8'))
  .replace('</head>', '<link rel="stylesheet" href="/style-library.css"></head>').replace('src="./style-library.tsx"', 'src="/style-library.js"');
const glassHtml='<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/glass.css"><style>body{margin:0}</style></head><body><div id="root"></div><script type="module" src="/glass.js"></script></body></html>';
const server = createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (['/controls.js', '/controls.css', '/ui.js', '/ui.css', '/notices.js', '/notices.css', '/ui-notices.js', '/ui-notices.css', '/glass.js', '/glass.css', '/style-library.js', '/style-library.css'].includes(pathname)) {
      response.setHeader('Content-Type', pathname.endsWith('.css') ? 'text/css' : 'text/javascript');
      response.end(await readFile(resolve(output, pathname.slice(1))));
    } else {
      response.setHeader('Content-Type', 'text/html');
      response.end(({ '/ui': uiHtml, '/notices': noticeHtml, '/ui-notices': uiNoticeHtml, '/glass': glassHtml, '/packages/studio/fixtures/style-library.html': studioStylesHtml })[pathname] ?? studioHtml);
    }
  } catch (error) { response.writeHead(500); response.end(String(error)); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}`;
const report = { status: 'running', checks: [], geometry: [], errors: [] };
let browser, page, gallery, galleryUrl;
const box = async locator => { const value = await locator.boundingBox(); assert(value, 'Expected a visible control'); return value; };
const settle = locator => locator.evaluate(async element => { await Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {}))); });
const close = (actual, expected, label) => assert(Math.abs(actual - expected) < .1, `${label}: ${actual} versus ${expected}`);
const buttonAppearance = locator => locator.evaluate(node => {
  const style = getComputedStyle(node);
  return {
    background: style.backgroundImage, fill: style.backgroundColor, edge: style.borderTopColor,
    radius: style.borderRadius, height: style.height, ink: style.color, shadow: style.boxShadow,
  };
});

async function checkWhiteButtons(theme) {
  const examples = page.getByRole('region', {name: '白底按钮'});
  const favorite = examples.getByRole('button', {name: '收藏模板', exact: true});
  const play = examples.getByRole('button', {name: '播放体验', exact: true});
  const language = examples.getByRole('button', {name: /网站语言/});
  const login = examples.getByRole('button', {name: '选择登录方式'});
  const filters = examples.getByRole('group', {name: '模板类型'});

  assert.equal((await buttonAppearance(favorite)).fill, 'rgb(244, 244, 243)');
  assert.equal((await buttonAppearance(play)).fill, 'color(srgb 1 1 1 / 0.75)');
  assert.equal((await buttonAppearance(language)).fill, 'rgba(255, 255, 255, 0.5)');
  assert.equal((await buttonAppearance(login)).fill, 'rgb(244, 244, 243)');
  assert.equal((await buttonAppearance(filters.getByRole('button', {name: '全部模板'}))).fill, 'rgba(30, 34, 40, 0.1)');
  await examples.screenshot({path: resolve(output, `ui-${theme}-white-buttons.png`)});

  await favorite.click();
  assert.equal(await examples.getByRole('button', {name: '取消收藏'}).getAttribute('aria-pressed'), 'true');
  await play.click();
  await examples.getByRole('button', {name: '暂停体验'}).waitFor();
  await examples.getByRole('button', {name: '结束体验'}).click();
  await play.waitFor();
  const standard = filters.getByRole('button', {name: 'Standard'});
  await standard.click();
  assert.equal(await standard.getAttribute('aria-pressed'), 'true');
  await page.mouse.move(0,0);
  await settle(standard);
  assert.equal((await buttonAppearance(standard)).fill, 'rgba(30, 34, 40, 0.1)');
  await language.press('ArrowDown');
  assert.equal(await page.getByRole('menu').evaluate(node => getComputedStyle(node).colorScheme), 'light');
  await page.getByRole('menuitemradio', {name: 'English'}).click();
  await examples.getByRole('button', {name: /网站语言.*English/}).waitFor();
}

async function checkLibraryExamples(){
  const primaryStyles = {};
  await page.setViewportSize({width:990,height:960});
  await page.goto(galleryUrl+'?tab=states');
  const buttons=page.getByRole('group',{name:'常用按钮'});
  const primary=buttons.getByRole('button',{name:'导出',exact:true});
  const filled=buttons.getByRole('button',{name:'加入内测群',exact:true});
  for (const theme of ['dark','light']){
    await page.mouse.move(0,0);
    await settle(primary);
    const actionStyle=await buttonAppearance(primary);
    primaryStyles[theme]=actionStyle;
    assert.equal(actionStyle.background,'linear-gradient(rgb(244, 119, 32), rgb(232, 96, 15))');
    assert.equal(actionStyle.ink,'rgb(255, 255, 255)');
    const filledStyle=await buttonAppearance(filled);
    assert.equal(filledStyle.background,'linear-gradient(rgb(244, 119, 32), rgb(232, 96, 15))');
    assert.equal(filledStyle.ink,'rgb(255, 255, 255)');
    await filled.hover();
    assert.equal((await buttonAppearance(filled)).background,'linear-gradient(rgb(255, 133, 48), rgb(239, 105, 21))');
    await checkWhiteButtons(theme);
    await page.getByRole('tab',{name:'编辑控件'}).click();
    const color=page.getByLabel('自定义 AI 标记颜色',{exact:true});
    const face=page.locator('[data-slot="color-picker"] > span');
    const rainbow=await face.evaluate(node=>getComputedStyle(node).backgroundImage);
    assert.match(rainbow,/linear-gradient.*255, 60, 56.*22, 156, 255.*255, 69, 181/);
    await color.fill('#3377ff');
    assert.equal(await color.inputValue(),'#3377ff');
    assert.equal(await page.locator('[data-slot="color-picker"]').getAttribute('data-selected'),'true');
    assert.equal(await face.evaluate(node=>getComputedStyle(node).backgroundImage),rainbow);
    assert.equal(await page.getByText('依然保留',{exact:true}).count(),0);
    assert.equal(await page.getByText('自动解决',{exact:true}).count(),0);
    const diagnostic=page.getByRole('alert');
    await page.getByRole('button',{name:'收起诊断'}).click();
    await diagnostic.waitFor({state:'hidden'});
    await page.getByRole('button',{name:/展开诊断/}).click();
    await diagnostic.waitFor();
    await page.getByRole('tab',{name:'Studio 实例'}).click();
    const examples=page.frameLocator('iframe[title="Studio 界面实例"]');
    await examples.locator(`.style-examples[data-studio-theme="${theme}"]`).waitFor();
    assert.deepEqual(await buttonAppearance(examples.getByRole('button',{name:'导出',exact:true})),actionStyle);
    assert.equal(await examples.getByRole('progressbar').getAttribute('aria-valuenow'),'48');
    assert.equal(await examples.getByRole('checkbox',{name:'保留'}).getAttribute('aria-checked'),'true');
    await examples.getByRole('checkbox',{name:'保留'}).click();
    assert.equal(await examples.getByRole('checkbox',{name:'保留'}).getAttribute('aria-checked'),'false');
    await examples.getByRole('button',{name:'关闭预览性能提示'}).click();
    await examples.getByRole('note',{name:'预览性能提示'}).waitFor({state:'hidden'});
    await examples.getByRole('button',{name:'重置提示'}).click();
    await examples.getByRole('note',{name:'预览性能提示'}).waitFor();
    await page.screenshot({path:resolve(output,`ui-${theme}-studio-examples.png`),fullPage:true});
    await examples.getByRole('button',{name:'预览设置'}).click();
    const settings=examples.getByRole('menu',{name:'预览设置'});
    await settings.getByRole('menuitemcheckbox',{name:'逐帧慢放'}).click();
    await examples.getByRole('note',{name:'预览性能提示'}).getByText(/预览卡顿/).waitFor();
    await page.getByRole('tab',{name:'交互状态'}).click();
    if(theme==='dark')await page.getByRole('button',{name:'切换到亮色'}).click();
  }
  const glowAnimation=()=>filled.evaluate(node=>getComputedStyle(node,'::after').animationName);
  assert.equal(await glowAnimation(),'mh-ui-solid-glow');
  const brightestGlow = await filled.evaluate(node => {
    const animation = node.getAnimations({subtree: true}).find(item => item.animationName === 'mh-ui-solid-glow');
    animation.pause();
    animation.currentTime = 1400;
    const style = getComputedStyle(node, '::after');
    return {opacity: style.opacity, shadow: style.boxShadow};
  });
  assert.equal(brightestGlow.opacity, '1');
  assert.match(brightestGlow.shadow, /0px 3px 12px -6px/);
  assert.doesNotMatch(brightestGlow.shadow, /0px 0px 0px [1-9]/, 'the brightest frame has no hard outline');
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await glowAnimation(),'none');
  await page.emulateMedia({reducedMotion:null});
  await page.getByRole('tab',{name:'Studio 实例'}).click();
  const narrow=page.frameLocator('iframe[title="Studio 界面实例"]');
  await narrow.getByRole('heading',{name:'预览性能提示'}).waitFor();
  for(const width of [640,628,390,320]){
    await page.setViewportSize({width,height:1000});
    assert(await narrow.locator('html').evaluate(node=>node.scrollWidth<=node.clientWidth+1&&node.scrollHeight<=node.clientHeight+1),`Studio examples fit the gallery at ${width}px`);
    const monitor=await box(narrow.locator('.style-monitor')),hud=await box(narrow.locator('.studio-stage-hud'));
    assert(hud.x>=monitor.x && hud.x+hud.width<=monitor.x+monitor.width,`preview controls fit the sample at ${width}px`);
  }
  await page.getByRole('tab',{name:'交互状态'}).click();
  const whiteButtons = page.getByRole('region', {name: '白底按钮'});
  const section = await box(whiteButtons);
  for (const button of await whiteButtons.getByRole('button').all()) {
    const bounds = await box(button);
    assert(bounds.x >= section.x && bounds.x + bounds.width <= section.x + section.width, 'white buttons fit at 320px');
  }
  const narrowFilters = whiteButtons.getByRole('group', {name: '模板类型'}).getByRole('button');
  const filterTop = (await box(narrowFilters.first())).y;
  for (const filter of await narrowFilters.all()) close((await box(filter)).y, filterTop, 'filters stay on one line at 320px');
  await whiteButtons.screenshot({path: resolve(output, 'ui-narrow-white-buttons.png')});
  report.checks.push('website accent has a soft glow, daylight controls work in both gallery themes and narrow layouts, and current Studio controls are interactive');
  return primaryStyles;
}

async function checkSwitch(control, label, width, height) {
  const checkThumb = async checked => {
    assert.equal(await control.getAttribute('aria-checked'), String(checked), label);
    await settle(control);
    const geometry = await control.evaluate(element => {
      const track = element.getBoundingClientRect();
      const thumb = element.querySelector('[data-slot="switch-thumb"]').getBoundingClientRect();
      return {width: track.width, height: track.height, thumbWidth: thumb.width, thumbHeight: thumb.height,
        left: thumb.left - track.left, right: track.right - thumb.right, top: thumb.top - track.top, bottom: track.bottom - thumb.bottom};
    });
    close(geometry.width, width, `${label}: track width`);
    close(geometry.height, height, `${label}: track height`);
    close(geometry.thumbWidth, geometry.thumbHeight, `${label}: round thumb`);
    close(geometry.top, 2, `${label}: top inset`);
    close(geometry.bottom, 2, `${label}: bottom inset`);
    close(checked ? geometry.right : geometry.left, 2, `${label}: ${checked ? 'end' : 'start'} inset`);
  };
  await checkThumb(false);
  await control.click();
  await checkThumb(true);
  await control.press('Space');
  await checkThumb(false);
}

async function checkZoom(group, label) {
  const thumb = group.getByRole('slider', { name: '时间线缩放', exact: true });
  const measure = () => group.evaluate(element => {
    // Floating menus can reposition between separate protocol calls.
    const rect = selector => {
      const { x, width } = (selector ? element.querySelector(selector) : element).getBoundingClientRect();
      return { x, width };
    };
    return { group: rect(), thumb: rect('[role="slider"]'), minus: rect('[aria-label="缩小时间轴"]'), plus: rect('[aria-label="放大时间轴"]') };
  });
  await thumb.press('Home');
  const first = await measure();
  const left = first.thumb.x - first.minus.x - first.minus.width;
  await thumb.press('End');
  const last = await measure();
  // The live scale label can reflow the toolbar; measure travel within the group.
  const right = last.plus.x - last.thumb.x - last.thumb.width, travel = (last.thumb.x - last.group.x) - (first.thumb.x - first.group.x);
  const grip = await thumb.evaluate(element => {
    const style = getComputedStyle(element, '::before');
    return { horizontal: -parseFloat(style.left), vertical: -parseFloat(style.top) };
  });
  report.geometry.push({ label, left, right, travel, grip });
  assert(grip.horizontal >= 6 && grip.vertical >= 8 && Math.min(left, right) + .1 >= Math.max(8, grip.horizontal), label+': the full pointer grip must clear both adjacent buttons');
  assert(travel >= 64, `${label}: preserve useful fader travel`);
  await thumb.press('Home');
  const start = await box(thumb), y = start.y + start.height / 2 + 8;
  // Drag just outside the visible cap: the grip must remain easy to acquire.
  assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.getAttribute('data-slot'), { x: start.x + start.width / 2, y }), 'slider-thumb', `${label}: enlarged grip receives the pointer`);
  await page.mouse.move(start.x + start.width / 2, y);
  await page.mouse.down();
  close(Number(await thumb.getAttribute('aria-valuenow')), 0, `${label}: acquiring the grip does not jump the scale`);
  await page.mouse.move(start.x + start.width / 2 + 45, y, { steps: 6 });
  await page.mouse.up();
  assert(Number(await thumb.getAttribute('aria-valuenow')) > 0, `${label}: enlarged grip must drag`);
  await group.getByRole('button', { name: '适配时间轴' }).click();
  close(Number(await thumb.getAttribute('aria-valuenow')), 0, `${label}: fit resets scale`);
}

async function checkNotices(path, source) {
  await page.goto(url + path);
  const count = source === 'studio' ? 3 : 4;
  for (const theme of ['light', 'dark']) for (const size of ['wide', 'narrow']) {
    const fixture = page.getByTestId(`${theme}-${size}-notices`), frame = fixture.getByTestId('notice-frame');
    const viewport = frame.locator('[data-slot="notice-viewport"]'), cards = viewport.locator('[data-slot="notice"]');
    await cards.last().waitFor(); assert.equal(await cards.count(), count);
    const scene = await fixture.getByTestId('notice-scene').elementHandle();
    assert.equal(await scene.evaluate(element => element.querySelectorAll('[data-slot="notice"]').length), 0);
    const start = await box(viewport), bounds = await box(frame);
    assert(start.x >= bounds.x + 11.9 && start.x + start.width <= bounds.x + bounds.width - 11.9, `${source} ${theme} ${size}: notices stay within monitor edges`);
    const cardStyle = await cards.first().evaluate(element => ({ background: getComputedStyle(element).backgroundColor, font: getComputedStyle(element).fontSize }));
    assert.equal(cardStyle.font, '12px');
    await fixture.getByRole('button', { name: '缩放场景' }).click();
    const scaled = await box(viewport); close(scaled.x, start.x, 'notice x after scene zoom'); close(scaled.width, start.width, 'notice width after scene zoom');
    await fixture.getByRole('button', { name: '重试', exact: true }).click(); assert.equal(await frame.getAttribute('data-retries'), '1');
    await fixture.getByRole('button', { name: '复制建议', exact: true }).click(); await fixture.getByText('已复制', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__noticeCopied.at(-1)), '让这个元素的位置可以拖动调整。');
    const error = fixture.getByRole('alert'); await error.locator('summary').click();
    assert.match(await error.locator('pre').textContent(), /原始素材-29\.tsx:42:8/);
    const scale = await frame.getAttribute('data-scale');
    await error.locator('pre').hover(); await page.mouse.wheel(0, 140); await page.waitForTimeout(80);
    assert.equal(await frame.getAttribute('data-scale'), scale, 'diagnostic scrolling must not zoom or pan the scene');
    if (source === 'studio') {
      const noticeBounds = await box(viewport), controls = await box(frame.locator('.studio-stage-hud'));
      const performance = frame.locator('.studio-stage-view > .studio-playback-notice');
      assert.equal(await performance.isVisible(), false, 'performance hints yield to actionable errors');
      report.geometry.push({ label: `${theme} ${size} notice layout`, notices: noticeBounds, controls, frame: bounds });
      assert(noticeBounds.y + noticeBounds.height <= controls.y + 1, 'scrolling notices must leave monitor controls available');
      await frame.getByRole('button', { name: '适合画布', exact: true }).click({ timeout: 5000 });
    }
    await error.locator('summary').click();
    await viewport.evaluate(element => { element.scrollTop = 0; });
    await frame.screenshot({ path: resolve(output, `${source}-${theme}-${size}-notices.png`) });
    await fixture.getByRole('button', { name: '切换主题', exact: true }).click();
    const afterTheme = await cards.first().evaluate(element => ({
      background: getComputedStyle(element).backgroundColor,
      theme: element.closest('[data-mh-ui-theme]')?.getAttribute('data-mh-ui-theme'),
    }));
    assert.equal(afterTheme.theme, theme === 'dark' ? 'light' : 'dark');
    assert.notEqual(afterTheme.background, cardStyle.background);
    assert.equal(await frame.getAttribute('data-mounts'), '1'); assert.equal(await frame.getAttribute('data-interactions'), '0');
    assert(await scene.evaluate(element => element.isConnected), 'theme and notice changes retain the scene');
    await fixture.getByRole('button', { name: '关闭编辑提示', exact: true }).click(); assert.equal(await cards.count(), count - 1);
    if (source === 'studio') {
      await error.getByRole('button', { name: '关闭', exact: true }).click();
      const performance = await box(frame.locator('.studio-stage-view > .studio-playback-notice'));
      const controls = await box(frame.locator('.studio-stage-hud'));
      close(controls.y - performance.y - performance.height, 6, 'performance notice returns above the monitor controls');
      const notice = frame.getByRole('note', {name: '预览性能提示'});
      const centers = await notice.evaluate(element => {
        const center = node => {
          const rect = node.getBoundingClientRect();
          return rect.top + rect.height / 2;
        };
        return [center(element), ...['notice-icon','notice-content','notice-dismiss'].map(slot => center(element.querySelector(`[data-slot="${slot}"]`)))];
      });
      for (const y of centers.slice(1)) assert(Math.abs(y - centers[0]) <= 1, 'performance icons, text and close control align vertically');
    }
    report.checks.push(`${source} ${theme} ${size}: themed unscaled stack, diagnostics/retry/copy/dismiss, scene identity and gesture isolation`);
  }
}

async function checkGlassOwnership(primaryStyles) {
  const filter = locator => locator.evaluate(node => getComputedStyle(node).backdropFilter);
  const audit = async label => {
    const failures = await page.evaluate(() => {
      const owners = '[data-mh-ui-backdrop],[data-mh-ui-glass],[data-slot="notice"],[data-slot="popover-content"],[data-slot="dropdown-menu-content"],[data-slot="dropdown-menu-sub-content"],[data-slot="select-content"],[data-slot="tooltip-content"],[data-slot="dialog-overlay"]';
      const active = node => getComputedStyle(node).backdropFilter !== 'none';
      const name = node => node.getAttribute('data-testid') || node.getAttribute('data-slot') || node.className;
      return [...document.querySelectorAll(owners)].filter(node => !node.closest('[data-mh-scene]') && node.getBoundingClientRect().width && node.getBoundingClientRect().height).flatMap(node => {
        const errors = [];
        for (const pseudo of ['::before', '::after']) if (getComputedStyle(node, pseudo).backdropFilter !== 'none') errors.push(`${name(node)} filters its ${pseudo}`);
        if (active(node)) for (let parent = node.parentElement; parent; parent = parent.parentElement) if (active(parent)) errors.push(`${name(node)} filters inside ${name(parent)}`);
        return errors;
      });
    });
    assert.deepEqual(failures, [], label + ': filters belong to independent surfaces, with no filtered pseudo-elements');
  };
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const width of [1500, 640]) for (const mode of ['standard', 'pro']) for (const theme of ['dark', 'light']) {
    const label = `${mode}/${theme}/${width}`;
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(url + '/glass?mode=' + mode);
    if (theme === 'light') await page.getByRole('button', { name: '切换验收主题' }).click();
    const exportButton = page.locator('.studio-top-actions').getByRole('button', { name: '导出', exact: true });
    await settle(exportButton);
    assert.deepEqual(await buttonAppearance(exportButton), primaryStyles[theme], label + ': the Studio export action uses the library button');
    const dock = page.locator('.studio-right-dock');
    if (!(await dock.isVisible())) await page.locator('[data-telemetry-id="dock.handle"]').click();
    const scene = await page.getByTestId('authored-glass').elementHandle();
    assert.equal(await filter(page.getByTestId('authored-glass')), 'blur(2px)', label + ': authored filters are unchanged');
    assert.equal(await page.getByTestId('authored-glass').evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)', label + ': UI materials stop at the scene');
    assert.equal(await filter(dock), width > 900 ? `blur(${theme === 'dark' ? 12 : 10}px) saturate(${theme === 'dark' ? 1.2 : 1.15})` : 'none');
    assert.equal(await filter(page.getByTestId('dock-notice')), width > 900 ? 'none' : 'blur(7px)');
    assert.equal(await filter(page.getByTestId('nested-glass')), width > 900 ? 'none' : `blur(${theme === 'dark' ? 12 : 10}px) saturate(${theme === 'dark' ? 1.2 : 1.15})`);
    assert.equal(await filter(page.locator('.studio-agent-point')), 'none');
    await audit(label);

    await page.getByRole('button', { name: '玻璃浮层', exact: true }).click();
    const popup = page.getByTestId('glass-popover');
    await popup.waitFor();
    assert.equal(await filter(popup), 'blur(10px) saturate(1.15)', label + ': portals retain their own blur');
    assert.equal(await filter(popup.locator('[data-slot="notice"]')), 'none');
    await audit(label + '/popover');
    if (width === 1500 && mode === 'pro' && theme === 'dark') await page.screenshot({ path: resolve(output, 'glass-ownership.png') });
    await page.keyboard.press('Escape'); await popup.waitFor({ state: 'hidden' });

    await page.getByRole('button', { name: '玻璃菜单', exact: true }).click();
    await page.getByRole('menuitem', { name: '玻璃子菜单', exact: true }).press('ArrowRight');
    const submenu = page.locator('[data-slot="dropdown-menu-sub-content"]');
    await submenu.waitFor();
    assert.equal(await filter(submenu), 'blur(10px) saturate(1.15)');
    assert.equal(await submenu.evaluate(node => Boolean(node.parentElement.closest('[data-slot="dropdown-menu-content"]'))), false, label + ': submenu is outside its parent glass');
    await audit(label + '/submenu');
    await page.getByRole('menuitem', { name: '子菜单操作', exact: true }).click();
    await submenu.waitFor({ state: 'hidden' });
    assert(await page.getByRole('button', { name: '玻璃菜单', exact: true }).evaluate(node => node === document.activeElement), label + ': submenu selection returns focus to its trigger');
    assert.equal(await page.getByRole('combobox', { name: '玻璃选项' }).textContent(), '选项二', label + ': portalled submenu retains selection');

    await page.getByRole('combobox', { name: '玻璃选项' }).click();
    assert.equal(await filter(page.locator('[data-slot="select-content"]')), 'blur(10px) saturate(1.15)');
    await audit(label + '/select');
    await page.getByRole('option', { name: '选项一', exact: true }).click();
    await page.getByRole('button', { name: '玻璃提示', exact: true }).hover();
    const tooltip = page.getByTestId('glass-tooltip');
    await tooltip.waitFor(); assert.equal(await filter(tooltip), 'blur(7px)');
    await audit(label + '/tooltip');
    await page.keyboard.press('Escape'); await tooltip.waitFor({ state: 'hidden' });

    for (const glass of [true, false]) {
      await page.getByRole('button', { name: glass ? '玻璃弹窗' : '普通弹窗', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '材质弹窗' });
      await dialog.waitFor();
      assert.equal(await filter(page.locator('[data-slot="dialog-overlay"]')), glass ? 'none' : 'blur(3px)');
      assert.equal(await filter(page.getByTestId('dialog-notice')), glass ? 'none' : 'blur(7px)');
      await audit(label + '/dialog/' + glass);
      await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
    }
    if (mode === 'pro' && width > 900) {
      await page.getByRole('button', { name: '组件', exact: true }).click();
      const panel = page.locator('.studio-tool-panel');
      assert((await filter(panel)).includes('blur('));
      await audit(label + '/tool-panel');
      await page.getByRole('button', { name: '展开工具栏', exact: true }).click();
      assert.equal(await filter(panel), 'none', label + ': an expanded solid panel has no filter');
      await page.getByRole('button', { name: '收起工具栏', exact: true }).click();
      await page.getByRole('button', { name: '选择', exact: true }).click();
    }
    assert(await scene.evaluate(node => node.isConnected), label + ': material changes preserve the scene');
    report.checks.push(label + ': dock, nested tags/notes, portal/submenu/select/tooltip, glass/solid dialog and scene isolation');
  }
  await page.emulateMedia({ reducedMotion: 'no-preference' });
}

try {
  // The gallery loads Studio's real NotesPanel. Serve its ES modules the same
  // way as the local preview so the edit kernel's async imports can initialize.
  gallery = await createViteServer({
    root, configFile: false, appType: 'mpa', logLevel: 'error',
    cacheDir: resolve(output, 'vite-cache'), define: { __MH_PERF__: 'false' },
    server: { host: '127.0.0.1', port: 0, strictPort: true, watch: null },
  });
  await gallery.listen();
  galleryUrl = `http://127.0.0.1:${gallery.httpServer.address().port}/packages/ui/fixtures/`;
  browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable() });
  page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.setDefaultTimeout(15000);
  await page.addInitScript(() => {
    window.__noticeCopied = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.__noticeCopied.push(text); } } });
  });
  page.on('pageerror', error => report.errors.push(error.message));
  await page.goto(url);
  for (const theme of ['light', 'dark']) {
    const fixture = page.getByTestId(`${theme}-wide`), transport = fixture.locator('.studio-transport');
    const reference = await box(transport.getByRole('button', { name: '运动曲线' }));
    const sizes = await transport.locator('[data-slot="button"], [data-slot="button-group"][data-variant="joined"]').evaluateAll(elements => elements.map(element => ({
      label: element.getAttribute('aria-label') ?? element.textContent,
      height: element.getBoundingClientRect().height,
      role:element.closest('.studio-zoom-group')?'zoom':element.matches('.studio-transport-play')?'play':'tool',
    })).filter(value => value.height > 0));
    report.geometry.push({ label: `${theme} transport`, reference: reference.height, sizes });
    close(reference.height,28,theme+' editing tool height');
    for (const size of sizes) close(size.height, reference.height,theme+' '+size.label+' height');
    await checkZoom(transport.locator('.studio-zoom-group'), `${theme} inline zoom`);
    const viewport = fixture.locator('[data-studio-chrome].studio-view-controls');
    const track = await box(viewport.locator('[data-slot="slider-track"]'));
    close(track.height, 2, `${theme}: monitor zoom rail`);
    assert.equal(await viewport.locator('[data-slot="slider-track"]').evaluate(element => getComputedStyle(element).backgroundColor), theme === 'light' ? 'rgba(30, 34, 40, 0.14)' : 'rgba(255, 255, 255, 0.14)');
    const monitor = viewport.getByRole('slider', { name: '监视器画面缩放' });
    await monitor.press('End'); assert.equal(await viewport.locator('[data-slot="fader-readout"]').textContent(), '250%');
    await monitor.press('Home'); assert.equal(await viewport.locator('[data-slot="fader-readout"]').textContent(), '50%');
    await viewport.getByRole('button', { name: '适合画布' }).click();
    assert.equal(await viewport.locator('[data-slot="fader-readout"]').textContent(), '100%');
    await transport.screenshot({ path: resolve(output, `${theme}-toolbar.png`) });
    await viewport.screenshot({ path: resolve(output, `${theme}-monitor.png`) });
    report.checks.push(`${theme}: toolbar button dimensions, fader clearance/travel/grip, and monitor rail/zoom`);

    const compact = page.getByTestId(`${theme}-compact`);
    await compact.getByRole('button', { name: '时间线缩放', exact: true }).click();
    const popup = page.getByRole('dialog', { name: '时间线缩放', exact: true });
    await settle(popup);
    await checkZoom(popup.locator('.studio-zoom-group'), `${theme} popup zoom`);
    await popup.screenshot({ path: resolve(output, `${theme}-zoom-popup.png`) });
    await page.keyboard.press('Escape'); await popup.waitFor({ state: 'hidden' });
    await compact.getByRole('button', { name: '更多工具' }).click();
    const menu = page.getByRole('dialog', { name: '更多工具', exact: true });
    await settle(menu);
    const rows = await menu.locator('[data-slot="button"]').evaluateAll(elements => elements.map(element => element.getBoundingClientRect()).filter(rect => rect.height > 0).map(rect => ({ width: rect.width, height: rect.height })));
    assert(rows.length >= 4);
    for (const row of rows) { close(row.height, 36, `${theme} menu row height`); close(row.width, rows[0].width, `${theme} menu row width`); }
    await menu.screenshot({ path: resolve(output, `${theme}-menu.png`) });
    await compact.getByRole('button', { name: '更多工具' }).click(); await menu.waitFor({ state: 'hidden' });
    report.checks.push(`${theme}: compact zoom popup and uniform overflow menu rows`);

    // The current transport keeps zoom separate from the overflow tools.
    // Exercise its real responsive presentation before opening that menu.
    await fixture.locator('.fixture-workspace').evaluate(element => { element.style.width = '420px'; });
    const zoomTrigger=transport.getByRole('button',{name:'时间线缩放',exact:true});
    await zoomTrigger.waitFor({state:'visible'});await zoomTrigger.click();
    const zoomPopup=page.getByRole('dialog',{name:'时间线缩放',exact:true});await settle(zoomPopup);
    await checkZoom(zoomPopup.locator('.studio-zoom-group'),`${theme} narrow transport zoom`);
    // Escape is covered by the dedicated compact popup above. Here close with
    // its trigger so the just-used Fit button's tooltip cannot own that key.
    await zoomTrigger.click();await zoomPopup.waitFor({state:'hidden'});
    const more = transport.getByRole('button', { name: '更多时间线工具', exact: true });
    await more.click();
    const overflow = page.getByRole('dialog', { name: '更多时间线工具', exact: true });
    await settle(overflow);
    await overflow.screenshot({ path: resolve(output, `${theme}-transport-overflow.png`) });
    await more.click(); await overflow.waitFor({ state: 'hidden' });
    await fixture.locator('.fixture-workspace').evaluate(element => { element.style.width = '1200px'; });
    report.checks.push(`${theme}: actual narrow transport retains usable zoom spacing`);
  }

  await page.goto(galleryUrl);
  // A light surface must override a dark host, including its body-level portals.
  await page.evaluate(() => { document.documentElement.style.colorScheme = 'dark'; });
  await page.getByRole('tab', { name: '交互状态' }).click();
  for (const theme of ['dark', 'light']) {
    const standalone = await box(page.getByRole('button', { name: '打开菜单', exact: true }));
    close(standalone.height, 30, `${theme}: standalone controls use the current dimensions without a skin opt-in`);
    const buttonSamples = page.getByRole('region', {name: '按钮状态'});
    for (const action of await buttonSamples.getByRole('group', {name: '常用按钮'}).getByRole('button').all()) {
      close((await box(action)).height, 30, `${theme}: promotional and standard buttons share the default height`);
    }
    const secondary = buttonSamples.getByRole('button', {name: '保存投稿资料'});
    await secondary.evaluate(node => getComputedStyle(node).backgroundColor);
    await settle(secondary);
    assert.equal(await secondary.evaluate(node => getComputedStyle(node).backgroundColor),
      theme === 'dark' ? 'rgb(242, 242, 239)' : 'rgb(23, 23, 27)', `${theme}: secondary fill follows the theme`);
    const compact=page.getByTestId('compact-instruments'),monitorFrame=compact.getByRole('group',{name:'紧凑监听栏',exact:true}),sizedGroup=compact.getByRole('group',{name:'紧凑音频控制',exact:true});
    for(const control of [monitorFrame,sizedGroup,...await compact.getByRole('button').all()])close((await box(control)).height,28,`${theme}: compact controls share their native height`);
    for(const control of [compact.getByRole('button',{name:'紧凑图标按钮',exact:true}),compact.getByRole('button',{name:'紧凑锁头',exact:true}),compact.getByRole('button',{name:'紧凑监听开关',exact:true})])close((await box(control)).width,28,`${theme}: compact icon buttons share their native width`);
    assert.equal(await monitorFrame.evaluate(node=>getComputedStyle(node).borderRadius),await sizedGroup.evaluate(node=>getComputedStyle(node).borderRadius));
    const expectedPrimary = theme === 'dark' ? '#ff6a1a' : '#e8621d';
    assert.equal(await page.locator('.style-library').getAttribute('data-mh-ui-theme'), theme);
    for (const surface of await page.locator('[data-mh-ui]').all()) {
      assert.equal(await surface.getAttribute('data-mh-ui-skin'), null);
      const surfaceTheme = await surface.getAttribute('data-mh-ui-theme');
      assert(['dark', 'light'].includes(surfaceTheme), 'each standalone surface declares its theme');
      assert.equal(await surface.evaluate(element => getComputedStyle(element).colorScheme), surfaceTheme, 'surfaces and portals own their color scheme');
      assert.equal(await surface.evaluate(element => getComputedStyle(element).getPropertyValue('--mh-ui-primary').trim()), surfaceTheme === 'dark' ? '#ff6a1a' : '#e8621d');
    }
    for (const name of ['分段操作', '单个按钮', '带滑块的组合', '背景组合']) {
      const group = await box(page.getByRole('group', { name, exact: true }));
      close(group.height, standalone.height, `${theme} standalone UI group ${name}`);
    }
    const vertical = await box(page.getByRole('group', { name: '竖向分段', exact: true }));
    close(vertical.height, standalone.height * 2, `${theme} vertical UI group`);
    const fader = page.getByRole('slider', { name: '组合强度', exact: true });
    const group = page.getByRole('group', { name: '带滑块的组合', exact: true });
    await fader.press('Home');
    const first = await box(fader), decrease = await box(group.getByRole('button', { name: '−', exact: true }));
    await fader.press('End');
    const last = await box(fader), increase = await box(group.getByRole('button', { name: '＋', exact: true }));
    assert(first.x - decrease.x - decrease.width >= 11.9 && increase.x - last.x - last.width >= 11.9, `${theme}: library fader owns grouped endpoint clearance`);
    const well = page.locator('[data-slot="fader"]').filter({ has: page.getByRole('slider', { name: '带背景滑帽', exact: true }) });
    close((await box(well.locator('[data-slot="slider-track"]'))).height, 19.44, `${theme}: standalone fader retains its backplate`);
    assert.equal(await well.locator('[data-slot="fader-readout"]').textContent(), '100%');
    const wellGroup = page.getByRole('group', { name: '背景组合', exact: true });
    const readout = await box(wellGroup.locator('[data-slot="fader-readout"]'));
    assert(readout.x + readout.width <= (await box(wellGroup.getByRole('button', { name: '＋', exact: true }))).x, `${theme}: grouped readout stays clear of adjacent buttons`);
    const upright = page.getByRole('slider', { name: '竖向滑帽', exact: true });
    await upright.press('Home');
    const low = await box(upright), frame = await box(page.locator('[data-slot="fader"][data-orientation="vertical"]'));
    await upright.press('End');
    const high = await box(upright);
    assert(high.y - frame.y >= 11.9 && frame.y + frame.height - low.y - low.height >= 11.9, `${theme}: vertical faders retain endpoint clearance`);
    await upright.press('Home');
    const opener = page.getByRole('button', { name: '打开弹窗', exact: true });
    await opener.click();
    const dialog = page.getByRole('dialog', { name: '导出设置', exact: true });
    await dialog.waitFor();
    const dialogStyle = await dialog.evaluate(element => {
      const style = getComputedStyle(element);
      return { primary: style.getPropertyValue('--mh-ui-primary').trim(), radius: style.borderRadius, animation: style.animationName,
        titleFont: getComputedStyle(element.querySelector('[data-slot="dialog-title"]')).fontFamily };
    });
    assert.equal(dialogStyle.primary, expectedPrimary, `${theme}: body-level portals use the current palette`);
    assert.equal(dialogStyle.radius, '14px');
    assert.equal(dialogStyle.animation, 'mh-ui-dialog-unfold');
    assert(!dialogStyle.titleFont.includes('Georgia'), `${theme}: standalone dialog uses current typography`);
    await settle(dialog);
    await dialog.screenshot({ path: resolve(output, `ui-${theme}-dialog.png`) });
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert(await opener.evaluate(element => element === document.activeElement), `${theme}: closing a dialog restores its opener`);
    await page.getByRole('button', { name: '打开菜单', exact: true }).click();
    const menu = page.getByRole('menu');
    await menu.waitFor();
    const menuStyle = await menu.evaluate(element => ({ radius: getComputedStyle(element).borderRadius, animation: getComputedStyle(element).animationName }));
    assert.equal(menuStyle.radius, '10px');
    assert.equal(menuStyle.animation, 'mh-ui-overlay-unfold');
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    await page.getByRole('tab', { name: '基础输入', exact: true }).click();
    await checkSwitch(page.getByRole('switch', {name: '循环', exact: true}), `${theme}: default switch`, 32, 18.4);
    await checkSwitch(page.getByRole('switch', {name: '紧凑开关', exact: true}), `${theme}: compact switch`, 24, 14);
    report.checks.push(`${theme}: default and compact switch thumbs have equal insets in each state`);
    await page.getByRole('tab', { name: '编辑控件', exact: true }).click();
    const dialFace = page.locator('[data-slot="dial-face"]');
    assert.equal(await dialFace.evaluate(element => getComputedStyle(element).backgroundImage), 'none', `${theme}: dials use the current neutral surface`);
    await settle(page.getByRole('tablist'));
    await page.screenshot({ path: resolve(output, `ui-${theme}-editors.png`), fullPage: true });
    await page.getByRole('tab', { name: '交互状态', exact: true }).click();
    if (theme === 'dark') await page.getByRole('button', { name: '切换到亮色' }).click();
  }
  await page.evaluate(() => { document.documentElement.style.removeProperty('color-scheme'); });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: '打开弹窗', exact: true }).click();
  const reducedDialog = page.getByRole('dialog', { name: '导出设置', exact: true });
  assert.equal(await reducedDialog.evaluate(element => getComputedStyle(element).animationDuration), '0.001s');
  await page.keyboard.press('Escape');
  await reducedDialog.waitFor({ state: 'hidden' });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  report.checks.push('standalone controls and body-level portals use the current skin in both themes; overlay motion, focus restoration and reduced motion');
  report.checks.push('standalone UI groups preserve button dimensions; Fader owns endpoint clearance, vertical layout, backplate and readout in both themes');
  await page.goto(galleryUrl);
  for(const theme of ['dark','light']){
    const toolbar=page.getByRole('group',{name:'毛玻璃预览工具栏'});
    const material=await toolbar.evaluate(element=>({blur:getComputedStyle(element).backdropFilter,rim:getComputedStyle(element,'::before').backgroundImage,animation:getComputedStyle(element,'::before').animationName}));
    assert(material.blur.includes(theme==='dark'?'blur(12px)':'blur(10px)'));
    assert(material.rim.includes('radial-gradient'));
    assert.equal(material.animation,'mh-ui-rim-flow');
    const zoom=toolbar.getByRole('slider',{name:'毛玻璃工具栏缩放'});await zoom.press('End');
    assert.equal(await toolbar.locator('[data-slot="fader-readout"]').textContent(),'250%');
    await toolbar.getByRole('button',{name:'适合示例画面'}).click();
    assert.equal(await toolbar.locator('[data-slot="fader-readout"]').textContent(),'100%');
    const marker = page.getByRole('button', {name: '画布标记 1', exact: true});
    const guide = page.locator('.material-stage > .material-stage-ui > [data-slot="connector-line"]');
    await marker.click();await guide.waitFor({state: 'detached'});
    await page.getByRole('button', {name: '时间线标记 1', exact: true}).click();await guide.waitFor();
    const notes = page.getByRole('region', {name: 'AI 标记面板'});
    const [firstCard, secondCard] = await notes.locator('.studio-note').all();
    const cardState = card => card.evaluate(element => {
      const corners = getComputedStyle(element, '::after'), rail = getComputedStyle(element, '::before');
      return {selected: element.hasAttribute('data-selected'), color: corners.backgroundImage, opacity: corners.opacity,
        rail: {opacity: rail.opacity, color: rail.backgroundColor, left: rail.left, width: rail.width}};
    });
    await firstCard.locator('.studio-note-head').click();
    await settle(firstCard); await settle(secondCard);
    const [selectedCard, ordinaryCard] = await Promise.all([cardState(firstCard), cardState(secondCard)]);
    const orange = theme === 'dark' ? 'rgb(255, 106, 26)' : 'rgb(223, 89, 22)';
    const neutral = theme === 'dark' ? 'rgba(255, 255, 255, 0.75)' : 'rgba(30, 34, 40, 0.75)';
    assert.equal(selectedCard.selected, true);
    assert.equal(selectedCard.opacity, '1');
    assert(selectedCard.color.includes(orange));
    assert.deepEqual(selectedCard.rail, {opacity: '1', color: orange, left: '0px', width: '2px'});
    assert.equal(ordinaryCard.selected, false);
    assert.equal(ordinaryCard.opacity, '0.5');
    assert(ordinaryCard.color.includes(neutral));
    assert.equal(ordinaryCard.rail.opacity, '0');
    await secondCard.locator('.studio-note-head').click();
    await secondCard.locator('.studio-note-editor').waitFor();
    assert.equal(await secondCard.getAttribute('data-selected'), 'true');
    await page.getByRole('slider',{name:'玻璃示例背景位置'}).press('End');
    await page.getByRole('button',{name:'重播光线'}).click();
    assert.equal(await toolbar.count(), 1, 'replaying the rim replaces the toolbar');
    await page.locator('.material-gallery').evaluate(async element=>{await Promise.all(element.getAnimations({subtree:true}).filter(animation=>animation.effect?.getTiming().iterations!==Infinity).map(animation=>animation.finished.catch(()=>{})));});
    await page.screenshot({path:resolve(output,`ui-${theme}-materials.png`),fullPage:true});
    report.checks.push(`${theme}: standalone glass blur/rim, native zoom, AI marker card corners and selection rail, connectors and movable background`);
    if(theme==='dark')await page.getByRole('button',{name:'切换到亮色'}).click();
  }
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await page.locator('[data-slot="glass-toolbar"]').evaluate(element=>getComputedStyle(element,'::before').animationName),'none');
  assert.equal(await page.locator('.material-stage [data-slot="connector-halo"]').evaluate(element=>getComputedStyle(element).display),'none');
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.goto(url+'/glass');
  for(const theme of ['dark','light']){
    await page.waitForFunction(theme=>document.querySelector('.studio-timeline-link')?.getAttribute('data-mh-ui-theme')===theme,theme);
    const hud=page.locator('.studio-stage-hud');
    assert((await hud.evaluate(element=>getComputedStyle(element).backdropFilter)).includes(theme==='dark'?'blur(12px)':'blur(10px)'));
    const thread=page.locator('.studio-timeline-link [data-slot="connector-path"]');
    assert.equal(await thread.evaluate(element=>getComputedStyle(element).stroke),theme==='dark'?'rgba(255, 255, 255, 0.55)':'rgb(149, 153, 159)');
    const field=page.getByRole('textbox',{name:'写给 Agent 的修改要求'});
    if(theme==='dark')await field.fill('玻璃在主题切换时保留输入');
    assert.equal(await field.inputValue(),'玻璃在主题切换时保留输入');
    const projectMenu=page.getByRole('button',{name:'工程菜单',exact:true});
    await projectMenu.click();
    await page.getByRole('menuitem',{name:'Studio 设置',exact:true}).click();
    await page.getByRole('menuitem',{name:'键盘快捷键',exact:true}).click();
    const shortcuts=page.getByRole('dialog',{name:'键盘快捷键',exact:true});
    await shortcuts.waitFor();
    await page.keyboard.press('Escape');
    await shortcuts.waitFor({state:'hidden'});
    assert.equal(await projectMenu.evaluate(node=>node===document.activeElement),true);
    await page.screenshot({path:resolve(output,`studio-${theme}-glass.png`),fullPage:true});
    report.checks.push(`${theme}: actual WorkspaceShell HUD, To Agent glass and timeline thread share UI materials and retain the draft`);
    if(theme==='dark')await page.getByRole('button',{name:'切换验收主题'}).click();
  }
  await page.setViewportSize({width:640,height:1000});
  await page.screenshot({path:resolve(output,'studio-narrow-glass.png'),fullPage:true});
  await page.goto(galleryUrl);
  await page.setViewportSize({width:390,height:1100});
  const widths=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth}));
  assert(widths.scroll<=widths.client+1,'material gallery fits a narrow viewport');
  await page.screenshot({path:resolve(output,'ui-narrow-materials.png'),fullPage:true});
  const primaryStyles = await checkLibraryExamples();
  await page.setViewportSize({width:1500,height:1000});
  await checkNotices('/ui-notices', 'ui');
  await checkNotices('/notices', 'studio');
  await checkGlassOwnership(primaryStyles);
  assert.deepEqual(report.errors, []);
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.errors.push(String(error.stack ?? error));
  await page?.screenshot({ path: resolve(output, 'failure.png'), fullPage: true }).catch(() => {});
  throw error;
} finally {
  await writeFile(resolve(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  await gallery?.close();
  await new Promise(resolve => server.close(resolve));
  console.log(JSON.stringify(report, null, 2));
}
