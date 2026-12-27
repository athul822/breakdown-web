/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState, useEffect } from 'react';
import {
  X,
  Download,
  Scan,
  AlertTriangle,
  Check,
  Printer,
  Ruler,
  FolderPlus,
} from 'lucide-react';
import {
  PAPER_SIZE_PRESETS,
  canFitIntegratedOnA4,
  computeBoardBounds,
  downloadRegistrationPdf,
  ensureProjectRegistration,
  listSupportedDictionaries,
  resolvePaperDimensions,
  updateRegistrationGeometry,
  validateRegistrationConfig,
  DEFAULT_ARUCO_DICTIONARY,
  DEFAULT_MARKER_OUTER_SIZE_MM,
} from '../../ar';
import {
  ArRegistrationConfig,
  ArucoDictionaryId,
  PaperOrientation,
  PaperSizePresetId,
  RegistrationLayoutMode,
} from '../../ar/types';
import { BreakdownProject } from '../../types/project';
import { StudioMode } from '../Toolbar';
import RegistrationBoardPreview, { PreviewMode } from './RegistrationBoardPreview';

interface AdvancedArSetupModalProps {
  /** Project being configured (null if user opened from unsaved studio session). */
  project: BreakdownProject | null;
  /** Used when creating a new project directly from an unsaved studio session. */
  currentStudioState: {
    originalImage: string | null;
    mode: StudioMode;
    layersCount: number;
    showOutline: boolean;
    outlineOpacity: number;
    outlineThreshold: number;
    selectedPaletteId: string;
  };
  isCloudSynced: boolean;
  onSaveProject: (project: BreakdownProject) => Promise<void>;
  onClose: () => void;
}

