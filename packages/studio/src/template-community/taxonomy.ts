import type {CommunityMessage} from './context.js';

/**
 * Template classification has two independent axes.
 * - Purpose answers "what is this template for": exactly one per template.
 * - Style answers "what does it look like": one to three per template.
 * Both lists are shared with the website, the backend and the CLI; keep them aligned with
 * `TEMPLATE_PURPOSES`/`TEMPLATE_STYLES` in products/backend/src/hub/domain.rs.
 */
export const TEMPLATE_PURPOSES = [
  {id: 'product', label: '产品展示'},
  {id: 'brand', label: '品牌宣传'},
  {id: 'data', label: '数据图表'},
  {id: 'explainer', label: '讲解说明'},
  {id: 'report', label: '汇报演示'},
  {id: 'animation', label: '动画短片'},
  {id: 'music', label: '音乐节拍'},
  {id: 'typography', label: '文字排版'},
  {id: 'art', label: '视觉艺术'},
  {id: 'packaging', label: '视频包装'},
  {id: 'interface', label: '界面动效'},
  {id: 'celebration', label: '节日庆典'},
  {id: 'other', label: '其他'},
] as const satisfies readonly {id: string; label: CommunityMessage}[];

export const TEMPLATE_STYLES = [
  {id: 'bright', label: '明亮清爽'},
  {id: 'dark', label: '深色暗场'},
  {id: 'glow', label: '柔光渐变'},
  {id: 'tech', label: '科技未来'},
  {id: 'geometric', label: '几何抽象'},
  {id: 'realistic', label: '拟物写实'},
  {id: 'illustrated', label: '插画手绘'},
  {id: 'retro', label: '复古怀旧'},
  {id: 'pop', label: '潮流撞色'},
  {id: 'oriental', label: '东方美学'},
  {id: 'pixel', label: '像素游戏'},
  {id: 'editorial', label: '杂志版式'},
  {id: 'cinematic', label: '影像质感'},
] as const satisfies readonly {id: string; label: CommunityMessage}[];

/** A template carries one to three styles. */
export const MAX_TEMPLATE_STYLES = 3;

export type TemplatePurpose = (typeof TEMPLATE_PURPOSES)[number]['id'];
export type TemplateStyle = (typeof TEMPLATE_STYLES)[number]['id'];
export type CatalogSort = 'latest' | 'hot' | 'favorites';

/** How many listed templates each purpose and style has; only ids that have templates are present. */
export interface TemplateFacets {
  purposes: Partial<Record<TemplatePurpose, number>>;
  styles: Partial<Record<TemplateStyle, number>>;
}

export const TEMPLATE_PURPOSE_IDS: readonly TemplatePurpose[] = TEMPLATE_PURPOSES.map(item => item.id);
export const TEMPLATE_STYLE_IDS: readonly TemplateStyle[] = TEMPLATE_STYLES.map(item => item.id);

export function isTemplatePurpose(value: unknown): value is TemplatePurpose {
  return typeof value === 'string' && (TEMPLATE_PURPOSE_IDS as readonly string[]).includes(value);
}

export function isTemplateStyle(value: unknown): value is TemplateStyle {
  return typeof value === 'string' && (TEMPLATE_STYLE_IDS as readonly string[]).includes(value);
}

/** The purpose that replaced a retired category, for links made before purposes existed. */
export function legacyCategoryPurpose(category: unknown): TemplatePurpose | undefined {
  const purposes: Record<string, TemplatePurpose> = {
    intro: 'packaging', typography: 'typography', product: 'product', data: 'data',
    visual: 'art', promo: 'brand', explainer: 'explainer', other: 'other',
  };
  return typeof category === 'string' && Object.hasOwn(purposes, category) ? purposes[category] : undefined;
}

export function purposeLabel(purpose: TemplatePurpose): (typeof TEMPLATE_PURPOSES)[number]['label'] {
  return TEMPLATE_PURPOSES.find(item => item.id === purpose)?.label ?? '其他';
}

export function styleLabel(style: TemplateStyle): (typeof TEMPLATE_STYLES)[number]['label'] {
  return TEMPLATE_STYLES.find(item => item.id === style)?.label ?? '明亮清爽';
}
