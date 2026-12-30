/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Stage 2B.1.1 — "Physical Alignment Accuracy Test" UI panel.
 *
 * Provides calibration sheet PDF export, session controls, 9-target 3×3
 * progress & retake selectors, tracking-loss / movement warnings, visual error
 * distribution, distinct metric reporting, and JSON report export.
 */

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Download,
  FileSpreadsheet,
  Play,
  RotateCcw,
  Target,
  XCircle,
} from 'lucide-react';
import {
  AlignmentValidationSession,
  BoardAlignmentDiagnostics,
  DrawingSurfaceGeometry,
  LiveMappingGeometrySnapshot,
  ValidationTargetId,
  buildAlignmentValidationFilename,
  buildAlignmentValidationReport,
  computeValidationStats,
  downloadCalibrationSheetPdf,
  getCalibrationSheetPrinterNote,
  triggerValidationReportDownload,
} from '../../ar';

interface AlignmentValidationPanelProps {
  boardId: string;
  projectName?: string | null;
  drawingSurface: DrawingSurfaceGeometry;
  alignment: BoardAlignmentDiagnostics | null;
  session: AlignmentValidationSession | null;
  tapFeedback: { type: 'error' | 'info'; text: string } | null;
  getLiveMappingGeometry?: () => LiveMappingGeometrySnapshot;
  onStartValidation: () => void;
  onCancelValidation: () => void;
  onResetValidation: () => void;
  onSelectTarget: (targetId: ValidationTargetId, allowRetake: boolean) => void;
}

function fmtMm(n: number | null | undefined, digits: number = 2): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return `${n.toFixed(digits)} mm`;
}

function fmtPx(n: number | null | undefined, digits: number = 1): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return `${n.toFixed(digits)} px`;
}

