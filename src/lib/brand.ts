export type BrandLogoId = 'neon-tube' | 'glitch' | 'circuit';

/**
 * Single switch for the app mark. Light themes get a dark-core rendition so the
 * neon glyphs stay visible on white panels.
 */
export const BRAND_LOGO: BrandLogoId = 'neon-tube';

const LOGOS: Record<BrandLogoId, { dark: string; light: string }> = {
  'neon-tube': { dark: 'branding/gs-neon-tube.svg', light: 'branding/gs-neon-tube-light.svg' },
  glitch: { dark: 'branding/gs-glitch.svg', light: 'branding/gs-glitch-light.svg' },
  circuit: { dark: 'branding/gs-circuit.svg', light: 'branding/gs-circuit.svg' },
};

export const brandLogo = LOGOS[BRAND_LOGO];
