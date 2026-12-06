import en from './en.js';
import { errorCauseIndexes, errorMessages } from './errors.js';

export type Locale = 'zh-CN' | 'en';
export type MessageKey = keyof typeof en;
const chineseOverrides: Partial<Record<MessageKey, string>> = { "export.quality": "质量" };
export type MessageValues = readonly (string | number)[];
export const localeStorageKey = 'mh.ui.locale';
export const supportedLocales = ['zh-CN', 'en'] as const;
const listeners = new Set<() => void>();
let currentLocale: Locale = 'zh-CN';
let initialized = false;

function isLocale(value: unknown): value is Locale { return value === 'zh-CN' || value === 'en'; }
/** URL choice > saved choice > first supported browser language > Chinese.
 * This pure resolver is also usable by Node hosts without browser globals. */
export function resolveLocale(options:{requested?:unknown;stored?:unknown;languages?:readonly string[]}={}):Locale {
  if(isLocale(options.requested))return options.requested;
  if(isLocale(options.stored))return options.stored;
  for(const language of options.languages??[]){
    const primary=language.split('-')[0].toLowerCase();
    if(primary==='en')return 'en';if(primary==='zh')return 'zh-CN';
  }
  return 'zh-CN';
}
function browserLocale():Locale { return resolveLocale({languages:window.navigator.languages?.length?window.navigator.languages:[window.navigator.language]}); }
function publish(locale: Locale) {
  const changed = currentLocale !== locale;
  currentLocale = locale;
  if (initialized) {
    document.documentElement.lang = locale;
    const url = new URL(window.location.href);
    if (url.searchParams.has('lang')) { url.searchParams.set('lang', locale); try { window.history.replaceState(window.history.state, '', url); } catch { /* Embedded hosts may prohibit URL changes. */ } }
  }
  if (changed) for (const listener of listeners) { try { listener(); } catch { /* One observer cannot stop other views updating. */ } }
}
/** Browser hosts opt in to persistence; importing Core or Editor never reads browser storage. */
export function initializeBrowserI18n() {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;
  let stored:unknown;
  try { stored=window.localStorage.getItem(localeStorageKey); } catch { /* Optional persistence. */ }
  const requested=new URL(window.location.href).searchParams.get('lang');
  const locale=resolveLocale({requested,stored,languages:window.navigator.languages?.length?window.navigator.languages:[window.navigator.language]});
  if(isLocale(requested))try{window.localStorage.setItem(localeStorageKey,requested);}catch{/* Optional persistence. */}
  publish(locale);
  window.addEventListener('storage', event => {
    try { if(event.storageArea&&event.storageArea!==window.localStorage)return; } catch { return; }
    if (event.key === localeStorageKey || event.key === null) publish(isLocale(event.newValue) ? event.newValue : browserLocale());
  });
}
export function getLocale(): Locale { return currentLocale; }
export function setLocale(locale: Locale) {
  if (!isLocale(locale)) return;
  try { if (initialized && typeof window !== 'undefined') window.localStorage.setItem(localeStorageKey, locale); } catch { /* Optional persistence. */ }
  publish(locale);
}
function requestedLocale(): Locale | undefined {
  if (typeof window === 'undefined') return undefined;
  const requested = new URL(window.location.href).searchParams.get('lang');
  return isLocale(requested) ? requested : undefined;
}
/** The host's saved language wins over this browser's cached choice. null means
 * the person never chose one: follow the browser, and drop the stale cache.
 * An explicit URL `?lang=` override always takes precedence. */
export function applyHostLocale(value: unknown) {
  const requested = requestedLocale();
  if (requested) { publish(requested); return; }
  if (isLocale(value)) { setLocale(value); return; }
  if (value !== null) return;
  try { if (initialized && typeof window !== 'undefined') window.localStorage.removeItem(localeStorageKey); } catch { /* Optional persistence. */ }
  if (typeof window !== 'undefined') publish(browserLocale());
}
export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener); return () => { listeners.delete(listener); };
}
/** Chinese source messages are stable keys, also serving as the default catalog. */
export function messageTemplate(key: MessageKey, locale = getLocale()): string { return locale === 'en' ? Object.hasOwn(en,key)?en[key]:key : Object.hasOwn(chineseOverrides,key)?chineseOverrides[key]!:key; }
export function t(key: MessageKey, values: MessageValues = [], locale:Locale=getLocale()): string {
  return messageTemplate(key,locale).replace(/\{(\d+)\}/g, (placeholder, index: string) => values[Number(index)] === undefined ? placeholder : String(values[Number(index)]));
}
const sourceByEnglish = new Map<string, string>(Object.entries(en).map(([source, english]) => [english, source]));
/** Localize display metadata supplied by built-in or template schemas. Unknown text is preserved. */
export function localize<T>(value: T,locale:Locale=getLocale()): T {
  if (typeof value !== 'string' || !value.length) return value;
  const key = Object.hasOwn(en, value) ? value : sourceByEnglish.get(value);
  return (key === undefined ? value : messageTemplate(key as MessageKey,locale)) as T;
}
export function formatNumber(value: number, options?: Intl.NumberFormatOptions,locale:Locale=getLocale()): string { return new Intl.NumberFormat(locale, options).format(value); }
export function formatDate(value: number | Date, options?: Intl.DateTimeFormatOptions,locale:Locale=getLocale()): string { return new Intl.DateTimeFormat(locale, options).format(value); }

