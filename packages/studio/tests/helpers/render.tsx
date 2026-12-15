import { render, type RenderOptions, type RenderResult } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import type { Locale } from '@motionharness/core/i18n';
import { StudioI18nProvider } from '../../src/lib/i18n.js';
import { StudioThemeProvider, type StudioTheme } from '../../src/lib/theme.js';
import { StudioFeaturesProvider, studioFeatures, type StudioFeatures } from '../../src/studio/studio-features.js';

export function renderWithStudio(
  ui: ReactElement,
  options: Omit<RenderOptions, 'wrapper'> & {
    theme?: StudioTheme;
    locale?: Locale;
    features?: Partial<StudioFeatures>;
  } = {},
): RenderResult {
  const { theme, locale, features, ...rest } = options;
  const Wrapper = ({ children }: { children: ReactNode }) => {
    let content: ReactNode = <StudioThemeProvider theme={theme} persist={false}>{children}</StudioThemeProvider>;
    if (features) content = <StudioFeaturesProvider value={studioFeatures(features)}>{content}</StudioFeaturesProvider>;
    if (locale) content = <StudioI18nProvider locale={locale}>{content}</StudioI18nProvider>;
    return <>{content}</>;
  };
  return render(ui, { wrapper: Wrapper, ...rest });
}
