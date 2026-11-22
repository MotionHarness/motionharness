import type {CommunityTranslation} from './context.js';
import {templateLink} from './routes.js';

export function fixedTemplateUrl(templateId: string, version: number | string, siteOrigin = location.origin): string {
  return new URL(templateLink(templateId, version), siteOrigin).href;
}

export function openTemplateInStudioCommand(url: string, requirements: string, powershell: boolean): string {
  const quote = powershell
    ? (value: string) => "'" + value.replace(/['‘’]/g, character => character + character) + "'"
    : (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
  const request = requirements.replace(/[\x00-\x1f\x7f]/g, ' ').trim();
  return `mh studio home --template ${quote(url)}${request ? ` --requirements=${quote(request)}` : ''}`;
}

export function readTemplateRequest(url: string): string {
  try { return sessionStorage.getItem(`mh-hub:request:${url}`)?.slice(0, 4000) ?? ''; } catch { return ''; }
}

export function storeTemplateRequest(url: string, value: string) {
  try {
    const key = `mh-hub:request:${url}`;
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch { /* The active field still works with storage disabled. */ }
}

export function templateAgentPrompt(link: string, requirements: string, t: CommunityTranslation): string {
  return [
    t('请用 MotionHarness 从此固定版本的模板开始：{0}', [link]),
    t('在独立的新目录创建工程。使用 mh hub import，并通过 --directory 指定该目录。创建后打开工程，按下面的需求修改。'),
    `mh hub import "${link}" --directory "./motionharness-template-project"`,
    t('我的需求：{0}', [requirements.trim() || t('请先和我确认要改的内容。')]),
  ].join('\n');
}