export default function AdvancedArSetupModal({
  project,
  currentStudioState,
  isCloudSynced,
  onSaveProject,
  onClose,
}: AdvancedArSetupModalProps) {
  const dictionaries = useMemo(() => listSupportedDictionaries(), []);

  const [workingProject, setWorkingProject] = useState<BreakdownProject | null>(project);
  const existingConfig = workingProject?.arRegistration ?? null;

  // Draft setup state (for initial generation OR geometry updates that preserve marker IDs)
  const [dictionary, setDictionary] = useState<ArucoDictionaryId>(
    existingConfig?.dictionary ?? DEFAULT_ARUCO_DICTIONARY
  );
  const [paperPresetId, setPaperPresetId] = useState<PaperSizePresetId>(
    existingConfig?.drawingSurface.presetId ?? 'A4'
  );
  const [orientation, setOrientation] = useState<PaperOrientation>(
    existingConfig?.drawingSurface.orientation ?? 'portrait'
  );
  const [customWidthMm, setCustomWidthMm] = useState<string>(
    String(existingConfig?.drawingSurface.widthMm ?? 210)
  );
  const [customHeightMm, setCustomHeightMm] = useState<string>(
    String(existingConfig?.drawingSurface.heightMm ?? 297)
  );
  const [markerOuterSizeMm, setMarkerOuterSizeMm] = useState<number>(
    existingConfig?.markerOuterSizeMm ?? DEFAULT_MARKER_OUTER_SIZE_MM
  );
  const [requestedLayout, setRequestedLayout] = useState<RegistrationLayoutMode>(
    existingConfig?.layoutMode ?? 'detachable-tabs'
  );

  // Project creation name when opened from an unsaved studio session
  const [newProjectName, setNewProjectName] = useState<string>(() => {
    const dateStr = new Date().toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
    });
    return `AR Study - ${dateStr}`;
  });

  // UI feedback states
  const [previewMode, setPreviewMode] = useState<PreviewMode>('board');
  const [isSaving, setIsSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Sync if caller switches target project while open
  useEffect(() => {
    setWorkingProject(project);
    const reg = project?.arRegistration;
    if (reg) {
      setDictionary(reg.dictionary);
      setPaperPresetId(reg.drawingSurface.presetId);
      setOrientation(reg.drawingSurface.orientation);
      setCustomWidthMm(String(reg.drawingSurface.widthMm));
      setCustomHeightMm(String(reg.drawingSurface.heightMm));
      setMarkerOuterSizeMm(reg.markerOuterSizeMm);
      setRequestedLayout(reg.layoutMode);
    }
  }, [project]);

  // Live check whether current draft dimensions fit 1:1 inside a single A4 page
  const draftFitInfo = useMemo(() => {
    const w = parseFloat(customWidthMm);
    const h = parseFloat(customHeightMm);
    const customSizeMm =
      paperPresetId === 'CUSTOM' && Number.isFinite(w) && Number.isFinite(h)
        ? { widthMm: w, heightMm: h }
        : undefined;
    try {
      const paper = resolvePaperDimensions(paperPresetId, orientation, customSizeMm);
      const quietZone = Math.max(6, Math.ceil(markerOuterSizeMm * 0.18));
      const gap = Math.max(8, quietZone);
      const bounds = computeBoardBounds(
        paper.widthMm,
        paper.heightMm,
        markerOuterSizeMm,
        quietZone,
        gap
      );
      return {
        paper,
        quietZone,
        gap,
        bounds,
        fitsIntegratedA4: canFitIntegratedOnA4(bounds),
      };
    } catch {
      return null;
    }
  }, [paperPresetId, orientation, customWidthMm, customHeightMm, markerOuterSizeMm]);

  // Auto-switch away from integrated-frame when paper size exceeds A4
  useEffect(() => {
    if (draftFitInfo && !draftFitInfo.fitsIntegratedA4 && requestedLayout === 'integrated-frame') {
      setRequestedLayout('detachable-tabs');
    }
  }, [draftFitInfo, requestedLayout]);

  const activeConfig: ArRegistrationConfig | null = workingProject?.arRegistration ?? null;
  const activeValidation = useMemo(
    () => (activeConfig ? validateRegistrationConfig(activeConfig) : null),
    [activeConfig]
  );

  // Detect whether draft geometry differs from the saved registration config
  const hasGeometryChanges = useMemo(() => {
    if (!activeConfig) return false;
    const cw = parseFloat(customWidthMm);
    const ch = parseFloat(customHeightMm);
    if (paperPresetId !== activeConfig.drawingSurface.presetId) return true;
    if (paperPresetId !== 'CUSTOM' && orientation !== activeConfig.drawingSurface.orientation) {
      return true;
    }
    if (
      paperPresetId === 'CUSTOM' &&
      (Math.abs(cw - activeConfig.drawingSurface.widthMm) > 0.01 ||
        Math.abs(ch - activeConfig.drawingSurface.heightMm) > 0.01)
    ) {
      return true;
    }
    if (Math.abs(markerOuterSizeMm - activeConfig.markerOuterSizeMm) > 0.01) return true;
    if (requestedLayout !== activeConfig.layoutMode) return true;
    return false;
  }, [activeConfig, paperPresetId, orientation, customWidthMm, customHeightMm, markerOuterSizeMm, requestedLayout]);

  const parseCustomSize = () => {
    if (paperPresetId !== 'CUSTOM') return undefined;
    const w = parseFloat(customWidthMm);
    const h = parseFloat(customHeightMm);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 40 || h < 40 || w > 1500 || h > 1500) {
      throw new Error('Custom paper width and height must be numbers between 40 mm and 1500 mm.');
    }
    return { widthMm: w, heightMm: h };
  };

  // Step 1–4: Enable Advanced AR for the project (creating the project first if unsaved)
  const handleEnableAdvancedAr = async () => {
    setStatusMessage(null);
    setIsSaving(true);
    try {
      const customSizeMm = parseCustomSize();
      const now = new Date().toISOString();

      let targetProject = workingProject;
      if (!targetProject) {
        if (!currentStudioState.originalImage) {
          throw new Error('Open a reference image or select a saved project first.');
        }
        const trimmedName = newProjectName.trim();
        if (!trimmedName) {
          throw new Error('Please enter a project name to store this registration board.');
        }
        targetProject = {
          id: `project-${Date.now()}`,
          name: trimmedName,
          createdAt: now,
          updatedAt: now,
          originalImage: currentStudioState.originalImage,
          mode: currentStudioState.mode,
          layersCount: currentStudioState.layersCount,
          showOutline: currentStudioState.showOutline,
          outlineOpacity: currentStudioState.outlineOpacity,
          outlineThreshold: currentStudioState.outlineThreshold,
          selectedPaletteId: currentStudioState.selectedPaletteId,
        };
      }

      const { config, created } = ensureProjectRegistration(
        targetProject.id,
        targetProject.arRegistration,
        {
          dictionary,
          paperPresetId,
          orientation,
          customSizeMm,
          markerOuterSizeMm,
          requestedLayoutMode: requestedLayout,
        }
      );

      const updatedProject: BreakdownProject = {
        ...targetProject,
        updatedAt: created ? now : targetProject.updatedAt,
        arRegistration: config,
      };

      await onSaveProject(updatedProject);
      setWorkingProject(updatedProject);
      setRequestedLayout(config.layoutMode);
      setStatusMessage({
        type: 'success',
        text: created
          ? `Registration board ${config.boardId} generated and saved to "${updatedProject.name}".`
          : `Loaded existing registration board ${config.boardId}.`,
      });
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err?.message || 'Failed to enable Advanced AR registration.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  // Update physical paper/marker geometry while STRICTLY preserving the existing marker IDs
  const handleUpdateGeometry = async () => {
    if (!workingProject || !activeConfig) return;
    setStatusMessage(null);
    setIsSaving(true);
    try {
      const customSizeMm = parseCustomSize();
      const updatedReg = updateRegistrationGeometry(activeConfig, {
        paperPresetId,
        orientation,
        customSizeMm,
        markerOuterSizeMm,
        requestedLayoutMode: requestedLayout,
      });

      const updatedProject: BreakdownProject = {
        ...workingProject,
        updatedAt: new Date().toISOString(),
        arRegistration: updatedReg,
      };

      await onSaveProject(updatedProject);
      setWorkingProject(updatedProject);
      setRequestedLayout(updatedReg.layoutMode);
      setStatusMessage({
        type: 'success',
        text: `Sheet geometry updated. Board ID ${updatedReg.boardId} and all four marker IDs were preserved.`,
      });
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err?.message || 'Could not update registration geometry.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleDownloadPdf = () => {
    if (!activeConfig) return;
    setStatusMessage(null);
    const result = downloadRegistrationPdf(activeConfig);
    if (result.ok) {
      setStatusMessage({
        type: 'success',
        text: `Downloaded ${result.filename}. Remember to print Page 1 at 100% / Actual Size.`,
      });
    } else {
      setStatusMessage({
        type: 'error',
        text: result.error || 'PDF generation failed.',
      });
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/85 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="advanced-ar-modal-title"
    >
      <div className="bg-slate-900 border border-slate-800 w-full max-w-5xl max-h-[92vh] rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <h2
              id="advanced-ar-modal-title"
              className="text-base font-bold text-slate-100 flex items-center gap-2 truncate"
            >
              <Scan className="w-4.5 h-4.5 text-amber-500 shrink-0" />
              <span>Advanced AR Registration Setup</span>
            </h2>
            <p className="text-xs text-slate-400 mt-0.5 truncate">
              {workingProject ? workingProject.name : 'Unsaved Studio Session'}
              <span className="mx-1.5" aria-hidden="true">·</span>
              <span>{isCloudSynced ? 'Saved to cloud account' : 'Saved on this device'}</span>
              <span className="mx-1.5" aria-hidden="true">·</span>
              <span>Stage 1 foundation (no camera tracking yet)</span>
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-slate-100 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer shrink-0"
            aria-label="Close Advanced AR Setup"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6">
          {/* Feedback Banner */}
          {statusMessage && (
            <div
              className={`mb-5 px-4 py-3 rounded-lg border text-xs font-medium flex items-start gap-2.5 ${
                statusMessage.type === 'success'
                  ? 'bg-emerald-950/35 border-emerald-800/60 text-emerald-300'
                  : 'bg-red-950/35 border-red-900/60 text-red-300'
              }`}
            >
              {statusMessage.type === 'success' ? (
                <Check className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <span>{statusMessage.text}</span>
            </div>
          )}

          {/* Unsaved Project Notice */}
          {!workingProject && (
            <div className="mb-6 bg-slate-950 border border-slate-800 rounded-xl p-4 space-y-3">
              <div className="flex items-start gap-2.5">
                <FolderPlus className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-xs font-bold text-slate-100">
                    Save as a project to lock your unique ArUco markers
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
                    Markers are permanently tied to a project ID so reopening or reprinting always yields the exact same four markers.
                  </p>
                </div>
              </div>
              <div className="flex flex-col sm:flex-row gap-3">
                <input
                  type="text"
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  placeholder="Project name"
                  className="flex-1 px-3 py-2 bg-slate-900 border border-slate-800 rounded-lg text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500/60"
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left Column: Config & Details */}
            <div className="lg:col-span-5 space-y-5">
              {/* Saved Board Summary (when enabled) */}
              {activeConfig && (
                <section className="space-y-3 pb-5 border-b border-slate-800">
                  <div className="flex items-baseline justify-between gap-2">
                    <h3 className="text-xs font-bold text-slate-100">Saved Registration Board</h3>
                    <span className="text-xs font-mono font-bold text-amber-400 tabular-nums">
                      {activeConfig.boardId}
                    </span>
                  </div>

                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-xs">
                    <div>
                      <dt className="text-slate-500">Dictionary</dt>
                      <dd className="text-slate-200 font-mono text-[11px] mt-0.5">
                        {activeConfig.dictionary}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Sheet Version</dt>
                      <dd className="text-slate-200 font-mono tabular-nums mt-0.5">
                        v{activeConfig.sheetVersion}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Board Frame Size</dt>
                      <dd className="text-slate-200 font-mono tabular-nums mt-0.5">
                        {activeConfig.boardBoundsMm.widthMm} × {activeConfig.boardBoundsMm.heightMm} mm
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Diagonal Check</dt>
                      <dd className="text-slate-200 font-mono tabular-nums mt-0.5">
                        {activeConfig.verificationDistancesMm.diagonalCenterSpanMm} mm
                      </dd>
                    </div>
                  </dl>

                  {/* Four Unique Marker IDs & Coordinates */}
                  <div className="pt-2">
                    <table className="w-full text-xs border-collapse">
                      <thead>
                        <tr className="border-b border-slate-800 text-slate-500 text-left">
                          <th className="py-1.5 font-medium">Corner</th>
                          <th className="py-1.5 font-medium">ID</th>
                          <th className="py-1.5 font-medium text-right">Center (mm)</th>
                        </tr>
                      </thead>
                      <tbody className="font-mono tabular-nums text-[11px]">
                        {activeConfig.markers.map((m) => (
                          <tr key={m.corner} className="border-b border-slate-800/60 last:border-b-0">
                            <td className="py-1.5 text-slate-300 font-sans font-medium">
                              {m.corner} · {m.label}
                            </td>
                            <td className="py-1.5 text-amber-400 font-bold">{m.id}</td>
                            <td className="py-1.5 text-slate-300 text-right">
                              ({m.centerMm.xMm}, {m.centerMm.yMm})
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <p className="text-[11px] text-slate-500">
                    Created {new Date(activeConfig.createdAt).toLocaleString()}
                    <span className="mx-1.5" aria-hidden="true">·</span>
                    Origin (0, 0) mm at outer TL corner
                  </p>
                </section>
              )}

              {/* Sheet & Paper Settings */}
              <section className="space-y-4">
                <h3 className="text-xs font-bold text-slate-100">
                  {activeConfig ? 'Sheet & Paper Dimensions' : 'Configure Registration Board'}
                </h3>

                {/* Dictionary selector (locked once generated so markers never silently change) */}
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-slate-400 block">
                    ArUco Dictionary {activeConfig ? '(locked for project)' : ''}
                  </label>
                  {activeConfig ? (
                    <p className="text-xs text-slate-300 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 font-mono">
                      {activeConfig.dictionary}
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {dictionaries.map((d) => {
                        const selected = dictionary === d.id;
                        return (
                          <button
                            key={d.id}
                            type="button"
                            onClick={() => setDictionary(d.id)}
                            className={`w-full text-left px-3 py-2.5 rounded-lg border transition-colors cursor-pointer ${
                              selected
                                ? 'bg-slate-950 border-amber-500/60 text-slate-100'
                                : 'bg-slate-950/40 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                            }`}
                          >
                            <div className="text-xs font-bold">{d.displayName}</div>
                            <div className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                              {d.compatibilityNote}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Drawing Paper Size Preset */}
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-slate-400 block">
                    Drawing Paper Size
                  </label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {PAPER_SIZE_PRESETS.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setPaperPresetId(p.id)}
                        className={`px-2 py-2 text-xs font-semibold rounded-lg border transition-colors cursor-pointer whitespace-nowrap ${
                          paperPresetId === p.id
                            ? 'bg-slate-800 border-amber-500/60 text-amber-400'
                            : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {p.name}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setPaperPresetId('CUSTOM')}
                      className={`px-2 py-2 text-xs font-semibold rounded-lg border transition-colors cursor-pointer whitespace-nowrap ${
                        paperPresetId === 'CUSTOM'
                          ? 'bg-slate-800 border-amber-500/60 text-amber-400'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Custom mm
                    </button>
                  </div>
                </div>

                {/* Orientation or Custom Dimensions */}
                {paperPresetId === 'CUSTOM' ? (
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-xs text-slate-400 block">Width (mm)</label>
                      <input
                        type="number"
                        min={40}
                        max={1500}
                        step={1}
                        value={customWidthMm}
                        onChange={(e) => setCustomWidthMm(e.target.value)}
                        className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs font-mono tabular-nums text-slate-100 focus:outline-none focus:border-amber-500/60"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs text-slate-400 block">Height (mm)</label>
                      <input
                        type="number"
                        min={40}
                        max={1500}
                        step={1}
                        value={customHeightMm}
                        onChange={(e) => setCustomHeightMm(e.target.value)}
                        className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs font-mono tabular-nums text-slate-100 focus:outline-none focus:border-amber-500/60"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-slate-400 block">
                      Paper Orientation
                    </label>
                    <div className="grid grid-cols-2 gap-1.5 bg-slate-950 p-1 rounded-lg border border-slate-800">
                      {(['portrait', 'landscape'] as PaperOrientation[]).map((ori) => (
                        <button
                          key={ori}
                          type="button"
                          onClick={() => setOrientation(ori)}
                          className={`py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer capitalize ${
                            orientation === ori
                              ? 'bg-slate-800 text-amber-400'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {ori}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Marker Outer Size (mm) */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <label className="font-medium text-slate-400">
                      Marker Black Square Size
                    </label>
                    <span className="font-mono font-bold text-amber-400 tabular-nums">
                      {markerOuterSizeMm} mm
                    </span>
                  </div>
                  <input
                    type="range"
                    min={20}
                    max={48}
                    step={2}
                    value={markerOuterSizeMm}
                    onChange={(e) => setMarkerOuterSizeMm(parseInt(e.target.value, 10))}
                    className="w-full h-1.5 bg-slate-950 rounded-lg appearance-none cursor-pointer accent-amber-500"
                  />
                  <div className="flex justify-between text-[11px] text-slate-500 font-mono tabular-nums">
                    <span>20 mm</span>
                    <span>32 mm (default)</span>
                    <span>48 mm</span>
                  </div>
                </div>

                {/* Layout Mode (Integrated A4 vs Detachable Corner Tabs) */}
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-slate-400 block">
                    Printable A4 Layout Mode
                  </label>
                  <div className="grid grid-cols-2 gap-1.5 bg-slate-950 p-1 rounded-lg border border-slate-800">
                    <button
                      type="button"
                      disabled={!draftFitInfo?.fitsIntegratedA4}
                      onClick={() => setRequestedLayout('integrated-frame')}
                      className={`py-2 px-2 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed ${
                        requestedLayout === 'integrated-frame'
                          ? 'bg-slate-800 text-amber-400'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Integrated Frame
                    </button>
                    <button
                      type="button"
                      onClick={() => setRequestedLayout('detachable-tabs')}
                      className={`py-2 px-2 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                        requestedLayout === 'detachable-tabs'
                          ? 'bg-slate-800 text-amber-400'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Detachable Tabs
                    </button>
                  </div>
                  {draftFitInfo && !draftFitInfo.fitsIntegratedA4 && (
                    <p className="text-[11px] text-amber-300/90 leading-snug pt-0.5">
                      Full outer frame ({draftFitInfo.bounds.widthMm} × {draftFitInfo.bounds.heightMm} mm) exceeds a single A4 sheet. Detachable Corner Tabs are required so markers stay exact 1:1 size and outside your paper.
                    </p>
                  )}
                </div>

                {/* Validation warnings/errors */}
                {activeValidation && activeValidation.warnings.length > 0 && (
                  <div className="text-[11px] text-amber-300 bg-amber-950/25 border border-amber-800/40 rounded-lg p-3 space-y-1">
                    {activeValidation.warnings.map((w) => (
                      <p key={w.code}>{w.message}</p>
                    ))}
                  </div>
                )}

                {/* Primary Actions */}
                <div className="pt-2 space-y-2">
                  {!activeConfig ? (
                    <button
                      type="button"
                      onClick={handleEnableAdvancedAr}
                      disabled={isSaving}
                      className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-bold text-xs rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                      style={{ minHeight: '42px' }}
                    >
                      <Scan className="w-4 h-4" />
                      <span>
                        {isSaving
                          ? 'Generating Board...'
                          : 'Enable Advanced AR & Generate Board'}
                      </span>
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={handleDownloadPdf}
                        className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                        style={{ minHeight: '42px' }}
                      >
                        <Download className="w-4 h-4" />
                        <span>Download Printable A4 PDF</span>
                      </button>

                      {hasGeometryChanges && (
                        <button
                          type="button"
                          onClick={handleUpdateGeometry}
                          disabled={isSaving}
                          className="w-full flex items-center justify-center gap-2 py-2 px-4 bg-slate-950 hover:bg-slate-800 border border-amber-500/40 text-amber-400 font-semibold text-xs rounded-lg transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
                          style={{ minHeight: '40px' }}
                        >
                          <Ruler className="w-3.5 h-3.5" />
                          <span>
                            {isSaving
                              ? 'Updating Sheet...'
                              : 'Update Sheet Size (Keep Same Marker IDs)'}
                          </span>
                        </button>
                      )}
                    </>
                  )}
                </div>
              </section>
            </div>

            {/* Right Column: Live Vector Preview & Print Instructions */}
            <div className="lg:col-span-7 space-y-5">
              {activeConfig ? (
                <>
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="text-xs font-bold text-slate-100">
                      Registration Layout Preview
                    </h3>
                    <div className="flex items-center gap-1 p-1 bg-slate-950 border border-slate-800 rounded-lg">
                      <button
                        type="button"
                        onClick={() => setPreviewMode('board')}
                        className={`px-3 py-1 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                          previewMode === 'board'
                            ? 'bg-slate-800 text-amber-400'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        Assembled Board
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreviewMode('sheet')}
                        className={`px-3 py-1 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                          previewMode === 'sheet'
                            ? 'bg-slate-800 text-amber-400'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        A4 Page 1
                      </button>
                    </div>
                  </div>

                  <RegistrationBoardPreview config={activeConfig} viewMode={previewMode} />

                  {/* Printing & Physical Placement Instructions */}
                  <section className="pt-4 border-t border-slate-800 space-y-2.5">
                    <h4 className="text-xs font-bold text-slate-100 flex items-center gap-2">
                      <Printer className="w-3.5 h-3.5 text-amber-500" />
                      <span>Printing &amp; Physical Placement Instructions</span>
                    </h4>
                    <ol className="text-xs text-slate-300 space-y-1.5 list-decimal list-inside leading-relaxed">
                      <li>
                        <strong className="text-slate-100">Print at 100% / Actual Size</strong> on A4 matte white paper. Disable &ldquo;Fit to Page&rdquo;, &ldquo;Shrink to Fit&rdquo;, or borderless scaling.
                      </li>
                      <li>
                        Measure the printed <span className="font-mono text-amber-400">100 mm</span> verification bar at the bottom of Page 1 with a physical ruler to confirm true scale.
                      </li>
                      {activeConfig.layoutMode === 'integrated-frame' ? (
                        <li>
                          Mount Page 1 flat onto a rigid backing board and tape your drawing paper inside the dashed placement zone so all four outer markers stay uncovered.
                        </li>
                      ) : (
                        <li>
                          Cut out all four corner tabs on the dashed lines without trimming into the white quiet zone. Align each tab&rsquo;s corner mark to its matching paper corner (<span className="font-mono">{activeConfig.markerOffsetFromSurfaceMm} mm</span> gap) and tape flat onto a rigid board.
                        </li>
                      )}
                      <li>
                        Verify squareness by checking both diagonals (TL↔BR and TR↔BL center-to-center) equal <span className="font-mono text-amber-400">{activeConfig.verificationDistancesMm.diagonalCenterSpanMm} mm</span>.
                      </li>
                    </ol>
                  </section>
                </>
              ) : (
                <div className="bg-slate-950 border border-dashed border-slate-800 rounded-xl p-10 text-center space-y-3">
                  <Scan className="w-10 h-10 text-slate-600 mx-auto" />
                  <h3 className="text-sm font-bold text-slate-200">
                    No Registration Board Yet
                  </h3>
                  <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
                    Choose your ArUco dictionary, drawing paper size, and marker size on the left, then click <strong className="text-slate-200">Enable Advanced AR &amp; Generate Board</strong>. Four unique, machine-readable markers will be saved permanently to this project.
                  </p>
                  {draftFitInfo && (
                    <p className="text-[11px] font-mono text-slate-500 tabular-nums pt-2">
                      Preview outer frame: {draftFitInfo.bounds.widthMm} × {draftFitInfo.bounds.heightMm} mm ·{' '}
                      {draftFitInfo.fitsIntegratedA4 ? 'Fits 1:1 on one A4 sheet' : 'Uses 1:1 detachable corner tabs'}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
