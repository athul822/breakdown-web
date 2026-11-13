/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { Sliders, Layers, Eye, Download, Sparkles } from 'lucide-react';

export type StudioMode = 'value' | 'color';

interface ToolbarProps {
  mode: StudioMode;
  onModeChange: (mode: StudioMode) => void;
  layersCount: number;
  onLayersCountChange: (count: number) => void;
  showOutline: boolean;
  onToggleOutline: (show: boolean) => void;
  outlineOpacity: number;
  onOutlineOpacityChange: (opacity: number) => void;
  outlineThreshold: number;
  onOutlineThresholdChange: (threshold: number) => void;
  onDownloadCurrent: () => void;
  onDownloadOutline: () => void;
  isProcessing: boolean;
  activeTab: 'studio' | 'coach';
  onTabChange: (tab: 'studio' | 'coach') => void;
}

export default function Toolbar({
  mode,
  onModeChange,
  layersCount,
  onLayersCountChange,
  showOutline,
  onToggleOutline,
  outlineOpacity,
  onOutlineOpacityChange,
  outlineThreshold,
  onOutlineThresholdChange,
  onDownloadCurrent,
  onDownloadOutline,
  isProcessing,
  activeTab,
  onTabChange,
}: ToolbarProps) {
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
          <div className="border-t border-slate-800/80 pt-5 space-y-2">
            <label className="text-xs font-bold text-slate-400 uppercase tracking-wider block">Export Template</label>
            <div className="grid grid-cols-1 gap-2">
              <button
                onClick={onDownloadOutline}
                className="flex items-center justify-center gap-2 px-4 py-2.5 bg-slate-950 hover:bg-slate-850 text-xs font-semibold text-slate-300 hover:text-white border border-slate-800 rounded-lg transition-all duration-200"
                style={{ minHeight: '44px' }}
              >
                <Download className="w-3.5 h-3.5 text-amber-500" />
                Download Transparent Trace Template
              </button>
              <button
                onClick={onDownloadCurrent}
                className="flex items-center justify-center gap-2 px-4 py-2.5 bg-amber-500 hover:bg-amber-400 text-xs font-bold text-slate-950 rounded-lg transition-all duration-200 shadow-md cursor-pointer"
                style={{ minHeight: '44px' }}
                title="Download the exact composition currently displayed on the Interactive Painting Stage in full original quality"
              >
                <Download className="w-4 h-4 text-slate-950" />
                Download High-Quality Studio Export
              </button>
            </div>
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
