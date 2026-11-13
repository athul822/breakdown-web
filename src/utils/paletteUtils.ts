/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { UnifiedPalette, PaletteColor, MixedColor, RecipeIngredient } from '../types/palette';
import { hexToRgb, rgbToHex } from './image';

/**
 * Deterministically generates a unique, stable, and immutable ID for a base color
 */
export function generateColorId(colorName: string, hex: string, index: number): string {
  const cleanName = colorName.toLowerCase().replace(/[^a-z0-9]/g, '');
  const cleanHex = hex.toLowerCase().replace('#', '');
  return `base-${cleanName || 'color'}-${cleanHex || index}`;
}

/**
 * Normalizes any palette to Version 2.
 * Ensures all base colors have unique stable IDs, initializes baseColors/mixedColors arrays,
 * and maintains backwards compatibility.
 */
export function normalizePalette(palette: UnifiedPalette): UnifiedPalette {
  const baseColors = palette.baseColors || palette.colors || [];
  
  const normalizedBaseColors = baseColors.map((color, idx) => {
    if (!color.id) {
      return {
        ...color,
        id: generateColorId(color.name, color.hex, idx),
      };
    }
    return color;
  });

  const mixedColors = palette.mixedColors || [];

  return {
    ...palette,
    version: 2,
    colors: normalizedBaseColors, // Keep standard colors array synced
    baseColors: normalizedBaseColors,
    mixedColors,
  };
}

/**
 * Automatically estimates the mixed color by averaging selected base colors according to their percentages.
 */
export function estimateMixedColor(recipe: RecipeIngredient[], baseColors: PaletteColor[]): string {
  if (recipe.length === 0) return '#000000';
  
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let totalPercentage = 0;

  for (const step of recipe) {
    const baseColor = baseColors.find(c => c.id === step.colorId);
    if (baseColor) {
      try {
        const rgb = hexToRgb(baseColor.hex);
        rSum += rgb.r * step.percentage;
        gSum += rgb.g * step.percentage;
        bSum += rgb.b * step.percentage;
        totalPercentage += step.percentage;
      } catch (err) {
        console.error('Failed to parse hex for color mixture:', baseColor.hex, err);
      }
    }
  }

  if (totalPercentage === 0) return '#000000';

  const r = Math.min(255, Math.max(0, Math.round(rSum / totalPercentage)));
  const g = Math.min(255, Math.max(0, Math.round(gSum / totalPercentage)));
  const b = Math.min(255, Math.max(0, Math.round(bSum / totalPercentage)));

  return rgbToHex({ r, g, b });
}
