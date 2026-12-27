/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useRef, useEffect } from 'react';
import {
  Plus,
  Trash2,
  Download,
  Upload as UploadIcon,
  Copy,
  Edit2,
  Save,
  Check,
  Grid,
  Sparkles,
  HelpCircle,
  FolderOpen,
  X,
  ChevronUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { UnifiedPalette, PaletteColor, ArtMedium, ART_MEDIA, PaletteSourceType, MixedColor, RecipeIngredient } from '../types/palette';
import { BUILT_IN_PALETTES } from '../data/defaultPalettes';
import { rgbToHex, hexToRgb, rgbToLab, deltaE } from '../utils/image';
import { extractSwatchPalette, Swatch, Point } from '../utils/swatchExtractor';
import { normalizePalette, estimateMixedColor, generateColorId } from '../utils/paletteUtils';
import { Beaker } from 'lucide-react';

function hexToHsl(hexStr: string): { h: number; s: number; l: number } {
  let cleaned = hexStr.replace(/^#/, '');
  if (cleaned.length === 3) {
    cleaned = cleaned[0] + cleaned[0] + cleaned[1] + cleaned[1] + cleaned[2] + cleaned[2];
  }
  const r = parseInt(cleaned.substring(0, 2), 16) / 255;
  const g = parseInt(cleaned.substring(2, 4), 16) / 255;
  const b = parseInt(cleaned.substring(4, 6), 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }

  return {
    h: Math.round(h * 360),
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

function hslToHex(h: number, s: number, l: number): string {
  s /= 100;
  l /= 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const val = l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return Math.round(255 * val);
  };
  const toHex = (x: number) => {
    const hex = x.toString(16);
    return hex.length === 1 ? '0' + hex : hex;
  };
  return `#${toHex(f(0))}${toHex(f(8))}${toHex(f(4))}`;
}

function getHarmonyLegs(
  h: number,
  s: number,
  l: number,
  type: 'complementary' | 'analogous' | 'triadic' | 'split' | 'square' | 'monochromatic'
): Array<{ name: string; h: number; s: number; l: number; angleOffset: number }> {
  switch (type) {
    case 'complementary':
      return [
        { name: 'Complementary Target', h: (h + 180) % 360, s, l, angleOffset: 180 }
      ];
    case 'analogous':
      return [
        { name: 'Analogous (Left)', h: (h - 30 + 360) % 360, s, l, angleOffset: -30 },
        { name: 'Analogous (Right)', h: (h + 30) % 360, s, l, angleOffset: 30 }
      ];
    case 'triadic':
      return [
        { name: 'Triadic (Left)', h: (h + 120) % 360, s, l, angleOffset: 120 },
        { name: 'Triadic (Right)', h: (h + 240) % 360, s, l, angleOffset: 240 }
      ];
    case 'split':
      return [
        { name: 'Split-Complement (Left)', h: (h + 150) % 360, s, l, angleOffset: 150 },
        { name: 'Split-Complement (Right)', h: (h + 210) % 360, s, l, angleOffset: 210 }
      ];
    case 'square':
      return [
        { name: 'Square Step 1 (90°)', h: (h + 90) % 360, s, l, angleOffset: 90 },
        { name: 'Square Step 2 (180°)', h: (h + 180) % 360, s, l, angleOffset: 180 },
        { name: 'Square Step 3 (270°)', h: (h + 270) % 360, s, l, angleOffset: 270 }
      ];
    case 'monochromatic':
      return [
        { name: 'Shade (Deep)', h, s: Math.max(15, Math.round(s * 1.1)), l: Math.max(12, Math.round(l * 0.5)), angleOffset: 0 },
        { name: 'Tone (Muted)', h, s: Math.max(10, Math.round(s * 0.45)), l, angleOffset: 0 },
        { name: 'Tint (Luminous)', h, s: Math.max(15, Math.round(s * 0.8)), l: Math.min(95, Math.round(l + (100 - l) * 0.45)), angleOffset: 0 }
      ];
    default:
      return [];
  }
}

interface PaletteManagerProps {
  customPalettes: UnifiedPalette[];
  onPalettesChange: (palettes: UnifiedPalette[]) => void;
  selectedPaletteId: string;
  onSelectPalette: (id: string) => void;
  onClose: () => void;
}

export default function PaletteManager({
  customPalettes,
  onPalettesChange,
  selectedPaletteId,
  onSelectPalette,
  onClose,
}: PaletteManagerProps) {
  // Navigation
  const [activeSubTab, setActiveSubTab] = useState<'create' | 'photo' | 'wheel'>('create');
  
  // Palette State
  const [paletteName, setPaletteName] = useState('My Portrait Palette');
  const [medium, setMedium] = useState<ArtMedium>('acrylic');
  const [brand, setBrand] = useState('Custom Brand');
  const [colors, setColors] = useState<PaletteColor[]>([
    { name: 'Peach Base', hex: '#ffccaa', notes: 'Flesh underpainting' },
    { name: 'Raw Umber', hex: '#5c4033', notes: 'Deep shadow mass' },
  ]);
  const [editingPaletteId, setEditingPaletteId] = useState<string | null>(null);

  // Color editor state
  const [newColorName, setNewColorName] = useState('');
  const [newColorHex, setNewColorHex] = useState('#e11d48');
  const [newColorNotes, setNewColorNotes] = useState('');

  // Swatch Card photo detection state
  const [swatchPhoto, setSwatchPhoto] = useState<string | null>(null);
  const [gridRows, setGridRows] = useState(3);
  const [gridCols, setGridCols] = useState(4);
  const [gridInsetX, setGridInsetX] = useState(10); // Default 10% horizontal margin
  const [gridInsetY, setGridInsetY] = useState(10); // Default 10% vertical margin
  const [extractedDrafts, setExtractedDrafts] = useState<PaletteColor[]>([]);
  const [isPhotoSelected, setIsPhotoSelected] = useState(false);

  // Advanced Computer Vision Swatch Extractor State
  const [swatches, setSwatches] = useState<Swatch[]>([]);
  const [borderRemovalPct, setBorderRemovalPct] = useState(10); // Shrink 10% inward
  const [sobelThreshold, setSobelThreshold] = useState(25); // Edge threshold (5-100)
  const [isDebugMode, setIsDebugMode] = useState(true); // Draw overlays
  const [isAddingSwatch, setIsAddingSwatch] = useState(false); // Draw dragging box to add
  const [activeDrag, setActiveDrag] = useState<{ swatchIdx: number; cornerIdx: number } | null>(null);
  const [newSwatchStart, setNewSwatchStart] = useState<Point | null>(null);
  const [newSwatchCurrent, setNewSwatchCurrent] = useState<Point | null>(null);
  const [processingTime, setProcessingTime] = useState<number | null>(null);
  const [extractionWarnings, setExtractionWarnings] = useState<string[]>([]);

  // Mobile precision helper states
  const [selectedSwatchIdx, setSelectedSwatchIdx] = useState<number | null>(null);
  const [activeNudgeCornerIdx, setActiveNudgeNudgeCornerIdx] = useState<number | null>(null); // null means move entire box, 0-3 for corner indices
  const [nudgeStep, setNudgeStep] = useState<number>(2);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);

  // File import ref
  const importInputRef = useRef<HTMLInputElement>(null);
  const workspaceRef = useRef<HTMLDivElement | null>(null);

  // Custom notification & confirmation dialog states
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' | 'info' } | null>(null);

  // Mixed Color Editor states
  const [editingMixedColorId, setEditingMixedColorId] = useState<string | null>(null);
  const [mixedColorName, setMixedColorName] = useState('');
  const [mixedColorHex, setMixedColorHex] = useState('#c89a7a');
  const [mixedColorNotes, setMixedColorNotes] = useState('');
  const [recipeItems, setRecipeItems] = useState<RecipeIngredient[]>([]);

  // Current ingredient being edited/selected to add
  const [selectedBaseColorId, setSelectedBaseColorId] = useState('');
  const [ingredientPercentage, setIngredientPercentage] = useState<number>(30);
  const [ingredientOrder, setIngredientOrder] = useState<number>(1);

  // Parent palette mixedColors list
  const [mixedColors, setMixedColors] = useState<MixedColor[]>([]);

  // Base colors source palette for swatch extraction recipes
  const [extractorBaseSourcePaletteId, setExtractorBaseSourcePaletteId] = useState<string>('current');

  // Extractor mode: 'base_sheet' for base color extraction, 'mixed_sheet' for mixed color extraction
  const [extractorMode, setExtractorMode] = useState<'base_sheet' | 'mixed_sheet'>('base_sheet');

  // Color Wheel & Theory States
  const [wheelSourceType, setWheelSourceType] = useState<'base' | 'mixed' | 'all'>('all');
  const [selectedWheelColor, setSelectedWheelColor] = useState<{
    id: string;
    name: string;
    hex: string;
    notes?: string;
    type: 'base' | 'mixed';
  } | null>(null);
  const [selectedHarmony, setSelectedHarmony] = useState<'complementary' | 'analogous' | 'triadic' | 'split' | 'square' | 'monochromatic'>('complementary');
  const [showHarmonyOverlay, setShowHarmonyOverlay] = useState<boolean>(true);

  // Automatically select first base color when list loads or changes
  useEffect(() => {
    if (colors.length > 0 && (!selectedBaseColorId || !colors.some(c => c.id === selectedBaseColorId))) {
      setSelectedBaseColorId(colors[0].id || '');
    }
  }, [colors, selectedBaseColorId]);

  // Update mixed color preview estimate whenever recipe items change
  useEffect(() => {
    if (recipeItems.length > 0) {
      const estimated = estimateMixedColor(recipeItems, colors);
      setMixedColorHex(estimated);
    }
  }, [recipeItems, colors]);

  const handleSaveMixedColor = () => {
    if (!mixedColorName.trim()) {
      alert('Please enter a name for the mixed color.');
      return;
    }

    if (recipeItems.length === 0) {
      alert('Please add at least one color to the recipe.');
      return;
    }

    // Check for unknown color IDs
    const hasUnknown = recipeItems.some(item => !colors.some(bc => bc.id === item.colorId));
    if (hasUnknown) {
      alert('The recipe contains unknown base colors. Please remove or fix them.');
      return;
    }

    // Check for duplicate IDs in the same recipe
    const colorIds = recipeItems.map(item => item.colorId);
    const hasDuplicates = new Set(colorIds).size !== colorIds.length;
    if (hasDuplicates) {
      alert('Duplicate colors are not allowed in the same recipe.');
      return;
    }

    // Check percentages total exactly 100%
    const totalPercentage = recipeItems.reduce((sum, item) => sum + item.percentage, 0);
    if (totalPercentage !== 100) {
      alert('Recipe percentages must total exactly 100%');
      return;
    }

    const newMix: MixedColor = {
      id: editingMixedColorId || `mix-${Date.now()}`,
      name: mixedColorName,
      hex: mixedColorHex,
      notes: mixedColorNotes,
      recipe: recipeItems.map((item, idx) => ({
        ...item,
        order: item.order || (idx + 1)
      }))
    };

    if (editingMixedColorId) {
      setMixedColors(mixedColors.map(mc => mc.id === editingMixedColorId ? newMix : mc));
      showToast(`Mixed color "${mixedColorName}" updated.`, 'success');
    } else {
      setMixedColors([...mixedColors, newMix]);
      showToast(`Mixed color "${mixedColorName}" added.`, 'success');
    }

    // Reset mixed color form
    setEditingMixedColorId(null);
    setMixedColorName('');
    setMixedColorHex('#c89a7a');
    setMixedColorNotes('');
    setRecipeItems([]);
  };

  const showToast = (message: string, type: 'success' | 'error' | 'info' = 'success') => {
    setToast({ message, type });
  };

  // Auto-hide toast notification
  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => {
        setToast(null);
      }, 4000);
      return () => clearTimeout(timer);
    }
  }, [toast]);

  // Create or update palette
  const handleSavePalette = () => {
    if (colors.length === 0) {
      showToast('Please add at least one color to your palette.', 'error');
      return;
    }

    const normalizedColors = colors.map((c, idx) => ({
      ...c,
      id: c.id || generateColorId(c.name, c.hex, idx),
    }));

    let updated: UnifiedPalette[];
    if (editingPaletteId) {
      updated = customPalettes.map((p) => {
        if (p.id === editingPaletteId) {
          return {
            ...p,
            name: paletteName,
            medium,
            brand,
            colors: normalizedColors,
            version: 2,
            baseColors: normalizedColors,
            mixedColors,
          };
        }
        return p;
      });
      onPalettesChange(updated);
      showToast(`Palette "${paletteName}" successfully updated!`, 'success');
      setEditingPaletteId(null);
    } else {
      const newPalette: UnifiedPalette = {
        id: `custom-${Date.now()}`,
        name: paletteName,
        medium,
        brand,
        sourceType: 'custom',
        colors: normalizedColors,
        version: 2,
        baseColors: normalizedColors,
        mixedColors,
      };

      updated = [...customPalettes, newPalette];
      onPalettesChange(updated);
      onSelectPalette(newPalette.id);
      showToast(`Palette "${paletteName}" successfully saved to your workspace!`, 'success');
    }

    // Reset fields
    setPaletteName('My Creative Palette');
    setMedium('acrylic');
    setBrand('Custom Brand');
    setColors([]);
    setMixedColors([]);
  };

  const handleCancelEdit = () => {
    setEditingPaletteId(null);
    setPaletteName('My Creative Palette');
    setMedium('acrylic');
    setBrand('Custom Brand');
    setColors([]);
    setMixedColors([]);
  };

  const handleStartEdit = (palette: UnifiedPalette) => {
    const normalized = normalizePalette(palette);
    setEditingPaletteId(normalized.id);
    setPaletteName(normalized.name);
    setMedium(normalized.medium);
    setBrand(normalized.brand);
    setColors([...(normalized.baseColors || [])]);
    setMixedColors([...(normalized.mixedColors || [])]);
    setActiveSubTab('create');

    // Smooth scroll to top of workspace so user immediately sees the edit form
    if (workspaceRef.current) {
      workspaceRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  // Import JSON Palette
  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const raw = JSON.parse(event.target?.result as string);
        if (!raw.name || !raw.medium || (!Array.isArray(raw.colors) && !Array.isArray(raw.baseColors))) {
          throw new Error('Missing required custom palette fields.');
        }

        const rawColors = raw.baseColors || raw.colors || [];
        const baseColorsWithIds = rawColors.map((c: any, idx: number) => ({
          id: c.id || generateColorId(c.name || 'Unnamed Color', c.hex || '#000000', idx),
          name: c.name || 'Unnamed Color',
          hex: c.hex || '#000000',
          notes: c.notes || '',
        }));

        const importedRaw: UnifiedPalette = {
          id: `custom-${Date.now()}`,
          name: raw.name,
          medium: raw.medium as ArtMedium,
          brand: raw.brand || 'Imported Custom',
          sourceType: 'custom',
          version: raw.version || 2,
          colors: baseColorsWithIds,
          baseColors: baseColorsWithIds,
          mixedColors: Array.isArray(raw.mixedColors) ? raw.mixedColors.map((mc: any) => ({
            id: mc.id || `mix-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
            name: mc.name || 'Unnamed Mix',
            hex: mc.hex || '#000000',
            notes: mc.notes || '',
            recipe: Array.isArray(mc.recipe) ? mc.recipe.map((step: any) => ({
              colorId: step.colorId,
              percentage: typeof step.percentage === 'number' ? step.percentage : 0,
              order: step.order,
            })) : [],
          })) : [],
        };

        const imported = normalizePalette(importedRaw);

        const updated = [...customPalettes, imported];
        onPalettesChange(updated);
        onSelectPalette(imported.id);
        showToast(`Successfully imported palette "${imported.name}"!`, 'success');
      } catch (err: any) {
        showToast(`Invalid palette file format: ${err.message}`, 'error');
      }
    };
    reader.readAsText(file);
  };

  // Export Selected Palette as JSON
  const handleExportJson = (palette: UnifiedPalette) => {
    const normalized = normalizePalette(palette);
    const format = {
      version: 2,
      name: normalized.name,
      medium: normalized.medium,
      brand: normalized.brand,
      baseColors: (normalized.baseColors || []).map((c) => ({
        id: c.id,
        name: c.name,
        hex: c.hex,
        notes: c.notes || '',
      })),
      colors: (normalized.baseColors || []).map((c) => ({
        id: c.id,
        name: c.name,
        hex: c.hex,
        notes: c.notes || '',
      })),
      mixedColors: (normalized.mixedColors || []).map((mc) => ({
        id: mc.id,
        name: mc.name,
        hex: mc.hex,
        recipe: (mc.recipe || []).map((step) => ({
          colorId: step.colorId,
          percentage: step.percentage,
          order: step.order,
        })),
        notes: mc.notes || '',
      })),
    };

    const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(format, null, 2));
    const downloadAnchor = document.createElement('a');
    downloadAnchor.setAttribute('href', dataStr);
    downloadAnchor.setAttribute('download', `${palette.name.toLowerCase().replace(/\s+/g, '-')}-palette.json`);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
  };

  // Duplicate an existing palette
  const handleDuplicate = (palette: UnifiedPalette) => {
    const dup: UnifiedPalette = {
      ...palette,
      id: `custom-${Date.now()}`,
      name: `${palette.name} (Copy)`,
      sourceType: 'custom',
    };
    onPalettesChange([...customPalettes, dup]);
    onSelectPalette(dup.id);
  };

  // Delete a palette
  const handleDeleteTrigger = (id: string) => {
    setDeleteConfirmId(id);
  };

  const confirmDelete = () => {
    if (!deleteConfirmId) return;
    const target = customPalettes.find((p) => p.id === deleteConfirmId);
    const filtered = customPalettes.filter((p) => p.id !== deleteConfirmId);
    onPalettesChange(filtered);
    if (selectedPaletteId === deleteConfirmId) {
      onSelectPalette(BUILT_IN_PALETTES[0].id);
    }
    showToast(`Palette "${target?.name || 'Custom Palette'}" deleted successfully.`, 'info');
    setDeleteConfirmId(null);
  };

  // Helper to synchronize extracted Swatches to both base colors and mixed colors lists
  const syncSwatchesToPaletteData = (updatedSwatches: Swatch[], modeOverride?: 'base_sheet' | 'mixed_sheet') => {
    const activeMode = modeOverride || extractorMode;

    if (activeMode === 'base_sheet') {
      const baseDrafts: PaletteColor[] = updatedSwatches.map((sw) => ({
        id: sw.id,
        name: sw.id,
        hex: sw.representativeColor.hex,
        notes: `Representative base color. Variance: ${sw.profile.colorVariance}`,
      }));
      setColors(baseDrafts);
    } else {
      // Mixed mode
      // Get base colors of the connected base palette
      let baseDrafts: PaletteColor[] = [];
      if (extractorBaseSourcePaletteId === 'current') {
        baseDrafts = [...colors];
      } else {
        const p = customPalettes.find((cp) => cp.id === extractorBaseSourcePaletteId)
          || BUILT_IN_PALETTES.find((bp) => bp.id === extractorBaseSourcePaletteId);
        if (p) {
          baseDrafts = p.colors.map(c => ({...c}));
        }
      }

      // Find any external base colors referenced in recipes and ensure they are added to baseDrafts
      updatedSwatches.forEach((sw) => {
        (sw.recipe || []).forEach((r) => {
          if (!baseDrafts.some(bd => bd.id === r.colorId)) {
            // Find in selected source palette
            const p = customPalettes.find((cp) => cp.id === extractorBaseSourcePaletteId)
              || BUILT_IN_PALETTES.find((bp) => bp.id === extractorBaseSourcePaletteId);
            if (p) {
              const externalColor = p.colors.find(c => (c.id || c.name) === r.colorId);
              if (externalColor) {
                baseDrafts.push({
                  id: r.colorId,
                  name: externalColor.name || r.colorId,
                  hex: externalColor.hex,
                  notes: externalColor.notes || `Imported base color from palette: ${p.name}`,
                });
              }
            } else {
              // Fallback search across all palettes
              for (const otherP of [...customPalettes, ...BUILT_IN_PALETTES]) {
                const externalColor = otherP.colors.find(c => (c.id || c.name) === r.colorId);
                if (externalColor) {
                  baseDrafts.push({
                    id: r.colorId,
                    name: externalColor.name || r.colorId,
                    hex: externalColor.hex,
                    notes: externalColor.notes || `Imported base color from palette: ${otherP.name}`,
                  });
                  break;
                }
              }
            }
          }
        });
      });

      setColors(baseDrafts);

      // Filter out mixed swatches
      const mixedDrafts: MixedColor[] = updatedSwatches.map((sw) => ({
        id: sw.id,
        name: sw.id,
        hex: sw.representativeColor.hex,
        notes: `Extracted mix. Variance: ${sw.profile.colorVariance}`,
        recipe: (sw.recipe || []).map((r, rIdx) => ({
          colorId: r.colorId,
          percentage: r.percentage,
          order: rIdx + 1,
        })),
      }));
      setMixedColors(mixedDrafts);
    }
  };

  // 4. Create Palette From Swatch Card Photo logic (using deterministic CV pipeline)
  const handleSwatchPhotoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (ev) => {
      if (ev.target?.result && typeof ev.target.result === 'string') {
        const dataUrl = ev.target.result;
        setSwatchPhoto(dataUrl);
        setIsPhotoSelected(true);
        setSwatches([]);
        setProcessingTime(null);
        setExtractionWarnings([]);

        // Perform auto-detection when the image finishes loading
        const img = new Image();
        img.onload = () => {
          try {
            const result = extractSwatchPalette(img, {
              borderRemovalPercentage: borderRemovalPct,
              edgeThreshold: sobelThreshold,
            });
            const typedSwatches = result.swatches.map(sw => ({
              ...sw,
              type: extractorMode === 'base_sheet' ? ('base' as const) : ('mixed' as const),
              recipe: extractorMode === 'mixed_sheet' ? [] : undefined,
            }));
            setSwatches(typedSwatches);
            setProcessingTime(result.processingTime);
            setExtractionWarnings(result.warnings);

            // Synchronize colors and mixed colors
            syncSwatchesToPaletteData(typedSwatches);

            if (result.warnings.length > 0) {
              showToast(`Auto-detected ${result.swatches.length} swatches with warning(s).`, 'info');
            } else {
              showToast(`Auto-detected ${result.swatches.length} swatches in ${result.processingTime}ms!`, 'success');
            }
          } catch (err) {
            console.error(err);
            showToast('Error during auto-detection.', 'error');
          }
        };
        img.src = dataUrl;
      }
    };
    reader.readAsDataURL(file);
  };

  // Run or Re-run Swatch Extraction
  const runSwatchExtraction = (customSwList?: Swatch[]) => {
    if (!swatchPhoto) return;

    const img = new Image();
    img.onload = () => {
      try {
        const result = extractSwatchPalette(img, {
          borderRemovalPercentage: borderRemovalPct,
          edgeThreshold: sobelThreshold,
          customSwatchesOnly: customSwList, // Re-samples these custom coordinates
        });

        const typedSwatches = result.swatches.map(sw => ({
          ...sw,
          type: sw.type || (extractorMode === 'base_sheet' ? 'base' : 'mixed'),
          recipe: sw.recipe || (extractorMode === 'mixed_sheet' ? [] : undefined),
        }));
        setSwatches(typedSwatches);
        setProcessingTime(result.processingTime);
        setExtractionWarnings(result.warnings);

        // Synchronize colors and mixed colors
        syncSwatchesToPaletteData(typedSwatches);

        if (result.warnings.length > 0) {
          showToast(`Extracted ${result.swatches.length} swatches with warning(s).`, 'info');
        } else {
          showToast(`Extracted ${result.swatches.length} swatches in ${result.processingTime}ms!`, 'success');
        }
      } catch (err) {
        console.error(err);
        showToast('Error during extraction.', 'error');
      }
    };
    img.src = swatchPhoto;
  };

  const handleExtractorModeChange = (mode: 'base_sheet' | 'mixed_sheet') => {
    setExtractorMode(mode);
    const updated = swatches.map(sw => ({
      ...sw,
      type: mode === 'base_sheet' ? ('base' as const) : ('mixed' as const),
      recipe: mode === 'base_sheet' ? undefined : (sw.recipe || [])
    }));
    setSwatches(updated);
    syncSwatchesToPaletteData(updated, mode);
    showToast(`Switched to ${mode === 'base_sheet' ? 'Base Color' : 'Mixed Color'} sheet mode.`, 'info');
  };

  // Helper to convert client/viewport coordinates into intrinsic image pixel coordinates
  const getIntrinsicCoords = (clientX: number, clientY: number): Point | null => {
    if (!imageRef.current) return null;
    const rect = imageRef.current.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;

    // Scale to natural resolution
    const intrinsicX = (x / rect.width) * imageRef.current.naturalWidth;
    const intrinsicY = (y / rect.height) * imageRef.current.naturalHeight;

    return {
      x: Math.min(imageRef.current.naturalWidth, Math.max(0, Math.round(intrinsicX))),
      y: Math.min(imageRef.current.naturalHeight, Math.max(0, Math.round(intrinsicY))),
    };
  };

  // Start dragging a corner of a swatch
  const handleCornerDragStart = (swatchIdx: number, cornerIdx: number, e: React.MouseEvent<SVGElement> | React.TouchEvent<SVGElement>) => {
    e.stopPropagation();
    e.preventDefault();
    const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
    const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
    setActiveDrag({ swatchIdx, cornerIdx });
    setSelectedSwatchIdx(swatchIdx);
    setActiveNudgeNudgeCornerIdx(cornerIdx);
  };

  // Handle move events on the image container (corner dragging or new swatch creation)
  const handleContainerPointerMove = (e: React.MouseEvent<HTMLDivElement> | React.TouchEvent<HTMLDivElement>) => {
    const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
    const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
    const coords = getIntrinsicCoords(clientX, clientY);
    if (!coords) return;

    if (activeDrag !== null) {
      // Dragging a corner
      const updated = [...swatches];
      const sw = { ...updated[activeDrag.swatchIdx] };
      const updatedCorners = [...sw.corners];
      updatedCorners[activeDrag.cornerIdx] = coords;
      sw.corners = updatedCorners;

      // Update bounds
      const xs = updatedCorners.map((p) => p.x);
      const ys = updatedCorners.map((p) => p.y);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      sw.bounds = { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };

      updated[activeDrag.swatchIdx] = sw;
      setSwatches(updated);
    } else if (isAddingSwatch && newSwatchStart !== null) {
      // Creating a new swatch
      setNewSwatchCurrent(coords);
    }
  };

  // Handle pointer down on the image container (to start drawing a new swatch)
  const handleContainerPointerDown = (e: React.MouseEvent<HTMLDivElement> | React.TouchEvent<HTMLDivElement>) => {
    if (activeDrag !== null) return;

    // Deselect active swatch if tapping container/image background directly
    if (e.target === e.currentTarget || (e.target as SVGElement).tagName === 'svg' || (e.target as HTMLElement).tagName === 'IMG') {
      setSelectedSwatchIdx(null);
      setActiveNudgeNudgeCornerIdx(null);
    }

    const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
    const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
    const coords = getIntrinsicCoords(clientX, clientY);
    if (!coords) return;

    if (isAddingSwatch) {
      setNewSwatchStart(coords);
      setNewSwatchCurrent(coords);
    }
  };

  // Handle pointer up (ends dragging or drawing)
  const handleContainerPointerUp = () => {
    if (activeDrag !== null) {
      setActiveDrag(null);
      // Re-run extraction to update color for the manually adjusted swatch
      runSwatchExtraction(swatches);
    } else if (isAddingSwatch && newSwatchStart !== null && newSwatchCurrent !== null) {
      // Create new manual swatch
      const tl = { x: Math.min(newSwatchStart.x, newSwatchCurrent.x), y: Math.min(newSwatchStart.y, newSwatchCurrent.y) };
      const tr = { x: Math.max(newSwatchStart.x, newSwatchCurrent.x), y: Math.min(newSwatchStart.y, newSwatchCurrent.y) };
      const br = { x: Math.max(newSwatchStart.x, newSwatchCurrent.x), y: Math.max(newSwatchStart.y, newSwatchCurrent.y) };
      const bl = { x: Math.min(newSwatchStart.x, newSwatchCurrent.x), y: Math.max(newSwatchStart.y, newSwatchCurrent.y) };

      // Give it a sequential name
      const nextId = `Swatch ${swatches.length + 1}`;
      const newSw: Swatch = {
        id: nextId,
        corners: [tl, tr, br, bl],
        bounds: {
          x: tl.x,
          y: tl.y,
          width: tr.x - tl.x,
          height: bl.y - tl.y,
        },
        representativeColor: { rgb: [128, 128, 128], hex: '#808080', hsv: [0, 0, 50], lab: [50, 0, 0] },
        profile: {
          dominantColor: '#808080',
          averageColor: '#808080',
          medianColor: '#808080',
          lightestColor: '#808080',
          darkestColor: '#808080',
          colorVariance: 0,
        },
        type: extractorMode === 'base_sheet' ? 'base' : 'mixed',
        recipe: extractorMode === 'mixed_sheet' ? [] : undefined,
      };

      const updated = [...swatches, newSw];
      setSwatches(updated);
      setSelectedSwatchIdx(updated.length - 1);
      setActiveNudgeNudgeCornerIdx(null);
      setNewSwatchStart(null);
      setNewSwatchCurrent(null);
      setIsAddingSwatch(false);

      // Extract colors for the newly added swatch region
      runSwatchExtraction(updated);
    }
  };

  // Delete a swatch manually
  const handleDeleteSwatch = (idxToDelete: number) => {
    const updated = swatches.filter((_, idx) => idx !== idxToDelete);
    setSwatches(updated);
    if (selectedSwatchIdx === idxToDelete) {
      setSelectedSwatchIdx(null);
      setActiveNudgeNudgeCornerIdx(null);
    } else if (selectedSwatchIdx !== null && selectedSwatchIdx > idxToDelete) {
      setSelectedSwatchIdx(selectedSwatchIdx - 1);
    }
    runSwatchExtraction(updated);
    showToast('Swatch removed.', 'info');
  };

  // Precision Mobile & Keyboard Nudging controls
  const handleNudge = (dx: number, dy: number) => {
    if (selectedSwatchIdx === null || !swatches[selectedSwatchIdx]) return;

    const updated = [...swatches];
    const sw = { ...updated[selectedSwatchIdx] };
    const updatedCorners = [...sw.corners];

    if (activeNudgeCornerIdx === null) {
      // Move entire box: add dx, dy to all corners
      sw.corners = updatedCorners.map(p => ({
        x: Math.min(imageRef.current?.naturalWidth || 10000, Math.max(0, p.x + dx)),
        y: Math.min(imageRef.current?.naturalHeight || 10000, Math.max(0, p.y + dy))
      }));
    } else {
      // Move only the selected corner
      const p = updatedCorners[activeNudgeCornerIdx];
      updatedCorners[activeNudgeCornerIdx] = {
        x: Math.min(imageRef.current?.naturalWidth || 10000, Math.max(0, p.x + dx)),
        y: Math.min(imageRef.current?.naturalHeight || 10000, Math.max(0, p.y + dy))
      };
      sw.corners = updatedCorners;
    }

    // Recalculate bounds
    const xs = sw.corners.map((p) => p.x);
    const ys = sw.corners.map((p) => p.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    sw.bounds = { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };

    updated[selectedSwatchIdx] = sw;
    setSwatches(updated);
    runSwatchExtraction(updated);
  };

  const handleScaleSwatch = (factor: number) => {
    if (selectedSwatchIdx === null || !swatches[selectedSwatchIdx]) return;

    const updated = [...swatches];
    const sw = { ...updated[selectedSwatchIdx] };
    
    // Find center of the corners
    const xs = sw.corners.map(p => p.x);
    const ys = sw.corners.map(p => p.y);
    const centerX = xs.reduce((sum, val) => sum + val, 0) / 4;
    const centerY = ys.reduce((sum, val) => sum + val, 0) / 4;

    // Scale each corner relative to center
    sw.corners = sw.corners.map(p => {
      const dx = p.x - centerX;
      const dy = p.y - centerY;
      return {
        x: Math.min(imageRef.current?.naturalWidth || 10000, Math.max(0, Math.round(centerX + dx * factor))),
        y: Math.min(imageRef.current?.naturalHeight || 10000, Math.max(0, Math.round(centerY + dy * factor)))
      };
    });

    // Recalculate bounds
    const newXs = sw.corners.map((p) => p.x);
    const newYs = sw.corners.map((p) => p.y);
    const minX = Math.min(...newXs);
    const maxX = Math.max(...newXs);
    const minY = Math.min(...newYs);
    const maxY = Math.max(...newYs);
    sw.bounds = { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };

    updated[selectedSwatchIdx] = sw;
    setSwatches(updated);
    runSwatchExtraction(updated);
  };

  // Memoized lists of DisplayColor for the color theory wheel
  const wheelDisplayColors = React.useMemo(() => {
    const baseList = colors.map((c) => ({
      id: c.id || c.name,
      name: c.name,
      hex: c.hex,
      notes: c.notes,
      type: 'base' as const,
    }));
    const mixedList = mixedColors.map((c) => ({
      id: c.id,
      name: c.name,
      hex: c.hex,
      notes: c.notes,
      type: 'mixed' as const,
    }));
    return [...baseList, ...mixedList];
  }, [colors, mixedColors]);

  const findClosestColor = (targetHex: string, typeFilter: 'base' | 'mixed' | 'all') => {
    const candidates = wheelDisplayColors.filter(
      (c) => typeFilter === 'all' || c.type === typeFilter
    );
    if (candidates.length === 0) return null;

    let bestColor = candidates[0];
    let minDistance = 999999;

    try {
      const targetRgb = hexToRgb(targetHex);
      const targetLab = rgbToLab(targetRgb);

      candidates.forEach((cand) => {
        const candRgb = hexToRgb(cand.hex);
        const candLab = rgbToLab(candRgb);
        const dist = deltaE(targetLab, candLab);
        if (dist < minDistance) {
          minDistance = dist;
          bestColor = cand;
        }
      });
    } catch (e) {
      console.error('Error calculating DeltaE: ', e);
    }

    return { color: bestColor, distance: minDistance };
  };

  const handleAddTheoryColor = (name: string, hex: string) => {
    const newId = generateColorId(name, hex, colors.length);
    setColors([...colors, { id: newId, name, hex, notes: 'Added via Color Theory Wheel' }]);
    showToast(`"${name}" appended to your palette list!`, 'success');
  };

  const activeHsl = selectedWheelColor ? hexToHsl(selectedWheelColor.hex) : { h: 0, s: 0, l: 0 };

  return (
    <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-4 z-[60] overflow-y-auto">
      {/* Toast notifications */}
      {toast && (
        <div className="fixed top-6 right-6 z-[70] flex items-center gap-3 bg-slate-950 border border-slate-800 text-xs font-bold text-slate-200 px-4 py-3 rounded-xl shadow-2xl animate-in fade-in slide-in-from-top-4 duration-300">
          <div className={`w-2.5 h-2.5 rounded-full ${
            toast.type === 'success' ? 'bg-emerald-500 shadow-lg shadow-emerald-500/50' :
            toast.type === 'error' ? 'bg-red-500 shadow-lg shadow-red-500/50' :
            'bg-amber-500 shadow-lg shadow-amber-500/50'
          }`} />
          <span>{toast.message}</span>
          <button onClick={() => setToast(null)} className="ml-2 text-slate-500 hover:text-slate-300">
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Delete Confirmation Dialog */}
      {deleteConfirmId && (() => {
        const target = customPalettes.find(p => p.id === deleteConfirmId);
        return (
          <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-4 z-[70]">
            <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-sm w-full shadow-2xl overflow-hidden p-6 text-center space-y-4 animate-in zoom-in-95 duration-200">
              <div className="mx-auto w-12 h-12 bg-red-500/10 text-red-500 rounded-full flex items-center justify-center">
                <Trash2 className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <h4 className="font-bold text-sm text-slate-100 uppercase tracking-tight">Delete Custom Palette?</h4>
                <p className="text-xs text-slate-400">
                  Are you sure you want to delete <span className="text-slate-200 font-semibold">"{target?.name}"</span>? This action cannot be undone.
                </p>
              </div>
              <div className="flex gap-3 pt-2">
                <button
                  onClick={() => setDeleteConfirmId(null)}
                  className="flex-1 py-2.5 bg-slate-950 hover:bg-slate-850 text-slate-400 hover:text-white border border-slate-800 font-bold rounded-lg text-xs transition animate-none"
                  style={{ minHeight: '44px' }}
                >
                  Cancel
                </button>
                <button
                  onClick={confirmDelete}
                  className="flex-1 py-2.5 bg-red-500 hover:bg-red-600 text-white font-bold rounded-lg text-xs transition shadow-lg shadow-red-500/10"
                  style={{ minHeight: '44px' }}
                >
                  Yes, Delete
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-4xl w-full shadow-2xl overflow-hidden flex flex-col my-8 max-h-[90vh]">
        
        {/* Header bar */}
        <div className="bg-slate-950 px-6 py-4 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-amber-500/10 text-amber-500 rounded-lg">
              <Grid className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-black text-slate-100 uppercase tracking-tight">Studio Palette Manager</h3>
              <p className="text-[10px] text-slate-500 font-medium">Custom swatches, photo color dropper, and JSON share formats</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-slate-100 bg-slate-900 hover:bg-slate-800 border border-slate-800 rounded-full transition"
            style={{ minHeight: '36px', minWidth: '36px' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tab Selection */}
        <div className="flex bg-slate-950/60 border-b border-slate-800/80 px-6 pt-1 shrink-0">
          <button
            onClick={() => setActiveSubTab('create')}
            className={`pb-3 text-xs font-bold border-b-2 transition-all mr-6 ${
              activeSubTab === 'create'
                ? 'border-amber-500 text-amber-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
            style={{ minHeight: '44px' }}
          >
            Manual Custom Palette
          </button>
          <button
            onClick={() => setActiveSubTab('photo')}
            className={`pb-3 text-xs font-bold border-b-2 transition-all mr-6 ${
              activeSubTab === 'photo'
                ? 'border-amber-500 text-amber-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
            style={{ minHeight: '44px' }}
          >
            Swatch Card Photo Extractor
          </button>
          <button
            onClick={() => setActiveSubTab('wheel')}
            className={`pb-3 text-xs font-bold border-b-2 transition-all ${
              activeSubTab === 'wheel'
                ? 'border-amber-500 text-amber-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
            style={{ minHeight: '44px' }}
          >
            Color Wheel & Harmonies
          </button>
        </div>

        {/* Scrollable Workspace Body */}
        <div ref={workspaceRef} className="flex-1 overflow-y-auto p-6 space-y-8 min-h-[300px]">
          
          {/* TAB 1: MANUAL WORKSPACE */}
          {activeSubTab === 'create' && (
            <div className="space-y-6">
              {editingPaletteId && (
                <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-4 flex items-center justify-between text-xs text-amber-400">
                  <div className="flex items-center gap-3">
                    <div className="p-2 bg-amber-500/20 text-amber-500 rounded-lg">
                      <Sparkles className="w-4 h-4" />
                    </div>
                    <div>
                      <p className="font-bold text-sm text-slate-200">Currently Editing Palette</p>
                      <p className="text-slate-400 mt-0.5">
                        You are modifying "<span className="text-amber-400 font-semibold">{paletteName}</span>". Save or cancel your changes below.
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={handleCancelEdit}
                    className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 font-bold rounded-lg text-xs transition"
                    style={{ minHeight: '36px' }}
                  >
                    Cancel Edit
                  </button>
                </div>
              )}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-8">
              
              {/* Left Form: Palette Info */}
              <div className="md:col-span-5 space-y-6">
                <div className="bg-slate-950 p-5 rounded-xl border border-slate-850 space-y-4">
                  <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider">
                    {editingPaletteId ? 'Edit Palette Details' : 'Palette Details'}
                  </h4>

                  {/* Name */}
                  <div className="space-y-1">
                    <label className="text-[10px] text-slate-400 font-bold uppercase">Palette Title</label>
                    <input
                      type="text"
                      value={paletteName}
                      onChange={(e) => setPaletteName(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs font-semibold text-slate-200 focus:outline-none focus:border-amber-500"
                      placeholder="e.g. Skin Highlight Set"
                    />
                  </div>

                  {/* Medium */}
                  <div className="space-y-1">
                    <label className="text-[10px] text-slate-400 font-bold uppercase">Medium Type</label>
                    <select
                      value={medium}
                      onChange={(e) => setMedium(e.target.value as ArtMedium)}
                      className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs font-semibold text-slate-200 focus:outline-none focus:border-amber-500"
                    >
                      {ART_MEDIA.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Brand */}
                  <div className="space-y-1">
                    <label className="text-[10px] text-slate-400 font-bold uppercase">Artistic Brand</label>
                    <input
                      type="text"
                      value={brand}
                      onChange={(e) => setBrand(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs font-semibold text-slate-200 focus:outline-none focus:border-amber-500"
                      placeholder="e.g. Prismacolor, Custom Swatch"
                    />
                  </div>
                </div>

                {/* Adding new Color Swatch Section */}
                <div className="bg-slate-950 p-5 rounded-xl border border-slate-850 space-y-4">
                  <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                    <Plus className="w-4 h-4 text-amber-500" />
                    Append Swatch Color
                  </h4>

                  <div className="grid grid-cols-3 gap-2">
                    <div className="col-span-2 space-y-1">
                      <label className="text-[10px] text-slate-400 font-bold uppercase">Color Name</label>
                      <input
                        type="text"
                        value={newColorName}
                        onChange={(e) => setNewColorName(e.target.value)}
                        className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-200 focus:outline-none"
                        placeholder="e.g. Crimson Red"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] text-slate-400 font-bold uppercase">HEX Value</label>
                      <input
                        type="color"
                        value={newColorHex}
                        onChange={(e) => setNewColorHex(e.target.value)}
                        className="w-full h-8 bg-slate-900 border border-slate-800 rounded-lg cursor-pointer"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] text-slate-400 font-bold uppercase">HEX Code String</label>
                    <input
                      type="text"
                      value={newColorHex}
                      onChange={(e) => setNewColorHex(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-200 focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] text-slate-400 font-bold uppercase">Swatching Notes (Optional)</label>
                    <input
                      type="text"
                      value={newColorNotes}
                      onChange={(e) => setNewColorNotes(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-200 focus:outline-none"
                      placeholder="e.g. Dry chalk texture"
                    />
                  </div>

                  <button
                    onClick={() => {
                      if (!newColorName) {
                        alert('Please name your color.');
                        return;
                      }
                      const newId = generateColorId(newColorName, newColorHex, colors.length);
                      setColors([...colors, { id: newId, name: newColorName, hex: newColorHex, notes: newColorNotes }]);
                      setNewColorName('');
                      setNewColorNotes('');
                    }}
                    className="w-full py-2 bg-slate-900 hover:bg-slate-850 border border-slate-800 text-amber-400 font-bold rounded-lg text-xs transition"
                    style={{ minHeight: '40px' }}
                  >
                    Add Swatch
                  </button>
                </div>
              </div>

              {/* Right List: Swatches and actions */}
              <div className="md:col-span-7 space-y-6">
                <div className="bg-slate-950 p-5 rounded-xl border border-slate-850 space-y-4">
                  <div className="flex justify-between items-center border-b border-slate-800 pb-2">
                    <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider">Palette Color Swatches ({colors.length})</h4>
                    <button
                      onClick={() => setColors([])}
                      className="text-[10px] text-red-400 hover:text-red-300 font-bold"
                    >
                      Clear All
                    </button>
                  </div>

                  {colors.length === 0 ? (
                    <div className="text-center py-12 text-slate-600 text-xs font-semibold">
                      No colors in this palette yet. Append colors on the left!
                    </div>
                  ) : (
                    <div className="space-y-2 max-h-[280px] overflow-y-auto pr-1">
                      {colors.map((color, idx) => (
                        <div
                          key={idx}
                          className="flex items-center justify-between p-2.5 bg-slate-900/60 border border-slate-850 rounded-lg hover:border-slate-800 transition"
                        >
                          <div className="flex items-center gap-3">
                            <span
                              className="w-5 h-5 rounded-md border border-slate-700 block shrink-0 shadow-inner"
                              style={{ backgroundColor: color.hex }}
                            ></span>
                            <div>
                              <p className="text-xs font-bold text-slate-200">{color.name}</p>
                              <p className="text-[10px] text-slate-500 font-mono">
                                {color.hex} {color.notes && `• ${color.notes}`}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-1">
                            {/* Reorder Up */}
                            <button
                              onClick={() => {
                                if (idx === 0) return;
                                const copy = [...colors];
                                const temp = copy[idx - 1];
                                copy[idx - 1] = copy[idx];
                                copy[idx] = temp;
                                setColors(copy);
                              }}
                              disabled={idx === 0}
                              className="p-1 bg-slate-950 hover:bg-slate-850 text-slate-400 disabled:opacity-30 rounded border border-slate-800"
                              title="Move Up"
                            >
                              <ChevronUp className="w-3.5 h-3.5" />
                            </button>
                            {/* Reorder Down */}
                            <button
                              onClick={() => {
                                if (idx === colors.length - 1) return;
                                const copy = [...colors];
                                const temp = copy[idx + 1];
                                copy[idx + 1] = copy[idx];
                                copy[idx] = temp;
                                setColors(copy);
                              }}
                              disabled={idx === colors.length - 1}
                              className="p-1 bg-slate-950 hover:bg-slate-850 text-slate-400 disabled:opacity-30 rounded border border-slate-800"
                              title="Move Down"
                            >
                              <ChevronDown className="w-3.5 h-3.5" />
                            </button>
                            {/* Delete swatch */}
                            <button
                              onClick={() => {
                                setColors(colors.filter((_, i) => i !== idx));
                              }}
                              className="p-1 bg-red-500/10 hover:bg-red-500/20 text-red-400 rounded border border-red-500/20 ml-1"
                              title="Remove Swatch"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}                  {/* Save button */}
                  <div className="pt-4 flex justify-end gap-2">
                    {editingPaletteId && (
                      <button
                        onClick={handleCancelEdit}
                        className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 font-bold rounded-lg text-xs transition"
                        style={{ minHeight: '44px' }}
                      >
                        Cancel Edit
                      </button>
                    )}
                    <button
                      onClick={handleSavePalette}
                      className="px-6 py-2.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold rounded-lg text-xs shadow-md shadow-amber-500/10 transition"
                      style={{ minHeight: '44px' }}
                    >
                      {editingPaletteId ? 'Save Changes' : 'Save Custom Palette'}
                    </button>
                  </div>
                </div>
              </div>

              {/* MIXED COLORS SECTION */}
              <div className="border-t border-slate-800/80 pt-8 mt-4 space-y-6 col-span-full">
                <div>
                  <h3 className="text-sm font-black text-slate-200 flex items-center gap-2">
                    <Beaker className="w-4 h-4 text-amber-500" />
                    Mixed Colors (Custom Color Recipes)
                  </h3>
                  <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                    Colored pencil layers and dry blends are layered, not physically mixed. Define custom recipe mixtures by specifying order steps and percentage coverage.
                  </p>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
                  {/* Left: Recipe Form */}
                  <div className="lg:col-span-5 bg-slate-950 p-5 rounded-xl border border-slate-850 space-y-4">
                    <h4 className="text-xs font-bold text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
                      <Sparkles className="w-4 h-4 text-amber-500" />
                      {editingMixedColorId ? 'Modify Mixed Color' : 'Create Mixed Color'}
                    </h4>

                    {/* Name */}
                    <div className="space-y-1">
                      <label className="text-[10px] text-slate-400 font-bold uppercase block">Recipe Name</label>
                      <input
                        type="text"
                        value={mixedColorName}
                        onChange={(e) => setMixedColorName(e.target.value)}
                        className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs font-semibold text-slate-200 focus:outline-none focus:border-amber-500"
                        placeholder="e.g. Warm Skin Tone"
                        style={{ minHeight: '36px' }}
                      />
                    </div>

                    {/* Recipe Builder */}
                    <div className="bg-slate-900/40 border border-slate-850 p-3.5 rounded-lg space-y-3.5">
                      <h5 className="text-[10px] font-bold text-amber-500 uppercase tracking-wider block">Recipe Builder</h5>
                      
                      <div className="space-y-3">
                        {/* Select Base Color */}
                        <div className="space-y-1">
                          <label className="text-[9px] text-slate-400 font-bold uppercase block">Select Base Pencil</label>
                          <select
                            value={selectedBaseColorId}
                            onChange={(e) => setSelectedBaseColorId(e.target.value)}
                            className="w-full bg-slate-900 border border-slate-800 rounded px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-amber-500"
                            style={{ minHeight: '36px' }}
                          >
                            {colors.map((c, idx) => (
                              <option key={c.id || idx} value={c.id || idx}>
                                {c.name} ({c.hex})
                              </option>
                            ))}
                          </select>
                        </div>

                        {/* Percentage and Order Inputs */}
                        <div className="grid grid-cols-2 gap-3">
                          <div className="space-y-1">
                            <label className="text-[9px] text-slate-400 font-bold uppercase block">Percentage (%)</label>
                            <input
                              type="number"
                              min="1"
                              max="100"
                              value={ingredientPercentage}
                              onChange={(e) => setIngredientPercentage(parseInt(e.target.value) || 0)}
                              className="w-full bg-slate-900 border border-slate-800 rounded px-2.5 py-1.5 text-xs text-slate-200"
                              style={{ minHeight: '36px' }}
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[9px] text-slate-400 font-bold uppercase block">Layering Order</label>
                            <input
                              type="number"
                              min="1"
                              value={ingredientOrder}
                              onChange={(e) => setIngredientOrder(parseInt(e.target.value) || 1)}
                              className="w-full bg-slate-900 border border-slate-800 rounded px-2.5 py-1.5 text-xs text-slate-200"
                              style={{ minHeight: '36px' }}
                            />
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            if (!selectedBaseColorId) {
                              alert('Please select a base color first.');
                              return;
                            }
                            // Find base color in current list
                            const base = colors.find(c => c.id === selectedBaseColorId);
                            if (!base) {
                              alert('Selected color not found.');
                              return;
                            }
                            // Check for duplicates
                            if (recipeItems.some(item => item.colorId === selectedBaseColorId)) {
                              alert('Duplicate colors are not allowed in the same recipe.');
                              return;
                            }
                            // Check cumulative percentage limit
                            const currentTotal = recipeItems.reduce((s, x) => s + x.percentage, 0);
                            if (currentTotal + ingredientPercentage > 100) {
                              alert(`Adding this would exceed 100% (Current total: ${currentTotal}%)`);
                              return;
                            }

                            const newItem: RecipeIngredient = {
                              colorId: selectedBaseColorId,
                              percentage: ingredientPercentage,
                              order: ingredientOrder,
                            };
                            const nextRecipe = [...recipeItems, newItem].sort((a, b) => (a.order || 0) - (b.order || 0));
                            setRecipeItems(nextRecipe);

                            // Auto-increment order step for ease
                            setIngredientOrder(nextRecipe.length + 1);
                          }}
                          className="w-full py-1.5 bg-slate-900 hover:bg-slate-850 text-slate-200 border border-slate-800 rounded text-[10px] font-bold tracking-wider cursor-pointer transition"
                          style={{ minHeight: '36px' }}
                        >
                          + Add To Recipe
                        </button>
                      </div>

                      {/* Current Recipe Steps List */}
                      {recipeItems.length > 0 && (
                        <div className="space-y-1.5 pt-2 border-t border-slate-850">
                          <span className="text-[9px] text-slate-500 font-bold uppercase block">Recipe Ingredients Chain</span>
                          <div className="space-y-1.5 max-h-[140px] overflow-y-auto pr-1">
                            {recipeItems.map((item, idx) => {
                              const base = colors.find(c => c.id === item.colorId);
                              return (
                                <div key={idx} className="flex items-center justify-between p-1.5 bg-slate-950 rounded border border-slate-900 text-[10px]">
                                  <div className="flex items-center gap-2">
                                    <span className="w-4 h-4 rounded border border-slate-800 shrink-0" style={{ backgroundColor: base?.hex }}></span>
                                    <span className="text-slate-200 font-semibold truncate max-w-[100px]">{base?.name || 'Unknown'}</span>
                                    <span className="text-slate-500 font-mono">({item.percentage}%)</span>
                                  </div>
                                  <div className="flex items-center gap-1.5 shrink-0">
                                    <span className="text-slate-500 text-[9px]">Step {item.order}</span>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setRecipeItems(recipeItems.filter((_, i) => i !== idx));
                                      }}
                                      className="text-red-400 hover:text-red-300 font-bold cursor-pointer"
                                    >
                                      Remove
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* Validator indicator */}
                      <div className="flex items-center justify-between pt-1 border-t border-slate-850/60 text-[10px]">
                        <span className="text-slate-500 font-bold">Recipe Total:</span>
                        {(() => {
                          const total = recipeItems.reduce((s, x) => s + x.percentage, 0);
                          if (total === 100) {
                            return <span className="text-emerald-400 font-black">100% (Valid)</span>;
                          } else {
                            return <span className="text-amber-500 font-black">{total}% / 100%</span>;
                          }
                        })()}
                      </div>
                    </div>

                    {/* Preview estimation */}
                    <div className="bg-slate-900/40 border border-slate-850 p-3.5 rounded-lg space-y-3">
                      <span className="text-[10px] text-slate-400 font-bold uppercase block">Recipe Preview & HEX</span>
                      <div className="flex items-center gap-4">
                        <span
                          className="w-12 h-12 rounded-lg border border-slate-800 block shadow-inner shrink-0 animate-fadeIn"
                          style={{ backgroundColor: mixedColorHex }}
                        ></span>
                        <div className="flex-1 space-y-1.5">
                          <div className="flex gap-2">
                            <input
                              type="color"
                              value={mixedColorHex}
                              onChange={(e) => setMixedColorHex(e.target.value)}
                              className="w-8 h-8 bg-slate-900 border border-slate-800 rounded cursor-pointer shrink-0"
                            />
                            <input
                              type="text"
                              value={mixedColorHex}
                              onChange={(e) => setMixedColorHex(e.target.value)}
                              className="flex-1 bg-slate-900 border border-slate-800 rounded px-2 py-1 text-xs text-slate-200 font-mono focus:outline-none"
                              style={{ minHeight: '36px' }}
                            />
                          </div>
                          <p className="text-[9px] text-slate-500 italic leading-none">
                            Averaged color preview is an estimate. Fine-tune manually if needed!
                          </p>
                        </div>
                      </div>
                    </div>

                    {/* Notes */}
                    <div className="space-y-1">
                      <label className="text-[10px] text-slate-400 font-bold uppercase block">Layering Suggestions & Notes</label>
                      <input
                        type="text"
                        value={mixedColorNotes}
                        onChange={(e) => setMixedColorNotes(e.target.value)}
                        className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs font-semibold text-slate-200 focus:outline-none"
                        placeholder="e.g. Layer lightly in this order. Burnish last."
                        style={{ minHeight: '36px' }}
                      />
                    </div>

                    {/* Submit / Save Mixed Color */}
                    <div className="pt-2 flex gap-2">
                      <button
                        type="button"
                        onClick={handleSaveMixedColor}
                        className="flex-1 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold rounded-lg text-xs transition flex items-center justify-center gap-1.5 shadow cursor-pointer"
                        style={{ minHeight: '40px' }}
                      >
                        <Check className="w-4 h-4" />
                        {editingMixedColorId ? 'Update Mixed Color' : 'Add Mixed Color'}
                      </button>
                      {(editingMixedColorId || recipeItems.length > 0 || mixedColorName) && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingMixedColorId(null);
                            setMixedColorName('');
                            setMixedColorHex('#c89a7a');
                            setMixedColorNotes('');
                            setRecipeItems([]);
                          }}
                          className="px-4 py-2 bg-slate-900 hover:bg-slate-850 text-slate-400 hover:text-slate-200 border border-slate-800 font-bold rounded-lg text-xs transition cursor-pointer"
                          style={{ minHeight: '40px' }}
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Right: Mixed Colors Inventory List */}
                  <div className="lg:col-span-7 bg-slate-950 p-5 rounded-xl border border-slate-850 space-y-4 flex flex-col justify-between">
                    <div className="space-y-4">
                      <div className="flex justify-between items-center border-b border-slate-800 pb-2">
                        <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider">
                          Mixed Colors Recipes List ({mixedColors.length})
                        </h4>
                        {mixedColors.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              if (confirm('Are you sure you want to delete all mixed color recipes from this palette?')) {
                                setMixedColors([]);
                              }
                            }}
                            className="text-[10px] text-red-400 hover:text-red-300 font-bold cursor-pointer"
                          >
                            Clear Recipes
                          </button>
                        )}
                      </div>

                      {mixedColors.length === 0 ? (
                        <div className="text-center py-24 text-slate-600 text-xs font-semibold">
                          No mixed colors defined in this palette yet. Build a recipe on the left!
                        </div>
                      ) : (
                        <div className="space-y-3 max-h-[460px] overflow-y-auto pr-1">
                          {mixedColors.map((mc, idx) => (
                            <div
                              key={mc.id}
                              className="flex items-start justify-between p-3.5 bg-slate-900/60 border border-slate-850 rounded-xl hover:border-slate-800 transition text-xs"
                            >
                              <div className="flex items-start gap-3.5 min-w-0 flex-1">
                                <span
                                  className="w-10 h-10 rounded-lg border border-slate-800 block shrink-0 shadow-inner"
                                  style={{ backgroundColor: mc.hex }}
                                ></span>
                                <div className="min-w-0 flex-1 space-y-1">
                                  <h5 className="font-bold text-slate-200 truncate">{mc.name}</h5>
                                  <p className="text-[10px] text-amber-500 font-black uppercase tracking-wider">
                                    Recipe Step Order:
                                  </p>
                                  {/* Visual horizontal chain of recipe ingredients */}
                                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                    {mc.recipe.map((step, sIdx) => {
                                      const base = colors.find(c => c.id === step.colorId);
                                      return (
                                        <div key={sIdx} className="flex items-center gap-1 bg-slate-950 px-2 py-0.5 rounded border border-slate-850 text-[9px] font-medium text-slate-300 shrink-0">
                                          <span className="w-2 h-2 rounded-full border border-slate-800 shrink-0" style={{ backgroundColor: base?.hex }}></span>
                                          <span className="truncate max-w-[60px]">{base?.name || 'Unknown'}</span>
                                          <span className="text-amber-400 font-semibold">{step.percentage}%</span>
                                          {sIdx < mc.recipe.length - 1 && <span className="text-slate-600 font-black ml-1">→</span>}
                                        </div>
                                      );
                                    })}
                                  </div>
                                  {mc.notes && (
                                    <p className="text-[10px] text-slate-400 italic mt-1.5 leading-relaxed bg-slate-900/30 px-2.5 py-1 rounded border border-slate-850/40">
                                      {mc.notes}
                                    </p>
                                  )}
                                </div>
                              </div>

                              {/* Action controls */}
                              <div className="flex items-center gap-1 ml-4 self-center shrink-0">
                                {/* Edit button */}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingMixedColorId(mc.id);
                                    setMixedColorName(mc.name);
                                    setMixedColorHex(mc.hex);
                                    setMixedColorNotes(mc.notes || '');
                                    setRecipeItems([...mc.recipe]);
                                  }}
                                  className="p-1.5 bg-slate-950 hover:bg-slate-850 text-slate-400 hover:text-white rounded border border-slate-800 cursor-pointer"
                                  title="Edit Recipe"
                                  style={{ minWidth: '32px', minHeight: '32px' }}
                                >
                                  <Edit2 className="w-3.5 h-3.5" />
                                </button>
                                {/* Move Up */}
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (idx === 0) return;
                                    const copy = [...mixedColors];
                                    const temp = copy[idx - 1];
                                    copy[idx - 1] = copy[idx];
                                    copy[idx] = temp;
                                    setMixedColors(copy);
                                  }}
                                  disabled={idx === 0}
                                  className="p-1.5 bg-slate-950 hover:bg-slate-850 text-slate-400 disabled:opacity-30 rounded border border-slate-800 cursor-pointer"
                                  title="Move Up"
                                  style={{ minWidth: '32px', minHeight: '32px' }}
                                >
                                  <ChevronUp className="w-3.5 h-3.5" />
                                </button>
                                {/* Move Down */}
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (idx === mixedColors.length - 1) return;
                                    const copy = [...mixedColors];
                                    const temp = copy[idx + 1];
                                    copy[idx + 1] = copy[idx];
                                    copy[idx] = temp;
                                    setMixedColors(copy);
                                  }}
                                  disabled={idx === mixedColors.length - 1}
                                  className="p-1.5 bg-slate-950 hover:bg-slate-850 text-slate-400 disabled:opacity-30 rounded border border-slate-800 cursor-pointer"
                                  title="Move Down"
                                  style={{ minWidth: '32px', minHeight: '32px' }}
                                >
                                  <ChevronDown className="w-3.5 h-3.5" />
                                </button>
                                {/* Delete button */}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMixedColors(mixedColors.filter(item => item.id !== mc.id));
                                    showToast(`Mixed color "${mc.name}" removed from palette.`, 'info');
                                  }}
                                  className="p-1.5 bg-red-500/10 hover:bg-red-500/20 text-red-400 rounded border border-red-500/20 cursor-pointer"
                                  title="Remove Recipe"
                                  style={{ minWidth: '32px', minHeight: '32px' }}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>

            </div>
          </div>
          )}

          {/* TAB 2: PHOTO SWATCH EXTRACTOR */}
          {activeSubTab === 'photo' && (
            <div className="space-y-6">
              <div className="bg-slate-950 p-5 rounded-xl border border-slate-850 space-y-4">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <h4 className="text-xs font-bold text-slate-100 uppercase tracking-wider flex items-center gap-1.5">
                      <Sparkles className="w-4 h-4 text-amber-500" />
                      Advanced CV Swatch Extractor
                    </h4>
                    <p className="text-xs text-slate-400 max-w-2xl leading-relaxed">
                      Powered by a local computer vision pipeline. Automatically detects rectangular swatches, eliminates shadows, ignores borders, and extracts outlier-resistant representative colors.
                    </p>
                  </div>
                  
                  <div className="flex items-center gap-2">
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleSwatchPhotoUpload}
                      className="hidden"
                      id="swatch-photo-file"
                    />
                    <label
                      htmlFor="swatch-photo-file"
                      className="flex items-center justify-center gap-2 px-4 py-2 bg-slate-900 hover:bg-slate-850 text-slate-200 hover:text-white border border-slate-800 rounded-lg text-xs font-semibold cursor-pointer transition select-none"
                      style={{ minHeight: '40px' }}
                    >
                      <UploadIcon className="w-4 h-4 text-amber-500" />
                      Upload Photo
                    </label>

                    {swatchPhoto && (
                      <button
                        type="button"
                        onClick={() => runSwatchExtraction()}
                        className="px-4 py-2 bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 font-bold rounded-lg text-xs transition"
                        style={{ minHeight: '40px' }}
                      >
                        Re-run Detection
                      </button>
                    )}
                  </div>
                </div>

                {/* Extraction Mode Selectors */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4 border-t border-slate-900">
                  {/* Mode 1: Base Color Sheet */}
                  <button
                    type="button"
                    onClick={() => handleExtractorModeChange('base_sheet')}
                    className={`p-4 rounded-xl border text-left transition relative overflow-hidden flex flex-col justify-between cursor-pointer ${
                      extractorMode === 'base_sheet'
                        ? 'bg-gradient-to-br from-amber-500/10 to-transparent border-amber-500/80 shadow-lg shadow-amber-500/5'
                        : 'bg-slate-950 border-slate-900 hover:border-slate-800'
                    }`}
                  >
                    <div className="flex items-start justify-between">
                      <div className="bg-amber-500/10 p-2 rounded-lg border border-amber-500/20">
                        <Grid className="w-4 h-4 text-amber-500" />
                      </div>
                      {extractorMode === 'base_sheet' && (
                        <span className="text-[9px] bg-amber-500 text-slate-950 px-2 py-0.5 rounded-full font-bold uppercase tracking-wider">
                          Selected Mode
                        </span>
                      )}
                    </div>
                    <div className="mt-3 space-y-1">
                      <h5 className="text-[11px] font-bold text-slate-100 uppercase tracking-wider">
                        🎨 Base Color Swatch Sheet
                      </h5>
                      <p className="text-[10px] text-slate-400 leading-normal">
                        All detected swatches are extracted as Base Colors (e.g. pure single pigments from raw tubes).
                      </p>
                    </div>
                  </button>

                  {/* Mode 2: Mixed Color Sheet */}
                  <button
                    type="button"
                    onClick={() => handleExtractorModeChange('mixed_sheet')}
                    className={`p-4 rounded-xl border text-left transition relative overflow-hidden flex flex-col justify-between cursor-pointer ${
                      extractorMode === 'mixed_sheet'
                        ? 'bg-gradient-to-br from-amber-500/10 to-transparent border-amber-500/80 shadow-lg shadow-amber-500/5'
                        : 'bg-slate-950 border-slate-900 hover:border-slate-800'
                    }`}
                  >
                    <div className="flex items-start justify-between">
                      <div className="bg-amber-500/10 p-2 rounded-lg border border-amber-500/20">
                        <Beaker className="w-4 h-4 text-amber-500" />
                      </div>
                      {extractorMode === 'mixed_sheet' && (
                        <span className="text-[9px] bg-amber-500 text-slate-950 px-2 py-0.5 rounded-full font-bold uppercase tracking-wider">
                          Selected Mode
                        </span>
                      )}
                    </div>
                    <div className="mt-3 space-y-1">
                      <h5 className="text-[11px] font-bold text-slate-100 uppercase tracking-wider">
                        🧪 Mixed Color Swatch Sheet
                      </h5>
                      <p className="text-[10px] text-slate-400 leading-normal">
                        All swatches are extracted as Mixed Colors. Connects to a base palette to build recipes for each swatch.
                      </p>
                    </div>
                  </button>
                </div>

                {swatchPhoto && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 pt-3 border-t border-slate-900">
                    {/* Border Shrink percentage */}
                    <div className="space-y-1">
                      <div className="flex justify-between items-center">
                        <label className="text-[10px] text-slate-400 font-bold uppercase">Ignore Border (Inward):</label>
                        <span className="text-[10px] font-mono text-amber-500 font-bold">{borderRemovalPct}%</span>
                      </div>
                      <input
                        type="range"
                        min="0"
                        max="25"
                        value={borderRemovalPct}
                        onChange={(e) => {
                          const val = parseInt(e.target.value);
                          setBorderRemovalPct(val);
                        }}
                        onMouseUp={() => runSwatchExtraction(swatches)}
                        onTouchEnd={() => runSwatchExtraction(swatches)}
                        className="w-full accent-amber-500"
                      />
                    </div>

                    {/* Sobel threshold */}
                    <div className="space-y-1">
                      <div className="flex justify-between items-center">
                        <label className="text-[10px] text-slate-400 font-bold uppercase">Edge Sensitivity:</label>
                        <span className="text-[10px] font-mono text-amber-500 font-bold">{sobelThreshold}</span>
                      </div>
                      <input
                        type="range"
                        min="5"
                        max="80"
                        value={sobelThreshold}
                        onChange={(e) => setSobelThreshold(parseInt(e.target.value))}
                        onMouseUp={() => runSwatchExtraction()}
                        onTouchEnd={() => runSwatchExtraction()}
                        className="w-full accent-amber-500"
                      />
                    </div>

                    {/* Mode buttons */}
                    <div className="flex items-center gap-3">
                      <label className="flex items-center gap-2 cursor-pointer select-none text-[10px] text-slate-400 font-bold uppercase">
                        <input
                          type="checkbox"
                          checked={isDebugMode}
                          onChange={(e) => setIsDebugMode(e.target.checked)}
                          className="rounded border-slate-800 text-amber-500 focus:ring-amber-500 h-3.5 w-3.5 bg-slate-900"
                        />
                        Visual Debug
                      </label>
                    </div>

                    {/* Manual Swatch Addition button */}
                    <div className="flex items-center justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          setIsAddingSwatch(!isAddingSwatch);
                          if (!isAddingSwatch) {
                            showToast("Drag a rectangle on the image to add a custom swatch.", "info");
                          }
                        }}
                        className={`w-full py-2 border rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 ${
                          isAddingSwatch
                            ? "bg-amber-500/20 border-amber-500 text-amber-400"
                            : "bg-slate-900 border-slate-800 hover:bg-slate-850 text-slate-300"
                        }`}
                        style={{ minHeight: '38px' }}
                      >
                        <Plus className="w-3.5 h-3.5" />
                        {isAddingSwatch ? "Drawing... Cancel" : "Add Swatch Box"}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {swatchPhoto && (
                <div className="grid grid-cols-1 md:grid-cols-12 gap-8">
                  {/* Photo Workspace with SVG Overlay */}
                  <div className="md:col-span-7 bg-slate-950 p-4 rounded-xl border border-slate-850 flex flex-col items-center justify-center">
                    <div className="text-[10px] text-slate-500 font-bold mb-2 uppercase select-none tracking-wider flex items-center gap-2">
                      <span>Workspace</span>
                      {processingTime !== null && (
                        <span className="font-mono text-emerald-500 bg-emerald-500/10 px-1.5 py-0.5 rounded">
                          CV Engine: {processingTime}ms
                        </span>
                      )}
                      <span className="text-slate-600 font-normal">
                        (Tap box/corner to select, drag or use fine-tuning controls below)
                      </span>
                    </div>

                    <div
                      className="relative max-w-full overflow-hidden rounded bg-slate-900 border border-slate-800 p-2 flex items-center justify-center select-none"
                      style={{ touchAction: 'none' }}
                      onMouseMove={handleContainerPointerMove}
                      onTouchMove={handleContainerPointerMove}
                      onMouseDown={handleContainerPointerDown}
                      onTouchStart={handleContainerPointerDown}
                      onMouseUp={handleContainerPointerUp}
                      onTouchEnd={handleContainerPointerUp}
                    >
                      <div className="relative">
                        <img
                          ref={imageRef}
                          src={swatchPhoto}
                          alt="Uploaded Swatch Card"
                          className="max-h-[380px] max-w-full w-auto h-auto object-contain block select-none rounded"
                        />

                        {/* High-Performance SVG Interactive Overlay */}
                        <svg
                          className="absolute inset-0 w-full h-full pointer-events-auto"
                          viewBox={imageRef.current ? `0 0 ${imageRef.current.naturalWidth} ${imageRef.current.naturalHeight}` : "0 0 100 100"}
                          preserveAspectRatio="none"
                          style={{ cursor: isAddingSwatch ? 'crosshair' : activeDrag ? 'grabbing' : 'default' }}
                        >
                          {swatches.map((sw, sIdx) => {
                            const [tl, tr, br, bl] = sw.corners;
                            const shrink = borderRemovalPct / 100;

                            const getBilinearPt = (u: number, v: number) => {
                              const rx = (1 - u) * (1 - v) * tl.x + u * (1 - v) * tr.x + (1 - u) * v * bl.x + u * v * br.x;
                              const ry = (1 - u) * (1 - v) * tl.y + u * (1 - v) * tr.y + (1 - u) * v * bl.y + u * v * br.y;
                              return { x: rx, y: ry };
                            };

                            const sTL = getBilinearPt(shrink, shrink);
                            const sTR = getBilinearPt(1 - shrink, shrink);
                            const sBR = getBilinearPt(1 - shrink, 1 - shrink);
                            const sBL = getBilinearPt(shrink, 1 - shrink);

                            // Calculate screen-to-natural ratio to keep handles perfectly sized across screens
                            const getScreenToNaturalRatio = () => {
                              if (!imageRef.current) return 1;
                              const rect = imageRef.current.getBoundingClientRect();
                              if (rect.width === 0) return 1;
                              return imageRef.current.naturalWidth / rect.width;
                            };
                            const ratio = getScreenToNaturalRatio();

                            // Line thickness relative to image scale so handles and lines remain sharp
                            const strokeWidth = Math.max(1.5, Math.round(2 * ratio));
                            // Draggable radius: We want it to be at least 18 screen pixels for perfect mobile tapping!
                            const handleRadius = Math.max(12, Math.round(18 * ratio));
                            // Visible dot radius: very small (e.g., 5 screen pixels) so it doesn't block the box!
                            const visibleRadius = Math.max(3, Math.round(5 * ratio));

                            return (
                              <g key={sIdx}>
                                {/* Outer Detection Polygon */}
                                <polygon
                                  points={`${tl.x},${tl.y} ${tr.x},${tr.y} ${br.x},${br.y} ${bl.x},${bl.y}`}
                                  className={`fill-teal-500/10 cursor-pointer transition-all ${
                                    selectedSwatchIdx === sIdx ? 'stroke-amber-400 fill-amber-500/10 animate-pulse-slow' : 'stroke-teal-500 hover:fill-teal-500/20'
                                  }`}
                                  style={{ strokeWidth: selectedSwatchIdx === sIdx ? strokeWidth * 2.5 : strokeWidth }}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedSwatchIdx(sIdx);
                                    setActiveNudgeNudgeCornerIdx(null); // default to whole box fine-tuning
                                  }}
                                  onDoubleClick={() => handleDeleteSwatch(sIdx)}
                                />

                                {/* Dashed Inner Border-Ignore Sampling Boundary */}
                                {isDebugMode && (
                                  <polygon
                                    points={`${sTL.x},${sTL.y} ${sTR.x},${sTR.y} ${sBR.x},${sBR.y} ${sBL.x},${sBL.y}`}
                                    className="fill-none stroke-amber-500/75"
                                    strokeDasharray={`${strokeWidth * 3},${strokeWidth * 3}`}
                                    style={{ strokeWidth: Math.max(1, strokeWidth / 2) }}
                                  />
                                )}

                                {/* Label badge in center */}
                                {isDebugMode && (
                                  <g transform={`translate(${(tl.x + tr.x + br.x + bl.x) / 4}, ${(tl.y + tr.y + br.y + bl.y) / 4})`}>
                                    <rect
                                      x="-22"
                                      y="-8"
                                      width="44"
                                      height="16"
                                      rx="3"
                                      className="fill-slate-950/80 stroke stroke-slate-800"
                                    />
                                    <text
                                      textAnchor="middle"
                                      alignmentBaseline="middle"
                                      y="1.5"
                                      className="fill-slate-100 font-mono text-[9px] font-black"
                                    >
                                      {sw.id}
                                    </text>
                                  </g>
                                )}

                                {/* Interactive corner draggable circles */}
                                {sw.corners.map((pt, cIdx) => {
                                  const isCornerActive = selectedSwatchIdx === sIdx && activeNudgeCornerIdx === cIdx;
                                  return (
                                    <g key={cIdx} className="group/corner">
                                      {/* Large invisible touch target for effortless tapping */}
                                      <circle
                                        cx={pt.x}
                                        cy={pt.y}
                                        r={handleRadius * 1.5}
                                        fill="transparent"
                                        className="cursor-pointer select-none"
                                        onMouseDown={(e) => handleCornerDragStart(sIdx, cIdx, e)}
                                        onTouchStart={(e) => handleCornerDragStart(sIdx, cIdx, e)}
                                      />
                                      {/* Small visual indicator that matches the clean, compact theme */}
                                      <circle
                                        cx={pt.x}
                                        cy={pt.y}
                                        r={visibleRadius * (isCornerActive ? 1.35 : 1.0)}
                                        className={`${
                                          isCornerActive 
                                            ? "fill-red-500 stroke-white stroke-2" 
                                            : selectedSwatchIdx === sIdx 
                                              ? "fill-amber-500 hover:fill-amber-400 stroke-slate-950 stroke-1"
                                              : "fill-teal-500 hover:fill-teal-400 stroke-slate-950 stroke-1"
                                        } pointer-events-none transition-all duration-150`}
                                      />
                                    </g>
                                  );
                                })}
                              </g>
                            );
                          })}

                          {/* New manual swatch bounding box preview */}
                          {isAddingSwatch && newSwatchStart && newSwatchCurrent && (
                            <rect
                              x={Math.min(newSwatchStart.x, newSwatchCurrent.x)}
                              y={Math.min(newSwatchStart.y, newSwatchCurrent.y)}
                              width={Math.abs(newSwatchStart.x - newSwatchCurrent.x)}
                              height={Math.abs(newSwatchStart.y - newSwatchCurrent.y)}
                              className="fill-amber-500/20 stroke-amber-500 stroke-2"
                              strokeDasharray="4,4"
                            />
                          )}
                        </svg>
                      </div>
                    </div>

                    {/* Precision Mobile Fine-Tuning Console Panel */}
                    {selectedSwatchIdx !== null && swatches[selectedSwatchIdx] && (() => {
                      const activeSw = swatches[selectedSwatchIdx];
                      return (
                        <div className="w-full mt-4 bg-slate-900 border border-slate-800/80 rounded-xl p-3.5 space-y-4 animate-fadeIn text-slate-200">
                          {/* Header controls */}
                          <div className="flex items-center justify-between border-b border-slate-800/60 pb-2.5">
                            <div className="flex items-center gap-2">
                              <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
                              <h4 className="text-xs font-bold text-slate-200 uppercase tracking-wider">
                                Fine-Tune <span className="text-amber-400 font-mono font-black">{activeSw.id}</span>
                              </h4>
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => handleDeleteSwatch(selectedSwatchIdx)}
                                className="text-[10px] bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/20 rounded px-2.5 py-1 font-bold transition cursor-pointer"
                                title="Delete this swatch box"
                              >
                                Delete Box
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedSwatchIdx(null);
                                  setActiveNudgeNudgeCornerIdx(null);
                                }}
                                className="text-[10px] bg-slate-800 hover:bg-slate-750 text-slate-400 hover:text-slate-200 rounded px-2.5 py-1 transition cursor-pointer font-bold"
                              >
                                Deselect
                              </button>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-center">
                            {/* Area selection */}
                            <div className="sm:col-span-5 space-y-2">
                              <label className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">
                                Target Area to Nudge:
                              </label>
                              <div className="grid grid-cols-2 gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setActiveNudgeNudgeCornerIdx(null)}
                                  className={`text-[10px] py-2 rounded font-black border transition cursor-pointer text-center ${
                                    activeNudgeCornerIdx === null
                                      ? 'bg-amber-500 text-slate-950 border-amber-500'
                                      : 'bg-slate-950 text-slate-400 border-slate-850 hover:border-slate-800'
                                  }`}
                                >
                                  Whole Box
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setActiveNudgeNudgeCornerIdx(0)}
                                  className={`text-[10px] py-2 rounded font-black border transition cursor-pointer text-center ${
                                    activeNudgeCornerIdx === 0
                                      ? 'bg-amber-500 text-slate-950 border-amber-500 animate-pulse-slow'
                                      : 'bg-slate-950 text-slate-400 border-slate-850 hover:border-slate-800'
                                  }`}
                                >
                                  Top-Left (TL)
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setActiveNudgeNudgeCornerIdx(1)}
                                  className={`text-[10px] py-2 rounded font-black border transition cursor-pointer text-center ${
                                    activeNudgeCornerIdx === 1
                                      ? 'bg-amber-500 text-slate-950 border-amber-500 animate-pulse-slow'
                                      : 'bg-slate-950 text-slate-400 border-slate-850 hover:border-slate-800'
                                  }`}
                                >
                                  Top-Right (TR)
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setActiveNudgeNudgeCornerIdx(2)}
                                  className={`text-[10px] py-2 rounded font-black border transition cursor-pointer text-center ${
                                    activeNudgeCornerIdx === 2
                                      ? 'bg-amber-500 text-slate-950 border-amber-500 animate-pulse-slow'
                                      : 'bg-slate-950 text-slate-400 border-slate-850 hover:border-slate-800'
                                  }`}
                                >
                                  Bottom-Right (BR)
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setActiveNudgeNudgeCornerIdx(3)}
                                  className={`text-[10px] py-2 rounded font-black border transition cursor-pointer text-center ${
                                    activeNudgeCornerIdx === 3
                                      ? 'bg-amber-500 text-slate-950 border-amber-500 animate-pulse-slow'
                                      : 'bg-slate-950 text-slate-400 border-slate-850 hover:border-slate-800'
                                  }`}
                                >
                                  Bottom-Left (BL)
                                </button>
                              </div>
                            </div>

                            {/* Nudge buttons cluster */}
                            <div className="sm:col-span-4 flex flex-col items-center justify-center space-y-1">
                              <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider mb-1">Directional Pad</span>
                              <div className="grid grid-cols-3 gap-1.5 w-28 h-28 relative">
                                <div />
                                <button
                                  type="button"
                                  onClick={() => handleNudge(0, -nudgeStep)}
                                  className="bg-slate-950 hover:bg-slate-800 text-amber-500 border border-slate-850 rounded-lg flex items-center justify-center cursor-pointer transition active:scale-95"
                                  title="Nudge Up"
                                >
                                  <ChevronUp className="w-5 h-5" />
                                </button>
                                <div />

                                <button
                                  type="button"
                                  onClick={() => handleNudge(-nudgeStep, 0)}
                                  className="bg-slate-950 hover:bg-slate-800 text-amber-500 border border-slate-850 rounded-lg flex items-center justify-center cursor-pointer transition active:scale-95"
                                  title="Nudge Left"
                                >
                                  <ChevronLeft className="w-5 h-5" />
                                </button>
                                <div className="bg-slate-900 border border-slate-800/40 rounded-lg flex flex-col items-center justify-center">
                                  <span className="text-[9px] font-bold text-slate-400 font-mono">{nudgeStep}px</span>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => handleNudge(nudgeStep, 0)}
                                  className="bg-slate-950 hover:bg-slate-800 text-amber-500 border border-slate-850 rounded-lg flex items-center justify-center cursor-pointer transition active:scale-95"
                                  title="Nudge Right"
                                >
                                  <ChevronRight className="w-5 h-5" />
                                </button>

                                <div />
                                <button
                                  type="button"
                                  onClick={() => handleNudge(0, nudgeStep)}
                                  className="bg-slate-950 hover:bg-slate-800 text-amber-500 border border-slate-850 rounded-lg flex items-center justify-center cursor-pointer transition active:scale-95"
                                  title="Nudge Down"
                                >
                                  <ChevronDown className="w-5 h-5" />
                                </button>
                                <div />
                              </div>
                            </div>

                            {/* Scaling and step size */}
                            <div className="sm:col-span-3 space-y-3.5 h-full flex flex-col justify-between">
                              <div className="space-y-1">
                                <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Step Amount:</span>
                                <div className="flex rounded-md bg-slate-950 p-0.5 border border-slate-850">
                                  {[1, 3, 5, 10].map((step) => (
                                    <button
                                      key={step}
                                      type="button"
                                      onClick={() => setNudgeStep(step)}
                                      className={`flex-1 text-[9px] py-1 font-mono font-bold rounded transition cursor-pointer text-center ${
                                        nudgeStep === step ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-slate-200'
                                      }`}
                                    >
                                      {step}px
                                    </button>
                                  ))}
                                </div>
                              </div>

                              <div className="space-y-1">
                                <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Relative Scale:</span>
                                <div className="flex gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => handleScaleSwatch(1.04)}
                                    disabled={activeNudgeCornerIdx !== null}
                                    className="flex-1 bg-slate-950 hover:bg-slate-800 text-slate-200 disabled:opacity-30 border border-slate-850 rounded-lg py-2 text-xs font-bold transition flex items-center justify-center gap-1 cursor-pointer"
                                    title="Expand Whole Box"
                                  >
                                    <ZoomIn className="w-3.5 h-3.5 text-amber-500" />
                                    Grow
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleScaleSwatch(0.96)}
                                    disabled={activeNudgeCornerIdx !== null}
                                    className="flex-1 bg-slate-950 hover:bg-slate-800 text-slate-200 disabled:opacity-30 border border-slate-850 rounded-lg py-2 text-xs font-bold transition flex items-center justify-center gap-1 cursor-pointer"
                                    title="Shrink Whole Box"
                                  >
                                    <ZoomOut className="w-3.5 h-3.5 text-amber-500" />
                                    Shrink
                                  </button>
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })()}
                  </div>

                  {/* Right Sidebar: Extracted Swatches List with Color Profiles */}
                  <div className="md:col-span-5 space-y-4">
                    <div className="bg-slate-950 p-5 rounded-xl border border-slate-850 space-y-4 flex flex-col max-h-[460px] overflow-hidden">
                      <div className="flex items-center justify-between">
                        <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider">
                          Extracted Swatches ({swatches.length})
                        </h4>
                      </div>

                      {swatches.length > 0 && extractorMode === 'mixed_sheet' && (
                        <div className="space-y-1.5 bg-slate-900/60 p-3 rounded-lg border border-slate-850">
                          <label className="text-[10px] text-amber-500/90 font-bold uppercase tracking-wider block flex items-center gap-1">
                            <Beaker className="w-3.5 h-3.5 text-amber-500" />
                            Connected Base Palette
                          </label>
                          <select
                            value={extractorBaseSourcePaletteId}
                            onChange={(e) => {
                              const selectedVal = e.target.value;
                              setExtractorBaseSourcePaletteId(selectedVal);
                              
                              // Trigger state update & force synchronization
                              setTimeout(() => {
                                syncSwatchesToPaletteData(swatches);
                              }, 10);
                            }}
                            className="w-full bg-slate-950 border border-slate-800 rounded px-2.5 py-1.5 text-xs text-slate-200 font-medium focus:outline-none focus:border-amber-500/50 cursor-pointer"
                          >
                            <option value="current">Current Workspace Base Colors</option>
                            {customPalettes.length > 0 && (
                              <optgroup label="My Custom Palettes">
                                {customPalettes.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.name} ({p.colors.length} base colors)
                                  </option>
                                ))}
                              </optgroup>
                            )}
                            <optgroup label="Default Sets">
                              {BUILT_IN_PALETTES.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name} ({p.colors.length} colors)
                                </option>
                              ))}
                            </optgroup>
                          </select>
                          <p className="text-[10px] text-slate-500 leading-normal">
                            Select the palette supplying the raw pigments to link and form recipes for these mixed swatches.
                          </p>
                        </div>
                      )}

                      {swatches.length === 0 ? (
                        <div className="text-center py-16 text-slate-600 text-xs">
                          {extractionWarnings.length > 0 ? extractionWarnings[0] : "No swatches found yet. Draw boxes manually or upload a clearer photo."}
                        </div>
                      ) : (
                        <div className="space-y-3 overflow-y-auto pr-1 flex-1">
                          {swatches.map((sw, idx) => (
                            <div key={idx} className="bg-slate-900 border border-slate-850 rounded-lg p-3 space-y-2">
                              {/* Swatch name & color info header */}
                              <div className="flex items-center justify-between">
                                <div className="flex items-center gap-2">
                                  <span
                                    className="w-5 h-5 rounded border border-slate-800 shadow"
                                    style={{ backgroundColor: sw.representativeColor.hex }}
                                  />
                                  <input
                                    type="text"
                                    value={sw.id}
                                    onChange={(e) => {
                                      const updated = [...swatches];
                                      updated[idx].id = e.target.value;
                                      setSwatches(updated);
                                      syncSwatchesToPaletteData(updated);
                                    }}
                                    className="bg-slate-950 border border-slate-800 rounded px-1.5 py-0.5 text-[11px] font-mono text-slate-200 focus:outline-none w-20"
                                  />
                                </div>

                                <div className="flex items-center gap-2">
                                  <span className="text-[10px] font-mono font-bold text-amber-500">
                                    {sw.representativeColor.hex}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteSwatch(idx)}
                                    className="text-slate-500 hover:text-red-400 transition"
                                    title="Delete swatch"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>

                              {/* Color Values Table (RGB, HSV, LAB) */}
                              <div className="grid grid-cols-3 gap-1.5 text-[9px] font-mono text-slate-400 bg-slate-950 p-1.5 rounded border border-slate-850/50">
                                <div>
                                  <span className="text-slate-600 font-bold">RGB</span> [{sw.representativeColor.rgb.join(",")}]
                                </div>
                                <div>
                                  <span className="text-slate-600 font-bold">HSV</span> [{sw.representativeColor.hsv.join(",")}]
                                </div>
                                <div>
                                  <span className="text-slate-600 font-bold">LAB</span> [{sw.representativeColor.lab.join(",")}]
                                </div>
                              </div>

                              {/* Color Profile Stats (Bonus Feature) */}
                              <div className="pt-1.5 border-t border-slate-850/30 grid grid-cols-2 gap-y-1 gap-x-3 text-[9px]">
                                <div className="flex justify-between items-center text-slate-500">
                                  <span>Dominant:</span>
                                  <span className="font-mono font-bold text-slate-300 flex items-center gap-1">
                                    <span className="w-1.5 h-1.5 rounded-full border border-slate-750" style={{ backgroundColor: sw.profile.dominantColor }} />
                                    {sw.profile.dominantColor}
                                  </span>
                                </div>
                                <div className="flex justify-between items-center text-slate-500">
                                  <span>Variance:</span>
                                  <span className={`font-mono font-bold ${sw.profile.colorVariance > 400 ? 'text-amber-500' : 'text-emerald-500'}`}>
                                    {sw.profile.colorVariance}
                                  </span>
                                </div>
                                <div className="flex justify-between items-center text-slate-500">
                                  <span>Lightest:</span>
                                  <span className="font-mono text-slate-400 flex items-center gap-1">
                                    <span className="w-1.5 h-1.5 rounded-full border border-slate-750" style={{ backgroundColor: sw.profile.lightestColor }} />
                                    {sw.profile.lightestColor}
                                  </span>
                                </div>
                                <div className="flex justify-between items-center text-slate-500">
                                  <span>Darkest:</span>
                                  <span className="font-mono text-slate-400 flex items-center gap-1">
                                    <span className="w-1.5 h-1.5 rounded-full border border-slate-750" style={{ backgroundColor: sw.profile.darkestColor }} />
                                    {sw.profile.darkestColor}
                                  </span>
                                </div>
                              </div>

                              {/* Swatch Classification and Recipe Option */}
                              <div className="pt-2 border-t border-slate-850/30 space-y-2">
                                <div className="flex items-center justify-between">
                                  <span className="text-[10px] text-slate-500 font-bold uppercase select-none">Classification:</span>
                                  <span className="text-[9px] font-bold text-amber-500 bg-amber-500/10 px-2 py-0.5 rounded border border-amber-500/20 uppercase tracking-wider flex items-center gap-1 select-none">
                                    {extractorMode === 'base_sheet' ? '🎨 Base Color' : '🧪 Mixed Color'}
                                  </span>
                                </div>

                                {extractorMode === 'mixed_sheet' && (
                                  <div className="bg-slate-950/60 p-2.5 rounded-lg border border-slate-850/50 space-y-2 mt-2">
                                    <div className="flex justify-between items-center">
                                      <span className="text-[9px] text-amber-500 font-bold uppercase tracking-wider">
                                        Ingredients
                                      </span>
                                      {sw.recipe && sw.recipe.length > 0 && (
                                        <div className="flex items-center gap-1.5">
                                          <span className="text-[9px] font-mono font-bold text-slate-500">
                                            Total: <span className={sw.recipe.reduce((acc, r) => acc + r.percentage, 0) === 100 ? 'text-emerald-400' : 'text-amber-500'}>
                                              {sw.recipe.reduce((acc, r) => acc + r.percentage, 0)}%
                                            </span>
                                          </span>
                                          {sw.recipe.length > 1 && (
                                            <button
                                              type="button"
                                              onClick={() => {
                                                const updated = [...swatches];
                                                const recipe = [...(updated[idx].recipe || [])];
                                                const count = recipe.length;
                                                const baseShare = Math.floor(100 / count);
                                                let sum = 0;
                                                recipe.forEach((r, rIdx) => {
                                                  if (rIdx === count - 1) {
                                                    r.percentage = 100 - sum;
                                                  } else {
                                                    r.percentage = baseShare;
                                                    sum += baseShare;
                                                  }
                                                });
                                                updated[idx].recipe = recipe;
                                                setSwatches(updated);
                                                syncSwatchesToPaletteData(updated);
                                              }}
                                              className="text-[9px] text-amber-500 hover:text-amber-400 underline font-bold"
                                            >
                                              Equally Distribute
                                            </button>
                                          )}
                                        </div>
                                      )}
                                    </div>

                                    {(() => {
                                      const baseSwatchesInExtractor = swatches.filter((other, oIdx) => oIdx !== idx && (!other.type || other.type === 'base'));
                                      const activePaletteBases = colors.filter(
                                        (pc) => {
                                          const itemKey = pc.id || pc.name;
                                          return !baseSwatchesInExtractor.some((bs) => bs.id === itemKey);
                                        }
                                      );

                                      const availableBaseIngredients = [
                                        ...baseSwatchesInExtractor.map((bs) => ({
                                          id: bs.id,
                                          hex: bs.representativeColor.hex,
                                          label: `${bs.id} (Photo Swatch)`,
                                        })),
                                        ...(extractorBaseSourcePaletteId === 'current' ? activePaletteBases : (customPalettes.find(cp => cp.id === extractorBaseSourcePaletteId) || BUILT_IN_PALETTES.find(bp => bp.id === extractorBaseSourcePaletteId))?.colors || []).map((pc) => ({
                                          id: pc.id || pc.name,
                                          hex: pc.hex,
                                          label: `${pc.name || pc.id} (${extractorBaseSourcePaletteId === 'current' ? 'Palette Base' : (customPalettes.find(cp => cp.id === extractorBaseSourcePaletteId) || BUILT_IN_PALETTES.find(bp => bp.id === extractorBaseSourcePaletteId))?.name || ''})`,
                                        })),
                                      ];
                                      const _ignoredBases = [
                                        ...baseSwatchesInExtractor.map((bs) => ({
                                          id: bs.id,
                                          hex: bs.representativeColor.hex,
                                          label: `${bs.id} (Photo Swatch)`,
                                        })),
                                        ...activePaletteBases.map((pc) => ({
                                          id: pc.id || pc.name,
                                          hex: pc.hex,
                                          label: `${pc.name || pc.id} (Palette Base)`,
                                        })),
                                      ];

                                      if (availableBaseIngredients.length === 0) {
                                        return <p className="text-[9px] text-slate-500 italic">No base colors available. Mark other swatches as "Base Color" or add base colors to the palette first.</p>;
                                      }

                                      return (
                                        <div className="space-y-2">
                                          {/* Selected recipe ingredients */}
                                          {sw.recipe && sw.recipe.map((ingredient, ingIdx) => {
                                            const findBaseColorHex = (colorId: string) => {
                                              const foundSw = swatches.find(b => b.id === colorId);
                                              if (foundSw) return foundSw.representativeColor.hex;
                                              const activeColor = colors.find(c => c.id === colorId || c.name === colorId);
                                              if (activeColor) return activeColor.hex;
                                              for (const p of customPalettes) {
                                                const pc = p.colors.find(c => (c.id || c.name) === colorId);
                                                if (pc) return pc.hex;
                                              }
                                              for (const p of BUILT_IN_PALETTES) {
                                                const pc = p.colors.find(c => (c.id || c.name) === colorId);
                                                if (pc) return pc.hex;
                                              }
                                              return '#ccc';
                                            };
                                            const correspondingBaseHex = findBaseColorHex(ingredient.colorId);

                                            return (
                                              <div key={ingIdx} className="space-y-1 bg-slate-900/80 p-2 rounded border border-slate-850/60">
                                                <div className="flex items-center justify-between text-[10px]">
                                                  <div className="flex items-center gap-1.5 min-w-0">
                                                    <span
                                                      className="w-2.5 h-2.5 rounded-full border border-slate-800 shrink-0"
                                                      style={{ backgroundColor: correspondingBaseHex }}
                                                    />
                                                    <span className="font-mono text-slate-300 truncate">{ingredient.colorId}</span>
                                                  </div>
                                                  <div className="flex items-center gap-2">
                                                    <span className="font-mono text-slate-400 font-semibold">{ingredient.percentage}%</span>
                                                    <button
                                                      type="button"
                                                      onClick={() => {
                                                        const updated = [...swatches];
                                                        const recipe = [...(updated[idx].recipe || [])];
                                                        recipe.splice(ingIdx, 1);
                                                        updated[idx].recipe = recipe;
                                                        setSwatches(updated);
                                                        syncSwatchesToPaletteData(updated);
                                                      }}
                                                      className="text-slate-500 hover:text-red-400 transition cursor-pointer"
                                                    >
                                                      <X className="w-3 h-3" />
                                                    </button>
                                                  </div>
                                                </div>

                                                <input
                                                  type="range"
                                                  min="1"
                                                  max="100"
                                                  value={ingredient.percentage}
                                                  onChange={(e) => {
                                                    const updated = [...swatches];
                                                    const recipe = [...(updated[idx].recipe || [])];
                                                    recipe[ingIdx].percentage = parseInt(e.target.value);
                                                    updated[idx].recipe = recipe;
                                                    setSwatches(updated);
                                                    syncSwatchesToPaletteData(updated);
                                                  }}
                                                  className="w-full h-1 bg-slate-950 rounded-lg appearance-none cursor-pointer accent-amber-500"
                                                />
                                              </div>
                                            );
                                          })}

                                          {/* Selector to add new base color ingredients */}
                                          {(() => {
                                            const unselectedBases = availableBaseIngredients.filter(b => !(sw.recipe || []).some(r => r.colorId === b.id));
                                            if (unselectedBases.length === 0) return null;

                                            return (
                                              <select
                                                value=""
                                                onChange={(e) => {
                                                  if (!e.target.value) return;
                                                  const selectedId = e.target.value;
                                                  const updated = [...swatches];
                                                  const recipe = [...(updated[idx].recipe || [])];
                                                  
                                                  // Estimate next percentage to fit total 100
                                                  const currentSum = recipe.reduce((acc, r) => acc + r.percentage, 0);
                                                  const remaining = Math.max(5, 100 - currentSum);

                                                  recipe.push({ colorId: selectedId, percentage: remaining });
                                                  updated[idx].recipe = recipe;
                                                  setSwatches(updated);
                                                  syncSwatchesToPaletteData(updated);
                                                }}
                                                className="w-full bg-slate-950 border border-slate-850 rounded px-2 py-1 text-[10px] text-slate-300 focus:outline-none font-mono cursor-pointer"
                                                style={{ minHeight: '30px' }}
                                              >
                                                <option value="">+ Add Base Color Ingredient...</option>
                                                {unselectedBases.map((b) => (
                                                  <option key={b.id} value={b.id}>
                                                    {b.label} ({b.hex})
                                                  </option>
                                                ))}
                                              </select>
                                            );
                                          })()}
                                        </div>
                                      );
                                    })()}
                                  </div>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {swatches.length > 0 && (
                        <div className="space-y-3 pt-3 border-t border-slate-850">
                          <div className="space-y-1">
                            <label className="text-[10px] text-slate-500 font-bold uppercase">Name Extracted Palette</label>
                            <input
                              type="text"
                              value={paletteName}
                              onChange={(e) => setPaletteName(e.target.value)}
                              className="w-full bg-slate-900 border border-slate-800 rounded px-2.5 py-1.5 text-xs text-slate-200"
                            />
                          </div>

                          <button
                            onClick={handleSavePalette}
                            className="w-full py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold rounded-lg text-xs transition"
                            style={{ minHeight: '40px' }}
                          >
                            Save Extracted Palette
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: COLOR WHEEL & HARMONIES */}
          {activeSubTab === 'wheel' && (
            <div className="space-y-6 animate-fadeIn">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
                {/* Left Panel: Color Wheel & Mode selectors */}
                <div className="lg:col-span-5 space-y-6 flex flex-col items-center">
                  <div className="bg-slate-950 p-6 rounded-2xl border border-slate-850/80 w-full flex flex-col items-center space-y-5">
                    <div className="text-center">
                      <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider">Interactive Color Wheel</h4>
                      <p className="text-[10px] text-slate-500 mt-1">Tap existing dots to select your paint, or click anywhere to explore harmony points.</p>
                    </div>

                    {/* Wheel wrapper */}
                    <div className="relative w-[320px] h-[320px] select-none flex items-center justify-center">
                      {/* Gradient backdrop */}
                      <div
                        className="absolute w-[260px] h-[260px] rounded-full border border-slate-800 shadow-2xl overflow-hidden"
                        style={{
                          background: 'conic-gradient(from 0deg, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)',
                        }}
                      />
                      {/* Inner shading to represent lower saturation in the center */}
                      <div
                        className="absolute w-[260px] h-[260px] rounded-full pointer-events-none"
                        style={{
                          background: 'radial-gradient(circle, rgba(15, 23, 42, 0.95) 0%, rgba(15, 23, 42, 0.5) 35%, transparent 70%)',
                        }}
                      />
                      
                      {/* SVG overlay for indicators, connections, and interactive dots */}
                      <svg className="absolute inset-0 w-full h-full overflow-visible z-10">
                        {/* Invisible touch circle */}
                        <circle
                          cx={160}
                          cy={160}
                          r={130}
                          fill="transparent"
                          className="cursor-crosshair animate-none"
                          onClick={(e) => {
                            const rect = e.currentTarget.getBoundingClientRect();
                            const x = e.clientX - rect.left;
                            const y = e.clientY - rect.top;
                            const dx = x - 160;
                            const dy = y - 160;
                            const dist = Math.sqrt(dx * dx + dy * dy);
                            const sVal = Math.min(100, Math.round((dist / 130) * 100));
                            const angleRad = Math.atan2(dy, dx);
                            const hVal = Math.round((angleRad * 180 / Math.PI + 90 + 360) % 360);
                            const clickedHex = hslToHex(hVal, sVal, 50);
                            
                            setSelectedWheelColor({
                              id: 'custom-picked',
                              name: `Picked H:${hVal}° S:${sVal}%`,
                              hex: clickedHex,
                              notes: `Manually picked via Color Wheel`,
                              type: 'base'
                            });
                          }}
                        />

                        {/* Grid concentric rings */}
                        <circle cx={160} cy={160} r={43} fill="none" stroke="#334155" strokeWidth={1} strokeDasharray="3,3" opacity={0.5} />
                        <circle cx={160} cy={160} r={86} fill="none" stroke="#334155" strokeWidth={1} strokeDasharray="3,3" opacity={0.5} />
                        <circle cx={160} cy={160} r={130} fill="none" stroke="#475569" strokeWidth={1} strokeDasharray="4,4" opacity={0.6} />

                        {/* Axis markers */}
                        <line x1={160} y1={20} x2={160} y2={300} stroke="#334155" strokeWidth={1} strokeDasharray="2,4" opacity={0.3} />
                        <line x1={20} y1={160} x2={300} y2={160} stroke="#334155" strokeWidth={1} strokeDasharray="2,4" opacity={0.3} />

                        {/* Harmony lines/polygon */}
                        {selectedWheelColor && showHarmonyOverlay && (() => {
                          const legs = getHarmonyLegs(activeHsl.h, activeHsl.s, activeHsl.l, selectedHarmony);
                          const activeTheta = (activeHsl.h - 90) * Math.PI / 180;
                          const activeR = 130 * (activeHsl.s / 100);
                          const activePt = {
                            x: 160 + activeR * Math.cos(activeTheta),
                            y: 160 + activeR * Math.sin(activeTheta)
                          };

                          const pointsList = [activePt];
                          legs.forEach(leg => {
                            const legTheta = (leg.h - 90) * Math.PI / 180;
                            const legR = 130 * (leg.s / 100);
                            pointsList.push({
                              x: 160 + legR * Math.cos(legTheta),
                              y: 160 + legR * Math.sin(legTheta)
                            });
                          });

                          if (selectedHarmony === 'complementary') {
                            return (
                              <line
                                x1={pointsList[0].x}
                                y1={pointsList[0].y}
                                x2={pointsList[1].x}
                                y2={pointsList[1].y}
                                className="stroke-amber-400 stroke-2"
                                strokeDasharray="5,3"
                              />
                            );
                          } else if (selectedHarmony === 'monochromatic') {
                            return (
                              <line
                                x1={160}
                                y1={160}
                                x2={pointsList[0].x}
                                y2={pointsList[0].y}
                                className="stroke-amber-400 stroke-2"
                                strokeDasharray="5,3"
                              />
                            );
                          } else {
                            // Connect as polygon
                            const pointsStr = pointsList.map(p => `${p.x},${p.y}`).join(' ');
                            return (
                              <polygon
                                points={pointsStr}
                                className="fill-amber-500/10 stroke-amber-400 stroke-2"
                                strokeDasharray="4,3"
                              />
                            );
                          }
                        })()}

                        {/* Theory harmony legs target circle indicators */}
                        {selectedWheelColor && showHarmonyOverlay && getHarmonyLegs(activeHsl.h, activeHsl.s, activeHsl.l, selectedHarmony).map((leg, lIdx) => {
                          const legTheta = (leg.h - 90) * Math.PI / 180;
                          const legR = 130 * (leg.s / 100);
                          const legX = 160 + legR * Math.cos(legTheta);
                          const legY = 160 + legR * Math.sin(legTheta);
                          const targetColorHex = hslToHex(leg.h, leg.s, leg.l);

                          return (
                            <g key={lIdx}>
                              <circle
                                cx={legX}
                                cy={legY}
                                r={10}
                                className="fill-slate-900 stroke-amber-400 stroke-1"
                              />
                              <circle
                                cx={legX}
                                cy={legY}
                                r={7}
                                style={{ fill: targetColorHex }}
                                className="stroke-slate-950 stroke-1"
                              />
                            </g>
                          );
                        })}

                        {/* Render User Palette Dots */}
                        {wheelDisplayColors.filter(c => wheelSourceType === 'all' || c.type === wheelSourceType).map((c, idx) => {
                          const hsl = hexToHsl(c.hex);
                          const theta = (hsl.h - 90) * Math.PI / 180;
                          const r = 130 * (hsl.s / 100);
                          const cxLoc = 160 + r * Math.cos(theta);
                          const cyLoc = 160 + r * Math.sin(theta);
                          const isActive = selectedWheelColor?.id === c.id;

                          return (
                            <g key={idx} className="group/dot cursor-pointer" onClick={(e) => {
                              e.stopPropagation();
                              setSelectedWheelColor(c);
                            }}>
                              {/* Hover ring */}
                              <circle
                                cx={cxLoc}
                                cy={cyLoc}
                                r={12}
                                className="fill-transparent group-hover/dot:fill-slate-100/10 group-hover/dot:stroke-slate-400/40 group-hover/dot:stroke-1 transition-all"
                              />
                              {/* Double border dot */}
                              <circle
                                cx={cxLoc}
                                cy={cyLoc}
                                r={8}
                                className="stroke-slate-950 stroke-2"
                                style={{ fill: c.hex }}
                              />
                              {isActive && (
                                <circle
                                  cx={cxLoc}
                                  cy={cyLoc}
                                  r={11}
                                  className="fill-none stroke-amber-400 stroke-2"
                                />
                              )}
                              {/* Miniature tooltip */}
                              <title>{c.name} ({c.hex})</title>
                            </g>
                          );
                        })}
                      </svg>
                    </div>

                    {/* Color Wheel settings controls */}
                    <div className="w-full space-y-4 pt-3 border-t border-slate-850/60">
                      {/* Source Type Selector */}
                      <div className="space-y-1.5">
                        <span className="text-[10px] text-slate-500 font-bold uppercase block tracking-wider">Plotted Swatches:</span>
                        <div className="flex bg-slate-900 border border-slate-800 rounded-lg p-0.5">
                          {[
                            { id: 'all', label: 'All Colors' },
                            { id: 'base', label: 'Base Palette' },
                            { id: 'mixed', label: 'Mixed Recipes' }
                          ].map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => {
                                setWheelSourceType(opt.id as any);
                                setSelectedWheelColor(null);
                              }}
                              className={`flex-1 text-[10px] font-bold py-1.5 rounded transition cursor-pointer text-center ${
                                wheelSourceType === opt.id ? 'bg-amber-500 text-slate-950 shadow' : 'text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Harmony Overlay toggle */}
                      <div className="flex items-center justify-between">
                        <label className="text-[10px] text-slate-500 font-bold uppercase tracking-wider">Show Theory Overlay:</label>
                        <button
                          type="button"
                          onClick={() => setShowHarmonyOverlay(!showHarmonyOverlay)}
                          className={`w-10 h-5 rounded-full p-0.5 transition cursor-pointer ${
                            showHarmonyOverlay ? 'bg-amber-500' : 'bg-slate-800'
                          }`}
                        >
                          <div className={`w-4 h-4 rounded-full bg-slate-950 transition-transform ${
                            showHarmonyOverlay ? 'translate-x-5' : 'translate-x-0'
                          }`} />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Right Panel: Color Theory Selection & Insights Cards */}
                <div className="lg:col-span-7 space-y-6">
                  <div className="bg-slate-950 p-5 rounded-xl border border-slate-850 flex flex-col min-h-[460px] justify-between">
                    <div>
                      <div className="flex justify-between items-center border-b border-slate-800 pb-3 mb-4">
                        <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider">Color Theory Analyzer</h4>
                        {selectedWheelColor && (
                          <button
                            onClick={() => setSelectedWheelColor(null)}
                            className="text-[10px] text-slate-500 hover:text-slate-300 font-semibold"
                          >
                            Clear Selection
                          </button>
                        )}
                      </div>

                      {!selectedWheelColor ? (
                        <div className="text-center py-20 px-4 space-y-3">
                          <div className="w-10 h-10 rounded-full bg-slate-900 border border-slate-800 flex items-center justify-center mx-auto text-amber-500">
                            <Sparkles className="w-5 h-5" />
                          </div>
                          <h5 className="text-xs font-black text-slate-300 uppercase tracking-tight">No Color Selected</h5>
                          <p className="text-[10px] text-slate-500 max-w-sm mx-auto leading-relaxed">
                            Click on any color dot on the wheel, or use the interactive picker to select a custom hue and explore professional paint harmonies!
                          </p>

                          {/* Inline Quick Selector List */}
                          <div className="pt-6 space-y-2 text-left">
                            <span className="text-[9px] text-slate-500 font-bold uppercase tracking-wider block">Quick Select from active palette:</span>
                            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-[160px] overflow-y-auto pr-1">
                              {wheelDisplayColors.filter(c => wheelSourceType === 'all' || c.type === wheelSourceType).map((c) => (
                                <button
                                  key={c.id}
                                  onClick={() => setSelectedWheelColor(c)}
                                  className="flex items-center gap-2 p-1.5 bg-slate-900 hover:bg-slate-850 border border-slate-850 hover:border-slate-800 rounded transition text-left cursor-pointer"
                                >
                                  <span className="w-3.5 h-3.5 rounded border border-slate-750 shrink-0 inline-block" style={{ backgroundColor: c.hex }} />
                                  <span className="text-[10px] font-bold text-slate-300 truncate">{c.name}</span>
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-5">
                          {/* Active Color Info Card */}
                          <div className="flex items-center gap-4 bg-slate-900/60 p-3.5 rounded-xl border border-slate-850/80">
                            <div className="w-12 h-12 rounded-lg border border-slate-750 shrink-0 shadow-inner" style={{ backgroundColor: selectedWheelColor.hex }} />
                            <div className="min-w-0 flex-1">
                              <span className="text-[8px] uppercase tracking-wider font-bold text-amber-500 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded">
                                {selectedWheelColor.type === 'base' ? '🎨 Base Color' : '🧪 Mixed Recipe'}
                              </span>
                              <h4 className="text-xs font-bold text-slate-200 mt-1 truncate">{selectedWheelColor.name}</h4>
                              <p className="text-[10px] text-slate-500 font-mono mt-0.5 flex gap-2">
                                <span>HEX: {selectedWheelColor.hex}</span>
                                <span>HSL: {activeHsl.h}°, {activeHsl.s}%, {activeHsl.l}%</span>
                              </p>
                            </div>
                          </div>

                          {/* Harmony Type Selector Row */}
                          <div className="space-y-1.5">
                            <span className="text-[10px] text-slate-500 font-bold uppercase block tracking-wider">Select Color Harmony Rule:</span>
                            <div className="grid grid-cols-3 sm:grid-cols-6 gap-1">
                              {[
                                { id: 'complementary', label: 'Complement' },
                                { id: 'analogous', label: 'Analogous' },
                                { id: 'triadic', label: 'Triadic' },
                                { id: 'split', label: 'Split Comp' },
                                { id: 'square', label: 'Square' },
                                { id: 'monochromatic', label: 'Mono' }
                              ].map((hRule) => (
                                <button
                                  key={hRule.id}
                                  type="button"
                                  onClick={() => setSelectedHarmony(hRule.id as any)}
                                  className={`text-[9px] py-1.5 font-bold rounded transition cursor-pointer text-center border ${
                                    selectedHarmony === hRule.id 
                                      ? 'bg-amber-500 text-slate-950 border-amber-500 shadow' 
                                      : 'bg-slate-900 text-slate-400 border-slate-850 hover:text-slate-200 hover:border-slate-800'
                                  }`}
                                >
                                  {hRule.label}
                                </button>
                              ))}
                            </div>
                          </div>

                          {/* Harmony Results List */}
                          <div className="space-y-3 pt-2">
                            <span className="text-[10px] text-slate-500 font-bold uppercase block tracking-wider">Harmony Color Points:</span>
                            <div className="space-y-3 max-h-[250px] overflow-y-auto pr-1">
                              {getHarmonyLegs(activeHsl.h, activeHsl.s, activeHsl.l, selectedHarmony).map((leg, idx) => {
                                const legHex = hslToHex(leg.h, leg.s, leg.l);
                                const closest = findClosestColor(legHex, wheelSourceType);

                                // Match quality rating helper
                                const getMatchRating = (dist: number) => {
                                  const pct = Math.max(0, Math.min(100, Math.round(100 - dist * 1.5)));
                                  if (pct > 92) return { text: `Excellent (${pct}%)`, color: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20', isLow: false };
                                  if (pct > 80) return { text: `Good (${pct}%)`, color: 'text-teal-400 bg-teal-500/10 border-teal-500/20', isLow: false };
                                  if (pct > 65) return { text: `Moderate (${pct}%)`, color: 'text-amber-400 bg-amber-500/10 border-amber-500/20', isLow: true };
                                  return { text: `Poor Match (${pct}%)`, color: 'text-red-400 bg-red-500/10 border-red-500/20', isLow: true };
                                };

                                const rating = closest ? getMatchRating(closest.distance) : null;

                                return (
                                  <div key={idx} className="bg-slate-900 border border-slate-850 p-3 rounded-lg grid grid-cols-1 sm:grid-cols-12 gap-3 items-center">
                                    {/* Ideal Theory Swatch */}
                                    <div className="sm:col-span-5 flex items-center gap-2.5 min-w-0">
                                      <span className="w-8 h-8 rounded-md border border-slate-750 shrink-0 shadow-inner" style={{ backgroundColor: legHex }} />
                                      <div className="min-w-0 flex-1">
                                        <p className="text-[9px] font-bold text-slate-500 uppercase truncate">{leg.name}</p>
                                        <p className="text-[10px] font-bold text-slate-200 truncate">{legHex}</p>
                                        <p className="text-[9px] text-slate-500 font-mono">H:{leg.h}° S:{leg.s}% L:{leg.l}%</p>
                                      </div>
                                    </div>

                                    {/* Matching paint indicator */}
                                    <div className="sm:col-span-7 flex items-center justify-between gap-2 border-t sm:border-t-0 pt-2.5 sm:pt-0 border-slate-850">
                                      {closest ? (
                                        <div className="flex items-center gap-2 min-w-0">
                                          <span className="w-7 h-7 rounded border border-slate-750 shrink-0" style={{ backgroundColor: closest.color.hex }} />
                                          <div className="min-w-0">
                                            <p className="text-[10px] font-black text-slate-300 truncate" title={closest.color.name}>
                                              {closest.color.name}
                                            </p>
                                            <span className={`text-[8px] font-bold px-1.5 py-0.5 rounded border ${rating?.color} select-none uppercase tracking-wide inline-block mt-0.5`}>
                                              {rating?.text}
                                            </span>
                                          </div>
                                        </div>
                                      ) : (
                                        <span className="text-[9px] text-slate-500 italic">No paints plotted.</span>
                                      )}

                                      {/* Option to Append this Theory Color if match is low or if user wants to grow palette */}
                                      {(!closest || (rating?.isLow)) && (
                                        <button
                                          type="button"
                                          onClick={() => handleAddTheoryColor(leg.name, legHex)}
                                          className="text-[9px] bg-amber-500/15 hover:bg-amber-500/25 text-amber-400 border border-amber-500/20 rounded px-2 py-1.5 font-bold transition cursor-pointer select-none shrink-0"
                                          title="Add this exact color theory recommendation to your palette"
                                        >
                                          + Add Color
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Quick theory footer notes */}
                    <div className="pt-3 border-t border-slate-850 text-[9px] text-slate-500 leading-normal bg-slate-900/20 -mx-5 -mb-5 p-4 rounded-b-xl flex items-center gap-2">
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />
                      <span>
                        <strong>Color Theory Pro-tip:</strong> {
                          selectedHarmony === 'complementary' ? 'Complementary schemes offer the highest possible color contrast, ideal for striking highlights.' :
                          selectedHarmony === 'analogous' ? 'Analogous schemes create harmonious, soothing compositions commonly found in nature.' :
                          selectedHarmony === 'triadic' ? 'Triadic harmonies yield extremely vibrant, balanced palettes by spacing colors equally around the spectrum.' :
                          selectedHarmony === 'split' ? 'Split-Complementary schemes provide brilliant contrast with less visual tension than pure complements.' :
                          selectedHarmony === 'square' ? 'Square (Tetradic) rules integrate four balanced hues, providing a diverse, rich chromatic space.' :
                          'Monochromatic scales help establish immaculate values, highlights, and shadow forms within a single color root.'
                        }
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* PALETTE MANAGEMENT INVENTORY (DUPLICATE, DELETE, IMPORT, EXPORT) */}
          <div className="border-t border-slate-800 pt-6 space-y-4">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-black text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                <FolderOpen className="w-4 h-4 text-amber-500" />
                Custom Palettes Inventory ({customPalettes.length})
              </h4>
              <div className="flex items-center gap-2">
                <input
                  type="file"
                  accept=".json"
                  ref={importInputRef}
                  onChange={handleImportJson}
                  className="hidden"
                />
                <button
                  onClick={() => importInputRef.current?.click()}
                  className="flex items-center gap-1 px-3 py-1.5 bg-slate-950 hover:bg-slate-850 text-slate-300 hover:text-white border border-slate-800 rounded-lg text-[10px] font-bold"
                  style={{ minHeight: '32px' }}
                >
                  <UploadIcon className="w-3 h-3 text-amber-500" />
                  Import Palette
                </button>
              </div>
            </div>

            {customPalettes.length === 0 ? (
              <div className="text-center py-6 bg-slate-950/40 border border-dashed border-slate-850 rounded-xl text-slate-500 text-xs">
                No custom palettes found in your local studio yet. Create one or import a JSON palette file!
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {customPalettes.map((palette) => (
                  <div
                    key={palette.id}
                    className="bg-slate-950 border border-slate-850/80 rounded-xl p-4 flex flex-col justify-between hover:border-slate-850 transition"
                  >
                    <div>
                      <div className="flex justify-between items-start mb-2">
                        <div>
                          <p className="text-xs font-bold text-slate-200">{palette.name}</p>
                          <p className="text-[9px] text-slate-500 font-bold uppercase tracking-wider mt-0.5">
                            {palette.medium.replace('_', ' ')} • {palette.brand}
                          </p>
                        </div>
                        <span className="text-[8px] bg-slate-900 border border-slate-850 text-amber-500 px-2 py-0.5 rounded-full font-bold">
                          Custom Workspace
                        </span>
                      </div>

                      {/* Small visual colors preview strip */}
                      <div className="flex gap-1 overflow-x-auto py-1">
                        {palette.colors.slice(0, 10).map((color, cIdx) => (
                          <span
                            key={cIdx}
                            className="w-3.5 h-3.5 rounded-full border border-slate-800 inline-block shrink-0"
                            style={{ backgroundColor: color.hex }}
                          ></span>
                        ))}
                        {palette.colors.length > 10 && (
                          <span className="text-[8px] text-slate-500 font-bold self-center">
                            +{palette.colors.length - 10} more
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-1.5 mt-4 pt-3 border-t border-slate-900">
                      <button
                        onClick={() => handleStartEdit(palette)}
                        className="p-1.5 bg-slate-900 hover:bg-slate-850 text-slate-400 hover:text-white rounded border border-slate-850"
                        title="Edit Palette"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => handleExportJson(palette)}
                        className="p-1.5 bg-slate-900 hover:bg-slate-850 text-slate-400 hover:text-white rounded border border-slate-850"
                        title="Export JSON"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => handleDuplicate(palette)}
                        className="p-1.5 bg-slate-900 hover:bg-slate-850 text-slate-400 hover:text-white rounded border border-slate-850"
                        title="Duplicate"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => handleDeleteTrigger(palette.id)}
                        className="p-1.5 bg-red-500/10 hover:bg-red-500/20 text-red-400 rounded border border-red-500/20"
                        title="Delete"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

        </div>
      </div>
    </div>
  );
}
