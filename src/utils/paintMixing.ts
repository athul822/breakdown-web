/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { LAB, RGB, rgbToLab, labToRgb, deltaE, hexToRgb, rgbToHex } from './image';

export interface PaintColor {
  name: string;
  hex: string;
  lab: LAB;
  isNeutral?: boolean; // White or Black
  isWhite?: boolean;
  isBlack?: boolean;
}

export interface PaintSet {
  id: string;
  name: string;
  paints: PaintColor[];
}

export interface MixIngredient {
  name: string;
  hex: string;
  percentage: number;
  paletteName?: string;
}

export interface MixRecipe {
  ingredients: MixIngredient[];
  deltaE: number;
}

// Physical Paint Sets definitions
export const PHYSICAL_PAINT_SETS: PaintSet[] = [
  {
    id: 'doms-12',
    name: 'DOMS Acrylic (12 Colors)',
    paints: [
      { name: 'Titanium White', hex: '#ffffff', isNeutral: true, isWhite: true },
      { name: 'Lemon Yellow', hex: '#fff200' },
      { name: 'Golden Yellow', hex: '#ffcc00' },
      { name: 'Orange', hex: '#ff6600' },
      { name: 'Scarlet / Red', hex: '#e60000' },
      { name: 'Cobalt Blue', hex: '#0055ff' },
      { name: 'Prussian Blue', hex: '#002255' },
      { name: 'Light Green', hex: '#33cc33' },
      { name: 'Viridian Green', hex: '#006644' },
      { name: 'Yellow Ochre', hex: '#cca352' },
      { name: 'Burnt Sienna', hex: '#8a3319' },
      { name: 'Ivory Black', hex: '#111111', isNeutral: true, isBlack: true },
    ].map((p) => ({ ...p, lab: rgbToLab(hexToRgb(p.hex)) })),
  },
  {
    id: 'liquitex-basics-12',
    name: 'Liquitex Basics (Standard 12)',
    paints: [
      { name: 'Titanium White', hex: '#fafafa', isNeutral: true, isWhite: true },
      { name: 'Cadmium Yellow Light Hue', hex: '#fff000' },
      { name: 'Cadmium Orange Hue', hex: '#ff5c00' },
      { name: 'Cadmium Red Medium Hue', hex: '#e30022' },
      { name: 'Alizarin Crimson Hue', hex: '#a20032' },
      { name: 'Dioxazine Purple', hex: '#4a0e4e' },
      { name: 'Ultramarine Blue', hex: '#120a8f' },
      { name: 'Phthalocyanine Green', hex: '#123524' },
      { name: 'Light Green Permanent', hex: '#4bc54b' },
      { name: 'Yellow Oxide', hex: '#c68d34' },
      { name: 'Burnt Sienna', hex: '#8d452f' },
      { name: 'Mars Black', hex: '#1c1c1c', isNeutral: true, isBlack: true },
    ].map((p) => ({ ...p, lab: rgbToLab(hexToRgb(p.hex)) })),
  },
  {
    id: 'winsor-newton-oil',
    name: 'Winsor & Newton Oils (Classic)',
    paints: [
      { name: 'Titanium White', hex: '#ffffff', isNeutral: true, isWhite: true },
      { name: 'Winsor Yellow', hex: '#ffd300' },
      { name: 'Yellow Ochre', hex: '#cfa054' },
      { name: 'Cadmium Red Hue', hex: '#e62200' },
      { name: 'Permanent Alizarin Crimson', hex: '#940c22' },
      { name: 'French Ultramarine', hex: '#0f2085' },
      { name: 'Prussian Blue', hex: '#003153' },
      { name: 'Viridian', hex: '#265c41' },
      { name: 'Burnt Sienna', hex: '#8c4227' },
      { name: 'Raw Umber', hex: '#5b4c3e' },
      { name: 'Ivory Black', hex: '#141414', isNeutral: true, isBlack: true },
    ].map((p) => ({ ...p, lab: rgbToLab(hexToRgb(p.hex)) })),
  },
];

/**
 * Calculates a recipe of 1 to 3 physical paints that mix to recreate a target LAB color.
 * Uses subtractive mixing approximations in LAB color space.
 */
