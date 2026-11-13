/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { Palette as PaletteIcon, Beaker, HelpCircle, Settings, Sliders, Sparkles, FolderOpen } from 'lucide-react';
import { LAB, rgbToHex, labToRgb, rgbToLab, hexToRgb } from '../utils/image';
import { UnifiedPalette, PaletteColor, ArtMedium, ART_MEDIA } from '../types/palette';
import { findClosestPaletteColor, WetMediaMixingStrategy, DryMediaLayeringStrategy } from '../utils/mediumStrategies';
import { BUILT_IN_PALETTES } from '../data/defaultPalettes';
import { normalizePalette } from '../utils/paletteUtils';
import PaletteManager from './PaletteManager';

interface PaletteProps {
  centroids: LAB[]; // Clustered colors in LAB space
  activeIndex: number | null;
  onSelectColorIndex: (index: number | null) => void;
  selectedPaletteId: string;
  onSelectPaletteId: (id: string) => void;
  customPalettes: UnifiedPalette[];
  onPalettesChange: (palettes: UnifiedPalette[]) => void;
  activeOverrides?: string[];
  defaultHexes?: string[];
  onChangeOverrideColor?: (index: number, hex: string) => void;
  onMatchAllToSuggestions?: (matchedHexes: string[]) => void;
  onResetAllToDefault?: () => void;
  onResetSingleToDefault?: (index: number) => void;
}

