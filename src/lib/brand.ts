import type { BrandLogoId } from '../types/volna';

export interface BrandLogoOption {
  id: BrandLogoId;
  name: string;
  description: string;
  file: string;
}

export const BRAND_LOGOS: BrandLogoOption[] = [
  {
    id: 'neon-tube',
    name: 'Neon tube',
    description: 'Неоновая трубка GS в гексагоне: градиент cyan → violet → pink.',
    file: 'branding/gs-neon-tube.svg',
  },
  {
    id: 'glitch',
    name: 'Glitch',
    description: 'Сдвиг каналов и уголки-скобки — самый «кибер» вариант.',
    file: 'branding/gs-glitch.svg',
  },
  {
    id: 'circuit',
    name: 'Circuit',
    description: 'Печатная плата, cyan → green: лучше всех читается в мелком размере.',
    file: 'branding/gs-circuit.svg',
  },
];

export function brandLogo(id: BrandLogoId): BrandLogoOption {
  return BRAND_LOGOS.find((logo) => logo.id === id) ?? BRAND_LOGOS[0];
}

export function brandLogoUrl(id: BrandLogoId): string {
  return import.meta.env.BASE_URL + brandLogo(id).file;
}
