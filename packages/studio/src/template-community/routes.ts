import {TEMPLATE_PAGE_PATH} from './page-paths.js';

export type TemplateRoute = {kind: 'catalog'} | {kind: 'detail'; templateId: string; versionId?: string}
  | {kind: 'submit'; templateId?: string} | {kind: 'mine'} | {kind: 'favorites'} | {kind: 'review'} | {kind: 'studio'; templateId: string} | {kind: 'not-found'};

export function templateRoute(url: URL): TemplateRoute {
  if (!TEMPLATE_PAGE_PATH.test(url.pathname)) return {kind: 'not-found'};
  const path = url.pathname.replace(/\/$/, '');
  if (path === '/templates') return {kind: 'catalog'};
  if (path === '/templates/submit') return {kind: 'submit', templateId: url.searchParams.get('template') || undefined};
  if (path === '/templates/favorites') return {kind: 'favorites'};
  if (path === '/templates/mine') return {kind: 'mine'};
  if (path === '/templates/review') return {kind: 'review'};
  if (path.endsWith('/studio') && !path.startsWith('/templates/t/')) return {kind: 'studio', templateId: path.slice('/templates/'.length, -'/studio'.length)};
  return {kind: 'detail', templateId: path.slice('/templates/t/'.length), versionId: url.searchParams.get('version') || undefined};
}

export function templateLink(templateId: string, versionId?: string): string {
  return `/templates/t/${encodeURIComponent(templateId)}/${versionId ? `?version=${encodeURIComponent(versionId)}` : ''}`;
}

/** Legacy online Studio path; new visitors are shown the read-only detail page. */
export function templateStudioLink(templateId: string): string {
  return `/templates/${encodeURIComponent(templateId)}/studio`;
}
