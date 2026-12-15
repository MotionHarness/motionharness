import type {CommunityTranslation} from './context.js';
import {templateLink} from './routes.js';

export const CLI_INSTALL_COMMAND = 'npm install -g @motionharness/cli';

export function fixedTemplateUrl(templateId: string, version: number | string, siteOrigin?: string): string {
  const path = templateLink(templateId, version);
  const base = siteOrigin?.trim() || (typeof location === 'undefined' ? '' : location.origin);
  if (!base || base === 'null') return path;
  try {
    return new URL(path, base).href;
  } catch {
    return path;
  }
}

export function styleAgentPrompt(link: string, t: CommunityTranslation): string {
  return [
    t('请用 MotionHarness，参考这个模板的视觉和动效风格帮我新建一个动画工程：{0}', [link]),
    t('按 mh-style 流程先用 mh hub preview 抽帧提炼风格，再在独立的新目录用 mh new 创作并打开工程。具体内容我接下来告诉你。'),
    `mh hub preview "${link}" --contact-sheet`,
  ].join('\n');
}

export function templateAgentPrompt(link: string, t: CommunityTranslation): string {
  return [
    t('请用 MotionHarness 从此固定版本的模板开始：{0}', [link]),
    t('在独立的新目录创建工程。使用 mh hub import，并通过 --directory 指定该目录。创建后打开工程，再根据我接下来的说明修改。'),
    `mh hub import "${link}" --directory "./motionharness-template-project"`,
  ].join('\n');
}

export function componentAgentPrompt(link: string, t: CommunityTranslation): string {
  return [
    t('请用 MotionHarness 从此模板提取可复用的组件或动效模块并集成到我当前工程：{0}', [link]),
    t('按 mh-style 的局部组件复用流程，先用 mh hub import --no-open 解包到 .tmp/ 参考目录，只提取我需要的模块融入当前工程，保留原模板许可与署名。具体要复用哪部分我接下来告诉你。'),
    `mh hub import "${link}" --directory ".tmp/hub-ref-component" --no-open`,
  ].join('\n');
}

export function installAgentPrompt(t: CommunityTranslation): string {
  return t('请安装 MotionHarness（帧驭）的 CLI：{0}。运行 mh doctor，并阅读 mh skill。如果 Studio 没有自动打开，请运行 mh studio home。后续我会提供相关的需求，用于创建可编辑的动画工程。', [CLI_INSTALL_COMMAND]);
}
