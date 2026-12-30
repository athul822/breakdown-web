/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Lightweight tracing method selector shown before launching Standard Trace
 * or AR Trace. Stage 3.2A verifies saved board calibration readiness and
 * shows a placeholder after selecting AR Trace without starting any camera.
 */

import React, { useEffect } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  CheckCircle2,
  Loader2,
  Scan,
  SlidersHorizontal,
  Smartphone,
  X,
} from 'lucide-react';
import type {
  ArProjectCalibration,
  ArRegistrationBoard,
  ArTraceReadinessResult,
  DrawingSurfaceGeometry,
} from '../ar';
import type { TraceSetup } from './TraceMode';

export interface PreparedArTraceContext {
  traceSetup: TraceSetup;
  projectId: string;
  board: ArRegistrationBoard;
  calibration: ArProjectCalibration;
  drawingSurface: DrawingSurfaceGeometry;
}

interface TraceMethodModalProps {
  setup: TraceSetup;
  projectName: string | null;
  readiness: ArTraceReadinessResult;
  preparedArContext: PreparedArTraceContext | null;
  onSelectStandardTrace: () => void;
  onSelectArTrace: (context: PreparedArTraceContext) => void;
  onBackFromArPlaceholder: () => void;
  onOpenAdvancedArSetup: () => void;
  onClose: () => void;
}

function getSetupViewLabel(setup: TraceSetup): string {
  if (setup.viewType === 'original') return 'Original reference';
  if (setup.viewType === 'breakdown') return 'Posterized breakdown';
  if (setup.viewType === 'layers') {
    return setup.layers?.isSoloMode ? 'Solo layer map' : 'Layer build-up';
  }
  return 'Selected reference';
}

