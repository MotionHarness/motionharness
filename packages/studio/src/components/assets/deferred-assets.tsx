import { lazyFeature } from '../../studio/lazy-feature.js';

export const AssetPicker = lazyFeature(async () => (await import('./AssetPicker.js')).AssetPicker);
export const AssetCenter = lazyFeature(async () => (await import('./AssetCenter.js')).AssetCenter);
