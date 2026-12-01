import type {CommunityMessage} from './context.js';

export const TEMPLATE_CATEGORIES = [
  {id: 'intro', label: '片头'},
  {id: 'typography', label: '文字'},
  {id: 'product', label: '产品展示'},
  {id: 'data', label: '数据图表'},
  {id: 'visual', label: '视觉特效'},
  {id: 'promo', label: '社媒营销'},
  {id: 'explainer', label: '科普解说'},
  {id: 'other', label: '其他'},
] as const satisfies readonly {id: string; label: CommunityMessage}[];

export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number]['id'];
export type CatalogSort = 'latest' | 'hot' | 'favorites';

export const TEMPLATE_CATEGORY_IDS: readonly TemplateCategory[] = TEMPLATE_CATEGORIES.map(item => item.id);

export function isTemplateCategory(value: unknown): value is TemplateCategory {
  return typeof value === 'string' && (TEMPLATE_CATEGORY_IDS as readonly string[]).includes(value);
}

export function categoryLabel(category: TemplateCategory): (typeof TEMPLATE_CATEGORIES)[number]['label'] {
  return TEMPLATE_CATEGORIES.find(item => item.id === category)?.label ?? '其他';
}