export default function Palette({
  centroids,
  activeIndex,
  onSelectColorIndex,
  selectedPaletteId,
  onSelectPaletteId,
  customPalettes,
  onPalettesChange,
  activeOverrides,
  defaultHexes,
  onChangeOverrideColor,
  onMatchAllToSuggestions,
  onResetAllToDefault,
  onResetSingleToDefault,
}: PaletteProps) {
  const [showManager, setShowManager] = useState(false);

  // Combine built-in and custom palettes
  const allPalettes = [...BUILT_IN_PALETTES, ...customPalettes];

  // Selected Palette object
  const activePaletteRaw = allPalettes.find((p) => p.id === selectedPaletteId) || BUILT_IN_PALETTES[0];
  const activePalette = normalizePalette(activePaletteRaw);

  // Two-level selector state derived from selectedPaletteId
  const currentMedium = activePalette.medium;

  // Filter palettes matching the active medium
  const availablePalettesForMedium = allPalettes.filter((p) => p.medium === currentMedium);

  // Keep track of multiple selected palettes of the current medium
  const [selectedPaletteIds, setSelectedPaletteIds] = useState<string[]>([]);

  // Automatically ensure the primary selectedPaletteId and any other active palettes match currentMedium
  React.useEffect(() => {
    if (selectedPaletteId) {
      setSelectedPaletteIds((prev) => {
        const currentMediumPalettes = prev.filter((id) => {
          const pal = allPalettes.find((p) => p.id === id);
          return pal && pal.medium === currentMedium;
        });
        if (!currentMediumPalettes.includes(selectedPaletteId)) {
          return [selectedPaletteId, ...currentMediumPalettes];
        }
        return currentMediumPalettes;
      });
    }
  }, [selectedPaletteId, currentMedium]);

  // Derive active selected palettes
  const activePaletteIds = selectedPaletteIds.filter((id) => {
    const pal = allPalettes.find((p) => p.id === id);
    return pal && pal.medium === currentMedium;
  });
  if (selectedPaletteId && !activePaletteIds.includes(selectedPaletteId)) {
    activePaletteIds.unshift(selectedPaletteId);
  }

  // Combine base and mixed colors from all active selected palettes
  const combinedBaseColors: (PaletteColor & { paletteName?: string })[] = [];
  const combinedMixedColors: any[] = [];
  const seenBaseKeys = new Set<string>();
  const seenMixedKeys = new Set<string>();

  activePaletteIds.forEach((id) => {
    const palRaw = allPalettes.find((p) => p.id === id);
    if (!palRaw) return;
    const pal = normalizePalette(palRaw);

    (pal.baseColors || []).forEach((bc) => {
      const key = `${id}-${bc.id || bc.name}`;
      if (!seenBaseKeys.has(key)) {
        seenBaseKeys.add(key);
        combinedBaseColors.push({
          ...bc,
          paletteName: pal.name,
        });
      }
    });

    (pal.mixedColors || []).forEach((mc) => {
      const key = `${id}-${mc.id || mc.name}`;
      if (!seenMixedKeys.has(key)) {
        seenMixedKeys.add(key);
        combinedMixedColors.push({
          ...mc,
          paletteName: pal.name,
          paletteId: id,
        });
      }
    });
  });

  // Match active centroid against the combined palette colors
  let activeCentroid = activeIndex !== null ? centroids[activeIndex] : null;
  if (activeCentroid && activeIndex !== null && activeOverrides && activeOverrides[activeIndex]) {
    activeCentroid = rgbToLab(hexToRgb(activeOverrides[activeIndex]));
  }

  let matchResult = null;
  let recipeResult: {
    recipeType: 'mixing' | 'layering' | 'mixed_recipe';
    mixRecipe?: any;
    layeringRecipe?: any;
    mixedRecipe?: {
      name: string;
      notes?: string;
      ingredients: { name: string; hex: string; percentage: number; order?: number; paletteName?: string }[];
    };
  } | null = null;

  if (activeCentroid) {
    // Map mixed colors to matchable PaletteColor format with isMixedColor = true
    const matchableMixedColors = combinedMixedColors.map((mc) => ({
      id: mc.id,
      name: mc.name,
      hex: mc.hex,
      notes: mc.notes,
      isMixedColor: true,
      recipe: mc.recipe,
      paletteName: mc.paletteName,
      paletteId: mc.paletteId,
    }));

    // Match against both base colors and mixed colors!
    const allMatchableColors = [
      ...combinedBaseColors.map(bc => ({ ...bc, isMixedColor: false })),
      ...matchableMixedColors,
    ];

    // 1. Closest match using perceptual Delta E LAB color distance
    matchResult = findClosestPaletteColor(activeCentroid, allMatchableColors);

    if (matchResult && (matchResult.closestColor as any).isMixedColor) {
      const matchedMixed = matchResult.closestColor as any;
      // Look up base colors for ingredients across the combined palettes and all palettes as fallback
      const ingredients = (matchedMixed.recipe || []).map((step: any) => {
        let base = combinedBaseColors.find((bc) => bc.id === step.colorId);
        if (!base) {
          for (const pRaw of allPalettes) {
            const p = normalizePalette(pRaw);
            const found = p.baseColors?.find((c) => (c.id || c.name) === step.colorId);
            if (found) {
              base = {
                id: step.colorId,
                name: found.name || step.colorId,
                hex: found.hex,
                paletteName: p.name,
              } as any;
              break;
            }
          }
        }
        return {
          name: base ? base.name : `Unknown Color (${step.colorId})`,
          hex: base ? base.hex : '#cccccc',
          percentage: step.percentage,
          order: step.order,
          paletteName: base ? (base as any).paletteName : undefined,
        };
      });

      // Sort by order if present
      const hasOrder = ingredients.some((ing: any) => ing.order !== undefined);
      if (hasOrder) {
        ingredients.sort((a: any, b: any) => (a.order || 0) - (b.order || 0));
      }

      recipeResult = {
        recipeType: 'mixed_recipe' as const,
        mixedRecipe: {
          name: matchedMixed.name,
          notes: matchedMixed.notes,
          ingredients,
        },
      };
    } else if (matchResult) {
      // It's a Base Color! Generate dynamic recipe using combinedBaseColors
      const mediumConfig = ART_MEDIA.find((m) => m.id === currentMedium) || ART_MEDIA[0];
      if (mediumConfig.hasMixing) {
        const wetStrategy = new WetMediaMixingStrategy();
        recipeResult = wetStrategy.generateRecipe(activeCentroid, combinedBaseColors);
      } else {
        const dryStrategy = new DryMediaLayeringStrategy(currentMedium);
        recipeResult = dryStrategy.generateRecipe(activeCentroid, combinedBaseColors);
      }
    }
  }

  // Handle changing medium: auto-select first available brand/palette of that medium
  const handleMediumChange = (newMed: ArtMedium) => {
    const matchingPalettes = allPalettes.filter((p) => p.medium === newMed);
    if (matchingPalettes.length > 0) {
      onSelectPaletteId(matchingPalettes[0].id);
    } else {
      // If none, check built-ins or fallback
      const builtinMatch = BUILT_IN_PALETTES.filter((p) => p.medium === newMed);
      if (builtinMatch.length > 0) {
        onSelectPaletteId(builtinMatch[0].id);
      }
    }
  };

  return (
    <div id="palette-explorer" className="bg-slate-900 border border-slate-800 rounded-xl p-6 shadow-xl space-y-6">
      
      {/* Header bar */}
      <div className="flex items-center justify-between border-b border-slate-800 pb-3">
        <h3 className="text-sm font-bold text-slate-200 flex items-center gap-2">
          <PaletteIcon className="w-4 h-4 text-amber-500" />
          Universal Palette System
        </h3>
        <button
          onClick={() => setShowManager(true)}
          className="flex items-center gap-1 px-3 py-1.5 bg-slate-950 hover:bg-slate-850 text-[10px] text-amber-400 hover:text-amber-300 font-bold border border-slate-800 rounded-lg transition"
          style={{ minHeight: '32px' }}
        >
          <Settings className="w-3.5 h-3.5" />
          Palette Manager
        </button>
      </div>

      {/* Two-Level Medium & Brand Selector dropdowns */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-slate-950 p-4 rounded-xl border border-slate-850/60">
        {/* Level 1: Medium */}
        <div className="space-y-1.5">
          <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Artistic Medium</label>
          <select
            value={currentMedium}
            onChange={(e) => handleMediumChange(e.target.value as ArtMedium)}
            className="w-full bg-slate-900 text-slate-200 border border-slate-800 rounded-md py-1.5 px-3 text-xs font-semibold focus:outline-none focus:border-amber-500"
            style={{ minHeight: '36px' }}
          >
            {ART_MEDIA.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </div>

        {/* Level 2: Brand / Palette Selection */}
        <div className="space-y-1.5">
          <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Primary Brand / Palette Set</label>
          <select
            value={selectedPaletteId}
            onChange={(e) => {
              const val = e.target.value;
              onSelectPaletteId(val);
              if (!selectedPaletteIds.includes(val)) {
                setSelectedPaletteIds((prev) => [...prev, val]);
              }
            }}
            className="w-full bg-slate-900 text-slate-200 border border-slate-800 rounded-md py-1.5 px-3 text-xs font-semibold focus:outline-none focus:border-amber-500"
            style={{ minHeight: '36px' }}
          >
            {availablePalettesForMedium.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} {p.sourceType === 'custom' ? '★' : ''}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Multiple Palette Selection (Checkbox Row/Grid) */}
      {availablePalettesForMedium.length > 1 && (
        <div id="multiple-brands-selector" className="bg-slate-950/60 p-4 rounded-xl border border-slate-850/60 space-y-3">
          <div className="flex items-center justify-between">
            <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
              Mix and Match Multiple Brands / Palettes
            </label>
            <span className="text-[9px] bg-amber-500/10 text-amber-400 border border-amber-500/30 px-2.5 py-0.5 rounded-full font-bold">
              {activePaletteIds.length} Sets Active
            </span>
          </div>
          <p className="text-[10px] text-slate-500 leading-normal">
            Select additional color sets of the same medium to expand the matching pool. The algorithm will suggest the closest matches across all selected brands.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2 pt-1">
            {availablePalettesForMedium.map((p) => {
              const isPrimary = p.id === selectedPaletteId;
              const isChecked = activePaletteIds.includes(p.id);

              return (
                <label
                  key={p.id}
                  className={`flex items-center gap-2 p-2.5 rounded-lg border cursor-pointer select-none transition ${
                    isPrimary
                      ? 'bg-amber-500/10 border-amber-500/30 text-amber-400 font-bold'
                      : isChecked
                      ? 'bg-slate-900 border-slate-800 text-slate-200'
                      : 'bg-slate-950 border-slate-900 text-slate-400 hover:text-slate-300 hover:bg-slate-900/40'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={isChecked}
                    disabled={isPrimary}
                    onChange={() => {
                      if (isPrimary) return;
                      setSelectedPaletteIds((prev) => {
                        if (prev.includes(p.id)) {
                          return prev.filter((id) => id !== p.id);
                        } else {
                          return [...prev, p.id];
                        }
                      });
                    }}
                    className="rounded border-slate-800 bg-slate-900 text-amber-500 focus:ring-amber-500 focus:ring-offset-slate-950 h-4 w-4 cursor-pointer accent-amber-500"
                  />
                  <span className="text-[11px] truncate flex-1" title={p.name}>
                    {p.name} {p.sourceType === 'custom' ? '★' : ''}
                  </span>
                  {isPrimary && (
                    <span className="text-[8px] bg-amber-500 text-slate-950 px-1 py-0.5 rounded font-black uppercase tracking-wider shrink-0 scale-90">
                      Primary
                    </span>
                  )}
                </label>
              );
            })}
          </div>
        </div>
      )}

      {/* Extracted Colors Grid */}
      <div className="space-y-2.5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800/40 pb-2">
          <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
            Select Color Layer to Solo & Customize
          </p>
          <div className="flex items-center gap-2">
            <button
              onClick={() => {
                // Build matchable colors from combined base & mixed colors
                const matchableMixedColors = combinedMixedColors.map((mc) => ({
                  id: mc.id,
                  name: mc.name,
                  hex: mc.hex,
                  notes: mc.notes,
                  isMixedColor: true,
                  recipe: mc.recipe,
                  paletteName: mc.paletteName,
                  paletteId: mc.paletteId,
                }));

                const allMatchableColors = [
                  ...combinedBaseColors.map(bc => ({ ...bc, isMixedColor: false })),
                  ...matchableMixedColors,
                ];

                if (allMatchableColors.length > 0) {
                  const matchedHexes = centroids.map((centroid) => {
                    const match = findClosestPaletteColor(centroid, allMatchableColors);
                    return match ? match.closestColor.hex : rgbToHex(labToRgb(centroid));
                  });
                  if (onMatchAllToSuggestions) {
                    onMatchAllToSuggestions(matchedHexes);
                  }
                }
              }}
              disabled={combinedBaseColors.length === 0}
              className="text-[10px] bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold px-2.5 py-1 rounded transition disabled:opacity-30 disabled:pointer-events-none flex items-center gap-1 cursor-pointer shrink-0"
              title="Apply closest suggestions to all layers at once"
            >
              <Sparkles className="w-3 h-3" />
              Match All
            </button>
            <button
              onClick={() => {
                if (onResetAllToDefault) onResetAllToDefault();
              }}
              className="text-[10px] bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-slate-100 border border-slate-800 px-2.5 py-1 rounded transition flex items-center gap-1 cursor-pointer shrink-0 font-bold"
              title="Reset all layer colors to default posterized reference"
            >
              Reset All
            </button>
          </div>
        </div>
        <div className="grid grid-cols-5 sm:grid-cols-8 md:grid-cols-10 gap-2">
          {centroids.map((centroid, idx) => {
            const defaultHex = (defaultHexes && defaultHexes[idx]) || rgbToHex(labToRgb(centroid));
            const currentHex = (activeOverrides && activeOverrides[idx]) || defaultHex;
            const isSelected = activeIndex === idx;
            const isLayerChanged = currentHex.toLowerCase() !== defaultHex.toLowerCase();

            return (
              <button
                key={idx}
                onClick={() => onSelectColorIndex(isSelected ? null : idx)}
                className={`group relative rounded-lg aspect-square p-0.5 border-2 transition-all duration-200 hover:scale-105 ${
                  isSelected ? 'border-amber-500 ring-2 ring-amber-500/20' : 'border-slate-850 hover:border-slate-600'
                }`}
                style={{ backgroundColor: currentHex, minHeight: '40px' }}
                title={`Layer ${idx + 1}: ${currentHex}`}
              >
                {isSelected && (
                  <span className="absolute -top-1 -right-1 flex h-3 w-3">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75"></span>
                    <span className="relative inline-flex rounded-full h-3 w-3 bg-amber-500"></span>
                  </span>
                )}
                {isLayerChanged && (
                  <span 
                    className="absolute top-1 left-1 w-2 h-2 bg-amber-400 rounded-full border border-slate-950 animate-pulse shadow-sm" 
                    title="Custom modified color"
                  />
                )}
                <span
                  className="absolute bottom-1 right-1 px-1 py-0.5 text-[8px] font-bold bg-slate-950/80 rounded leading-none"
                  style={{
                    color: centroid.l > 60 ? '#0f172a' : '#f8fafc',
                    backgroundColor: centroid.l > 60 ? 'rgba(255,255,255,0.7)' : 'rgba(0,0,0,0.6)',
                  }}
                >
                  {idx + 1}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Target Color & Recipe Generator */}
      <div className="border-t border-slate-800 pt-5 space-y-4">
        <div className="flex items-center gap-2">
          <Beaker className="w-4 h-4 text-amber-500" />
          <h4 className="text-xs font-bold text-slate-300 uppercase tracking-wider">Color Recommendation Guide</h4>
        </div>

        {activeCentroid && matchResult ? (
          <div className="bg-slate-950 rounded-xl p-4 border border-slate-800/60 space-y-4 animate-fadeIn text-slate-200">
            {/* Target vs Closest Brand color */}
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-slate-850 pb-3">
              <div className="flex items-start gap-3">
                {/* Clickable color picker area */}
                <label className="relative cursor-pointer group shrink-0">
                  <span
                    className="w-11 h-11 rounded-lg border-2 border-slate-750 block shadow-inner transition group-hover:border-amber-500"
                    style={{ backgroundColor: (activeOverrides && activeIndex !== null && activeOverrides[activeIndex]) || rgbToHex(labToRgb(activeCentroid)) }}
                    title="Click to customize this layer's color"
                  ></span>
                  <input
                    type="color"
                    value={(activeOverrides && activeIndex !== null && activeOverrides[activeIndex]) || rgbToHex(labToRgb(activeCentroid))}
                    onChange={(e) => {
                      if (onChangeOverrideColor && activeIndex !== null) {
                        onChangeOverrideColor(activeIndex, e.target.value);
                      }
                    }}
                    className="absolute inset-0 opacity-0 w-full h-full cursor-pointer"
                  />
                  {/* Subtle edit edit overlay */}
                  <span className="absolute bottom-0 right-0 bg-slate-900/90 text-[8px] text-slate-400 px-1 py-0.5 rounded border border-slate-800 scale-90 opacity-0 group-hover:opacity-100 transition-opacity font-semibold">
                    Edit
                  </span>
                </label>
                <div>
                  <h5 className="text-xs font-bold text-slate-300">Layer {activeIndex! + 1} Color</h5>
                  <p className="text-[10px] text-slate-500 font-mono mt-0.5">
                    HEX: <span className="text-slate-300 font-semibold">{((activeOverrides && activeIndex !== null && activeOverrides[activeIndex]) || rgbToHex(labToRgb(activeCentroid))).toUpperCase()}</span>
                  </p>
                  
                  {/* Single layer action buttons */}
                  <div className="flex items-center gap-1.5 mt-1.5">
                    {/* Reset button - only shown if changed */}
                    {activeIndex !== null && defaultHexes && activeOverrides && activeOverrides[activeIndex] !== defaultHexes[activeIndex] && (
                      <button
                        onClick={() => {
                          if (onResetSingleToDefault && activeIndex !== null) {
                            onResetSingleToDefault(activeIndex);
                          }
                        }}
                        className="text-[9px] bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-slate-200 border border-slate-800 rounded px-2 py-0.5 font-bold transition flex items-center gap-1 cursor-pointer"
                        title="Reset this layer to its default posterized color"
                      >
                        Reset Default
                      </button>
                    )}
                    {/* Apply closest matched suggestion */}
                    <button
                      onClick={() => {
                        if (onChangeOverrideColor && activeIndex !== null && matchResult) {
                          onChangeOverrideColor(activeIndex, matchResult.closestColor.hex);
                        }
                      }}
                      className="text-[9px] bg-amber-500/15 hover:bg-amber-500/25 text-amber-400 hover:text-amber-300 border border-amber-500/30 rounded px-2 py-0.5 font-bold transition cursor-pointer"
                      title="Set this layer color to the closest recommended color from suggestions"
                    >
                      Apply Match
                    </button>
                  </div>
                </div>
              </div>

              {/* Nearest color match result */}
              <div className="flex items-center gap-3 bg-slate-900/60 px-3.5 py-2.5 rounded-lg border border-slate-850">
                <span
                  className="w-9 h-9 rounded border border-slate-750 block shrink-0"
                  style={{ backgroundColor: matchResult.closestColor.hex }}
                  title="Closest color in selected palettes"
                ></span>
                <div>
                  <div className="flex items-center gap-2">
                    <h5 className="text-xs font-bold text-slate-200">{matchResult.closestColor.name}</h5>
                    <span className={`text-[8px] font-black uppercase px-1.5 py-0.5 rounded shrink-0 ${
                      (matchResult.closestColor as any).isMixedColor
                        ? 'bg-purple-500/15 text-purple-400 border border-purple-500/35'
                        : 'bg-blue-500/15 text-blue-400 border border-blue-500/35'
                    }`}>
                      {(matchResult.closestColor as any).isMixedColor ? 'Mixed Color' : 'Base Color'}
                    </span>
                  </div>
                  {/* Show palette source brand */}
                  <p className="text-[9px] text-slate-400 mt-0.5">
                    Brand: <span className="text-amber-400 font-semibold">{(matchResult.closestColor as any).paletteName || activePalette.name}</span>
                  </p>
                  <div className="flex items-center gap-1.5 mt-1">
                    <span className={`text-[8px] font-black uppercase px-1.5 py-0.5 rounded ${
                      matchResult.matchQuality === 'Exact' || matchResult.matchQuality === 'Very Close'
                        ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                        : 'bg-amber-500/10 text-amber-400 border border-amber-500/20'
                    }`}>
                      {matchResult.matchQuality} Match
                    </span>
                    <span className="text-[8px] text-slate-500 font-bold">
                      ΔE {matchResult.distance.toFixed(1)}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* RECIPE RENDERER based on strategy type */}
            {recipeResult?.recipeType === 'mixed_recipe' && recipeResult.mixedRecipe && (
              <div className="space-y-3 w-full">
                <p className="text-[10px] font-bold text-amber-500 uppercase tracking-wider flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" />
                  Custom Mixed Color Recipe (Layering Order)
                </p>
                <div className="space-y-3">
                  {recipeResult.mixedRecipe.ingredients.map((ing: any, i: number) => (
                    <div key={i} className="flex items-start gap-3 bg-slate-900/50 p-2.5 rounded-lg border border-slate-850">
                      <div className="flex flex-col items-center gap-1 shrink-0">
                        <span className="text-[10px] bg-slate-950 border border-slate-800 text-slate-400 w-5 h-5 flex items-center justify-center rounded-full font-bold">
                          {ing.order !== undefined ? ing.order : (i + 1)}
                        </span>
                        <span
                          className="w-3.5 h-3.5 rounded-full border border-slate-700 shadow-inner"
                          style={{ backgroundColor: ing.hex }}
                        ></span>
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex flex-col min-w-0">
                            <h6 className="text-xs font-bold text-slate-200 truncate">{ing.name}</h6>
                            {ing.paletteName && (
                              <span className="text-[9px] text-slate-500 font-medium truncate">
                                Brand: {ing.paletteName}
                              </span>
                            )}
                          </div>
                          <span className="text-xs font-bold text-amber-400 shrink-0">{ing.percentage}%</span>
                        </div>
                        {/* Progress Bar */}
                        <div className="w-full bg-slate-950 rounded-full h-1.5 overflow-hidden border border-slate-850/40 mt-1.5">
                          <div
                            className="h-full rounded-full transition-all duration-300"
                            style={{ width: `${ing.percentage}%`, backgroundColor: ing.hex }}
                          ></div>
                        </div>
                      </div>
                    </div>
                  ))}

                  {recipeResult.mixedRecipe.notes && (
                    <div className="text-[10px] text-slate-400 bg-slate-900 p-2.5 rounded-lg border border-slate-850/60 leading-relaxed italic">
                      <span className="font-bold text-amber-500 not-italic block uppercase text-[8px] tracking-wider mb-0.5">Application Notes:</span>
                      {recipeResult.mixedRecipe.notes}
                    </div>
                  )}
                </div>
              </div>
            )}

            {recipeResult?.recipeType === 'mixing' && recipeResult.mixRecipe && (
              <div className="space-y-3">
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                  Suggested Mixture (Subtractive Paint Mix)
                </p>
                <div className="space-y-3">
                  {recipeResult.mixRecipe.ingredients.map((ing: any, i: number) => (
                    <div key={i} className="space-y-1">
                      <div className="flex justify-between items-start text-xs font-semibold gap-2">
                        <span className="flex items-start gap-2 text-slate-200 min-w-0">
                          <span
                            className="w-3 h-3 rounded-full border border-slate-700 shadow-inner mt-0.5 shrink-0"
                            style={{ backgroundColor: ing.hex }}
                          ></span>
                          <span className="truncate">
                            {ing.name}
                            {ing.paletteName && (
                              <span className="text-[9px] text-slate-500 font-medium block">
                                Brand: {ing.paletteName}
                              </span>
                            )}
                          </span>
                        </span>
                        <span className="text-amber-400 font-bold shrink-0">{ing.percentage}%</span>
                      </div>
                      <div className="w-full bg-slate-900 rounded-full h-1.5 overflow-hidden border border-slate-800/40">
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{ width: `${ing.percentage}%`, backgroundColor: ing.hex }}
                        ></div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {recipeResult?.recipeType === 'layering' && recipeResult.layeringRecipe && (
              <div className="space-y-3">
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                  Dry Layering Order (Non-Mixing Media)
                </p>
                <div className="space-y-3">
                  {recipeResult.layeringRecipe.steps.map((step: any, i: number) => (
                    <div key={i} className="flex items-start gap-3 bg-slate-900/50 p-2 rounded-lg border border-slate-850">
                      <div className="flex flex-col items-center gap-1">
                        <span className="text-[10px] bg-slate-950 border border-slate-800 text-slate-400 w-5 h-5 flex items-center justify-center rounded-full font-bold">
                          {i + 1}
                        </span>
                        <span
                          className="w-3 h-3 rounded-full border border-slate-700"
                          style={{ backgroundColor: step.hex }}
                        ></span>
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex flex-col min-w-0">
                            <h6 className="text-xs font-bold text-slate-200 truncate">{step.colorName}</h6>
                            {step.paletteName && (
                              <span className="text-[9px] text-slate-500 font-medium truncate">
                                Brand: {step.paletteName}
                              </span>
                            )}
                          </div>
                          <span className="text-[8px] font-black uppercase bg-amber-500/10 text-amber-400 border border-amber-500/20 px-1.5 py-0.5 rounded shrink-0">
                            {step.pressure} Pressure
                          </span>
                        </div>
                        <p className="text-[10px] text-slate-400 mt-1">{step.purpose}</p>
                      </div>
                    </div>
                  ))}

                  {recipeResult.layeringRecipe.blendMethod && (
                    <div className="text-[10px] text-slate-400 bg-slate-900 p-2.5 rounded-lg border border-slate-850/60 leading-relaxed italic">
                      <span className="font-bold text-amber-500 not-italic block uppercase text-[8px] tracking-wider mb-0.5">Blend Recommendation:</span>
                      {recipeResult.layeringRecipe.blendMethod}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Strategy / Match Info footnote */}
            <div className="flex justify-between items-center pt-2 text-[10px] text-slate-500 font-medium border-t border-slate-850/40">
              <span>Matching Space: Perceptual LAB</span>
              <span>Proximity: {recipeResult?.recipeType === 'mixing' ? 'Wet Subtractive' : 'Dry Layering'}</span>
            </div>
          </div>
        ) : (
          <div className="text-center py-6 bg-slate-950/40 border border-dashed border-slate-850 rounded-xl">
            <HelpCircle className="w-6 h-6 text-slate-600 mx-auto mb-2" />
            <p className="text-xs text-slate-500 max-w-xs mx-auto">
              Select a specific layer color above to load accurate physical mixing percentages or dry pencil/marker overlay steps!
            </p>
          </div>
        )}
      </div>

      {/* CUSTOM PALETTE MANAGER MODAL LAYER */}
      {showManager && (
        <PaletteManager
          customPalettes={customPalettes}
          onPalettesChange={onPalettesChange}
          selectedPaletteId={selectedPaletteId}
          onSelectPalette={onSelectPaletteId}
          onClose={() => setShowManager(false)}
        />
      )}
    </div>
  );
}
