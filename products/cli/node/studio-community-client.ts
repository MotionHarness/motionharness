import {createHubClient, fixedTemplateUrl, HubError, type HubTransportOptions} from '@motionharness/studio/template-community';
import {HomeRequestError, type AccountScope, type HomeRequest} from './studio-home-client.js';

/** This installation's bearer credential stays in the daemon. Only explicit
 * community operations are mapped to existing local actions. */
export function createStudioCommunityClient({
  request, scopeNow, site, apiOrigin,
}: {request: HomeRequest; scopeNow(): AccountScope; site: string; apiOrigin?: string}) {
  const siteOrigin = new URL(site).origin;
  const allowLoopback = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(siteOrigin);
  return createHubClient({siteOrigin, apiOrigin, allowLoopback, async request(path, options: HubTransportOptions = {}) {
    const url = new URL(path, siteOrigin);
    const method = options.mutation || options.post ? 'POST':'GET';
    const parts = url.pathname.split('/').slice(1).map(value => decodeURIComponent(value));
    const [kind, templateId, versions, versionId, tail] = parts;
    const scope = scopeNow();
    const authenticated = Boolean(options.private || options.mutation);
    if (authenticated && (!scope.accountId || !scope.credentialId)) throw new HubError('login_required', 401);
    const payload: Record<string, unknown> = authenticated ? {accountId:scope.accountId,credentialId:scope.credentialId} : {};
    let action: string;
    if (method === 'GET' && parts.length === 1 && ['capabilities','me','favorites','submissions'].includes(kind)) {
      action = 'hub/'+kind;
    } else if (method === 'GET' && kind === 'templates' && parts.length === 1) {
      action = 'hub/catalog';
      Object.assign(payload,{query:url.searchParams.get('q'),projectType:url.searchParams.get('projectType'),cursor:url.searchParams.get('cursor')});
    } else if (kind === 'templates' && templateId && parts.length === 2 && method === 'GET') {
      action = 'hub/template'; payload.templateId = templateId;
    } else if (kind === 'templates' && templateId && parts.length === 3 && versions === 'favorite' && method === 'POST') {
      action = 'hub/favorite'; payload.templateId = templateId; payload.saved = (options.body as {saved?:boolean}|undefined)?.saved;
    } else if (kind === 'templates' && templateId && versions === 'versions' && versionId) {
      Object.assign(payload,{templateId,versionId});
      if (parts.length === 4 && method === 'GET') action = 'hub/template-version';
      else if (parts.length === 5 && tail === 'runtime' && method === 'GET') action = 'hub/preview';
      else if (parts.length === 5 && tail === 'download' && method === 'POST') {
        action = 'hub/download';
        payload.link = fixedTemplateUrl(templateId,versionId,siteOrigin);
      } else throw new HubError('not_found',404);
    } else throw new HubError('not_found',404);
    try {
      const value = await request(action, payload, options.signal ?? options.mutation?.signal);
      if (authenticated && scopeNow().generation !== scope.generation) throw new HubError('login_required',401);
      return value;
    } catch (cause) {
      if (cause instanceof HubError || options.signal?.aborted || options.mutation?.signal?.aborted) throw cause;
      if (cause instanceof HomeRequestError) throw new HubError(cause.code ?? 'service_unavailable',cause.status);
      throw new HubError('network_error');
    }
  }});
}
