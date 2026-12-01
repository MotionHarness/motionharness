import {useCallback} from 'react';
import {ArrowRight, Sparkles} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {categoryLabel, type TemplateCategory} from './categories.js';
import {useCommunity} from './context.js';
import {useResource} from './hooks.js';
import type {CommunityClient} from './model.js';
import {TemplateTile} from './shared.js';

/** Up to four more templates under a detail page: the same category first, then the latest ones. */
export function RelatedTemplates({client, currentId, category}: {client: CommunityClient; currentId: string; category?: TemplateCategory}) {
  const {t, href} = useCommunity();
  const {resource} = useResource(useCallback(async (signal: AbortSignal) => {
    const primary = await client.catalog({category, limit: 5, signal});
    const inCategory = primary.items.filter(item => item.id !== currentId);
    const items = [...inCategory];
    if (items.length < 4 && category) {
      const seen = new Set([currentId, ...items.map(item => item.id)]);
      for (const item of (await client.catalog({limit: 6, signal})).items) {
        if (items.length >= 4) break;
        if (!seen.has(item.id)) { seen.add(item.id); items.push(item); }
      }
    }
    return {items: items.slice(0, 4), hasCategoryMatches: inCategory.length > 0};
  }, [client, currentId, category]));

  if (resource.kind !== 'ready' || resource.value.items.length === 0) return null;
  const byCategory = !!category && resource.value.hasCategoryMatches;
  const heading = byCategory && category !== 'other' ? t('更多「{0}」模板', [t(categoryLabel(category))]) : t('更多推荐模板');
  return <section className="hub-related-section" aria-labelledby="hub-related-heading">
    <div className="hub-section-head">
      <h2 id="hub-related-heading"><Sparkles size={16} aria-hidden="true"/>{heading}</h2>
      <Button asChild variant="ghost" size="sm" data-telemetry-id="studio.community.detail.browse-related" className="hub-section-more">
        <a href={href(byCategory ? `/templates/?category=${encodeURIComponent(category)}` : '/templates/')}>{t('浏览全部')}<ArrowRight size={14} aria-hidden="true"/></a>
      </Button>
    </div>
    <div className="hub-grid">{resource.value.items.map(item => <TemplateTile key={item.versionId} template={item}/>)}</div>
  </section>;
}
