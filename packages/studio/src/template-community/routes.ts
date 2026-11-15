export function parseTemplateDetail(url: URL): {templateId: string; versionId?: string} | undefined {
  const templateId = /^\/templates\/t\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname)?.[1];
  if (!templateId) return undefined;
  return {templateId, versionId: url.searchParams.get('version') || undefined};
}

export function templateLink(templateId: string, versionId?: string): string {
  return `/templates/t/${encodeURIComponent(templateId)}/${versionId ? `?version=${encodeURIComponent(versionId)}` : ''}`;
}
