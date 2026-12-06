/** Template and version identifiers use the same eight-character public format. */
export function isTemplateId(value: string): boolean {
  return /^[23456789abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/.test(value) && /[A-Za-z]/.test(value);
}

export function parseTemplateDetail(url: URL): {templateId: string; versionId?: string} | undefined {
  const templateId = /^\/templates\/t\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname)?.[1];
  const versionId = url.searchParams.get('version') || undefined;
  if (!templateId || !isTemplateId(templateId) || (versionId && !isTemplateId(versionId) && !/^[1-9]\d{0,8}$/.test(versionId))) return undefined;
  return {templateId, versionId};
}

/** New links use the version number within a template. */
export function templateLink(templateId: string, version?: number | string): string {
  return `/templates/t/${encodeURIComponent(templateId)}/${version ? `?version=${encodeURIComponent(String(version))}` : ''}`;
}

/** A version selector is its number within the template or its short public ID. */
export function matchesVersion(requested: string, version: {versionId: string; versionNumber: number}): boolean {
  return requested === String(version.versionNumber) || (isTemplateId(requested) && requested === version.versionId);
}
