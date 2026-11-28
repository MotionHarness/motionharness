import type {CommunityTranslation} from './context.js';
import {templateLink} from './routes.js';

export function fixedTemplateUrl(templateId: string, version: number | string, siteOrigin = location.origin): string {
  return new URL(templateLink(templateId, version), siteOrigin).href;
}

export function templateAgentPrompt(link: string, t: CommunityTranslation): string {
  return [
    t('请用 MotionHarness 从此固定版本的模板开始：{0}', [link]),
    t('在独立的新目录创建工程。使用 mh hub import，并通过 --directory 指定该目录。创建后打开工程，再根据我接下来的说明修改。'),
    `mh hub import "${link}" --directory "./motionharness-template-project"`,
  ].join('\n');
}
