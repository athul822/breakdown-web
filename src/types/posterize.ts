/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type PosterizePresetId = 'clean' | 'painterly' | 'detail' | 'crisp' | 'custom';

export interface PosterizeSettings {
  preset: PosterizePresetId;
  smoothing: number;       // 0..100: Edge-preserving Bilateral / Kuwahara pre-smoothing
  minRegionSize: number;   // 0..100: Connected-component speckle cleanup threshold
  accentBoost: number;     // 0..100: Chromaticity & contrast weighting during clustering
  edgeSoftness: number;    // 0..100: Spatial boundary smoothing & anti-aliasing
}

export interface FocalRegion {
  x: number;      // Normalized 0..1 left
  y: number;      // Normalized 0..1 top
  w: number;      // Normalized 0..1 width
  h: number;      // Normalized 0..1 height
  weight: number; // Importance multiplier (e.g., 1.5..4.0)
  label: string;
}

export interface AccentColorAnchor {
  hex: string;
  role: string;
}

export interface AIPosterizeGuidance {
  recommendedPreset: Exclude<PosterizePresetId, 'custom'>;
  smoothing: number;
  minRegionSize: number;
  accentBoost: number;
  edgeSoftness: number;
  focalRegions: FocalRegion[];
  keyAccentColors: AccentColorAnchor[];
  artisticNote: string;
}

export const POSTERIZE_PRESETS: Record<
  Exclude<PosterizePresetId, 'custom'>,
  {
    label: string;
    description: string;
    settings: PosterizeSettings;
  }
> = {
  clean: {
    label: 'Clean Shapes',
    description: 'Smooths photographic grain while preserving crisp edges and focal accents.',
    settings: {
      preset: 'clean',
      smoothing: 45,
      minRegionSize: 40,
      accentBoost: 55,
      edgeSoftness: 45,
    },
  },
  painterly: {
    label: 'Painterly',
    description: 'Broad brushstroke massing that merges small details into paintable shapes.',
    settings: {
      preset: 'painterly',
      smoothing: 80,
      minRegionSize: 70,
      accentBoost: 60,
      edgeSoftness: 65,
    },
  },
  detail: {
    label: 'Fine Detail',
    description: 'Keeps smaller drawing landmarks while clearing pixel confetti and boosting highlights.',
    settings: {
      preset: 'detail',
      smoothing: 20,
      minRegionSize: 15,
      accentBoost: 70,
      edgeSoftness: 30,
    },
  },
  crisp: {
    label: 'Crisp Graphic',
    description: 'Hard-edged cel-like color shapes with zero boundary softening.',
    settings: {
      preset: 'crisp',
      smoothing: 35,
      minRegionSize: 35,
      accentBoost: 50,
      edgeSoftness: 0,
    },
  },
};

export const DEFAULT_POSTERIZE_SETTINGS: PosterizeSettings = POSTERIZE_PRESETS.clean.settings;
