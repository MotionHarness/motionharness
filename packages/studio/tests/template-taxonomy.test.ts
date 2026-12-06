import {expect, it} from 'vitest';
import {MAX_TEMPLATE_STYLES, TEMPLATE_PURPOSES, TEMPLATE_STYLES, communityMessages, isTemplatePurpose, isTemplateStyle, legacyCategoryPurpose, purposeLabel, styleLabel} from '../src/template-community/index.js';

it('names every purpose and style in both languages', () => {
  for (const item of [...TEMPLATE_PURPOSES, ...TEMPLATE_STYLES]) {
    expect(communityMessages[item.label as keyof typeof communityMessages], item.label).toBeTruthy();
  }
});

it('keeps ids and labels unique, with short names and a fallback purpose', () => {
  for (const list of [TEMPLATE_PURPOSES, TEMPLATE_STYLES]) {
    expect(new Set(list.map(item => item.id)).size).toBe(list.length);
    expect(new Set(list.map(item => item.label)).size).toBe(list.length);
    for (const item of list) expect([...item.label].length, item.label).toBeLessThanOrEqual(4);
  }
  expect(TEMPLATE_PURPOSES.some(item => item.id === 'other')).toBe(true);
  expect(MAX_TEMPLATE_STYLES).toBe(3);
});

it('accepts only known ids', () => {
  expect(isTemplatePurpose('product')).toBe(true);
  expect(isTemplatePurpose('intro')).toBe(false); // the retired category
  expect(isTemplateStyle('dark')).toBe(true);
  expect(isTemplateStyle('product')).toBe(false);
  expect(purposeLabel('data')).toBe('数据图表');
  expect(styleLabel('glow')).toBe('柔光渐变');
});

it('maps every retired category to a current purpose and nothing else', () => {
  for (const category of ['intro', 'typography', 'product', 'data', 'visual', 'promo', 'explainer', 'other']) {
    expect(isTemplatePurpose(legacyCategoryPurpose(category)), category).toBe(true);
  }
  expect(legacyCategoryPurpose('visual')).toBe('art');
  expect(legacyCategoryPurpose('intro')).toBe('packaging');
  for (const unknown of ['movie', '', null, undefined, 'constructor', '__proto__']) expect(legacyCategoryPurpose(unknown)).toBeUndefined();
});