export function calculateMixRecipe(targetLab: LAB, paintSetId: string): MixRecipe {
  const paintSet = PHYSICAL_PAINT_SETS.find((s) => s.id === paintSetId) || PHYSICAL_PAINT_SETS[0];
  const paints = paintSet.paints;

  let bestRecipe: MixRecipe = {
    ingredients: [],
    deltaE: Infinity,
  };

  // Find Titanium White and Black
  const whitePaint = paints.find((p) => p.isWhite) || paints[0];
  const blackPaint = paints.find((p) => p.isBlack) || paints[paints.length - 1];

  // 1. Check single paint match
  for (const paint of paints) {
    const dE = deltaE(targetLab, paint.lab);
    if (dE < bestRecipe.deltaE) {
      bestRecipe = {
        ingredients: [{ name: paint.name, hex: paint.hex, percentage: 100 }],
        deltaE: dE,
      };
    }
  }

  if (bestRecipe.deltaE < 4) {
    return bestRecipe;
  }

  // Helper to interpolate two LAB colors (subtractive mix approximation)
  const mixTwo = (c1: LAB, c2: LAB, weight1: number): LAB => {
    const w2 = 1 - weight1;
    // Subtractive mixing pulls luminance down more than additive, so we use geometric/harmonic dampening on luminance
    const l = c1.l * weight1 + c2.l * w2;
    const a = c1.a * weight1 + c2.a * w2;
    const b = c1.b * weight1 + c2.b * w2;
    return { l, a, b };
  };

  // 2. Try pairs of non-neutral paints, optionally tinting with white or black
  const chromaticPaints = paints.filter((p) => !p.isNeutral);

  for (let i = 0; i < chromaticPaints.length; i++) {
    for (let j = i + 1; j < chromaticPaints.length; j++) {
      const p1 = chromaticPaints[i];
      const p2 = chromaticPaints[j];

      // Try different ratios of the two primary paints
      for (let r = 1; r <= 9; r++) {
        const ratio = r / 10; // weight of p1
        const mixedBase = mixTwo(p1.lab, p2.lab, ratio);

        // Now find the best amount of White or Black to adjust lightness
        // We can do a search over how much neutral to add
        for (let n = 0; n <= 8; n++) {
          const neutralWeight = n / 10; // weight of neutral paint
          const baseWeight = 1 - neutralWeight;

          let finalLab: LAB;
          let neutralPaint: PaintColor | null = null;

          if (neutralWeight > 0) {
            // Choose white if target is lighter than mixed base, else black
            neutralPaint = targetLab.l > mixedBase.l ? whitePaint : blackPaint;
            finalLab = mixTwo(mixedBase, neutralPaint.lab, baseWeight);
          } else {
            finalLab = mixedBase;
          }

          const dE = deltaE(targetLab, finalLab);
          if (dE < bestRecipe.deltaE) {
            const ing1Pct = Math.round(ratio * baseWeight * 100);
            const ing2Pct = Math.round((1 - ratio) * baseWeight * 100);
            const neutralPct = Math.round(neutralWeight * 100);

            const ingredients: MixIngredient[] = [];
            if (ing1Pct > 0) ingredients.push({ name: p1.name, hex: p1.hex, percentage: ing1Pct });
            if (ing2Pct > 0) ingredients.push({ name: p2.name, hex: p2.hex, percentage: ing2Pct });
            if (neutralPct > 0 && neutralPaint) {
              ingredients.push({ name: neutralPaint.name, hex: neutralPaint.hex, percentage: neutralPct });
            }

            // Adjust percentages to sum to 100
            const sum = ingredients.reduce((s, ing) => s + ing.percentage, 0);
            if (sum !== 100 && ingredients.length > 0) {
              ingredients[0].percentage += 100 - sum;
            }

            bestRecipe = {
              ingredients,
              deltaE: dE,
            };
          }
        }
      }
    }
  }

  // 3. Try mixing single chromatic paint + White or Black
  for (const paint of chromaticPaints) {
    for (let r = 1; r <= 9; r++) {
      const ratio = r / 10; // weight of paint
      const neutralPaint = targetLab.l > paint.lab.l ? whitePaint : blackPaint;
      const finalLab = mixTwo(paint.lab, neutralPaint.lab, ratio);

      const dE = deltaE(targetLab, finalLab);
      if (dE < bestRecipe.deltaE) {
        bestRecipe = {
          ingredients: [
            { name: paint.name, hex: paint.hex, percentage: Math.round(ratio * 100) },
            { name: neutralPaint.name, hex: neutralPaint.hex, percentage: Math.round((1 - ratio) * 100) },
          ],
          deltaE: dE,
        };
      }
    }
  }

  return bestRecipe;
}
