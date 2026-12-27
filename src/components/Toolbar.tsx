/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { Sliders, Layers, Eye, Download, Sparkles, ChevronDown, ChevronUp, Wand2, X, Loader2 } from 'lucide-react';
import {
  AIPosterizeGuidance,
  POSTERIZE_PRESETS,
  PosterizePresetId,
  PosterizeSettings,
} from '../types/posterize';
import { computeScaledDimensions } from '../utils/vectorize';

export type StudioMode = 'value' | 'color';
export type ExportResolution = 'original' | '4k' | '8k';

interface ToolbarProps {
  mode: StudioMode;
  onModeChange: (mode: StudioMode) => void;
  layersCount: number;
  onLayersCountChange: (count: number) => void;
  posterizeSettings: PosterizeSettings;
  onPosterizeSettingsChange: (settings: PosterizeSettings) => void;
  aiGuidance: AIPosterizeGuidance | null;
  isAiAnalyzing: boolean;
  aiError: string | null;
  onRunAiPosterizeGuide: () => void;
  onClearAiGuidance: () => void;
  onDismissAiError: () => void;
  showOutline: boolean;
  onToggleOutline: (show: boolean) => void;
  outlineOpacity: number;
  onOutlineOpacityChange: (opacity: number) => void;
  outlineThreshold: number;
  onOutlineThresholdChange: (threshold: number) => void;
  onDownloadCurrent: () => void;
  onDownloadSvg: () => void;
  onDownloadOutline: () => void;
  exportResolution: ExportResolution;
  onExportResolutionChange: (res: ExportResolution) => void;
  isExporting: boolean;
  exportError: string | null;
  onDismissExportError: () => void;
  imageDimensions?: { width: number; height: number } | null;
  isProcessing: boolean;
  activeTab: 'studio' | 'coach';
  onTabChange: (tab: 'studio' | 'coach') => void;
}

