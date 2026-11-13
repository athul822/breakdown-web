/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { LAB, hexToRgb, rgbToLab, deltaE } from './image';
import { PaletteColor, ArtMedium, LayeringRecipe, LayeringStep } from '../types/palette';
import { MixRecipe, MixIngredient } from './paintMixing';

/**
 * Strategy pattern interface for medium-specific recipe generators
 */
export interface MediumStrategy {
  generateRecipe(targetLab: LAB, colors: PaletteColor[]): {
    recipeType: 'mixing' | 'layering';
    mixRecipe?: MixRecipe;
    layeringRecipe?: LayeringRecipe;
  };
}

/**
 * 1. Liquid Wet Media Strategy: Acrylic, Oil, Watercolor, Gouache
 * Generates subtractive mixing ratios of 1-3 colors from the palette.
 */
export class WetMediaMixingStrategy implements MediumStrategy {
  generateRecipe(targetLab: LAB, colors: PaletteColor[]) {
    if (colors.length === 0) {
      return { recipeType: 'mixing' as const };
    }

    // Convert all colors in palette to LAB
    const paletteLabs = colors.map((c) => ({
      color: c,
      lab: rgbToLab(hexToRgb(c.hex)),
    }));

    // Find closest single color
    let bestSingle = paletteLabs[0];
    let bestSingleDist = Infinity;
    for (const item of paletteLabs) {
      const dE = deltaE(targetLab, item.lab);
      if (dE < bestSingleDist) {
        bestSingleDist = dE;
        bestSingle = item;
      }
    }

    // If extremely close, keep it simple with 100% of that color
    if (bestSingleDist < 3) {
      return {
        recipeType: 'mixing' as const,
        mixRecipe: {
          ingredients: [{
            name: bestSingle.color.name,
            hex: bestSingle.color.hex,
            percentage: 100,
            paletteName: (bestSingle.color as any).paletteName,
          }],
          deltaE: bestSingleDist,
        },
      };
    }

    // Try mixing up to 3 colors from the palette (Subtractive LAB approximation)
    let bestMixRecipe: MixRecipe = {
      ingredients: [{
        name: bestSingle.color.name,
        hex: bestSingle.color.hex,
        percentage: 100,
        paletteName: (bestSingle.color as any).paletteName,
      }],
      deltaE: bestSingleDist,
    };

    // Subtractive mixing approximation function
    const mixLabs = (c1: LAB, c2: LAB, w1: number): LAB => {
      const w2 = 1 - w1;
      return {
        l: c1.l * w1 + c2.l * w2,
        a: c1.a * w1 + c2.a * w2,
        b: c1.b * w1 + c2.b * w2,
      };
    };

    // Find any white or light color to use as tint, and dark color as shade
    const whiteColor = paletteLabs.find((p) => p.color.name.toLowerCase().includes('white') || p.lab.l > 92);
    const blackColor = paletteLabs.find((p) => p.color.name.toLowerCase().includes('black') || p.lab.l < 15);

    // Try chromatic pairs + neutral tint/shade
    const chromaticList = paletteLabs.filter(
      (p) => p !== whiteColor && p !== blackColor
    );

    // Limit exploration size for performance
    const topChromatics = chromaticList
      .map((p) => ({ item: p, dist: deltaE(targetLab, p.lab) }))
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 8)
      .map((x) => x.item);

