import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { bridgeLocale, bridgeName, type BridgeLocale } from './i18n.js';

export const sidebarHint = {
  optional: true,
  title: '添加侧栏编辑入口（可选）',
  message: '素材已发送并关联工程。想从达芬奇侧栏直接编辑，可添加 MotionHarness 桥接组件。',
  steps: [
    '在达芬奇「剪辑」页打开左上角「特效库」（魔棒图标）。',
    '点击放大镜，搜索 MotionHarness 桥接组件，将 Open FX 中的同名效果拖到目标动效片段。',
    '选中片段，在「检查器 → 特效 → Open FX」中点击「编辑 MotionHarness 工程」。',
  ],
  shortcut: '也可先选中片段，按 Shift + Space 搜索并添加。',
  alternative: '不添加也能从「工作区 → 脚本 → Utility → MotionHarness 桥接组件 → 编辑工程」打开。',
  guideCommand: 'mh bridge davinci sidebar-guide',
};

export function sidebarHintForLocale(locale: BridgeLocale = bridgeLocale()) {
  if (locale !== 'en') return sidebarHint;
  return { ...sidebarHint, title: 'Add sidebar entry (optional)',
    message: `The media is linked to its source project. Add the ${bridgeName(locale)} to edit from the DaVinci Resolve sidebar.`,
    steps: ['On the Edit page in DaVinci Resolve, open the Effects Library (magic wand icon).',
      'Search for MotionHarness Bridge Component and drag the Open FX effect onto the target clip.',
      'Select the clip and click Edit MotionHarness project under Inspector → Effects → Open FX.'],
    shortcut: 'You can also select the clip, press Shift + Space, then search and add the effect.',
    alternative: 'You can also open the project from Workspace → Scripts → Utility → MotionHarness Bridge Component → Edit project.' };
}

/** The Studio iframe and installed offline file must not rely on a second request. */
export async function readSidebarGuideDocument(guidePath: string) {
  const html = await readFile(guidePath, 'utf8');
  const link = '<link rel="stylesheet" href="guide.css">';
  if (!html.includes(link)) return html;
  const css = await readFile(join(dirname(guidePath), 'guide.css'), 'utf8');
  return html.replace(link, () => `<style>
${css}</style>`);
}

export async function readSidebarGuide(componentRoot: string, inline = false, locale: BridgeLocale = bridgeLocale()) {
  const directory = join(componentRoot, 'resources/sidebar-help');
  const guidePath = join(directory, locale === 'en' ? 'en.html' : 'index.html');
  const hint = sidebarHintForLocale(locale);
  if (!inline) return { ...hint, guidePath };
  return { ...hint, html: await readSidebarGuideDocument(guidePath) };
}