export default function Toolbar({
  mode,
  onModeChange,
  layersCount,
  onLayersCountChange,
  posterizeSettings,
  onPosterizeSettingsChange,
  aiGuidance,
  isAiAnalyzing,
  aiError,
  onRunAiPosterizeGuide,
  onClearAiGuidance,
  onDismissAiError,
  showOutline,
  onToggleOutline,
  outlineOpacity,
  onOutlineOpacityChange,
  outlineThreshold,
  onOutlineThresholdChange,
  onDownloadCurrent,
  onDownloadSvg,
  onDownloadOutline,
  exportResolution,
  onExportResolutionChange,
  isExporting,
  exportError,
  onDismissExportError,
  imageDimensions,
  isProcessing,
  activeTab,
  onTabChange,
}: ToolbarProps) {
  const [showRefineSliders, setShowRefineSliders] = useState(false);

  const handleSelectPreset = (presetId: Exclude<PosterizePresetId, 'custom'>) => {
    onPosterizeSettingsChange({ ...POSTERIZE_PRESETS[presetId].settings });
  };

  const handleSliderChange = (
    key: 'smoothing' | 'minRegionSize' | 'accentBoost' | 'edgeSoftness',
    value: number
  ) => {
    onPosterizeSettingsChange({
      ...posterizeSettings,
      preset: 'custom',
      [key]: value,
    });
  };
  return (
    <div id="studio-toolbar" className="bg-slate-900 border border-slate-800 rounded-xl p-6 shadow-xl space-y-6">
      {/* Navigation Tabs */}
      <div className="flex border-b border-slate-800 pb-2">
        <button
          onClick={() => onTabChange('studio')}
          className={`flex-1 pb-3 text-sm font-semibold border-b-2 transition-all duration-200 ${
            activeTab === 'studio'
              ? 'border-amber-500 text-amber-400'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
          style={{ minHeight: '44px' }}
        >
          <span className="flex items-center justify-center gap-2">
            <Layers className="w-4 h-4" />
            Breakdown Studio
          </span>
        </button>
        <button
          onClick={() => onTabChange('coach')}
          className={`flex-1 pb-3 text-sm font-semibold border-b-2 transition-all duration-200 ${
            activeTab === 'coach'
              ? 'border-amber-500 text-amber-400'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
          style={{ minHeight: '44px' }}
        >
          <span className="flex items-center justify-center gap-2">
            <Sparkles className="w-4 h-4" />
            AI Painting Coach
          </span>
        </button>
      </div>

      {activeTab === 'studio' && (
        <div className="space-y-6">
          {/* Mode Switcher */}
          <div className="space-y-2">
            <label className="text-xs font-bold text-slate-400 uppercase tracking-wider">Breakdown Target</label>
            <div className="grid grid-cols-2 gap-2 bg-slate-950 p-1 rounded-lg">
              <button
                onClick={() => onModeChange('value')}
                className={`py-2 text-xs font-semibold rounded-md transition-all duration-200 ${
                  mode === 'value'
                    ? 'bg-slate-800 text-amber-400 shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
                style={{ minHeight: '40px' }}
              >
                Tonal Values (Grisaille)
              </button>
              <button
                onClick={() => onModeChange('color')}
                className={`py-2 text-xs font-semibold rounded-md transition-all duration-200 ${
                  mode === 'color'
                    ? 'bg-slate-800 text-amber-400 shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
                style={{ minHeight: '40px' }}
              >
                Color Clusters (LAB space)
              </button>
            </div>
          </div>

          {/* Layer Count Slider */}
          <div className="space-y-2">
            <div className="flex justify-between items-center">
              <label className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-2">
                <Sliders className="w-3.5 h-3.5 text-amber-500" />
                Number of Layers
              </label>
              <span className="text-sm font-bold text-amber-400 bg-slate-950 px-2.5 py-0.5 rounded-full border border-slate-800">
                {layersCount}
              </span>
            </div>
            <input
              type="range"
              min="3"
              max="20"
              step="1"
              value={layersCount}
              onChange={(e) => onLayersCountChange(parseInt(e.target.value))}
              disabled={isProcessing}
              className="w-full h-1.5 bg-slate-950 rounded-lg appearance-none cursor-pointer accent-amber-500 disabled:opacity-50"
            />
            <div className="flex justify-between text-[10px] text-slate-500 font-medium">
              <span>3 (Simple block-in)</span>
              <span>20 (Fine detail)</span>
            </div>
          </div>

          {/* Posterization Style, AI Smart Guide & Optional Refinement Sliders */}
          <div className="border-t border-slate-800/80 pt-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-bold text-slate-400 uppercase tracking-wider">
                Posterization Style
              </label>
              <span className="text-[11px] font-semibold text-amber-400 tabular-nums">
                {posterizeSettings.preset === 'custom'
                  ? 'Custom'
                  : POSTERIZE_PRESETS[posterizeSettings.preset]?.label ?? 'Custom'}
              </span>
            </div>

            {/* Artist Presets */}
            <div className="grid grid-cols-2 gap-1.5 bg-slate-950 p-1 rounded-lg border border-slate-800/80">
              {(Object.keys(POSTERIZE_PRESETS) as Exclude<PosterizePresetId, 'custom'>[]).map((presetKey) => {
                const preset = POSTERIZE_PRESETS[presetKey];
                const isActive = posterizeSettings.preset === presetKey;
                return (
                  <button
                    key={presetKey}
                    type="button"
                    onClick={() => handleSelectPreset(presetKey)}
                    title={preset.description}
                    className={`px-2.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                      isActive
                        ? 'bg-slate-800 text-amber-400 shadow-sm'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                    style={{ minHeight: '40px' }}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            {/* AI Smart Posterize Guide Button */}
            <button
              type="button"
              onClick={onRunAiPosterizeGuide}
              disabled={isAiAnalyzing || isProcessing}
              className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-slate-950 hover:bg-slate-800 disabled:opacity-50 text-xs font-bold text-amber-400 border border-amber-500/30 hover:border-amber-500/50 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              style={{ minHeight: '42px' }}
              title="Analyze focal areas and bright accent colors with AI to optimize posterization"
            >
              <Wand2 className={`w-3.5 h-3.5 ${isAiAnalyzing ? 'animate-spin' : ''}`} />
              <span>{isAiAnalyzing ? 'Analyzing Focal Colors...' : 'AI Smart Posterize Guide'}</span>
            </button>

            {/* AI Error Feedback */}
            {aiError && (
              <div className="flex items-start justify-between gap-2 bg-red-950/30 border border-red-900/40 rounded-lg p-3 text-[11px] text-red-300">
                <span>{aiError}</span>
                <button
                  type="button"
                  onClick={onDismissAiError}
                  className="text-red-400 hover:text-red-200 p-0.5 cursor-pointer shrink-0"
                  aria-label="Dismiss AI error"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Active AI Guidance Summary */}
            {aiGuidance && (
              <div className="bg-slate-950/70 border border-slate-800 rounded-lg p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold text-amber-400">
                    AI Focal &amp; Accent Guide Active
                  </span>
                  <button
                    type="button"
                    onClick={onClearAiGuidance}
                    className="text-[11px] font-semibold text-slate-400 hover:text-slate-200 cursor-pointer"
                  >
                    Clear
                  </button>
                </div>
                <p className="text-[11px] text-slate-300 leading-relaxed">
                  {aiGuidance.artisticNote}
                </p>
                {aiGuidance.keyAccentColors.length > 0 && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-1 border-t border-slate-800/80">
                    {aiGuidance.keyAccentColors.map((anchor, idx) => (
                      <div key={idx} className="flex items-center gap-1.5 text-[10px] text-slate-300">
                        <span
                          className="w-3 h-3 rounded-sm border border-slate-700 shrink-0"
                          style={{ backgroundColor: anchor.hex }}
                        />
                        <span className="truncate max-w-[110px]">{anchor.role}</span>
                      </div>
                    ))}
                  </div>
                )}
                {aiGuidance.focalRegions.length > 0 && (
                  <div className="text-[10px] text-slate-400">
                    Focal priority: {aiGuidance.focalRegions.map((r) => r.label).join(' · ')}
                  </div>
                )}
              </div>
            )}

            {/* Expandable Smoothing & Detail Sliders */}
            <div>
              <button
                type="button"
                onClick={() => setShowRefineSliders((prev) => !prev)}
                className="w-full flex items-center justify-between py-2 text-xs font-semibold text-slate-300 hover:text-amber-400 transition-colors cursor-pointer"
                style={{ minHeight: '40px' }}
              >
                <span>Refine Shape &amp; Color</span>
                {showRefineSliders ? (
                  <ChevronUp className="w-4 h-4 text-slate-400" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-slate-400" />
                )}
              </button>

              {showRefineSliders && (
                <div className="space-y-3.5 bg-slate-950/50 p-3.5 rounded-lg border border-slate-800/60 mt-1">
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs text-slate-400 font-medium">
                      <span>Shape Smoothing</span>
                      <span className="text-amber-400 font-bold font-mono tabular-nums">
                        {posterizeSettings.smoothing}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="100"
                      step="5"
                      value={posterizeSettings.smoothing}
                      onChange={(e) => handleSliderChange('smoothing', parseInt(e.target.value, 10))}
                      className="w-full h-1.5 bg-slate-900 rounded-lg appearance-none cursor-pointer accent-amber-500"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-xs text-slate-400 font-medium">
                      <span>Speckle Cleanup</span>
                      <span className="text-amber-400 font-bold font-mono tabular-nums">
                        {posterizeSettings.minRegionSize}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="100"
                      step="5"
                      value={posterizeSettings.minRegionSize}
                      onChange={(e) => handleSliderChange('minRegionSize', parseInt(e.target.value, 10))}
                      className="w-full h-1.5 bg-slate-900 rounded-lg appearance-none cursor-pointer accent-amber-500"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-xs text-slate-400 font-medium">
                      <span>Accent Preservation</span>
                      <span className="text-amber-400 font-bold font-mono tabular-nums">
                        {posterizeSettings.accentBoost}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="100"
                      step="5"
                      value={posterizeSettings.accentBoost}
                      onChange={(e) => handleSliderChange('accentBoost', parseInt(e.target.value, 10))}
                      className="w-full h-1.5 bg-slate-900 rounded-lg appearance-none cursor-pointer accent-amber-500"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-xs text-slate-400 font-medium">
                      <span>Edge Softness</span>
                      <span className="text-amber-400 font-bold font-mono tabular-nums">
                        {posterizeSettings.edgeSoftness}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="100"
                      step="5"
                      value={posterizeSettings.edgeSoftness}
                      onChange={(e) => handleSliderChange('edgeSoftness', parseInt(e.target.value, 10))}
                      className="w-full h-1.5 bg-slate-900 rounded-lg appearance-none cursor-pointer accent-amber-500"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Outline Overlay Section */}
          <div className="border-t border-slate-800/80 pt-5 space-y-4">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-2">
                <Eye className="w-3.5 h-3.5 text-amber-500" />
                Outline Trace Overlay
              </label>
              <button
                onClick={() => onToggleOutline(!showOutline)}
                className={`px-3 py-1 text-xs font-bold rounded-full transition-all duration-200 ${
                  showOutline
                    ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30'
                    : 'bg-slate-950 text-slate-500 border border-slate-800'
                }`}
                style={{ minHeight: '32px' }}
              >
                {showOutline ? 'Enabled' : 'Disabled'}
              </button>
            </div>

            {showOutline && (
              <div className="space-y-4 bg-slate-950/40 p-3 rounded-lg border border-slate-800/40">
                {/* Opacity */}
                <div className="space-y-1">
                  <div className="flex justify-between text-xs text-slate-400 font-medium">
                    <span>Outline Opacity</span>
                    <span className="text-amber-400 font-bold">{Math.round(outlineOpacity * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min="0.1"
                    max="1.0"
                    step="0.05"
                    value={outlineOpacity}
                    onChange={(e) => onOutlineOpacityChange(parseFloat(e.target.value))}
                    className="w-full h-1.5 bg-slate-950 rounded-lg appearance-none cursor-pointer accent-amber-500"
                  />
                </div>

                {/* Threshold */}
                <div className="space-y-1">
                  <div className="flex justify-between text-xs text-slate-400 font-medium">
                    <span>Sobel Contour Detail</span>
                    <span className="text-amber-400 font-bold">{110 - outlineThreshold}</span>
                  </div>
                  <input
                    type="range"
                    min="15"
                    max="95"
                    step="1"
                    value={outlineThreshold}
                    onChange={(e) => onOutlineThresholdChange(parseInt(e.target.value))}
                    className="w-full h-1.5 bg-slate-950 rounded-lg appearance-none cursor-pointer accent-amber-500"
                  />
                  <div className="flex justify-between text-[9px] text-slate-600 font-medium">
                    <span>Broad Edges</span>
                    <span>Intense Detail</span>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Download & Export Section */}
          <div className="border-t border-slate-800/80 pt-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-bold text-slate-400 uppercase tracking-wider">
                Export Template
              </label>
              {imageDimensions && (() => {
                const dims =
                  exportResolution === '8k'
                    ? computeScaledDimensions(imageDimensions.width, imageDimensions.height, 7680)
                    : exportResolution === '4k'
                      ? computeScaledDimensions(imageDimensions.width, imageDimensions.height, 3840)
                      : imageDimensions;
                return (
                  <span className="text-[10px] font-mono font-semibold text-slate-400 tabular-nums">
                    {dims.width} × {dims.height} px
                  </span>
                );
              })()}
            </div>

            {/* Resolution Selector */}
            <div className="grid grid-cols-3 gap-1 bg-slate-950 p-1 rounded-lg border border-slate-800/80">
              {([
                { id: 'original', label: 'Original' },
                { id: '4k', label: '4K' },
                { id: '8k', label: '8K' },
              ] as { id: ExportResolution; label: string }[]).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onExportResolutionChange(opt.id)}
                  className={`py-1.5 text-xs font-bold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    exportResolution === opt.id
                      ? 'bg-slate-800 text-amber-400 shadow-sm'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                  style={{ minHeight: '34px' }}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 gap-2">
              <button
                type="button"
                onClick={onDownloadCurrent}
                disabled={isExporting || isProcessing}
                className="flex items-center justify-center gap-2 px-4 py-2.5 bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-xs font-bold text-slate-950 rounded-lg transition-all duration-200 shadow-md cursor-pointer whitespace-nowrap"
                style={{ minHeight: '44px' }}
                title="Download the active preview rasterized natively from crisp vector layers"
              >
                {isExporting ? (
                  <>
                    <Loader2 className="w-4 h-4 text-slate-950 animate-spin" />
                    <span>Rendering {exportResolution.toUpperCase()}...</span>
                  </>
                ) : (
                  <>
                    <Download className="w-4 h-4 text-slate-950" />
                    <span>
                      {exportResolution === '8k'
                        ? 'Download 8K Vector-Crisp PNG'
                        : exportResolution === '4k'
                          ? 'Download 4K Vector-Crisp PNG'
                          : 'Download High-Quality PNG'}
                    </span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={onDownloadSvg}
                disabled={isExporting || isProcessing}
                className="flex items-center justify-center gap-2 px-4 py-2.5 bg-slate-950 hover:bg-slate-800 disabled:opacity-60 text-xs font-bold text-amber-400 hover:text-amber-300 border border-amber-500/35 hover:border-amber-500/60 rounded-lg transition-all duration-200 cursor-pointer whitespace-nowrap"
                style={{ minHeight: '44px' }}
                title="Export true layered SVG vector artwork for infinite zoom, printing, or editing in Illustrator/Inkscape"
              >
                <Download className="w-3.5 h-3.5 text-amber-400" />
                <span>Download Vector SVG (Infinite Zoom)</span>
              </button>

              <button
                type="button"
                onClick={onDownloadOutline}
                className="flex items-center justify-center gap-2 px-4 py-2.5 bg-slate-950 hover:bg-slate-850 text-xs font-semibold text-slate-300 hover:text-white border border-slate-800 rounded-lg transition-all duration-200 cursor-pointer whitespace-nowrap"
                style={{ minHeight: '40px' }}
              >
                <Download className="w-3.5 h-3.5 text-amber-500" />
                Download Transparent Trace Template
              </button>
            </div>

            {exportError && (
              <div className="flex items-start justify-between gap-2 bg-red-950/30 border border-red-900/40 rounded-lg p-3 text-[11px] text-red-300">
                <span>{exportError}</span>
                <button
                  type="button"
                  onClick={onDismissExportError}
                  className="text-red-400 hover:text-red-200 p-0.5 cursor-pointer shrink-0"
                  aria-label="Dismiss export error"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'coach' && (
        <div className="space-y-4 text-xs text-slate-400 leading-relaxed bg-slate-950/40 p-4 rounded-lg border border-slate-800/60">
          <p className="font-semibold text-slate-200 mb-1 text-sm flex items-center gap-1.5">
            <Sparkles className="w-4 h-4 text-amber-500" />
            Art Tutor in Your Studio
          </p>
          <p>
            Upload a photo of your canvas next to your reference.
          </p>
          <p>
            The master art tutor will evaluate your tonal distribution, hue temperature, and suggest concrete paint-mixing ratios to fix elements and bring your canvas to life.
          </p>
        </div>
      )}
    </div>
  );
}
