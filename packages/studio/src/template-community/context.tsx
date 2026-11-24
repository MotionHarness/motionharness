import {createContext, useCallback, useContext, useSyncExternalStore, type ReactNode} from 'react';
import {getLocale, subscribeLocale, type Locale} from '@motionharness/core/i18n';
import messages from './messages.en.js';

export type CommunityMessage = keyof typeof messages;
export type TranslationValues = readonly (string | number)[];
export type CommunityTranslation = (message: CommunityMessage, args?: TranslationValues) => string;
export type LocalTemplateIntent = {link: string; versionId?: string; requirements: string};

export function translateCommunity(message: CommunityMessage, args: TranslationValues = [], locale: Locale = getLocale()): string {
  const template = locale === 'en' ? messages[message] : message;
  return (template ?? message).replace(/\{(\d+)\}/g, (placeholder, index: string) => args[Number(index)] === undefined ? placeholder : String(args[Number(index)]));
}

export interface CommunityOptions {
  siteOrigin: string;
  locale?: Locale;
  t?: CommunityTranslation;
  href?: (path: string) => string;
  renderLogin?: (returnTo: string) => ReactNode;
  requestLogin?: () => void;
  createLocal?: (intent: LocalTemplateIntent) => void;
  readRequirements?: (link: string, versionId: string) => string | undefined;
  saveRequirements?: (link: string, requirements: string, versionId: string) => void;
}

const context = createContext<CommunityOptions | null>(null);
const directHref = (path: string) => path;
export function CommunityProvider({children, ...options}: CommunityOptions & {children: ReactNode}) {
  return <context.Provider value={options}>{children}</context.Provider>;
}

export function useCommunity() {
  const options = useContext(context);
  const browserLocale = useSyncExternalStore(subscribeLocale, getLocale, getLocale);
  const locale = options?.locale ?? browserLocale;
  const fallbackTranslate = useCallback((message: CommunityMessage, args?: TranslationValues) => translateCommunity(message, args, locale), [locale]);
  return {
    ...options,
    siteOrigin: options?.siteOrigin ?? (typeof location === 'undefined' ? '' : location.origin),
    href: options?.href ?? directHref,
    t: options?.t ?? fallbackTranslate,
    locale,
  };
}