const escapePattern = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const messagePatterns = Object.entries(en).flatMap(([source, english]) => {
  if (!/\{\d+\}/.test(source)) return [];
  if (!/\p{L}/u.test(source.replace(/\{\d+\}/g, ''))) return [];
  return [...new Set([source, english])].map(template => {
    const indexes: number[] = [];
    const pattern = template.split(/(\{\d+\})/g).map(part => {
      const token = /^\{(\d+)\}$/.exec(part);
      if (!token) return escapePattern(part);
      indexes.push(Number(token[1])); return '(.*?)';
    }).join('');
    // Error placeholders must not absorb a following stack trace as part of a filename/value.
    return { source: source as MessageKey, indexes, pattern: new RegExp(`^${pattern}$`, Object.hasOwn(errorMessages,source)?'':'s'), specificity: template.replace(/\{\d+\}/g, '').length };
  });
}).sort((a, b) => b.specificity - a.specificity);

// Catalogs are immutable. Bound retained strings so dynamic notices cannot grow
// this cache indefinitely; locale is part of every lookup.
const retainedMessages = new Map<string, {text:string;bytes:number}>();
const retainedMessageBudget = 256 * 1024;
let retainedMessageBytes = 0;

/** Translate retained host notices, errors and history without changing interpolated names or content. */
export function localizeMessage<T>(value: T,locale:Locale=getLocale()): T {
  if (typeof value !== 'string' || !value.length) return value;
  if (Object.hasOwn(en, value) || sourceByEnglish.has(value)) return localize(value,locale);
  const key = `${locale}\0${value}`, cached = retainedMessages.get(key);
  if (cached) { retainedMessages.delete(key); retainedMessages.set(key,cached); return cached.text as T; }
  const text = localizeRetainedMessage(value,locale), bytes = (key.length + text.length) * 2;
  if (bytes <= retainedMessageBudget) {
    while (retainedMessageBytes + bytes > retainedMessageBudget) {
      const oldest = retainedMessages.keys().next().value!;
      retainedMessageBytes -= retainedMessages.get(oldest)!.bytes; retainedMessages.delete(oldest);
    }
    retainedMessages.set(key,{text,bytes}); retainedMessageBytes += bytes;
  }
  return text as T;
}
function localizeRetainedMessage(value:string,locale:Locale,depth=0):string {
  // Diagnostics can contain wrapped causes. Bound recursion and leave stack/code lines intact.
  if(depth>=16||/^[\t ]+\S/.test(value))return value;
  if(Object.hasOwn(en,value)||sourceByEnglish.has(value))return localize(value,locale);
  const errorPrefix=/^((?:Error|TypeError|RangeError|ReferenceError|SyntaxError|AggregateError|DOMException|StudioRequestError|MhVideoFrameError): )(.+)$/s.exec(value);
  if(errorPrefix)return errorPrefix[1]+localizeRetainedMessage(errorPrefix[2],locale,depth+1);
  for (const entry of messagePatterns) {
    const match = entry.pattern.exec(value);
    if (!match) continue;
    const values: string[] = [];
    entry.indexes.forEach((index, position) => { values[index] = match[position + 1]; });
    const causeIndex=errorCauseIndexes[entry.source as keyof typeof errorMessages];
    if(causeIndex!==undefined)values[causeIndex]=localizeRetainedMessage(values[causeIndex],locale,depth+1);
    return t(entry.source, values,locale);
  }
  if(value.includes('\n'))return value.split(/(\r?\n)/).map(line=>localizeRetainedMessage(line,locale,depth+1)).join('');
  // Rust anyhow adds context with ': '; AggregateError joins causes with '; '.
  // Split only after a recognized diagnostic, never arbitrary user/source text.
  for(const match of value.matchAll(/: |; /g)){
    const head=value.slice(0,match.index),key=sourceByEnglish.get(head)??head;
    const diagnostic=Object.hasOwn(errorMessages,key)||messagePatterns.some(entry=>Object.hasOwn(errorMessages,entry.source)&&entry.pattern.test(head));
    if(diagnostic)return localizeRetainedMessage(head,locale,depth+1)+match[0]+localizeRetainedMessage(value.slice(match.index+2),locale,depth+1);
  }
  return value;
}

/** An immutable translator for a particular host/request; changing UI preferences
 * cannot alter its results or mutate composition source/data. */
export function createTranslator(locale:Locale){
 if(!isLocale(locale))throw new Error('Unsupported UI locale');
 return Object.freeze({locale,t:(key:MessageKey,values:MessageValues=[])=>t(key,values,locale),
  localize:<T>(value:T)=>localize(value,locale),localizeMessage:<T>(value:T)=>localizeMessage(value,locale),
  formatNumber:(value:number,options?:Intl.NumberFormatOptions)=>formatNumber(value,options,locale),
  formatDate:(value:number|Date,options?:Intl.DateTimeFormatOptions)=>formatDate(value,options,locale)});
}
