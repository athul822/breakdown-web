/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type ArtMedium =
  | 'acrylic'
  | 'oil'
  | 'watercolor'
  | 'gouache'
  | 'colored_pencil'
  | 'alcohol_marker'
  | 'soft_pastel'
  | 'custom';

export interface MediumConfig {
  id: ArtMedium;
  name: string;
  hasMixing: boolean; // physical liquid mixing (Acrylic, Oil, Watercolor, Gouache)
  hasLayering: boolean; // layered dry blending (Pencil, Marker, Pastel)
}

export const ART_MEDIA: MediumConfig[] = [
  { id: 'acrylic', name: 'Acrylic Paint', hasMixing: true, hasLayering: false },
  { id: 'oil', name: 'Oil Paint', hasMixing: true, hasLayering: false },
  { id: 'watercolor', name: 'Watercolor Paint', hasMixing: true, hasLayering: false },
  { id: 'gouache', name: 'Gouache Paint', hasMixing: true, hasLayering: false },
  { id: 'colored_pencil', name: 'Colored Pencil', hasMixing: false, hasLayering: true },
  { id: 'alcohol_marker', name: 'Alcohol Marker', hasMixing: false, hasLayering: true },
  { id: 'soft_pastel', name: 'Soft Pastel', hasMixing: false, hasLayering: true },
  { id: 'custom', name: 'Custom Palette / Mixed Media', hasMixing: true, hasLayering: true },
];

export interface PaletteColor {
  id?: string;
  name: string;
  hex: string;
  notes?: string;
}

export interface RecipeIngredient {
  colorId: string;
  percentage: number;
  order?: number; // specifies application order for layered dry blending
}

export interface MixedColor {
  id: string;
  name: string;
  hex: string;
  recipe: RecipeIngredient[];
  notes?: string;
}

export type PaletteSourceType = 'built_in' | 'custom' | 'photo_generated';

export interface UnifiedPalette {
  id: string;
  name: string;
  medium: ArtMedium;
  brand: string;
  sourceType: PaletteSourceType;
  colors: PaletteColor[];
  version?: number;
  baseColors?: PaletteColor[];
  mixedColors?: MixedColor[];
}

export interface MatchingResult {
  closestColor: PaletteColor;
  distance: number; // Delta E
  matchQuality: 'Exact' | 'Very Close' | 'Close' | 'Moderate' | 'Distant';
}

export interface LayeringStep {
  colorName: string;
  hex: string;
  pressure: 'Light' | 'Medium' | 'Heavy';
  purpose: string;
  paletteName?: string;
}

export interface LayeringRecipe {
  steps: LayeringStep[];
  blendMethod?: string;
  overallDeltaE: number;
}