    for (let i = 0; i < topChromatics.length; i++) {
      for (let j = i + 1; j < topChromatics.length; j++) {
        const p1 = topChromatics[i];
        const p2 = topChromatics[j];

        for (let r = 1; r <= 9; r++) {
          const ratio = r / 10;
          const baseMixed = mixLabs(p1.lab, p2.lab, ratio);

          // Test mixing without neutral
          const simpleDist = deltaE(targetLab, baseMixed);
          if (simpleDist < bestMixRecipe.deltaE) {
            bestMixRecipe = {
              ingredients: [
                { name: p1.color.name, hex: p1.color.hex, percentage: Math.round(ratio * 100), paletteName: (p1.color as any).paletteName },
                { name: p2.color.name, hex: p2.color.hex, percentage: Math.round((1 - ratio) * 100), paletteName: (p2.color as any).paletteName },
              ],
              deltaE: simpleDist,
            };
          }

          // Test mixing with neutral tint/shade if available
          const neutralItem = targetLab.l > baseMixed.l ? whiteColor : blackColor;
          if (neutralItem) {
            for (let n = 1; n <= 6; n++) {
              const neutralPct = n / 10;
              const basePct = 1 - neutralPct;
              const finalMixed = mixLabs(baseMixed, neutralItem.lab, basePct);
              const testDist = deltaE(targetLab, finalMixed);

              if (testDist < bestMixRecipe.deltaE) {
                const i1Pct = Math.round(ratio * basePct * 100);
                const i2Pct = Math.round((1 - ratio) * basePct * 100);
                const nPct = Math.round(neutralPct * 100);

                const ingredients: MixIngredient[] = [];
                if (i1Pct > 0) ingredients.push({ name: p1.color.name, hex: p1.color.hex, percentage: i1Pct, paletteName: (p1.color as any).paletteName });
                if (i2Pct > 0) ingredients.push({ name: p2.color.name, hex: p2.color.hex, percentage: i2Pct, paletteName: (p2.color as any).paletteName });
                if (nPct > 0) ingredients.push({ name: neutralItem.color.name, hex: neutralItem.color.hex, percentage: nPct, paletteName: (neutralItem.color as any).paletteName });

                // Ensure sum to 100
                const sum = ingredients.reduce((s, x) => s + x.percentage, 0);
                if (sum !== 100 && ingredients.length > 0) {
                  ingredients[0].percentage += 100 - sum;
                }

                bestMixRecipe = { ingredients, deltaE: testDist };
              }
            }
          }
        }
      }
    }

    // Try single primary chromatic + white/black
    for (const p of topChromatics) {
      const neutralItem = targetLab.l > p.lab.l ? whiteColor : blackColor;
      if (neutralItem) {
        for (let r = 1; r <= 9; r++) {
          const ratio = r / 10;
          const mixed = mixLabs(p.lab, neutralItem.lab, ratio);
          const dE = deltaE(targetLab, mixed);

          if (dE < bestMixRecipe.deltaE) {
            bestMixRecipe = {
              ingredients: [
                { name: p.color.name, hex: p.color.hex, percentage: Math.round(ratio * 100), paletteName: (p.color as any).paletteName },
                { name: neutralItem.color.name, hex: neutralItem.color.hex, percentage: Math.round((1 - ratio) * 100), paletteName: (neutralItem.color as any).paletteName },
              ],
              deltaE: dE,
            };
          }
        }
      }
    }

    return {
      recipeType: 'mixing' as const,
      mixRecipe: bestMixRecipe,
    };
  }
}

/**
 * 2. Dry Layering Media Strategy: Colored Pencil, Alcohol Marker, Pastel
 * Generates transparent overlay layering combinations with pressure recommendations.
 */
export class DryMediaLayeringStrategy implements MediumStrategy {
  private medium: ArtMedium;

  constructor(medium: ArtMedium) {
    this.medium = medium;
  }

