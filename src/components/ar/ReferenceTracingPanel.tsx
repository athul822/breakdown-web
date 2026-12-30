/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Compact Stage 3 Reference Image Tracing panel for the Advanced AR overhead
 * camera screen. Allows selecting/uploading PNG/JPG/JPEG reference drawings,
 * previewing the active image, monitoring tracking alignment safety state, and
 * adjusting opacity, proportional scale, paper-relative position, and rotation.
 */

import React, { useRef } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  ImagePlus,
  Loader2,
  Minus,
  Pencil,
  Plus,
  RotateCcw,
  RotateCw,
  Trash2,
} from 'lucide-react';
import {
  DrawingSurfaceGeometry,
  REFERENCE_OVERLAY_LIMITS,
  ReferenceImageAsset,
  ReferenceOverlayTrackingState,
  ReferenceOverlayTransform,
} from '../../ar';

export interface ReferenceTracingLockSummary {
  isLocked: boolean;
  label: string;
  detail: string;
  tone: 'emerald' | 'amber' | 'red' | 'neutral';
  accuracyVerified: boolean;
}

interface ReferenceTracingPanelProps {
  imageAsset: ReferenceImageAsset | null;
  imageError: string | null;
  hasProjectImage: boolean;
  projectImageName: string | null;
  drawingSurface: DrawingSurfaceGeometry;
  transform: ReferenceOverlayTransform;
  trackingState: ReferenceOverlayTrackingState;
  exceedsPaperBounds: boolean;
  isTracingMode: boolean;
  /** Optional lock-mode status override used by AR Trace mode (setup mode omits this). */
  lockSummary?: ReferenceTracingLockSummary | null;
  onSelectFile: (file: File) => void;
  onUseProjectImage: () => void;
  onRemoveImage: () => void;
  onChangeTransform: (next: ReferenceOverlayTransform) => void;
  onResetPlacement: () => void;
  onToggleTracingMode: () => void;
}

function getTrackingBadgeMeta(
  state: ReferenceOverlayTrackingState,
  hasImage: boolean
): {
  label: string;
  detail: string;
  tone: 'emerald' | 'amber' | 'red' | 'neutral';
} {
  if (!hasImage) {
    return {
      label: 'No reference loaded',
      detail: 'Load a PNG or JPG drawing to align it over the physical paper.',
      tone: 'neutral',
    };
  }
  switch (state) {
    case 'aligned':
      return {
        label: 'Aligned to paper',
        detail: 'Locked to live homography and clipped to the calibrated paper boundary.',
        tone: 'emerald',
      };
    case 'acquiring':
      return {
        label: 'Acquiring lock',
        detail: 'Reference hidden until multi-frame board stability lock completes.',
        tone: 'amber',
      };
    case 'occluded':
    case 'holding':
      return {
        label: 'Marker temporarily covered',
        detail: 'Alignment held briefly using the last trusted pose. No movement detected.',
        tone: 'amber',
      };
    case 'recovering':
      return {
        label: 'Restoring tracking',
        detail: 'Verifying marker alignment before resuming live updates.',
        tone: 'amber',
      };
    case 'invalidated-board-moved':
      return {
        label: 'Board moved — invalidated',
        detail: 'Overlay stopped until alignment is reset and re-locked.',
        tone: 'red',
      };
    case 'ambiguous':
      return {
        label: 'Orientation ambiguous',
        detail: 'Reference suppressed until board orientation is unambiguous.',
        tone: 'red',
      };
    case 'correspondence-invalid':
    case 'homography-invalid':
      return {
        label: 'Alignment invalid',
        detail: 'Reference suppressed because the current perspective transform is invalid.',
        tone: 'red',
      };
    case 'tracking-lost':
    default:
      return {
        label: 'Tracking lost',
        detail: 'Reference hidden until all four registration markers are visible.',
        tone: 'neutral',
      };
  }
}