export default function TraceMethodModal({
  setup,
  projectName,
  readiness,
  preparedArContext,
  onSelectStandardTrace,
  onSelectArTrace,
  onBackFromArPlaceholder,
  onOpenAdvancedArSetup,
  onClose,
}: TraceMethodModalProps) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const previewUrl = setup.imageUrls[0] || setup.originalImageUrl || null;
  const viewLabel = getSetupViewLabel(setup);
  const canLaunchAr = readiness.status === 'ready';

  const handleStartArClick = () => {
    if (readiness.status !== 'ready') return;
    onSelectArTrace({
      traceSetup: setup,
      projectId: readiness.projectId,
      board: readiness.board,
      calibration: readiness.calibration,
      drawingSurface: readiness.drawingSurface,
    });
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-slate-950/85 backdrop-blur-sm p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="trace-method-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-xl bg-slate-900 border border-slate-800 rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[92dvh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            {previewUrl ? (
              <img
                src={previewUrl}
                alt="Selected trace reference preview"
                className="w-10 h-10 rounded-lg object-cover border border-slate-700 bg-slate-950 shrink-0"
              />
            ) : (
              <div className="w-10 h-10 rounded-lg border border-slate-700 bg-slate-950 flex items-center justify-center shrink-0">
                <Camera className="w-4 h-4 text-amber-500" />
              </div>
            )}
            <div className="min-w-0">
              <h2
                id="trace-method-modal-title"
                className="text-sm font-bold text-slate-100 leading-tight"
              >
                {preparedArContext ? 'AR Trace Ready for Next Stage' : 'Choose Tracing Method'}
              </h2>
              <p className="text-[11px] text-slate-400 truncate mt-0.5">
                {projectName ? `${projectName} · ${viewLabel}` : viewLabel}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
            aria-label="Close tracing method selector"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto p-5 space-y-4">
          {preparedArContext ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-emerald-500/35 bg-emerald-950/20 p-4 space-y-2">
                <div className="flex items-center gap-2 text-emerald-300 text-xs font-bold">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>Board Calibration Validated — Camera Integration Pending</span>
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  AR Trace camera integration will be added in the next implementation stage
                  (Stage 3.2B). No camera stream has been started. Your selected reference and
                  validated physical board calibration are preserved and ready.
                </p>
              </div>

              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border border-slate-800 bg-slate-950 p-4 text-xs">
                <div>
                  <dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    Physical Board
                  </dt>
                  <dd className="text-slate-100 font-semibold mt-0.5">
                    {preparedArContext.board.name}
                  </dd>
                </div>
                <div>
                  <dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    Board ID
                  </dt>
                  <dd className="text-slate-300 font-mono mt-0.5 break-all">
                    {preparedArContext.board.boardId}
                  </dd>
                </div>
                <div>
                  <dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    Paper Size
                  </dt>
                  <dd className="text-slate-100 font-semibold tabular-nums mt-0.5">
                    {preparedArContext.drawingSurface.name} (
                    {preparedArContext.drawingSurface.widthMm} ×{' '}
                    {preparedArContext.drawingSurface.heightMm} mm)
                  </dd>
                </div>
                <div>
                  <dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    Orientation &amp; Reference
                  </dt>
                  <dd className="text-slate-100 font-semibold capitalize mt-0.5">
                    {preparedArContext.drawingSurface.orientation} · {viewLabel}
                  </dd>
                </div>
              </dl>

              <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={onSelectStandardTrace}
                  className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold transition-colors cursor-pointer"
                  style={{ minHeight: '42px' }}
                >
                  <Smartphone className="w-4 h-4" />
                  <span>Use Standard Trace</span>
                </button>
                <button
                  type="button"
                  onClick={onOpenAdvancedArSetup}
                  className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold transition-colors cursor-pointer"
                  style={{ minHeight: '42px' }}
                >
                  <SlidersHorizontal className="w-4 h-4 text-amber-500" />
                  <span>Open Advanced AR Setup</span>
                </button>
              </div>

              <button
                type="button"
                onClick={onBackFromArPlaceholder}
                className="w-full flex items-center justify-center gap-1.5 py-2 text-xs font-semibold text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Tracing Methods</span>
              </button>
            </div>
          ) : (
            <>
              {/* Standard Trace Card */}
              <section className="rounded-xl border border-slate-800 bg-slate-950 p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-center shrink-0 mt-0.5">
                      <Smartphone className="w-4 h-4 text-amber-400" />
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-slate-100">Standard Trace</h3>
                      <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
                        Use the existing screen-based tracing experience.
                      </p>
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onSelectStandardTrace}
                  className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold transition-colors cursor-pointer"
                  style={{ minHeight: '42px' }}
                >
                  <Camera className="w-4 h-4" />
                  <span>Start Standard Trace</span>
                </button>
              </section>

              {/* AR Trace Card */}
              <section
                className={`rounded-xl border p-4 space-y-3 ${
                  readiness.status === 'ready'
                    ? 'border-emerald-500/40 bg-emerald-950/15'
                    : 'border-slate-800 bg-slate-950'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <div
                      className={`w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 mt-0.5 ${
                        readiness.status === 'ready'
                          ? 'bg-emerald-500/15 border-emerald-500/35'
                          : 'bg-slate-900 border-slate-700'
                      }`}
                    >
                      <Scan
                        className={`w-4 h-4 ${
                          readiness.status === 'ready' ? 'text-emerald-400' : 'text-amber-500'
                        }`}
                      />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-sm font-bold text-slate-100">AR Trace</h3>
                        {readiness.status === 'loading' && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 text-[10px] font-bold text-amber-300 uppercase tracking-wide">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            Checking
                          </span>
                        )}
                        {readiness.status === 'ready' && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/20 text-[10px] font-bold text-emerald-300 uppercase tracking-wide">
                            <CheckCircle2 className="w-3 h-3" />
                            Available
                          </span>
                        )}
                        {readiness.status === 'blocked' && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/15 text-[10px] font-bold text-amber-300 uppercase tracking-wide">
                            <AlertTriangle className="w-3 h-3" />
                            Unavailable
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
                        Use the overhead camera and previously calibrated physical registration board.
                      </p>
                    </div>
                  </div>
                </div>

                {readiness.status === 'loading' && (
                  <div className="flex items-center gap-2.5 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2.5 text-xs text-slate-300">
                    <Loader2 className="w-4 h-4 text-amber-400 animate-spin shrink-0" />
                    <span>{readiness.message}</span>
                  </div>
                )}

                {readiness.status === 'ready' && (
                  <>
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-lg border border-emerald-500/25 bg-slate-950/70 p-3 text-xs">
                      <div className="col-span-2 sm:col-span-1">
                        <dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                          Board Name
                        </dt>
                        <dd className="text-slate-100 font-semibold mt-0.5 truncate">
                          {readiness.board.name}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                          AR Availability
                        </dt>
                        <dd className="text-emerald-300 font-semibold mt-0.5">
                          Ready (calibrated)
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                          Paper Size
                        </dt>
                        <dd className="text-slate-200 font-medium tabular-nums mt-0.5">
                          {readiness.drawingSurface.name} ({readiness.drawingSurface.widthMm} ×{' '}
                          {readiness.drawingSurface.heightMm} mm)
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                          Orientation
                        </dt>
                        <dd className="text-slate-200 font-medium capitalize mt-0.5">
                          {readiness.drawingSurface.orientation}
                        </dd>
                      </div>
                    </dl>

                    <div className="flex flex-col sm:flex-row gap-2">
                      <button
                        type="button"
                        onClick={handleStartArClick}
                        disabled={!canLaunchAr}
                        className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-xs font-bold transition-colors cursor-pointer"
                        style={{ minHeight: '42px' }}
                      >
                        <Scan className="w-4 h-4" />
                        <span>Start AR Trace</span>
                      </button>
                      <button
                        type="button"
                        onClick={onOpenAdvancedArSetup}
                        className="flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 hover:text-slate-100 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                        style={{ minHeight: '42px' }}
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5 text-amber-500" />
                        <span>AR Setup</span>
                      </button>
                    </div>
                  </>
                )}

                {readiness.status === 'blocked' && (
                  <>
                    <div className="rounded-lg border border-amber-500/30 bg-amber-950/20 px-3 py-2.5 space-y-1.5 text-xs text-amber-100">
                      <p className="leading-relaxed">{readiness.message}</p>
                      {readiness.details && readiness.details.length > 0 && (
                        <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-amber-200/85">
                          {readiness.details.map((detail, idx) => (
                            <li key={idx}>{detail}</li>
                          ))}
                        </ul>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={onOpenAdvancedArSetup}
                      className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-xs font-bold transition-colors cursor-pointer"
                      style={{ minHeight: '42px' }}
                    >
                      <SlidersHorizontal className="w-4 h-4 text-amber-400" />
                      <span>Open Advanced AR Setup</span>
                    </button>
                  </>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
