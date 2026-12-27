/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Compact Stage 2B.1 Paper Alignment Diagnostics readout for the Advanced AR
 * overhead camera screen. Displays homography validity, correspondence status,
 * independent reprojection error (distinct from fitting error), paper corner
 * coordinates, and a preview visibility toggle.
 */

import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Eye,
  EyeOff,
  Loader2,
} from 'lucide-react';
import { BoardAlignmentDiagnostics, PaperSurfaceSource } from '../../ar';

interface AlignmentStatusSectionProps {
  alignment: BoardAlignmentDiagnostics | null;
  paperName: string;
  paperWidthMm: number;
  paperHeightMm: number;
  paperSurfaceSource: PaperSurfaceSource;
  showPaperOverlay: boolean;
  onTogglePaperOverlay: () => void;
}

const SOURCE_LABELS: Readonly<Record<PaperSurfaceSource, string>> = {
  'project-calibration': 'Project calibration',
  'editor-preview': 'Setup preview',
  'board-reference': 'Board reference',
};

function formatPx(n: number | null | undefined, digits: number = 2): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return `${n.toFixed(digits)} px`;
}

export default function AlignmentStatusSection({
  alignment,
  paperName,
  paperWidthMm,
  paperHeightMm,
  paperSurfaceSource,
  showPaperOverlay,
  onTogglePaperOverlay,
}: AlignmentStatusSectionProps) {
  const [expanded, setExpanded] = useState(false);

  const status = alignment?.status ?? 'tracking-lost';

  const statusConfig = (() => {
    switch (status) {
      case 'valid':
        return {
          label: 'Homography valid',
          tone: 'emerald' as const,
          detail: 'Live paper boundary locked onto the physical board.',
        };
      case 'acquiring':
        return {
          label: 'Acquiring alignment lock',
          tone: 'amber' as const,
          detail: 'Previewing paper boundary while confirming multi-frame stability.',
        };
      case 'holding':
        return {
          label: 'Tracking interrupted (holding)',
          tone: 'amber' as const,
          detail:
            alignment?.errorMessage ||
            'Live paper boundary paused until all four markers return.',
        };
      case 'ambiguous':
        return {
          label: 'Alignment ambiguous',
          tone: 'red' as const,
          detail:
            alignment?.errorMessage ||
            'Marker orientation is ambiguous; paper boundary suppressed.',
        };
      case 'correspondence-invalid':
        return {
          label: 'Correspondence invalid',
          tone: 'red' as const,
          detail:
            alignment?.errorMessage ||
            'Marker corners failed physical correspondence checks.',
        };
      case 'homography-invalid':
        return {
          label: 'Homography invalid',
          tone: 'red' as const,
          detail:
            alignment?.errorMessage ||
            'Could not compute a numerically valid perspective transform.',
        };
      case 'tracking-lost':
      default:
        return {
          label: 'Tracking lost',
          tone: 'neutral' as const,
          detail:
            alignment?.errorMessage ||
            'All four board markers are required to compute the paper boundary.',
        };
    }
  })();

  const cardClass =
    statusConfig.tone === 'emerald'
      ? 'border-sky-700/70 bg-sky-950/25 text-sky-100'
      : statusConfig.tone === 'amber'
      ? 'border-amber-700/60 bg-amber-950/25 text-amber-100'
      : statusConfig.tone === 'red'
      ? 'border-red-800/70 bg-red-950/30 text-red-100'
      : 'border-slate-800 bg-slate-950 text-slate-300';

  const statusIcon =
    statusConfig.tone === 'emerald' ? (
      <CheckCircle2 className="w-3.5 h-3.5 text-sky-400 shrink-0 mt-0.5" />
    ) : statusConfig.tone === 'amber' ? (
      <Loader2 className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
    ) : statusConfig.tone === 'red' ? (
      <AlertTriangle className="w-3.5 h-3.5 text-red-400 shrink-0 mt-0.5" />
    ) : (
      <Crosshair className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-0.5" />
    );

  return (
    <section className="space-y-2.5 pb-4 border-b border-slate-800">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
          <Crosshair className="w-3.5 h-3.5 text-sky-400 shrink-0" />
          <span>Paper Alignment Preview</span>
        </h3>
        <button
          type="button"
          onClick={onTogglePaperOverlay}
          className="flex items-center gap-1 px-2 py-0.5 rounded border border-slate-700 bg-slate-950 hover:bg-slate-800 text-[10px] font-semibold text-slate-200 cursor-pointer transition-colors"
          title={showPaperOverlay ? 'Hide paper boundary overlay' : 'Show paper boundary overlay'}
        >
          {showPaperOverlay ? (
            <>
              <Eye className="w-3 h-3 text-sky-400" />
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

      {/* Status Card */}
      <div className={`rounded-lg border px-3 py-2 text-[11px] space-y-1 ${cardClass}`}>
        <div className="flex items-start gap-2">
          {statusIcon}
          <div className="min-w-0">
            <div className="font-bold leading-tight flex items-center gap-2">
              <span>{statusConfig.label}</span>
              {alignment?.valid && (
                <span className="text-[10px] font-mono font-normal opacity-75 capitalize">
                  ({alignment.updateState})
                </span>
              )}
            </div>
            <p className="text-[10px] opacity-85 mt-0.5 leading-snug">
              {statusConfig.detail}
            </p>
          </div>
        </div>
      </div>

      {/* Paper Source & Key Error Metrics */}
      <div className="grid grid-cols-2 gap-1.5 text-[10px] font-mono tabular-nums">
        <div className="rounded bg-slate-950 border border-slate-800 px-2 py-1.5">
          <div className="text-slate-500 font-sans">Fit RMSE (16 corners)</div>
          <div className="text-slate-100 mt-0.5">
            {alignment?.fitError ? formatPx(alignment.fitError.rmsePx) : '—'}
          </div>
        </div>
        <div className="rounded bg-slate-950 border border-slate-800 px-2 py-1.5">
          <div className="text-slate-500 font-sans">Indep. LOMO RMSE</div>
          <div className="text-sky-300 mt-0.5">
            {alignment?.leaveOneMarkerOut
              ? formatPx(alignment.leaveOneMarkerOut.rmsePx)
              : '—'}
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between text-[10px] text-slate-400">
        <span className="truncate">
          {paperName} · <span className="font-mono">{paperWidthMm} × {paperHeightMm} mm</span>
        </span>
        <span className="shrink-0 text-slate-500">{SOURCE_LABELS[paperSurfaceSource]}</span>
      </div>

      {/* Expandable Alignment Details & Corner Coordinates */}
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg border border-slate-800 bg-slate-950/60 hover:bg-slate-800/70 text-[11px] text-slate-300 font-medium cursor-pointer transition-colors"
      >
        <span>Alignment Coordinates &amp; Checks</span>
        {expanded ? (
          <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
        ) : (
          <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
        )}
      </button>

      {expanded && (
        <div className="rounded-lg border border-slate-800 bg-slate-950 p-3 space-y-2.5 text-[10px] font-mono tabular-nums">
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5">
            <div>
              <dt className="text-slate-500 font-sans">Correspondence</dt>
              <dd className={alignment?.correspondenceValid ? 'text-emerald-400' : 'text-slate-400'}>
                {alignment?.correspondenceValid
                  ? `Valid (${alignment.correspondenceCount} pts)`
                  : 'Invalid / pending'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 font-sans">Paper Quad</dt>
              <dd className="text-slate-200 uppercase">
                {alignment?.paperQuadWinding ?? 'none'}
                {alignment?.mirrored ? ' (mirrored)' : ''}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 font-sans">Fit Max Error</dt>
              <dd className="text-slate-200">
                {alignment?.fitError ? formatPx(alignment.fitError.maxErrorPx) : '—'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 font-sans">Indep. LOMO Max</dt>
              <dd className="text-sky-300">
                {alignment?.leaveOneMarkerOut
                  ? formatPx(alignment.leaveOneMarkerOut.maxErrorPx)
                  : '—'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 font-sans">Center→Corners RMSE</dt>
              <dd className="text-slate-200">
                {alignment?.centerFitToCornersError
                  ? formatPx(alignment.centerFitToCornersError.rmsePx)
                  : '—'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 font-sans">Condition Ratio</dt>
              <dd className="text-slate-200">
                {alignment?.conditionRatio != null
                  ? alignment.conditionRatio.toExponential(1)
                  : '—'}
              </dd>
            </div>
          </dl>

          {alignment?.paperCornersImagePx && (
            <div className="pt-2 border-t border-slate-800/80 space-y-1">
              <div className="text-slate-400 font-sans font-semibold">
                Projected Paper Corners (native video px)
              </div>
              {alignment.paperCornersImagePx.map((c) => (
                <div key={c.corner} className="flex items-center justify-between text-slate-300">
                  <span className="text-sky-400 font-bold">P-{c.corner}</span>
                  <span>
                    ({c.imagePx.x.toFixed(1)}, {c.imagePx.y.toFixed(1)})
                  </span>
                </div>
              ))}
            </div>
          )}

          <p className="text-slate-500 font-sans leading-snug">
            LOMO error fits 3 markers (12 corners) and validates against the completely held-out 4th marker. Fit RMSE evaluates the 16-corner least-squares fit (24 redundant DOF). No artwork projection yet.
          </p>
        </div>
      )}
    </section>
  );
}
