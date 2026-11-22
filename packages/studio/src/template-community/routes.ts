export function parseTemplateDetail(url: URL): {templateId: string; versionId?: string} | undefined {
  const templateId = /^\/templates\/t\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname)?.[1];
  if (!templateId) return undefined;
  return {templateId, versionId: url.searchParams.get('version') || undefined};
}

/** `version` is the version number within the template; links never carry version IDs. */
export function templateLink(templateId: string, version?: number | string): string {
  return `/templates/t/${encodeURIComponent(templateId)}/${version ? `?version=${encodeURIComponent(String(version))}` : ''}`;
}

/** A `?version=` value names a version by its number; an ID is still accepted for older links. */
export function matchesVersion(requested: string, version: {versionId: string; versionNumber: number}): boolean {
  return requested === version.versionId || requested === String(version.versionNumber);
}