export default function ReferenceTracingPanel({
  imageAsset,
  imageError,
  hasProjectImage,
  projectImageName,
  drawingSurface,
  transform,
  trackingState,
  exceedsPaperBounds,
  isTracingMode,
  lockSummary = null,
  onSelectFile,
  onUseProjectImage,
  onRemoveImage,
  onChangeTransform,
  onResetPlacement,
  onToggleTracingMode,
}: ReferenceTracingPanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const badge =
    lockSummary && imageAsset
      ? {
          label: lockSummary.label,
          detail: lockSummary.detail,
          tone: lockSummary.tone,
        }
      : getTrackingBadgeMeta(trackingState, Boolean(imageAsset));
  const opacityPct = Math.round(transform.opacity * 100);
  const scalePct = Math.round(transform.scale * 100);
  const offsetXPct = Math.round(transform.offsetXFrac * 100);
  const offsetYPct = Math.round(transform.offsetYFrac * 100);
  const offsetXMm = transform.offsetXFrac * drawingSurface.widthMm;
  const offsetYMm = transform.offsetYFrac * drawingSurface.heightMm;
  const rotDeg = Math.round(transform.rotationDeg);

  const statusCardClass =
    badge.tone === 'emerald'
      ? 'border-emerald-700/70 bg-emerald-950/25 text-emerald-100'
      : badge.tone === 'amber'
      ? 'border-amber-700/60 bg-amber-950/25 text-amber-100'
      : badge.tone === 'red'
      ? 'border-red-800/70 bg-red-950/30 text-red-100'
      : 'border-slate-800 bg-slate-950 text-slate-300';

  const statusIcon =
    badge.tone === 'emerald' ? (
      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
    ) : badge.tone === 'amber' ? (
      <Loader2 className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
    ) : badge.tone === 'red' ? (
      <AlertTriangle className="w-3.5 h-3.5 text-red-400 shrink-0 mt-0.5" />
    ) : (
      <Pencil className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-0.5" />
    );

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset input value so re-selecting the same file still fires onChange
    e.target.value = '';
    if (file) {
      onSelectFile(file);
    }
  };

  const updateField = <K extends keyof ReferenceOverlayTransform>(
    key: K,
    value: ReferenceOverlayTransform[K]
  ) => {
    onChangeTransform({ ...transform, [key]: value });
  };

  const stepScale = (delta: number) => {
    const next = Math.max(
      REFERENCE_OVERLAY_LIMITS.minScale,
      Math.min(REFERENCE_OVERLAY_LIMITS.maxScale, Math.round((transform.scale + delta) * 100) / 100)
    );
    updateField('scale', next);
  };

  const rotateBy = (deltaDeg: number) => {
    let next = ((transform.rotationDeg + deltaDeg + 180) % 360 + 360) % 360 - 180;
    if (next === -180 && deltaDeg > 0) next = 180;
    updateField('rotationDeg', Math.round(next));
  };

  return (
    <section className="space-y-3 pb-4 border-b border-slate-800">
      {/* Header + Show/Hide toggle */}
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
          <Pencil className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span>Reference Image Tracing</span>
        </h3>
        <button
          type="button"
          onClick={() => updateField('visible', !transform.visible)}
          disabled={!imageAsset}
          className="flex items-center gap-1 px-2 py-0.5 rounded border border-slate-700 bg-slate-950 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed text-[10px] font-semibold text-slate-200 cursor-pointer transition-colors"
          title={transform.visible ? 'Hide reference overlay' : 'Show reference overlay'}
        >
          {transform.visible ? (
            <>
              <Eye className="w-3 h-3 text-amber-400" />
              <span>Shown</span>
            </>
          ) : (
            <>
              <EyeOff className="w-3 h-3 text-slate-500" />
              <span>Hidden</span>
            </>
          )}
        </button>
      </div>

      {/* Live Alignment Safety Status */}
      <div className={`rounded-lg border px-3 py-2 text-[11px] ${statusCardClass}`}>
        <div className="flex items-start gap-2">
          {statusIcon}
          <div className="min-w-0">
            <div className="font-bold leading-tight">{badge.label}</div>
            <p className="text-[10px] opacity-85 mt-0.5 leading-snug">{badge.detail}</p>
          </div>
        </div>
      </div>

      {/* Hidden File Input (PNG, JPG, JPEG) */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,.png,.jpg,.jpeg"
        onChange={handleFileChange}
        className="hidden"
        aria-label="Upload reference image for AR tracing"
      />

      {/* Reference Image Selector / Preview */}
      {imageAsset ? (
        <div className="rounded-lg border border-slate-800 bg-slate-950 p-2.5 space-y-2.5">
          <div className="flex items-center gap-2.5">
            <div className="w-14 h-14 rounded-md bg-slate-900 border border-slate-800 flex items-center justify-center overflow-hidden shrink-0">
              <img
                src={imageAsset.src}
                alt={imageAsset.name}
                className="max-w-full max-h-full object-contain"
              />
            </div>
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="text-xs font-semibold text-slate-100 truncate" title={imageAsset.name}>
                {imageAsset.name}
              </p>
              <p className="text-[10px] font-mono text-slate-400 tabular-nums">
                {imageAsset.naturalWidth > 0 && imageAsset.naturalHeight > 0
                  ? `${imageAsset.naturalWidth} × ${imageAsset.naturalHeight} px · ${(
                      imageAsset.naturalWidth / imageAsset.naturalHeight
                    ).toFixed(2)}:1`
                  : 'Loading image...'}
              </p>
              <p className="text-[10px] text-slate-500">
                {imageAsset.origin === 'project' ? 'Project image' : 'Session upload'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex-1 flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-md border border-slate-700 bg-slate-900 hover:bg-slate-800 text-[11px] font-semibold text-slate-100 cursor-pointer transition-colors"
            >
              <ImagePlus className="w-3.5 h-3.5 text-amber-400" />
              <span>Change Image</span>
            </button>
            {hasProjectImage && imageAsset.origin === 'upload' && (
              <button
                type="button"
                onClick={onUseProjectImage}
                className="py-1.5 px-2.5 rounded-md border border-slate-700 bg-slate-900 hover:bg-slate-800 text-[11px] font-medium text-slate-300 cursor-pointer transition-colors whitespace-nowrap"
                title={projectImageName ? `Use project image (${projectImageName})` : 'Use project image'}
              >
                Project
              </button>
            )}
            <button
              type="button"
              onClick={onRemoveImage}
              className="p-1.5 rounded-md border border-slate-700 bg-slate-900 hover:bg-red-950/40 hover:border-red-800/70 text-slate-400 hover:text-red-300 cursor-pointer transition-colors"
              aria-label="Remove reference image"
              title="Remove reference image"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-1.5">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="w-full flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg border border-dashed border-slate-700 hover:border-amber-500/70 bg-slate-950 hover:bg-slate-900 text-xs font-semibold text-slate-100 cursor-pointer transition-colors"
          >
            <ImagePlus className="w-4 h-4 text-amber-400" />
            <span>Select Reference Image (PNG / JPG)</span>
          </button>
          {hasProjectImage && (
            <button
              type="button"
              onClick={onUseProjectImage}
              className="w-full py-1.5 px-2.5 rounded-md border border-slate-800 bg-slate-950/70 hover:bg-slate-800 text-[11px] font-medium text-amber-400 cursor-pointer transition-colors truncate"
            >
              Use project image{projectImageName ? `: ${projectImageName}` : ''}
            </button>
          )}
        </div>
      )}

      {/* Inline Image Error */}
      {imageError && (
        <div className="rounded-lg border border-red-800/70 bg-red-950/30 px-2.5 py-2 text-[10px] text-red-200 leading-snug">
          {imageError}
        </div>
      )}

      {/* Paper-Relative Tracing Controls */}
      {imageAsset && (
        <div className="space-y-2.5 pt-1">
          {/* Opacity */}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <label htmlFor="ar-ref-opacity" className="text-slate-300 font-medium">
                Opacity
              </label>
              <span className="font-mono text-amber-400 tabular-nums">{opacityPct}%</span>
            </div>
            <input
              id="ar-ref-opacity"
              type="range"
              min={0}
              max={100}
              step={1}
              value={opacityPct}
              onChange={(e) => updateField('opacity', Number(e.target.value) / 100)}
              className="w-full h-1.5 bg-slate-950 rounded-lg appearance-none cursor-pointer accent-amber-500"
            />
          </div>

          {/* Scale */}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <label htmlFor="ar-ref-scale" className="text-slate-300 font-medium">
                Scale
              </label>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => stepScale(-0.05)}
                  className="p-0.5 rounded bg-slate-950 border border-slate-700 hover:bg-slate-800 text-slate-300 cursor-pointer"
                  aria-label="Decrease scale"
                >
                  <Minus className="w-3 h-3" />
                </button>
                <span className="font-mono text-slate-100 tabular-nums w-10 text-center">
                  {scalePct}%
                </span>
                <button
                  type="button"
                  onClick={() => stepScale(0.05)}
                  className="p-0.5 rounded bg-slate-950 border border-slate-700 hover:bg-slate-800 text-slate-300 cursor-pointer"
                  aria-label="Increase scale"
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>
            </div>
            <input
              id="ar-ref-scale"
              type="range"
              min={Math.round(REFERENCE_OVERLAY_LIMITS.minScale * 100)}
              max={Math.round(REFERENCE_OVERLAY_LIMITS.maxScale * 100)}
              step={1}
              value={scalePct}
              onChange={(e) => updateField('scale', Number(e.target.value) / 100)}
              className="w-full h-1.5 bg-slate-950 rounded-lg appearance-none cursor-pointer accent-amber-500"
            />
          </div>

          {/* Position X / Y (paper-relative) */}
          <div className="grid grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px]">
                <label htmlFor="ar-ref-x" className="text-slate-400 font-medium">
                  Position X
                </label>
                <span className="font-mono text-slate-200 tabular-nums">
                  {offsetXMm >= 0 ? '+' : ''}
                  {offsetXMm.toFixed(0)}mm
                </span>
              </div>
              <input
                id="ar-ref-x"
                type="range"
                min={Math.round(REFERENCE_OVERLAY_LIMITS.minOffsetFrac * 100)}
                max={Math.round(REFERENCE_OVERLAY_LIMITS.maxOffsetFrac * 100)}
                step={1}
                value={offsetXPct}
                onChange={(e) => updateField('offsetXFrac', Number(e.target.value) / 100)}
                className="w-full h-1.5 bg-slate-950 rounded-lg appearance-none cursor-pointer accent-sky-400"
                aria-label="Horizontal position relative to paper"
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px]">
                <label htmlFor="ar-ref-y" className="text-slate-400 font-medium">
                  Position Y
                </label>
                <span className="font-mono text-slate-200 tabular-nums">
                  {offsetYMm >= 0 ? '+' : ''}
                  {offsetYMm.toFixed(0)}mm
                </span>
              </div>
              <input
                id="ar-ref-y"
                type="range"
                min={Math.round(REFERENCE_OVERLAY_LIMITS.minOffsetFrac * 100)}
                max={Math.round(REFERENCE_OVERLAY_LIMITS.maxOffsetFrac * 100)}
                step={1}
                value={offsetYPct}
                onChange={(e) => updateField('offsetYFrac', Number(e.target.value) / 100)}
                className="w-full h-1.5 bg-slate-950 rounded-lg appearance-none cursor-pointer accent-sky-400"
                aria-label="Vertical position relative to paper"
              />
            </div>
          </div>

          {/* Rotation */}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <label htmlFor="ar-ref-rot" className="text-slate-300 font-medium">
                Rotation
              </label>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => rotateBy(-90)}
                  className="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-700 hover:bg-slate-800 text-[10px] font-mono text-slate-300 cursor-pointer flex items-center gap-0.5"
                  title="Rotate 90° counter-clockwise"
                >
                  <RotateCcw className="w-2.5 h-2.5" />
                  <span>90°</span>
                </button>
                <span className="font-mono text-slate-100 tabular-nums w-9 text-center">
                  {rotDeg}°
                </span>
                <button
                  type="button"
                  onClick={() => rotateBy(90)}
                  className="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-700 hover:bg-slate-800 text-[10px] font-mono text-slate-300 cursor-pointer flex items-center gap-0.5"
                  title="Rotate 90° clockwise"
                >
                  <RotateCw className="w-2.5 h-2.5" />
                  <span>90°</span>
                </button>
              </div>
            </div>
            <input
              id="ar-ref-rot"
              type="range"
              min={REFERENCE_OVERLAY_LIMITS.minRotationDeg}
              max={REFERENCE_OVERLAY_LIMITS.maxRotationDeg}
              step={1}
              value={rotDeg}
              onChange={(e) => updateField('rotationDeg', Number(e.target.value))}
              className="w-full h-1.5 bg-slate-950 rounded-lg appearance-none cursor-pointer accent-amber-500"
            />
          </div>

          {exceedsPaperBounds && (
            <p className="text-[10px] text-amber-300/90 leading-snug">
              Image extends outside {drawingSurface.widthMm} × {drawingSurface.heightMm} mm paper and is clipped to the paper edge.
            </p>
          )}

          {/* Guide toggle + Reset + Start Tracing */}
          <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px]">
            <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={transform.showPlacementGuide}
                onChange={(e) => updateField('showPlacementGuide', e.target.checked)}
                className="accent-sky-400 rounded cursor-pointer"
              />
              <span>Placement guide</span>
            </label>
            <button
              type="button"
              onClick={onResetPlacement}
              className="flex items-center gap-1 px-2 py-1 rounded-md border border-slate-700 bg-slate-950 hover:bg-slate-800 text-[10px] font-semibold text-slate-300 cursor-pointer transition-colors"
              title="Reset scale, position, and rotation to default paper fit"
            >
              <RotateCcw className="w-3 h-3 text-slate-400" />
              <span>Reset</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onToggleTracingMode}
            className={`w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
              isTracingMode
                ? 'bg-slate-800 hover:bg-slate-700 border border-amber-500/60 text-amber-300'
                : 'bg-amber-500 hover:bg-amber-400 text-slate-950'
            }`}
          >
            <Pencil className="w-3.5 h-3.5" />
            <span>{isTracingMode ? 'Adjust Placement' : 'Start Tracing'}</span>
          </button>
        </div>
      )}
    </section>
  );
}