  generateRecipe(targetLab: LAB, colors: PaletteColor[]) {
    if (colors.length === 0) {
      return { recipeType: 'layering' as const };
    }

    // Convert colors to LAB
    const paletteLabs = colors.map((c) => ({
      color: c,
      lab: rgbToLab(hexToRgb(c.hex)),
    }));

    // Find the single closest base color
    let bestBase = paletteLabs[0];
    let bestBaseDist = Infinity;
    for (const item of paletteLabs) {
      const dE = deltaE(targetLab, item.lab);
      if (dE < bestBaseDist) {
        bestBaseDist = dE;
        bestBase = item;
      }
    }

    // Blend helper (Layering behaves differently: base layer is dominant, overlay layer sits on top with transparency)
    const blendLayering = (base: LAB, top: LAB, topIntensity: number): LAB => {
      // Light overlay gives subtle hue shift, heavy overlay gives stronger blend
      const topWeight = topIntensity * 0.4; // max overlay effect around 40%
      const baseWeight = 1 - topWeight;
      return {
        l: base.l * baseWeight + top.l * topWeight,
        a: base.a * baseWeight + top.a * topWeight,
        b: base.b * baseWeight + top.b * topWeight,
      };
    };

    // Try finding a 2-layer combo: Base color + Top color
    let bestLayeringRecipe: LayeringRecipe = {
      steps: [
        {
          colorName: bestBase.color.name,
          hex: bestBase.color.hex,
          pressure: 'Medium',
          purpose: 'Lay down foundational value blocking',
          paletteName: (bestBase.color as any).paletteName,
        },
      ],
      overallDeltaE: bestBaseDist,
    };

    const pressures: ('Light' | 'Medium' | 'Heavy')[] = ['Light', 'Medium', 'Heavy'];
    const intensityMap = { Light: 0.4, Medium: 0.7, Heavy: 1.0 };

    // Search top 12 candidate pairs
    const topCandidates = paletteLabs
      .map((p) => ({ item: p, dist: deltaE(targetLab, p.lab) }))
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 12)
      .map((x) => x.item);

    for (const baseItem of topCandidates) {
      for (const topItem of topCandidates) {
        if (baseItem === topItem) continue;

        for (const p of pressures) {
          const intensity = intensityMap[p];
          const blendedLab = blendLayering(baseItem.lab, topItem.lab, intensity);
          const dE = deltaE(targetLab, blendedLab);

          if (dE < bestLayeringRecipe.overallDeltaE) {
            bestLayeringRecipe = {
              steps: [
                {
                  colorName: baseItem.color.name,
                  hex: baseItem.color.hex,
                  pressure: 'Medium',
                  purpose: 'Establish base local hue and shadow mass',
                  paletteName: (baseItem.color as any).paletteName,
                },
                {
                  colorName: topItem.color.name,
                  hex: topItem.color.hex,
                  pressure: p,
                  purpose: 'Overlay to glaze color temperature and adjust saturation',
                  paletteName: (topItem.color as any).paletteName,
                },
              ],
              overallDeltaE: dE,
            };
          }
        }
      }
    }

    // Customize blend methods and terms depending on medium
    let blendMethod = '';
    if (this.medium === 'colored_pencil') {
      blendMethod = 'Burnish with a Colorless Blender or White Pencil for buttery saturation';
    } else if (this.medium === 'alcohol_marker') {
      blendMethod = 'Wet-on-wet overlay with the alcohol blender marker to dissolve ink edges';
    } else {
      blendMethod = 'Softly smudge with a paper stump or finger to merge pastel dust particles';
    }

    bestLayeringRecipe.blendMethod = blendMethod;

    return {
      recipeType: 'layering' as const,
      layeringRecipe: bestLayeringRecipe,
    };
  }
}

/**
 * Universal color matching engine using Delta E LAB color distance.
 */
export function findClosestPaletteColor(targetLab: LAB, colors: PaletteColor[]) {
  if (colors.length === 0) return null;

  let bestColor = colors[0];
  let minDistance = Infinity;

  for (const c of colors) {
    const cLab = rgbToLab(hexToRgb(c.hex));
    const dist = deltaE(targetLab, cLab);
    if (dist < minDistance) {
      minDistance = dist;
      bestColor = c;
    }
  }

  // Map Delta E values to descriptive artist match qualities
  let matchQuality: 'Exact' | 'Very Close' | 'Close' | 'Moderate' | 'Distant' = 'Distant';
  if (minDistance < 2.0) matchQuality = 'Exact';
  else if (minDistance < 6.0) matchQuality = 'Very Close';
  else if (minDistance < 12.0) matchQuality = 'Close';
  else if (minDistance < 22.0) matchQuality = 'Moderate';

  return {
    closestColor: bestColor,
    distance: minDistance,
    matchQuality,
  };
}