export default function AlignmentValidationPanel({
  boardId,
  projectName,
  drawingSurface,
  alignment,
  session,
  tapFeedback,
  getLiveMappingGeometry,
  onStartValidation,
  onCancelValidation,
  onResetValidation,
  onSelectTarget,
}: AlignmentValidationPanelProps) {
  const [showInstructions, setShowInstructions] = useState(false);
  const [showTable, setShowTable] = useState(false);
  const [showMappingDiag, setShowMappingDiag] = useState(false);
  const [exportNotice, setExportNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const printerNote = useMemo(
    () => getCalibrationSheetPrinterNote(drawingSurface),
    [drawingSurface]
  );

  const stats = useMemo(
    () => (session ? computeValidationStats(session.measurements) : null),
    [session]
  );

  const homographyStatusLabel = (() => {
    if (!alignment) return { label: 'Tracking lost', tone: 'text-slate-400' };
    switch (alignment.status) {
      case 'valid':
        return { label: 'Locked & ready', tone: 'text-emerald-400' };
      case 'acquiring':
        return { label: 'Acquiring lock', tone: 'text-amber-400' };
      case 'holding':
        return { label: 'Holding (paused)', tone: 'text-amber-400' };
      case 'ambiguous':
        return { label: 'Ambiguous', tone: 'text-red-400' };
      case 'correspondence-invalid':
      case 'homography-invalid':
        return { label: 'Homography invalid', tone: 'text-red-400' };
      case 'tracking-lost':
      default:
        return { label: 'Tracking lost', tone: 'text-slate-400' };
    }
  })();

  const handleDownloadSheet = () => {
    setExportNotice(null);
    const result = downloadCalibrationSheetPdf(drawingSurface, {
      boardId,
      projectName,
    });
    if (result.ok) {
      setExportNotice({
        type: 'success',
        text: `Downloaded ${result.filename} (${drawingSurface.widthMm} × ${drawingSurface.heightMm} mm). Print at 100% / Actual Size.`,
      });
    } else {
      setExportNotice({
        type: 'error',
        text: result.error || 'Could not generate calibration sheet PDF.',
      });
    }
  };

  const handleExportReport = () => {
    if (!session) return;
    setExportNotice(null);
    try {
      const report = buildAlignmentValidationReport(session);
      const filename = buildAlignmentValidationFilename(session);
      triggerValidationReportDownload(report, filename);
      setExportNotice({
        type: 'success',
        text: `Exported ${filename} (${report.measuredTargetAlignment.completedCount}/9 measured targets, no images).`,
      });
    } catch (err: any) {
      setExportNotice({
        type: 'error',
        text: err?.message || 'Could not export validation report.',
      });
    }
  };

  const activeTarget = session?.activeTargetId
    ? session.targets.find((t) => t.id === session.activeTargetId) ?? null
    : null;

  const isRunning =
    session &&
    (session.status === 'active' ||
      session.status === 'paused-tracking-lost' ||
      session.status === 'complete' ||
      session.status === 'invalidated-board-moved');

  const maxObservedMm = stats?.maxErrorMm ?? 0;

  return (
    <section className="space-y-3 pb-4 border-b border-slate-800">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
          <Target className="w-3.5 h-3.5 text-fuchsia-400 shrink-0" />
          <span>Physical Alignment Accuracy Test</span>
        </h3>
        <span className={`text-[10px] font-mono ${homographyStatusLabel.tone}`}>
          {homographyStatusLabel.label}
        </span>
      </div>

      {/* Calibration Sheet Download */}
      <div className="space-y-1.5">
        <button
          type="button"
          onClick={handleDownloadSheet}
          className="w-full flex items-center justify-center gap-2 py-2 px-3 bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-100 font-semibold text-xs rounded-lg transition-colors cursor-pointer"
        >
          <Download className="w-3.5 h-3.5 text-fuchsia-400 shrink-0" />
          <span>
            Calibration Sheet ({drawingSurface.widthMm} × {drawingSurface.heightMm} mm)
          </span>
        </button>

        <button
          type="button"
          onClick={() => setShowInstructions((prev) => !prev)}
          className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg border border-slate-800 bg-slate-950/50 hover:bg-slate-800/60 text-[11px] text-slate-300 cursor-pointer"
        >
          <span>Print &amp; Positioning Instructions</span>
          {showInstructions ? (
            <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
          )}
        </button>

        {showInstructions && (
          <div className="rounded-lg border border-slate-800 bg-slate-950 p-2.5 space-y-1.5 text-[10px] text-slate-300 leading-relaxed">
            <ol className="list-decimal list-inside space-y-1">
              <li>
                Print the calibration sheet at <strong className="text-slate-100">100% / Actual Size</strong> with Fit to Page OFF.
              </li>
              <li>
                Verify the printed scale ruler with a physical ruler before testing.
              </li>
              <li>
                Place the sheet flat inside your registration board&rsquo;s exact paper brackets so all four ArUco markers remain visible.
              </li>
              <li>
                Tap <strong className="text-slate-100">Start Validation</strong>, then either tap the <strong className="text-slate-100">actual printed centre</strong> of each target or drag the pink crosshair onto the centre and tap <strong className="text-slate-100">Confirm Alignment</strong>.
              </li>
            </ol>
            {printerNote && (
              <p className="text-amber-300/90 border-t border-slate-800 pt-1.5">
                {printerNote}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Session Action Controls */}
      {!isRunning ? (
        <button
          type="button"
          onClick={onStartValidation}
          disabled={!alignment || !alignment.valid || !alignment.isStableLock}
          className="w-full flex items-center justify-center gap-2 py-2.5 px-3 bg-fuchsia-600 hover:bg-fuchsia-500 disabled:opacity-45 disabled:cursor-not-allowed text-white font-bold text-xs rounded-lg transition-colors cursor-pointer"
        >
          <Play className="w-3.5 h-3.5" />
          <span>Start Validation</span>
        </button>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onResetValidation}
            className="flex items-center justify-center gap-1.5 py-2 px-3 bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5 text-amber-400" />
            <span>Reset</span>
          </button>
          <button
            type="button"
            onClick={onCancelValidation}
            className="flex items-center justify-center gap-1.5 py-2 px-3 bg-slate-950 hover:bg-red-950/40 border border-slate-700 hover:border-red-800/70 text-slate-300 hover:text-red-300 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
          >
            <XCircle className="w-3.5 h-3.5" />
            <span>Cancel</span>
          </button>
        </div>
      )}

      {!isRunning && (!alignment || !alignment.valid || !alignment.isStableLock) && (
        <p className="text-[10px] text-slate-400 leading-snug">
          Lock all four registration markers with a valid homography before starting validation.
        </p>
      )}

      {/* Tracking Lost / Board Moved Warnings */}
      {session?.status === 'paused-tracking-lost' && (
        <div className="rounded-lg border border-amber-700/70 bg-amber-950/30 p-2.5 text-[11px] text-amber-100 flex items-start gap-2">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
          <div className="leading-snug">
            <div className="font-bold">Test paused — tracking lost</div>
            <p className="text-[10px] opacity-85 mt-0.5">
              {session.pauseReason ||
                'Restore clear visibility of all four markers to continue tapping targets.'}
            </p>
          </div>
        </div>
      )}

      {session?.status === 'invalidated-board-moved' && (
        <div className="rounded-lg border border-red-800/80 bg-red-950/35 p-2.5 text-[11px] text-red-100 space-y-2">
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-3.5 h-3.5 text-red-400 shrink-0 mt-0.5" />
            <div className="leading-snug">
              <div className="font-bold">
                Measurements invalidated
                {session.invalidatedMeasurementCount > 0
                  ? ` (${session.invalidatedMeasurementCount} cleared)`
                  : ''}
              </div>
              <p className="text-[10px] opacity-90 mt-0.5">
                {session.invalidationReason ||
                  'The registration board or camera moved during testing.'}
              </p>
              {session.lastMovementCheck && (
                <p className="text-[10px] font-mono text-red-200/80 mt-1 tabular-nums">
                  Shift:{' '}
                  {session.lastMovementCheck.maxShiftMm !== null
                    ? `${session.lastMovementCheck.maxShiftMm.toFixed(2)} mm`
                    : '—'}{' '}
                  ({session.lastMovementCheck.maxShiftPx.toFixed(1)} px) · Trigger:{' '}
                  {session.lastMovementCheck.trigger}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onStartValidation}
            disabled={!alignment || !alignment.valid || !alignment.isStableLock}
            className="w-full py-1.5 px-2.5 rounded-md bg-red-600 hover:bg-red-500 disabled:opacity-45 text-white text-[11px] font-bold cursor-pointer"
          >
            Restart Validation
          </button>
        </div>
      )}

      {/* Active Target Prompt */}
      {session && session.status === 'active' && activeTarget && (
        <div className="rounded-lg border border-fuchsia-700/60 bg-fuchsia-950/25 px-3 py-2 text-[11px] text-fuchsia-100 flex items-start gap-2">
          <Crosshair className="w-3.5 h-3.5 text-fuchsia-300 shrink-0 mt-0.5" />
          <div className="leading-snug">
            <div className="font-bold">
              Tap printed target: {activeTarget.id} ({activeTarget.label})
            </div>
            <div className="text-[10px] font-mono text-fuchsia-200/80 mt-0.5">
              Expected paper: ({activeTarget.paperMm.xMm.toFixed(1)},{' '}
              {activeTarget.paperMm.yMm.toFixed(1)}) mm
            </div>
          </div>
        </div>
      )}

      {/* Inline Tap Error Feedback */}
      {tapFeedback && (
        <div
          className={`rounded-lg border px-2.5 py-2 text-[10px] leading-snug ${
            tapFeedback.type === 'error'
              ? 'border-red-800/70 bg-red-950/30 text-red-200'
              : 'border-slate-700 bg-slate-950 text-slate-300'
          }`}
        >
          {tapFeedback.text}
        </div>
      )}

      {/* 3x3 Target Progress & Error Distribution Grid */}
      {session && (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-semibold text-slate-300">
              Targets Measured
            </span>
            <span className="font-mono text-slate-300 tabular-nums">
              {stats?.completedCount ?? 0} / 9
            </span>
          </div>

          <div
            className="grid grid-cols-3 gap-1.5"
            role="group"
            aria-label="9 calibration target progress and error distribution"
          >
            {session.targets.map((t) => {
              const m = session.measurements[t.id];
              const isActive =
                session.status !== 'invalidated-board-moved' &&
                session.activeTargetId === t.id;
              const rel =
                m && maxObservedMm > 0 ? Math.min(1, m.errorMm / maxObservedMm) : 0;

              let bgStyle: string;
              if (isActive) {
                bgStyle = 'bg-fuchsia-950/55 border-fuchsia-400 text-fuchsia-100';
              } else if (m) {
                bgStyle =
                  rel > 0.75
                    ? 'bg-sky-900/60 border-sky-500/70 text-sky-100'
                    : rel > 0.35
                    ? 'bg-sky-950/60 border-sky-700/70 text-sky-200'
                    : 'bg-emerald-950/45 border-emerald-700/60 text-emerald-200';
              } else {
                bgStyle =
                  'bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-600';
              }

              return (
                <button
                  key={t.id}
                  type="button"
                  disabled={session.status === 'invalidated-board-moved'}
                  onClick={() => onSelectTarget(t.id, Boolean(m))}
                  className={`rounded-lg border px-2 py-2 text-center transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${bgStyle}`}
                  title={
                    m
                      ? `${t.label}: ${fmtMm(m.errorMm)} (${fmtPx(m.errorPx)}). Click to retake.`
                      : `Select ${t.label} (${t.paperMm.xMm}, ${t.paperMm.yMm}) mm`
                  }
                >
                  <div className="flex items-center justify-center gap-1 text-[10px] font-mono font-bold">
                    <span>{t.id}</span>
                    {m && <CheckCircle2 className="w-2.5 h-2.5 text-emerald-400 shrink-0" />}
                  </div>
                  <div className="text-[10px] font-mono tabular-nums mt-0.5 opacity-90">
                    {m ? `${m.errorMm.toFixed(2)}mm` : `${Math.round(t.fracX * 100)}/${Math.round(t.fracY * 100)}%`}
                  </div>
                </button>
              );
            })}
          </div>
          <p className="text-[10px] text-slate-500">
            Click any recorded target cell to retake it individually. Colour shading indicates relative error across this session only (no pass/fail threshold applied).
          </p>
        </div>
      )}

      {/* Aggregate Results Summary */}
      {session && stats && stats.completedCount > 0 && (
        <div className="space-y-2.5 pt-1">
          <div className="rounded-lg border border-slate-800 bg-slate-950 p-2.5 space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-bold text-slate-100">
                Measured Physical Alignment Error
              </span>
              <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                {stats.isComplete ? 'Complete (9/9)' : `Partial (${stats.completedCount}/9)`}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-1.5 text-[10px] font-mono tabular-nums">
              <div className="rounded bg-slate-900/90 border border-slate-800 px-2 py-1.5">
                <div className="text-slate-500 font-sans">Mean Error</div>
                <div className="text-slate-100 text-xs font-bold mt-0.5">
                  {fmtMm(stats.meanErrorMm)}
                </div>
                <div className="text-slate-400">{fmtPx(stats.meanErrorPx)}</div>
              </div>
              <div className="rounded bg-slate-900/90 border border-slate-800 px-2 py-1.5">
                <div className="text-slate-500 font-sans">RMS Error</div>
                <div className="text-fuchsia-300 text-xs font-bold mt-0.5">
                  {fmtMm(stats.rmsErrorMm)}
                </div>
                <div className="text-slate-400">{fmtPx(stats.rmsErrorPx)}</div>
              </div>
              <div className="rounded bg-slate-900/90 border border-slate-800 px-2 py-1.5">
                <div className="text-slate-500 font-sans">Min Error</div>
                <div className="text-emerald-300 mt-0.5">
                  {fmtMm(stats.minErrorMm)}
                  {stats.minErrorTargetId ? ` (${stats.minErrorTargetId})` : ''}
                </div>
              </div>
              <div className="rounded bg-slate-900/90 border border-slate-800 px-2 py-1.5">
                <div className="text-slate-500 font-sans">Max Error</div>
                <div className="text-sky-300 mt-0.5">
                  {fmtMm(stats.maxErrorMm)}
                  {stats.maxErrorTargetId ? ` (${stats.maxErrorTargetId})` : ''}
                </div>
              </div>
            </div>

            {/* Explicit separation of the three distinct error metrics */}
            <div className="border-t border-slate-800 pt-2 space-y-1 text-[10px]">
              <div className="text-slate-400 font-semibold">
                Separate Error Metrics (Do Not Combine)
              </div>
              <div className="flex items-center justify-between font-mono tabular-nums text-slate-300">
                <span className="font-sans text-slate-500">Physical target RMS:</span>
                <span className="text-fuchsia-300">{fmtMm(stats.rmsErrorMm)}</span>
              </div>
              <div className="flex items-center justify-between font-mono tabular-nums text-slate-300">
                <span className="font-sans text-slate-500">Homography fit RMSE (16 corners):</span>
                <span>
                  {session.latestHomographySnapshot?.fitError
                    ? fmtPx(session.latestHomographySnapshot.fitError.rmsePx, 2)
                    : '—'}
                </span>
              </div>
              <div className="flex items-center justify-between font-mono tabular-nums text-slate-300">
                <span className="font-sans text-slate-500">Leave-One-Marker-Out RMSE:</span>
                <span>
                  {session.latestHomographySnapshot?.leaveOneMarkerOut
                    ? fmtPx(session.latestHomographySnapshot.leaveOneMarkerOut.rmsePx, 2)
                    : '—'}
                </span>
              </div>
            </div>
          </div>

          {/* Expandable Per-Target Breakdown Table */}
          <button
            type="button"
            onClick={() => setShowTable((prev) => !prev)}
            className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg border border-slate-800 bg-slate-950/60 hover:bg-slate-800/70 text-[11px] text-slate-300 cursor-pointer"
          >
            <span>Per-Target Error Breakdown</span>
            {showTable ? (
              <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
            )}
          </button>

          {showTable && (
            <div className="rounded-lg border border-slate-800 bg-slate-950 overflow-x-auto">
              <table className="w-full text-[10px] font-mono tabular-nums">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-500 text-left">
                    <th className="py-1.5 px-2 font-sans">ID</th>
                    <th className="py-1.5 px-1.5 font-sans">ΔX mm</th>
                    <th className="py-1.5 px-1.5 font-sans">ΔY mm</th>
                    <th className="py-1.5 px-1.5 font-sans">Err mm</th>
                    <th className="py-1.5 px-2 font-sans">Err px</th>
                  </tr>
                </thead>
                <tbody>
                  {session.targets.map((t) => {
                    const m = session.measurements[t.id];
                    return (
                      <tr key={t.id} className="border-b border-slate-900 last:border-b-0 text-slate-300">
                        <td className="py-1.5 px-2 font-bold">
                          <span>{t.id}</span>
                          {m?.manuallyAdjusted && (
                            <span
                              className="ml-1 text-[9px] text-pink-300"
                              title="Manually adjusted via drag"
                            >
                              M
                            </span>
                          )}
                        </td>
                        <td className="py-1.5 px-1.5">
                          {m ? (m.dxMm >= 0 ? `+${m.dxMm.toFixed(2)}` : m.dxMm.toFixed(2)) : '—'}
                        </td>
                        <td className="py-1.5 px-1.5">
                          {m ? (m.dyMm >= 0 ? `+${m.dyMm.toFixed(2)}` : m.dyMm.toFixed(2)) : '—'}
                        </td>
                        <td className="py-1.5 px-1.5 text-fuchsia-300">
                          {m ? m.errorMm.toFixed(2) : '—'}
                        </td>
                        <td className="py-1.5 px-2 text-slate-400">
                          {m ? m.errorPx.toFixed(1) : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Export JSON Report */}
          <button
            type="button"
            onClick={handleExportReport}
            className="w-full flex items-center justify-center gap-2 py-2 px-3 bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-100 font-semibold text-xs rounded-lg transition-colors cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>Export Validation JSON</span>
          </button>
        </div>
      )}

      {/* Compact Expandable Stage 2B.1.2 Coordinate Mapping Diagnostics */}
      <div className="space-y-1.5 pt-1">
        <button
          type="button"
          onClick={() => setShowMappingDiag((prev) => !prev)}
          className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg border border-slate-800 bg-slate-950/60 hover:bg-slate-800/70 text-[11px] text-slate-300 cursor-pointer"
        >
          <span>Coordinate Mapping Diagnostics</span>
          {showMappingDiag ? (
            <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
          )}
        </button>

        {showMappingDiag && (() => {
          const live = getLiveMappingGeometry ? getLiveMappingGeometry() : null;
          const latestTap = session?.latestMappingDiagnostic ?? null;
          const fmtNum = (v: number | null | undefined, d = 1) =>
            typeof v === 'number' && Number.isFinite(v) ? v.toFixed(d) : '—';
          const fmtRect = (r: { left: number; top: number; width: number; height: number } | null | undefined) =>
            r ? `L${fmtNum(r.left)} T${fmtNum(r.top)} ${fmtNum(r.width)}×${fmtNum(r.height)}` : '—';
          const fmtSize = (s: { width: number; height: number } | null | undefined, d = 1) =>
            s ? `${fmtNum(s.width, d)}×${fmtNum(s.height, d)}` : '—';
          const disp = latestTap?.displayRect ?? live?.displayRect ?? null;
          const videoSize = latestTap?.videoNativeSize ?? live?.videoNativeSize ?? null;
          const frameSize = latestTap?.mappingFrameSize ?? live?.alignmentFrameSize ?? null;
          const canvasCss = latestTap?.canvasCssSize ?? live?.canvasCssSize ?? null;
          const canvasBacking = latestTap?.canvasBackingSize ?? live?.canvasBackingSize ?? null;
          const videoRect = latestTap?.videoRect ?? live?.videoRect ?? null;
          const canvasRect = latestTap?.canvasRect ?? live?.canvasRect ?? null;
          const rectDelta = latestTap?.videoVsCanvasRectDelta ?? live?.videoVsCanvasRectDelta ?? null;
          const dpr = latestTap?.devicePixelRatio ?? live?.devicePixelRatio ?? null;
          const drawDpr = latestTap?.overlayDrawDpr ?? live?.overlayDrawDpr ?? null;
          const drawCss = latestTap?.overlayDrawCssSize ?? live?.overlayDrawCssSize ?? null;
          const objFit = latestTap?.videoComputedObjectFit ?? live?.videoComputedObjectFit ?? '—';

          return (
            <div className="rounded-lg border border-slate-800 bg-slate-950 p-2.5 space-y-1.5 text-[10px] font-mono tabular-nums text-slate-300">
              <div className="flex justify-between gap-2">
                <span className="font-sans text-slate-500">Camera frame (video):</span>
                <span className="text-right">{fmtSize(videoSize, 0)} px</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="font-sans text-slate-500">Mapping frame size:</span>
                <span className="text-right">{fmtSize(frameSize, 0)} px</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="font-sans text-slate-500">Canvas CSS / draw:</span>
                <span className="text-right">
                  {fmtSize(canvasCss, 1)} / {fmtSize(drawCss, 0)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="font-sans text-slate-500">Canvas backing:</span>
                <span className="text-right">{fmtSize(canvasBacking, 0)} px</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="font-sans text-slate-500">DPR (raw / draw):</span>
                <span className="text-right">
                  {fmtNum(dpr, 3)} / {fmtNum(drawDpr, 3)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="font-sans text-slate-500">Fit mode / CSS:</span>
                <span className="text-right">
                  {latestTap?.fitMode ?? live?.fitMode ?? 'contain'} / {objFit}
                </span>
              </div>
              <div className="border-t border-slate-800 pt-1.5 space-y-1">
                <div className="flex justify-between gap-2">
                  <span className="font-sans text-slate-500">Canvas rect:</span>
                  <span className="text-right">{fmtRect(canvasRect)}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="font-sans text-slate-500">Video rect:</span>
                  <span className="text-right">{fmtRect(videoRect)}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="font-sans text-slate-500">Rect delta (V−C):</span>
                  <span className="text-right">{fmtRect(rectDelta)}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="font-sans text-slate-500">Display rect:</span>
                  <span className="text-right">
                    {disp
                      ? `x${fmtNum(disp.x)} y${fmtNum(disp.y)} ${fmtNum(disp.width)}×${fmtNum(disp.height)}`
                      : '—'}
                  </span>
                </div>
              </div>
              <div className="border-t border-slate-800 pt-1.5 space-y-1">
                <div className="flex justify-between gap-2">
                  <span className="font-sans text-slate-500">Last client (CSS):</span>
                  <span className="text-right">
                    {latestTap
                      ? `(${fmtNum(latestTap.clientX)}, ${fmtNum(latestTap.clientY)})`
                      : 'No tap yet'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="font-sans text-slate-500">Local canvas CSS:</span>
                  <span className="text-right">
                    {latestTap
                      ? `(${fmtNum(latestTap.localCanvasCssPx.x)}, ${fmtNum(latestTap.localCanvasCssPx.y)})`
                      : '—'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="font-sans text-slate-500">Local video CSS:</span>
                  <span className="text-right">
                    {latestTap?.localVideoImageCssPx
                      ? `(${fmtNum(latestTap.localVideoImageCssPx.x)}, ${fmtNum(latestTap.localVideoImageCssPx.y)})`
                      : '—'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="font-sans text-slate-500">offset − client Δ:</span>
                  <span className="text-right">
                    {latestTap?.offsetVsClientLocalDelta
                      ? `(${fmtNum(latestTap.offsetVsClientLocalDelta.x, 2)}, ${fmtNum(latestTap.offsetVsClientLocalDelta.y, 2)})`
                      : '—'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="font-sans text-slate-500">Viewport scale:</span>
                  <span className="text-right">
                    {latestTap?.visualViewport
                      ? fmtNum(latestTap.visualViewport.scale, 3)
                      : '—'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="font-sans text-slate-500">Obs − Rendered Δ:</span>
                  <span className="text-right">
                    {latestTap?.renderedCrosshair
                      ? `(${fmtNum(
                          latestTap.localCanvasCssPx.x -
                            latestTap.renderedCrosshair.renderedCanvasCssPx.x,
                          2
                        )}, ${fmtNum(
                          latestTap.localCanvasCssPx.y -
                            latestTap.renderedCrosshair.renderedCanvasCssPx.y,
                          2
                        )})`
                      : '—'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="font-sans text-slate-500">Mapped image px:</span>
                  <span className="text-right">
                    {latestTap?.mappedImagePx
                      ? `(${fmtNum(latestTap.mappedImagePx.x)}, ${fmtNum(latestTap.mappedImagePx.y)})`
                      : '—'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="font-sans text-slate-500">Mapping status:</span>
                  <span
                    className={`text-right ${
                      latestTap?.mappingStatus === 'ok'
                        ? 'text-emerald-400'
                        : latestTap?.mappingStatus === 'rejected'
                        ? 'text-red-400'
                        : 'text-slate-400'
                    }`}
                  >
                    {latestTap
                      ? latestTap.mappingStatus === 'ok'
                        ? 'ok'
                        : `rejected (${latestTap.rejectionReason})`
                      : 'idle'}
                  </span>
                </div>
              </div>
            </div>
          );
        })()}
      </div>

      {exportNotice && (
        <div
          className={`rounded-lg border px-2.5 py-2 text-[10px] leading-snug ${
            exportNotice.type === 'success'
              ? 'border-emerald-800/70 bg-emerald-950/30 text-emerald-200'
              : 'border-red-800/70 bg-red-950/30 text-red-200'
          }`}
        >
          {exportNotice.text}
        </div>
      )}
    </section>
  );
}
