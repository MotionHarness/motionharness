import { execFileSync } from 'node:child_process';
import en from './i18n/en.json' with { type: 'json' };

export type BridgeLocale = 'zh-CN' | 'en';
let systemLocale: BridgeLocale | undefined;
export function bridgeLocale(requested: unknown = process.env.MH_UI_LOCALE): BridgeLocale {
  if (typeof requested === 'string' && /^en(?:[-_]|$)/i.test(requested)) return 'en';
  if (typeof requested === 'string' && /^zh(?:[-_]|$)/i.test(requested)) return 'zh-CN';
  if (systemLocale) return systemLocale;
  let languages = Intl.DateTimeFormat().resolvedOptions().locale;
  if (process.platform === 'darwin') {
    try { languages = execFileSync('/usr/bin/defaults', ['read', '-g', 'AppleLanguages'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1000 }); }
    catch { /* Use the runtime locale if the user has no language preference. */ }
  }
  systemLocale = languages.match(/\b(en|zh)(?:[-_]|\b)/i)?.[1]?.toLowerCase() === 'en' ? 'en' : 'zh-CN';
  return systemLocale;
}

export function bridgeText(source: string, locale: BridgeLocale = bridgeLocale()): string {
  return locale === 'en' ? (en as Record<string, string>)[source] ?? source : source;
}

export function bridgeMessage(source: string, values: readonly (string | number)[], locale: BridgeLocale = bridgeLocale()): string {
  return bridgeText(source, locale).replace(/\{(\d+)\}/g, (token, index: string) => values[Number(index)] === undefined ? token : String(values[Number(index)]));
}

export const bridgeName = (locale: BridgeLocale = bridgeLocale()) => bridgeText('MotionHarness 桥接组件', locale);
export const bridgeEnglishCatalog = en;
