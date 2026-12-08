import {useCallback} from 'react';
import {ArrowRight, Sparkles} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {useCommunity} from './context.js';
import {useResource} from './hooks.js';
import type {CommunityClient, TemplateCard} from './model.js';
import {shouldHandleClientNavigation} from './navigation.js';
import {TemplateTile} from './shared.js';
import {purposeLabel, type TemplatePurpose, type TemplateStyle} from './taxonomy.js';

export function RelatedTemplates({client, currentId, purpose, styles}: {client: CommunityClient; currentId: string; purpose?: TemplatePurpose; styles?: readonly TemplateStyle[]}) {
  const {t, href, navigate} = useCommunity();
  const {resource} = useResource(useCallback(async (signal: AbortSignal) => {
    const items: TemplateCard[] = [];
    const seen = new Set([currentId]);
    const take = (more: TemplateCard[]) => {
      for (const item of more) {
        if (items.length >= 4) break;
        if (!seen.has(item.id)) { seen.add(item.id); items.push(item); }
      }
    };
    if (purpose) take((await client.catalog({purpose, limit: 5, signal})).items);
    const inPurpose = items.length;
    if (items.length < 4 && styles?.length) take((await client.catalog({styles: [...styles], limit: 6, signal})).items);
    if (items.length < 4) take((await client.catalog({limit: 6, signal})).items);
    return {items, hasPurposeMatches: inPurpose > 0};
  }, [client, currentId, purpose, styles]));

  if (resource.kind !== 'ready' || resource.value.items.length === 0) return null;
  const byPurpose = !!purpose && resource.value.hasPurposeMatches;
  const heading = byPurpose && purpose !== 'other' ? t('更多「{0}」模板', [t(purposeLabel(purpose))]) : t('更多推荐模板');
  const morePath = byPurpose ? `/templates/?purpose=${encodeURIComponent(purpose)}` : '/templates/';
  return <section className="hub-related-section" aria-labelledby="hub-related-heading">
    <div className="hub-section-head">
      <h2 id="hub-related-heading"><Sparkles size={16} aria-hidden="true"/>{heading}</h2>
      <Button asChild variant="ghost" size="sm" data-telemetry-id="studio.community.detail.browse-related" className="hub-section-more">
        <a data-telemetry-id="studio.community.detail.browse-related" href={href(morePath)} onClick={navigate ? event => {
          if (!shouldHandleClientNavigation(event)) return;
          event.preventDefault();
          navigate(morePath);
        } : undefined}>{t('浏览全部')}<ArrowRight size={14} aria-hidden="true"/></a>
      </Button>
    </div>
    <div className="hub-grid">{resource.value.items.map(item => <TemplateTile key={item.versionId} template={item}/>)}</div>
  </section>;
}
