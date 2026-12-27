/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Compact, non-obstructive Stage 2A.2 AR Detection Diagnostics panel.
 *
 * Polls `ArDetectionDiagnosticsRecorder` on a controlled interval while
 * recording so high-frequency detection callbacks never trigger per-frame
 * React re-renders. Starting, stopping, annotating, or exporting never
 * restarts the camera or interrupts the detection loop.
 */

import React, { useEffect, useState, useCallback } from 'react';
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Download,
  FileSpreadsheet,
  RotateCcw,
  Square,
  Tag,
} from 'lucide-react';
import {
  ArDetectionDiagnosticsRecorder,
  BoardDetectionResult,
  DIAGNOSTIC_TEST_LABELS,
  DiagnosticAnnotation,
  DiagnosticCameraMetadataInput,
  DiagnosticLiveSummary,
  DiagnosticTestLabel,
  downloadDiagnosticReportCsv,
  downloadDiagnosticReportJson,
} from '../../ar';

interface DiagnosticsPanelProps {
  recorderRef: React.MutableRefObject<ArDetectionDiagnosticsRecorder | null>;
  latestResultRef: React.MutableRefObject<BoardDetectionResult | null>;
  /** Supply the latest camera track metadata right before exporting a report. */
  getCameraMetadata: () => DiagnosticCameraMetadataInput;
  /** Increment when board changes or camera resets so summary refreshes immediately. */
  syncKey: string;
}

function formatElapsedMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export default function DiagnosticsPanel({
  recorderRef,
  latestResultRef,
  getCameraMetadata,
  syncKey,
}: DiagnosticsPanelProps) {
  const [summary, setSummary] = useState<DiagnosticLiveSummary | null>(() =>
    recorderRef.current ? recorderRef.current.getLiveSummary() : null
  );
  const [annotations, setAnnotations] = useState<DiagnosticAnnotation[]>([]);
  const [expanded, setExpanded] = useState<boolean>(false);
  const [selectedLabel, setSelectedLabel] = useState<DiagnosticTestLabel>(
    DIAGNOSTIC_TEST_LABELS[0]
  );
  const [noteText, setNoteText] = useState<string>('');
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const refreshSnapshot = useCallback(() => {
    const rec = recorderRef.current;
    if (!rec) return;
    setSummary(rec.getLiveSummary());
    setAnnotations(rec.getAnnotations());
  }, [recorderRef]);

  // Refresh when recorder/board sync key changes
  useEffect(() => {
    refreshSnapshot();
  }, [syncKey, refreshSnapshot]);

  // Controlled polling ONLY while recording (avoids per-frame React updates)
  useEffect(() => {
    const rec = recorderRef.current;
    if (!rec || summary?.recordingState !== 'recording') return;

    const intervalMs = rec.getConfig().uiUpdateIntervalMs;
    const timer = window.setInterval(() => {
      refreshSnapshot();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [recorderRef, summary?.recordingState, refreshSnapshot]);

  const handleStart = () => {
    const rec = recorderRef.current;
    if (!rec) return;
    setExportNotice(null);
    rec.updateCameraMetadata(getCameraMetadata());
    rec.start();
    refreshSnapshot();
  };

  const handleStop = () => {
    const rec = recorderRef.current;
    if (!rec) return;
    rec.stop();
    refreshSnapshot();
  };

  const handleReset = () => {
    const rec = recorderRef.current;
    if (!rec) return;
    setExportNotice(null);
    rec.reset();
    refreshSnapshot();
  };

  const handleExportJson = () => {
    const rec = recorderRef.current;
    if (!rec) return;
    const report = rec.buildReport(getCameraMetadata());
    const { filename } = downloadDiagnosticReportJson(report);
    setExportNotice(`Exported ${filename}`);
    refreshSnapshot();
  };

  const handleExportCsv = () => {
    const rec = recorderRef.current;
    if (!rec) return;
    const report = rec.buildReport(getCameraMetadata());
    const { filename } = downloadDiagnosticReportCsv(report);
    setExportNotice(`Exported ${filename}`);
    refreshSnapshot();
  };

  const handleAddAnnotation = () => {
    const rec = recorderRef.current;
    if (!rec) return;
    rec.addAnnotation(selectedLabel, noteText, latestResultRef.current);
    setNoteText('');
    setExportNotice(`Added label: ${selectedLabel}`);
    refreshSnapshot();
  };

  const state = summary?.recordingState ?? 'idle';
  const isRecording = state === 'recording';
  const hasData = (summary?.totalFrames ?? 0) > 0 || (summary?.annotationCount ?? 0) > 0;

  // Green: complete board, Yellow: partial detection, Red: none or error/ambiguous
  const currentLiveDotClass = !summary || summary.totalFrames === 0
    ? 'bg-slate-600'
    : summary.errorFrames > 0 && summary.currentDetectionStatus !== 'board-recognised'
    ? 'bg-red-500'
    : summary.currentOrientation === 'ambiguous'
    ? 'bg-red-500'
    : summary.currentDetectedIds.length === 4 && summary.currentMissingIds.length === 0
    ? 'bg-emerald-500'
    : summary.currentDetectedIds.length > 0
    ? 'bg-amber-400'
    : 'bg-red-500';

  const currentLiveText = !summary || summary.totalFrames === 0
    ? 'No frames recorded'
    : summary.currentOrientation === 'ambiguous'
    ? 'Ambiguous orientation'
    : summary.currentDetectedIds.length === 4 && summary.currentMissingIds.length === 0
    ? 'Complete (4/4)'
    : summary.currentDetectedIds.length > 0
    ? `Partial (${summary.currentDetectedIds.length}/4)`
    : 'No expected markers';

  return (
    <section className="space-y-2.5 pb-4 border-b border-slate-800">
      {/* Header & Recording Badge */}
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
          <Activity className="w-3.5 h-3.5 text-amber-500 shrink-0" />
          <span>Diagnostics &amp; Export</span>
        </h3>
        <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums">
          <span
            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide ${
              isRecording
                ? 'bg-red-950/70 text-red-300 border border-red-800/70'
                : state === 'stopped'
                ? 'bg-slate-800 text-slate-300 border border-slate-700'
                : 'bg-slate-950 text-slate-500 border border-slate-800'
            }`}
          >
            {isRecording ? 'Rec' : state === 'stopped' ? 'Stopped' : 'Idle'}
          </span>
          <span className="text-slate-400">
            {formatElapsedMs(summary?.elapsedMs ?? 0)}
          </span>
        </div>
      </div>

      {/* Primary Controls */}
      <div className="grid grid-cols-2 gap-1.5">
        {!isRecording ? (
          <button
            type="button"
            onClick={handleStart}
            className="flex items-center justify-center gap-1.5 py-1.5 px-2.5 bg-amber-500 hover:bg-amber-400 text-slate-950 text-[11px] font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
          >
            <span className="w-2 h-2 rounded-full bg-slate-950 shrink-0" />
            <span>Start Recording</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={handleStop}
            className="flex items-center justify-center gap-1.5 py-1.5 px-2.5 bg-red-600 hover:bg-red-500 text-white text-[11px] font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
          >
            <Square className="w-3 h-3 fill-current shrink-0" />
            <span>Stop Recording</span>
          </button>
        )}

        <button
          type="button"
          onClick={handleExportJson}
          className="flex items-center justify-center gap-1.5 py-1.5 px-2.5 bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-100 text-[11px] font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
          title="Export diagnostic JSON report (works even if empty)"
        >
          <Download className="w-3 h-3 text-amber-400 shrink-0" />
          <span>Export JSON</span>
        </button>

        <button
          type="button"
          onClick={handleReset}
          disabled={!hasData && state === 'idle'}
          className="flex items-center justify-center gap-1.5 py-1.5 px-2.5 bg-slate-950 hover:bg-slate-800 border border-slate-800 text-slate-300 text-[11px] font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap disabled:opacity-40"
        >
          <RotateCcw className="w-3 h-3 shrink-0" />
          <span>Reset</span>
        </button>

        <button
          type="button"
          onClick={handleExportCsv}
          disabled={(summary?.totalFrames ?? 0) === 0}
          className="flex items-center justify-center gap-1.5 py-1.5 px-2.5 bg-slate-950 hover:bg-slate-800 border border-slate-800 text-slate-300 text-[11px] font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap disabled:opacity-40"
          title="Export per-frame measurements as CSV"
        >
          <FileSpreadsheet className="w-3 h-3 shrink-0" />
          <span>Export CSV</span>
        </button>
      </div>

      {/* Limit Warning Banner */}
      {summary?.limitReached && (
        <div className="rounded-lg border border-amber-700/70 bg-amber-950/35 px-2.5 py-2 text-[11px] text-amber-200 flex items-start gap-2">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
          <span className="leading-snug">
            {summary.lastWarning ||
              'Recording limit reached. Stopped safely with all earlier measurements preserved.'}
          </span>
        </div>
      )}

      {/* Compact Live Diagnostic Summary */}
      <div className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 space-y-1.5 text-[11px]">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 font-semibold text-slate-200">
            <span className={`w-2 h-2 rounded-full shrink-0 ${currentLiveDotClass}`} />
            <span>{currentLiveText}</span>
          </span>
          <span className="font-mono text-slate-400 tabular-nums">
            {summary?.totalFrames ?? 0}/{summary?.maxFrames ?? 1800}
          </span>
        </div>

        <div className="grid grid-cols-3 gap-1.5 pt-0.5 font-mono tabular-nums text-[10px]">
          <div className="rounded bg-slate-900/90 px-1.5 py-1 text-emerald-400">
            Full: {summary?.completeFrames ?? 0}
          </div>
          <div className="rounded bg-slate-900/90 px-1.5 py-1 text-amber-400">
            Part: {summary?.partialFrames ?? 0}
          </div>
          <div className="rounded bg-slate-900/90 px-1.5 py-1 text-red-400">
            None: {summary?.noDetectionFrames ?? 0}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-slate-400 tabular-nums">
          <span className="truncate">
            Det: [{summary?.currentDetectedIds.join(', ') || '—'}]
          </span>
          <span className="shrink-0">
            {summary?.currentProcessingMs != null
              ? `${Math.round(summary.currentProcessingMs)} ms`
              : '— ms'}
          </span>
        </div>
      </div>

      {/* Expandable Details & Test Annotations */}
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg border border-slate-800 bg-slate-950/60 hover:bg-slate-800/70 text-[11px] text-slate-300 font-medium cursor-pointer transition-colors"
      >
        <span>
          Details &amp; Test Labels
          {summary && summary.annotationCount > 0 ? ` (${summary.annotationCount})` : ''}
        </span>
        {expanded ? (
          <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
        ) : (
          <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
        )}
      </button>

      {expanded && (
        <div className="rounded-lg border border-slate-800 bg-slate-950 p-3 space-y-3 text-[11px]">
          {/* Detailed Live Readout */}
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[10px] font-mono tabular-nums">
            <div>
              <dt className="text-slate-500 font-sans">Missing IDs</dt>
              <dd className="text-slate-200 truncate">
                {summary?.currentMissingIds.length
                  ? summary.currentMissingIds.map((id) => `#${id}`).join(', ')
                  : 'None'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 font-sans">Orientation</dt>
              <dd className="text-slate-200 capitalize truncate">
                {summary?.currentOrientation ?? '—'}
                {summary?.currentBoardRotationDeg != null
                  ? ` (${Math.round(summary.currentBoardRotationDeg)}°)`
                  : ''}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 font-sans">Stability</dt>
              <dd className="text-slate-200 capitalize truncate">
                {summary?.currentStabilityState ?? '—'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 font-sans">Pass Selected</dt>
              <dd className="text-slate-200 capitalize truncate">
                {summary?.currentSelectedPass ?? '—'}
              </dd>
            </div>
          </dl>

          {/* Test Annotation Controls */}
          <div className="pt-2 border-t border-slate-800/80 space-y-2">
            <label
              htmlFor="ar-diag-label-select"
              className="text-[11px] font-bold text-slate-200 flex items-center gap-1.5"
            >
              <Tag className="w-3 h-3 text-amber-400" />
              <span>Calibration Test Label</span>
            </label>
            <select
              id="ar-diag-label-select"
              value={selectedLabel}
              onChange={(e) => setSelectedLabel(e.target.value as DiagnosticTestLabel)}
              className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-md text-[11px] text-slate-100 focus:outline-none focus:border-amber-500/70"
            >
              {DIAGNOSTIC_TEST_LABELS.map((label) => (
                <option key={label} value={label}>
                  {label}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
              placeholder="Optional note (e.g., desk lamp on left)"
              className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-800 rounded-md text-[11px] text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500/70"
            />
            <button
              type="button"
              onClick={handleAddAnnotation}
              className="w-full py-1.5 px-2.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-300 text-[11px] font-semibold rounded-md transition-colors cursor-pointer"
            >
              Add Test Annotation
            </button>

            {annotations.length > 0 && (
              <div className="max-h-28 overflow-y-auto space-y-1 pt-1">
                {annotations
                  .slice(-5)
                  .reverse()
                  .map((a) => (
                    <div
                      key={a.id}
                      className="rounded bg-slate-900/90 border border-slate-800/80 px-2 py-1 text-[10px]"
                    >
                      <div className="flex items-center justify-between gap-2 text-slate-200 font-medium">
                        <span className="truncate">{a.label}</span>
                        <span className="font-mono text-slate-500 shrink-0 tabular-nums">
                          {formatElapsedMs(a.elapsedMs)}
                        </span>
                      </div>
                      {a.note && (
                        <p className="text-slate-400 truncate mt-0.5">{a.note}</p>
                      )}
                    </div>
                  ))}
              </div>
            )}
          </div>

          <p className="text-[10px] text-slate-500 leading-snug">
            Stores structured measurements only (no video or images). Max{' '}
            {summary?.maxFrames ?? 1800} frames /{' '}
            {Math.round((summary?.maxDurationMs ?? 300000) / 60000)} min.
          </p>
        </div>
      )}

      {exportNotice && (
        <p className="text-[10px] font-mono text-emerald-400 truncate" title={exportNotice}>
          {exportNotice}
        </p>
      )}
    </section>
  );
}
