/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState, useEffect, useRef, useCallback } from 'react';
import {
  X,
  Download,
  Scan,
  AlertTriangle,
  Check,
  Printer,
  Plus,
  Layers,
  FolderPlus,
  ArrowRightLeft,
  Archive,
  Trash2,
  Camera,
} from 'lucide-react';
import {
  AtomicBoardRequest,
  PAPER_SIZE_PRESETS,
  canFitIntegratedOnA4,
  PdfExportFormat,
  computeAssembledPdfPageSizeMm,
  computeBoardBounds,
  computeBoardGapMm,
  computeBoardInteriorClearArea,
  computeBoardQuietZoneMm,
  computeSurfacePlacementOnBoard,
  createProjectCalibration,
  downloadBoardPdf,
  downloadRegistrationPdf,
  findProjectsReferencingBoard,
  listSupportedDictionaries,
  migrateLegacyRegistrationToBoardAndCalibration,
  resolvePaperDimensions,
  DEFAULT_ARUCO_DICTIONARY,
  DEFAULT_MARKER_OUTER_SIZE_MM,
  DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
  ReferenceImageAsset,
  ReferenceOverlayTransform,
} from '../../ar';
import {
  ArProjectCalibration,
  ArRegistrationBoard,
  ArRegistrationConfig,
  ArucoDictionaryId,
  PaperOrientation,
  PaperSizePresetId,
  RegistrationLayoutMode,
} from '../../ar/types';
import { BreakdownProject } from '../../types/project';
import { StudioMode } from '../Toolbar';
import RegistrationBoardPreview, { PreviewMode } from './RegistrationBoardPreview';
import OverheadCameraScreen from './OverheadCameraScreen';

interface AdvancedArSetupModalProps {
  /** Project being calibrated (null if opened from an unsaved studio session). */
  project: BreakdownProject | null;
  /** All saved projects (used to avoid colliding with legacy project marker IDs and show board reuse counts). */
  allProjects: BreakdownProject[];
  /** Reusable physical AR registration boards in the user's library. */
  boards: ArRegistrationBoard[];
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
  onCreateBoard: (request: AtomicBoardRequest) => Promise<ArRegistrationBoard>;
  onImportLegacyBoard: (board: ArRegistrationBoard) => Promise<ArRegistrationBoard>;
  onSaveBoard: (board: ArRegistrationBoard) => Promise<void>;
  onDeleteBoard: (boardId: string) => Promise<void>;
  onSaveProject: (project: BreakdownProject) => Promise<void>;
  onClose: () => void;
}

export default function AdvancedArSetupModal({
  project,
  allProjects,
  boards,
  currentStudioState,
  isCloudSynced,
  onCreateBoard,
  onImportLegacyBoard,
  onDeleteBoard,
  onSaveProject,
  onClose,
}: AdvancedArSetupModalProps) {
  const dictionaries = useMemo(() => listSupportedDictionaries(), []);

  const [workingProject, setWorkingProject] = useState<BreakdownProject | null>(project);

  const savedCalibration: ArProjectCalibration | null = workingProject?.arCalibration ?? null;
  const legacyRegistration: ArRegistrationConfig | null =
    workingProject?.arRegistration ?? null;

  // Which reusable board is currently selected in the UI (may differ from savedCalibration.boardId until confirmed/saved)
  const [selectedBoardId, setSelectedBoardId] = useState<string | null>(() => {
    if (project?.arCalibration?.boardId) return project.arCalibration.boardId;
    if (project?.arRegistration?.boardId) {
      const migrated = boards.find((b) => b.boardId === project.arRegistration?.boardId);
      if (migrated) return migrated.boardId;
    }
    return boards[0]?.boardId ?? null;
  });

  // Explicit guard when switching a project that already references a different board
  const [pendingSwitchBoardId, setPendingSwitchBoardId] = useState<string | null>(null);
  // Board deletion confirmation state
  const [confirmDeleteBoardId, setConfirmDeleteBoardId] = useState<string | null>(null);

  // Board Library: Create New Board form toggle & fields
  const [showCreateBoard, setShowCreateBoard] = useState<boolean>(false);
  const [newBoardName, setNewBoardName] = useState<string>(
    () => `Studio Board #${boards.length + 1}`
  );
  const [newBoardDictionary, setNewBoardDictionary] = useState<ArucoDictionaryId>(
    DEFAULT_ARUCO_DICTIONARY
  );
  const [newBoardPaperPreset, setNewBoardPaperPreset] = useState<PaperSizePresetId>('A4');
  const [newBoardOrientation, setNewBoardOrientation] =
    useState<PaperOrientation>('portrait');
  const [newBoardCustomW, setNewBoardCustomW] = useState<string>('210');
  const [newBoardCustomH, setNewBoardCustomH] = useState<string>('297');
  const [newBoardMarkerSize, setNewBoardMarkerSize] = useState<number>(
    DEFAULT_MARKER_OUTER_SIZE_MM
  );
  const [newBoardLayoutMode, setNewBoardLayoutMode] =
    useState<RegistrationLayoutMode>('detachable-tabs');

  // Project-specific calibration form fields (paper placed inside the selected physical board)
  const initialSurface =
    project?.arCalibration?.drawingSurface ??
    project?.arRegistration?.drawingSurface ??
    null;
  const [calPaperPreset, setCalPaperPreset] = useState<PaperSizePresetId>(
    initialSurface?.presetId ?? 'A4'
  );
  const [calOrientation, setCalOrientation] = useState<PaperOrientation>(
    initialSurface?.orientation ?? 'portrait'
  );
  const [calCustomW, setCalCustomW] = useState<string>(
    String(initialSurface?.widthMm ?? 210)
  );
  const [calCustomH, setCalCustomH] = useState<string>(
    String(initialSurface?.heightMm ?? 297)
  );

  // New project name when saving calibration from an unsaved studio session
  const [newProjectName, setNewProjectName] = useState<string>(() => {
    const dateStr = new Date().toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
    });
    return `AR Study - ${dateStr}`;
  });

  // UI feedback states
  const [previewMode, setPreviewMode] = useState<PreviewMode>('board');
  const [showCameraScreen, setShowCameraScreen] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Stage 3 reference image tracing state (kept for the active modal session without mutating project.originalImage)
  const projectRefImage = workingProject?.originalImage ?? currentStudioState.originalImage ?? null;
  const projectRefName = workingProject?.name
    ? workingProject.name
    : currentStudioState.originalImage
    ? 'Studio reference'
    : null;
  const [tracingRefAsset, setTracingRefAsset] = useState<ReferenceImageAsset | null>(() =>
    projectRefImage
      ? {
          src: projectRefImage,
          name: projectRefName || 'Project reference',
          origin: 'project',
          naturalWidth: 0,
          naturalHeight: 0,
        }
      : null
  );
  const [tracingTransform, setTracingTransform] = useState<ReferenceOverlayTransform>(
    DEFAULT_REFERENCE_OVERLAY_TRANSFORM
  );
  const uploadedBlobUrlsRef = useRef<Set<string>>(new Set());

  const handleTracingAssetChange = useCallback((next: ReferenceImageAsset | null) => {
    setTracingRefAsset((prev) => {
      if (prev?.origin === 'upload' && prev.src !== next?.src && uploadedBlobUrlsRef.current.has(prev.src)) {
        URL.revokeObjectURL(prev.src);
        uploadedBlobUrlsRef.current.delete(prev.src);
      }
      if (next?.origin === 'upload' && next.src.startsWith('blob:')) {
        uploadedBlobUrlsRef.current.add(next.src);
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const urls = uploadedBlobUrlsRef.current;
    return () => {
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  // Sync if caller switches target project while open
  useEffect(() => {
    setWorkingProject(project);
    setPendingSwitchBoardId(null);
    if (project?.originalImage) {
      setTracingRefAsset((prev) => {
        if (prev?.origin === 'upload') return prev;
        return {
          src: project.originalImage,
          name: project.name || 'Project reference',
          origin: 'project',
          naturalWidth: 0,
          naturalHeight: 0,
        };
      });
    }
    if (project?.arCalibration?.boardId) {
      setSelectedBoardId(project.arCalibration.boardId);
      setCalPaperPreset(project.arCalibration.drawingSurface.presetId);
      setCalOrientation(project.arCalibration.drawingSurface.orientation);
      setCalCustomW(String(project.arCalibration.drawingSurface.widthMm));
      setCalCustomH(String(project.arCalibration.drawingSurface.heightMm));
    } else if (project?.arRegistration) {
      const migrated = boards.find((b) => b.boardId === project.arRegistration?.boardId);
      setSelectedBoardId(migrated ? migrated.boardId : null);
      setCalPaperPreset(project.arRegistration.drawingSurface.presetId);
      setCalOrientation(project.arRegistration.drawingSurface.orientation);
      setCalCustomW(String(project.arRegistration.drawingSurface.widthMm));
      setCalCustomH(String(project.arRegistration.drawingSurface.heightMm));
    }
  }, [project]);

  // All legacy registrations across user projects (for collision avoidance when creating new boards)
  const legacyRegistrations = useMemo(
    () =>
      allProjects
        .map((p) => p.arRegistration)
        .filter((r): r is ArRegistrationConfig => Boolean(r)),
    [allProjects]
  );

  // Count how many projects currently reference each board
  const boardUsageCount = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const p of allProjects) {
      const bid = p.arCalibration?.boardId ?? p.arRegistration?.boardId;
      if (bid) {
        counts[bid] = (counts[bid] ?? 0) + 1;
      }
    }
    return counts;
  }, [allProjects]);

  const selectedBoard: ArRegistrationBoard | null = useMemo(
    () => boards.find((b) => b.boardId === selectedBoardId) ?? null,
    [boards, selectedBoardId]
  );

  const legacyBoardAlreadyImported = useMemo(
    () =>
      legacyRegistration
        ? boards.some((b) => b.boardId === legacyRegistration.boardId)
        : false,
    [legacyRegistration, boards]
  );

  // Preview fit of the "Create New Board" draft on A4
  const newBoardFitInfo = useMemo(() => {
    const w = parseFloat(newBoardCustomW);
    const h = parseFloat(newBoardCustomH);
    const customSizeMm =
      newBoardPaperPreset === 'CUSTOM' && Number.isFinite(w) && Number.isFinite(h)
        ? { widthMm: w, heightMm: h }
        : undefined;
    try {
      const paper = resolvePaperDimensions(
        newBoardPaperPreset,
        newBoardOrientation,
        customSizeMm
      );
      const quietZone = computeBoardQuietZoneMm(newBoardMarkerSize);
      const gap = computeBoardGapMm(quietZone);
      const bounds = computeBoardBounds(
        paper.widthMm,
        paper.heightMm,
        newBoardMarkerSize,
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
  }, [
    newBoardPaperPreset,
    newBoardOrientation,
    newBoardCustomW,
    newBoardCustomH,
    newBoardMarkerSize,
  ]);

  // Auto-switch new board away from integrated-frame if exact mm bounds exceed A4
  useEffect(() => {
    if (
      newBoardFitInfo &&
      !newBoardFitInfo.fitsIntegratedA4 &&
      newBoardLayoutMode === 'integrated-frame'
    ) {
      setNewBoardLayoutMode('detachable-tabs');
    }
  }, [newBoardFitInfo, newBoardLayoutMode]);

  // Live placement check of project's chosen drawing paper inside the selected physical board
  const calibrationFit = useMemo(() => {
    if (!selectedBoard) return null;
    const w = parseFloat(calCustomW);
    const h = parseFloat(calCustomH);
    const customSizeMm =
      calPaperPreset === 'CUSTOM' && Number.isFinite(w) && Number.isFinite(h)
        ? { widthMm: w, heightMm: h }
        : undefined;
    try {
      return computeSurfacePlacementOnBoard(
        selectedBoard,
        calPaperPreset,
        calOrientation,
        customSizeMm
      );
    } catch {
      return null;
    }
  }, [selectedBoard, calPaperPreset, calOrientation, calCustomW, calCustomH]);

  const selectedBoardClearArea = useMemo(
    () => (selectedBoard ? computeBoardInteriorClearArea(selectedBoard) : null),
    [selectedBoard]
  );

  const isSwitchingSavedBoard = Boolean(
    savedCalibration &&
      selectedBoard &&
      savedCalibration.boardId !== selectedBoard.boardId
  );

  // Select a board from the library without silently overwriting an existing project reference
  const handleSelectBoard = (boardId: string) => {
    setStatusMessage(null);
    if (savedCalibration && savedCalibration.boardId !== boardId) {
      setPendingSwitchBoardId(boardId);
      return;
    }
    setPendingSwitchBoardId(null);
    setSelectedBoardId(boardId);
    setShowCreateBoard(false);
  };

  const confirmSwitchBoard = () => {
    if (!pendingSwitchBoardId) return;
    setSelectedBoardId(pendingSwitchBoardId);
    setPendingSwitchBoardId(null);
    setShowCreateBoard(false);
    setStatusMessage({
      type: 'success',
      text: 'Board selection updated in editor. Click "Save Project Calibration" to apply this change to the project.',
    });
  };

  // Detect if the project's saved calibration points to a missing/deleted board
  const missingSavedBoardId = useMemo(() => {
    if (!savedCalibration?.boardId) return null;
    const exists = boards.some((b) => b.boardId === savedCalibration.boardId);
    return exists ? null : savedCalibration.boardId;
  }, [savedCalibration, boards]);

  // Projects referencing the board currently targeted for deletion
  const selectedBoardReferences = useMemo(
    () =>
      selectedBoard
        ? findProjectsReferencingBoard(selectedBoard.boardId, allProjects)
        : [],
    [selectedBoard, allProjects]
  );

  // Create a new reusable physical board via atomic marker ID allocation
  const handleCreateBoard = async () => {
    setStatusMessage(null);
    setIsSaving(true);
    try {
      const trimmedName = newBoardName.trim();
      if (!trimmedName) {
        throw new Error('Please enter a name for the new physical board.');
      }
      let customSizeMm;
      if (newBoardPaperPreset === 'CUSTOM') {
        const w = parseFloat(newBoardCustomW);
        const h = parseFloat(newBoardCustomH);
        if (!Number.isFinite(w) || !Number.isFinite(h) || w < 40 || h < 40 || w > 1500 || h > 1500) {
          throw new Error('Custom board paper dimensions must be between 40 mm and 1500 mm.');
        }
        customSizeMm = { widthMm: w, heightMm: h };
      }

      const board = await onCreateBoard({
        name: trimmedName,
        dictionary: newBoardDictionary,
        paperPresetId: newBoardPaperPreset,
        orientation: newBoardOrientation,
        customSizeMm,
        markerOuterSizeMm: newBoardMarkerSize,
        requestedLayoutMode: newBoardLayoutMode,
      });

      setSelectedBoardId(board.boardId);
      setConfirmDeleteBoardId(null);
      setShowCreateBoard(false);
      setNewBoardName(`Studio Board #${boards.length + 2}`);

      // Only pre-fill project calibration paper defaults if the project doesn't have a saved calibration yet
      if (!savedCalibration) {
        setCalPaperPreset(board.referenceSurfaceMm.presetId);
        setCalOrientation(board.referenceSurfaceMm.orientation);
        setCalCustomW(String(board.referenceSurfaceMm.widthMm));
        setCalCustomH(String(board.referenceSurfaceMm.heightMm));
      }

      setStatusMessage({
        type: 'success',
        text: `Created reusable board "${board.name}" (${board.boardId}) with unique reserved marker IDs [${board.markers
          .map((m) => m.id)
          .join(', ')}].`,
      });
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err?.message || 'Failed to create registration board.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  // Delete an unreferenced reusable board after explicit confirmation
  const handleConfirmDeleteBoard = async () => {
    if (!selectedBoard) return;
    setStatusMessage(null);
    setIsSaving(true);
    const targetId = selectedBoard.boardId;
    const targetName = selectedBoard.name;
    try {
      await onDeleteBoard(targetId);
      const nextBoard = boards.find((b) => b.boardId !== targetId) ?? null;
      setSelectedBoardId(nextBoard?.boardId ?? null);
      setConfirmDeleteBoardId(null);
      setStatusMessage({
        type: 'success',
        text: `Deleted board "${targetName}" (${targetId}). Its marker IDs stay reserved so future boards will not accidentally reuse an old printed sheet.`,
      });
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err?.message || `Could not delete board ${targetId}.`,
      });
    } finally {
      setIsSaving(false);
    }
  };

  // Safely migrate a legacy Stage 1 project-specific board into the reusable board library
  const handleMigrateLegacyBoard = async () => {
    if (!workingProject || !legacyRegistration) return;
    setStatusMessage(null);
    setIsSaving(true);
    try {
      const { board, calibration } = migrateLegacyRegistrationToBoardAndCalibration(
        legacyRegistration,
        `${workingProject.name} (Legacy Board)`
      );

      const importedBoard = legacyBoardAlreadyImported
        ? boards.find((b) => b.boardId === board.boardId) ?? board
        : await onImportLegacyBoard(board);

      const updatedProject: BreakdownProject = {
        ...workingProject,
        updatedAt: new Date().toISOString(),
        arCalibration: calibration,
        // Keep legacy arRegistration intact so existing printed references remain traceable
        arRegistration: legacyRegistration,
      };
      await onSaveProject(updatedProject);
      setWorkingProject(updatedProject);
      setSelectedBoardId(importedBoard.boardId);
      setStatusMessage({
        type: 'success',
        text: `Imported legacy board ${importedBoard.boardId} into your reusable board library with identical marker IDs [${importedBoard.markers
          .map((m) => m.id)
          .join(', ')}]. Your already-printed sheet remains valid.`,
      });
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err?.message || 'Failed to import legacy board.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  // Save project-specific calibration referencing the currently selected reusable board
  const handleSaveCalibration = async () => {
    if (!selectedBoard) {
      setStatusMessage({
        type: 'error',
        text: 'Select an existing registration board or create a new one first.',
      });
      return;
    }

    setStatusMessage(null);
    setIsSaving(true);
    try {
      let customSizeMm;
      if (calPaperPreset === 'CUSTOM') {
        const w = parseFloat(calCustomW);
        const h = parseFloat(calCustomH);
        if (!Number.isFinite(w) || !Number.isFinite(h) || w < 40 || h < 40 || w > 1500 || h > 1500) {
          throw new Error('Custom paper width and height must be between 40 mm and 1500 mm.');
        }
        customSizeMm = { widthMm: w, heightMm: h };
      }

      const now = new Date().toISOString();
      let targetProject = workingProject;
      if (!targetProject) {
        if (!currentStudioState.originalImage) {
          throw new Error('Open a reference image or select a saved project first.');
        }
        const trimmedName = newProjectName.trim();
        if (!trimmedName) {
          throw new Error('Please enter a project name to save calibration.');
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

      const calibration = createProjectCalibration(selectedBoard, {
        paperPresetId: calPaperPreset,
        orientation: calOrientation,
        customSizeMm,
        updatedAt: now,
      });

      const updatedProject: BreakdownProject = {
        ...targetProject,
        updatedAt: now,
        arCalibration: calibration,
      };

      await onSaveProject(updatedProject);
      setWorkingProject(updatedProject);
      setStatusMessage({
        type: 'success',
        text: `Saved project calibration for "${updatedProject.name}" using board ${selectedBoard.boardId} (${calibration.drawingSurface.name}). Board marker IDs remain unchanged.`,
      });
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err?.message || 'Could not save project calibration.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleDownloadSelectedBoardPdf = (explicitFormat?: PdfExportFormat) => {
    setStatusMessage(null);
    const targetFormat: PdfExportFormat =
      explicitFormat ?? (previewMode === 'board' ? 'assembled-board' : 'a4-sheet');
    const activeBounds = selectedBoard?.boardBoundsMm ?? legacyRegistration?.boardBoundsMm;
    const assembledSize =
      targetFormat === 'assembled-board' && activeBounds
        ? computeAssembledPdfPageSizeMm(activeBounds)
        : null;

    if (selectedBoard) {
      const result = downloadBoardPdf(selectedBoard, targetFormat);
      if (result.ok) {
        setStatusMessage({
          type: 'success',
          text: assembledSize
            ? `Downloaded ${result.filename} (full-size 1:1 Assembled Board, ${assembledSize.widthMm} × ${assembledSize.heightMm} mm). Print Page 1 at 100% / Actual Size.`
            : `Downloaded ${result.filename} (A4 print sheet). Print Page 1 at 100% / Actual Size.`,
        });
      } else {
        setStatusMessage({
          type: 'error',
          text: result.error || 'PDF generation failed.',
        });
      }
      return;
    }

    if (legacyRegistration) {
      const result = downloadRegistrationPdf(legacyRegistration, targetFormat);
      if (result.ok) {
        setStatusMessage({
          type: 'success',
          text: assembledSize
            ? `Downloaded legacy assembled board ${result.filename} (${assembledSize.widthMm} × ${assembledSize.heightMm} mm). Print Page 1 at 100% / Actual Size.`
            : `Reprinted legacy A4 sheet ${result.filename}. Print Page 1 at 100% / Actual Size.`,
        });
      } else {
        setStatusMessage({
          type: 'error',
          text: result.error || 'PDF generation failed.',
        });
      }
    }
  };

  const canPreviewLegacy = !selectedBoard && Boolean(legacyRegistration);

  if (showCameraScreen && selectedBoard) {
    const activeSurface =
      calibrationFit?.fitsInsideBoard
        ? calibrationFit.drawingSurface
        : savedCalibration?.boardId === selectedBoard.boardId
        ? savedCalibration.drawingSurface
        : selectedBoard.referenceSurfaceMm;
    const activeSurfaceSource =
      savedCalibration?.boardId === selectedBoard.boardId &&
      (!calibrationFit ||
        (calibrationFit.drawingSurface.widthMm === savedCalibration.drawingSurface.widthMm &&
          calibrationFit.drawingSurface.heightMm === savedCalibration.drawingSurface.heightMm &&
          calibrationFit.drawingSurface.positionMm.xMm === savedCalibration.drawingSurface.positionMm.xMm &&
          calibrationFit.drawingSurface.positionMm.yMm === savedCalibration.drawingSurface.positionMm.yMm))
        ? 'project-calibration'
        : calibrationFit?.fitsInsideBoard
        ? 'editor-preview'
        : 'board-reference';

    const activeCalibrationId =
      savedCalibration?.boardId === selectedBoard.boardId && workingProject
        ? `${workingProject.id}:${savedCalibration.boardId}:${savedCalibration.updatedAt}`
        : null;

    return (
      <OverheadCameraScreen
        board={selectedBoard}
        drawingSurface={activeSurface}
        paperSurfaceSource={activeSurfaceSource}
        projectName={workingProject?.name ?? null}
        projectId={workingProject?.id ?? null}
        calibrationId={activeCalibrationId}
        projectReferenceImage={projectRefImage}
        projectReferenceName={projectRefName}
        referenceAsset={tracingRefAsset}
        referenceTransform={tracingTransform}
        onReferenceAssetChange={handleTracingAssetChange}
        onReferenceTransformChange={setTracingTransform}
        onBack={() => setShowCameraScreen(false)}
        onClose={() => {
          setShowCameraScreen(false);
          onClose();
        }}
      />
    );
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/85 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="advanced-ar-modal-title"
    >
      <div className="bg-slate-900 border border-slate-800 w-full max-w-6xl max-h-[92vh] rounded-2xl shadow-2xl flex flex-col overflow-hidden">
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
              <span>{isCloudSynced ? 'Cloud synced (account)' : 'Local device'}</span>
              <span className="mx-1.5" aria-hidden="true">·</span>
              <span>Reusable physical boards + project calibration</span>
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
          {/* Status Message */}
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

          {/* Missing Referenced Board Warning (non-crashing resilience) */}
          {missingSavedBoardId && (
            <div className="mb-5 bg-amber-950/30 border border-amber-800/60 rounded-xl p-4 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <h3 className="text-xs font-bold text-amber-200">
                  Referenced Board Not Found ({missingSavedBoardId})
                </h3>
                <p className="text-[11px] text-amber-200/80 mt-0.5 leading-relaxed">
                  This project&apos;s saved calibration references board{' '}
                  <span className="font-mono">{missingSavedBoardId}</span>, which is not currently in your board library. Your project artwork and paper size are safe — select an existing board or create a new one below, then save calibration.
                </p>
              </div>
            </div>
          )}

          {/* Legacy Stage 1 Migration Notice (non-destructive) */}
          {legacyRegistration && !savedCalibration && (
            <div className="mb-5 bg-amber-950/25 border border-amber-800/50 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-2.5 min-w-0">
                <Archive className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <h3 className="text-xs font-bold text-amber-200">
                    Legacy Stage 1 Registration Found ({legacyRegistration.boardId})
                  </h3>
                  <p className="text-[11px] text-amber-200/80 mt-0.5 leading-relaxed">
                    This project has a previous project-specific registration with markers{' '}
                    <span className="font-mono">
                      [{legacyRegistration.markers.map((m) => m.id).join(', ')}]
                    </span>
                    . Importing it adds the exact same board and marker IDs to your reusable board library so already-printed sheets remain valid.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleMigrateLegacyBoard}
                  disabled={isSaving}
                  className="px-3.5 py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-bold text-xs rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                >
                  Import Legacy Board
                </button>
              </div>
            </div>
          )}

          {/* Board Switch Confirmation Guard */}
          {pendingSwitchBoardId && (
            <div className="mb-5 bg-slate-950 border border-amber-500/50 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <ArrowRightLeft className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-xs font-bold text-slate-100">
                    Switch this project to a different physical board?
                  </h3>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Currently saved board:{' '}
                    <span className="font-mono text-amber-400">
                      {savedCalibration?.boardId}
                    </span>
                    . Switching to{' '}
                    <span className="font-mono text-slate-200">{pendingSwitchBoardId}</span>{' '}
                    does not alter either board&apos;s markers, and takes effect only after you save calibration.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setPendingSwitchBoardId(null)}
                  className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap"
                >
                  Keep Current
                </button>
                <button
                  type="button"
                  onClick={confirmSwitchBoard}
                  className="px-3 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold rounded-lg cursor-pointer whitespace-nowrap"
                >
                  Select Different Board
                </button>
              </div>
            </div>
          )}

          {/* Unsaved Project Notice */}
          {!workingProject && (
            <div className="mb-5 bg-slate-950 border border-slate-800 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center gap-3">
              <div className="flex items-start gap-2.5 flex-1 min-w-0">
                <FolderPlus className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-xs font-bold text-slate-100">
                    New project name for calibration
                  </h3>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Reusable boards can be created or reprinted anytime. Enter a project name to save your drawing paper calibration.
                  </p>
                </div>
              </div>
              <input
                type="text"
                value={newProjectName}
                onChange={(e) => setNewProjectName(e.target.value)}
                placeholder="Project name"
                className="w-full sm:w-64 px-3 py-2 bg-slate-900 border border-slate-800 rounded-lg text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500/60"
              />
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left Column: 1. Reusable Physical Board  +  2. Project Calibration */}
            <div className="lg:col-span-5 space-y-6">
              {/* SECTION 1: REUSABLE PHYSICAL BOARD */}
              <section className="space-y-3 pb-5 border-b border-slate-800">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-amber-500" />
                    <span>1. Reusable Physical Board</span>
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      setShowCreateBoard((prev) => !prev);
                      setStatusMessage(null);
                    }}
                    className="flex items-center gap-1 px-2.5 py-1 bg-slate-950 hover:bg-slate-800 border border-slate-700 text-amber-400 text-[11px] font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{showCreateBoard ? 'Cancel' : 'New Board'}</span>
                  </button>
                </div>
                <p className="text-[11px] text-slate-400 leading-snug">
                  Print once and reuse the same physical board across multiple painting projects. Board marker IDs never change when reused.
                </p>

                {/* Board Library List */}
                {!showCreateBoard && (
                  <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                    {boards.length === 0 ? (
                      <div className="bg-slate-950 border border-dashed border-slate-800 rounded-lg p-4 text-center">
                        <p className="text-xs text-slate-400">
                          No reusable boards in your library yet.
                        </p>
                        <button
                          type="button"
                          onClick={() => setShowCreateBoard(true)}
                          className="mt-2.5 inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold rounded-lg cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Create Your First Board</span>
                        </button>
                      </div>
                    ) : (
                      boards.map((b) => {
                        const isSelected = b.boardId === selectedBoardId;
                        const isSavedForProject = savedCalibration?.boardId === b.boardId;
                        const count = boardUsageCount[b.boardId] ?? 0;
                        return (
                          <button
                            key={b.boardId}
                            type="button"
                            onClick={() => handleSelectBoard(b.boardId)}
                            className={`w-full text-left px-3 py-2.5 rounded-lg border transition-colors cursor-pointer ${
                              isSelected
                                ? 'bg-slate-950 border-amber-500/70'
                                : 'bg-slate-950/40 border-slate-800 hover:border-slate-700'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-bold text-slate-100 truncate">
                                {b.name}
                              </span>
                              <span className="text-[10px] font-mono font-bold text-amber-400 tabular-nums shrink-0">
                                {b.boardId}
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-2 mt-1 text-[11px] text-slate-400 font-mono tabular-nums">
                              <span>
                                {b.referenceSurfaceMm.name} · {b.markerOuterSizeMm} mm · IDs [
                                {b.markers.map((m) => m.id).join(',')}]
                              </span>
                              <span className="text-slate-500 font-sans shrink-0">
                                {isSavedForProject
                                  ? 'Assigned'
                                  : count > 0
                                  ? `${count} proj`
                                  : 'Unused'}
                              </span>
                            </div>
                          </button>
                        );
                      })
                    )}
                  </div>
                )}

                {/* Create New Reusable Board Form */}
                {showCreateBoard && (
                  <div className="bg-slate-950 border border-slate-800 rounded-xl p-4 space-y-3.5">
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-slate-400 block">
                        Board Name
                      </label>
                      <input
                        type="text"
                        value={newBoardName}
                        onChange={(e) => setNewBoardName(e.target.value)}
                        placeholder="e.g., Studio A4 Rigid Frame"
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-800 rounded-lg text-xs text-slate-100 focus:outline-none focus:border-amber-500/60"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[11px] font-medium text-slate-400 block">
                        ArUco Dictionary
                      </label>
                      <div className="space-y-1.5">
                        {dictionaries.map((d) => (
                          <button
                            key={d.id}
                            type="button"
                            onClick={() => setNewBoardDictionary(d.id)}
                            className={`w-full text-left px-2.5 py-2 rounded-lg border text-xs cursor-pointer ${
                              newBoardDictionary === d.id
                                ? 'bg-slate-900 border-amber-500/60 text-slate-100'
                                : 'bg-slate-900/40 border-slate-800 text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            <div className="font-bold text-[11px]">{d.displayName}</div>
                            <div className="text-[10px] text-slate-500 mt-0.5 leading-snug">
                              {d.compatibilityNote}
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[11px] font-medium text-slate-400 block">
                        Target Board Paper Size (for frame layout)
                      </label>
                      <div className="grid grid-cols-3 gap-1.5">
                        {PAPER_SIZE_PRESETS.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => setNewBoardPaperPreset(p.id)}
                            className={`px-2 py-1.5 text-[11px] font-semibold rounded-md border cursor-pointer whitespace-nowrap ${
                              newBoardPaperPreset === p.id
                                ? 'bg-slate-800 border-amber-500/60 text-amber-400'
                                : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {p.name}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => setNewBoardPaperPreset('CUSTOM')}
                          className={`px-2 py-1.5 text-[11px] font-semibold rounded-md border cursor-pointer whitespace-nowrap ${
                            newBoardPaperPreset === 'CUSTOM'
                              ? 'bg-slate-800 border-amber-500/60 text-amber-400'
                              : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          Custom mm
                        </button>
                      </div>
                    </div>

                    {newBoardPaperPreset === 'CUSTOM' ? (
                      <div className="grid grid-cols-2 gap-2.5">
                        <input
                          type="number"
                          min={40}
                          max={1500}
                          value={newBoardCustomW}
                          onChange={(e) => setNewBoardCustomW(e.target.value)}
                          placeholder="Width mm"
                          className="px-2.5 py-1.5 bg-slate-900 border border-slate-800 rounded-md text-xs font-mono text-slate-100"
                        />
                        <input
                          type="number"
                          min={40}
                          max={1500}
                          value={newBoardCustomH}
                          onChange={(e) => setNewBoardCustomH(e.target.value)}
                          placeholder="Height mm"
                          className="px-2.5 py-1.5 bg-slate-900 border border-slate-800 rounded-md text-xs font-mono text-slate-100"
                        />
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 gap-1 bg-slate-900 p-1 rounded-lg border border-slate-800">
                        {(['portrait', 'landscape'] as PaperOrientation[]).map((ori) => (
                          <button
                            key={ori}
                            type="button"
                            onClick={() => setNewBoardOrientation(ori)}
                            className={`py-1 text-[11px] font-semibold rounded-md capitalize cursor-pointer ${
                              newBoardOrientation === ori
                                ? 'bg-slate-800 text-amber-400'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {ori}
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-slate-400">Marker Black Square Size</span>
                        <span className="font-mono font-bold text-amber-400 tabular-nums">
                          {newBoardMarkerSize} mm
                        </span>
                      </div>
                      <input
                        type="range"
                        min={20}
                        max={48}
                        step={2}
                        value={newBoardMarkerSize}
                        onChange={(e) =>
                          setNewBoardMarkerSize(parseInt(e.target.value, 10))
                        }
                        className="w-full h-1.5 bg-slate-900 rounded-lg appearance-none cursor-pointer accent-amber-500"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[11px] font-medium text-slate-400 block">
                        A4 Print Layout
                      </label>
                      <div className="grid grid-cols-2 gap-1 bg-slate-900 p-1 rounded-lg border border-slate-800">
                        <button
                          type="button"
                          disabled={!newBoardFitInfo?.fitsIntegratedA4}
                          onClick={() => setNewBoardLayoutMode('integrated-frame')}
                          className={`py-1.5 text-[11px] font-semibold rounded-md cursor-pointer whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed ${
                            newBoardLayoutMode === 'integrated-frame'
                              ? 'bg-slate-800 text-amber-400'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          Integrated A4
                        </button>
                        <button
                          type="button"
                          onClick={() => setNewBoardLayoutMode('detachable-tabs')}
                          className={`py-1.5 text-[11px] font-semibold rounded-md cursor-pointer whitespace-nowrap ${
                            newBoardLayoutMode === 'detachable-tabs'
                              ? 'bg-slate-800 text-amber-400'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          Detachable Tabs
                        </button>
                      </div>
                      {newBoardFitInfo && (
                        <p className="text-[10px] font-mono text-slate-400 leading-snug">
                          Frame: {newBoardFitInfo.bounds.widthMm} ×{' '}
                          {newBoardFitInfo.bounds.heightMm} mm ·{' '}
                          {newBoardFitInfo.fitsIntegratedA4
                            ? 'Fits 1:1 on single A4 sheet (≤ 190 × 235 mm)'
                            : 'Exceeds A4 usable area (190 × 235 mm) — detachable tabs required'}
                        </p>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={handleCreateBoard}
                      disabled={isSaving}
                      className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-bold text-xs rounded-lg transition-colors cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                      <span>
                        {isSaving ? 'Creating Board...' : 'Create Reusable Board'}
                      </span>
                    </button>
                  </div>
                )}

                {/* Selected Board Details & Reprint */}
                {selectedBoard && !showCreateBoard && (
                  <div className="space-y-3 pt-1">
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[11px]">
                      <div>
                        <dt className="text-slate-500">Board Frame</dt>
                        <dd className="text-slate-200 font-mono tabular-nums mt-0.5">
                          {selectedBoard.boardBoundsMm.widthMm} ×{' '}
                          {selectedBoard.boardBoundsMm.heightMm} mm
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Interior Clear Area</dt>
                        <dd className="text-slate-200 font-mono tabular-nums mt-0.5">
                          {selectedBoardClearArea?.widthMm} ×{' '}
                          {selectedBoardClearArea?.heightMm} mm
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Dictionary</dt>
                        <dd className="text-slate-200 font-mono mt-0.5">
                          {selectedBoard.dictionary}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Diagonal Check</dt>
                        <dd className="text-slate-200 font-mono tabular-nums mt-0.5">
                          {selectedBoard.verificationDistancesMm.diagonalCenterSpanMm} mm
                        </dd>
                      </div>
                    </dl>

                    <div className="space-y-2">
                      <button
                        type="button"
                        onClick={() => {
                          setStatusMessage(null);
                          setShowCameraScreen(true);
                        }}
                        className="w-full flex items-center justify-center gap-2 py-2.5 px-3 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <Camera className="w-3.5 h-3.5" />
                        <span>Open Camera &amp; Detect Board</span>
                      </button>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleDownloadSelectedBoardPdf()}
                          className="flex-1 flex items-center justify-center gap-2 py-2 px-3 bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-100 font-semibold text-xs rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <Download className="w-3.5 h-3.5 text-amber-500" />
                          <span>
                            {previewMode === 'board'
                              ? 'Download Assembled Board PDF'
                              : 'Download A4 Sheet PDF'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDeleteBoardId(selectedBoard.boardId);
                            setStatusMessage(null);
                          }}
                          disabled={isSaving}
                          className="flex items-center justify-center gap-1.5 py-2 px-3 bg-slate-950 hover:bg-red-950/40 border border-slate-700 hover:border-red-800/70 text-slate-300 hover:text-red-300 font-semibold text-xs rounded-lg transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
                          title="Delete board from library"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Delete</span>
                        </button>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => handleDownloadSelectedBoardPdf('assembled-board')}
                          className={`flex items-center justify-center gap-1.5 py-1.5 px-2.5 text-[11px] font-medium rounded-lg border transition-colors cursor-pointer whitespace-nowrap ${
                            previewMode === 'board'
                              ? 'bg-slate-800/80 border-amber-500/50 text-amber-300'
                              : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                          }`}
                          title="Download full-size 1:1 assembled rigid board PDF"
                        >
                          <Download className="w-3 h-3 shrink-0" />
                          <span>Assembled PDF (1:1)</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDownloadSelectedBoardPdf('a4-sheet')}
                          className={`flex items-center justify-center gap-1.5 py-1.5 px-2.5 text-[11px] font-medium rounded-lg border transition-colors cursor-pointer whitespace-nowrap ${
                            previewMode === 'sheet'
                              ? 'bg-slate-800/80 border-amber-500/50 text-amber-300'
                              : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                          }`}
                          title="Download standard A4 printable sheet PDF"
                        >
                          <Download className="w-3 h-3 shrink-0" />
                          <span>A4 Sheet PDF</span>
                        </button>
                      </div>
                    </div>

                    {/* Inline Delete Confirmation / Dependency Block */}
                    {confirmDeleteBoardId === selectedBoard.boardId && (
                      selectedBoardReferences.length > 0 ? (
                        <div className="bg-amber-950/30 border border-amber-800/60 rounded-lg p-3 space-y-2 text-[11px]">
                          <div className="flex items-start gap-2 text-amber-200 font-semibold">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-400" />
                            <span>
                              Cannot delete {selectedBoard.boardId} — still referenced by{' '}
                              {selectedBoardReferences.length} project
                              {selectedBoardReferences.length === 1 ? '' : 's'}:
                            </span>
                          </div>
                          <ul className="list-disc list-inside text-amber-100/85 space-y-0.5 pl-1">
                            {selectedBoardReferences.map((ref) => (
                              <li key={`${ref.projectId}-${ref.source}`}>
                                {ref.projectName}
                                {ref.source === 'legacy' ? ' (legacy registration)' : ''}
                              </li>
                            ))}
                          </ul>
                          <p className="text-slate-300 leading-snug">
                            Reassign these projects to a different board before deleting. Project artwork and calibration data will not be removed.
                          </p>
                          <div className="flex justify-end">
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteBoardId(null)}
                              className="px-3 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold rounded-md cursor-pointer"
                            >
                              Close
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="bg-red-950/30 border border-red-900/60 rounded-lg p-3 space-y-2 text-[11px]">
                          <p className="text-red-200 font-semibold leading-snug">
                            Delete &ldquo;{selectedBoard.name}&rdquo; ({selectedBoard.boardId})?
                          </p>
                          <p className="text-red-200/80 leading-snug">
                            Its four marker IDs stay permanently reserved so future boards will not accidentally reuse an already-printed sheet.
                          </p>
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteBoardId(null)}
                              disabled={isSaving}
                              className="px-3 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold rounded-md cursor-pointer"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={handleConfirmDeleteBoard}
                              disabled={isSaving}
                              className="px-3 py-1 bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white font-bold rounded-md cursor-pointer"
                            >
                              {isSaving ? 'Deleting...' : 'Confirm Delete'}
                            </button>
                          </div>
                        </div>
                      )
                    )}
                  </div>
                )}

                {!selectedBoard && legacyRegistration && !showCreateBoard && (
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={() => handleDownloadSelectedBoardPdf()}
                      className="w-full flex items-center justify-center gap-2 py-2 px-4 bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-100 font-semibold text-xs rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5 text-amber-500" />
                      <span>
                        {previewMode === 'board'
                          ? `Download Assembled Board PDF (${legacyRegistration.boardId})`
                          : `Reprint Legacy A4 Sheet (${legacyRegistration.boardId})`}
                      </span>
                    </button>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => handleDownloadSelectedBoardPdf('assembled-board')}
                        className="flex items-center justify-center gap-1.5 py-1.5 px-2.5 text-[11px] font-medium rounded-lg border bg-slate-950/70 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <Download className="w-3 h-3 shrink-0" />
                        <span>Assembled PDF (1:1)</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDownloadSelectedBoardPdf('a4-sheet')}
                        className="flex items-center justify-center gap-1.5 py-1.5 px-2.5 text-[11px] font-medium rounded-lg border bg-slate-950/70 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <Download className="w-3 h-3 shrink-0" />
                        <span>A4 Sheet PDF</span>
                      </button>
                    </div>
                  </div>
                )}
              </section>

              {/* SECTION 2: PROJECT-SPECIFIC CALIBRATION */}
              <section className="space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-bold text-slate-100">
                    2. Project Drawing Paper Calibration
                  </h3>
                  {savedCalibration && (
                    <span className="text-[10px] font-mono text-emerald-400 tabular-nums">
                      Saved · {savedCalibration.boardId}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-400 leading-snug">
                  Stored per project and linked to the selected board ID. Changing this paper size never modifies or regenerates your physical board.
                </p>

                <div className="grid grid-cols-3 gap-1.5">
                  {PAPER_SIZE_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setCalPaperPreset(p.id)}
                      className={`px-2 py-2 text-xs font-semibold rounded-lg border transition-colors cursor-pointer whitespace-nowrap ${
                        calPaperPreset === p.id
                          ? 'bg-slate-800 border-amber-500/60 text-amber-400'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {p.name}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setCalPaperPreset('CUSTOM')}
                    className={`px-2 py-2 text-xs font-semibold rounded-lg border transition-colors cursor-pointer whitespace-nowrap ${
                      calPaperPreset === 'CUSTOM'
                        ? 'bg-slate-800 border-amber-500/60 text-amber-400'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Custom mm
                  </button>
                </div>

                {calPaperPreset === 'CUSTOM' ? (
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-xs text-slate-400 block">Width (mm)</label>
                      <input
                        type="number"
                        min={40}
                        max={1500}
                        step={1}
                        value={calCustomW}
                        onChange={(e) => setCalCustomW(e.target.value)}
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
                        value={calCustomH}
                        onChange={(e) => setCalCustomH(e.target.value)}
                        className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs font-mono tabular-nums text-slate-100 focus:outline-none focus:border-amber-500/60"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-1.5 bg-slate-950 p-1 rounded-lg border border-slate-800">
                    {(['portrait', 'landscape'] as PaperOrientation[]).map((ori) => (
                      <button
                        key={ori}
                        type="button"
                        onClick={() => setCalOrientation(ori)}
                        className={`py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer capitalize ${
                          calOrientation === ori
                            ? 'bg-slate-800 text-amber-400'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {ori}
                      </button>
                    ))}
                  </div>
                )}

                {selectedBoard && calibrationFit && !calibrationFit.fitsInsideBoard && (
                  <div className="text-[11px] text-red-300 bg-red-950/30 border border-red-900/60 rounded-lg p-3 leading-snug">
                    {calibrationFit.drawingSurface.name} (
                    {calibrationFit.drawingSurface.widthMm} ×{' '}
                    {calibrationFit.drawingSurface.heightMm} mm) exceeds the clear interior area (
                    {calibrationFit.clearAreaMm.widthMm} ×{' '}
                    {calibrationFit.clearAreaMm.heightMm} mm) of board{' '}
                    <span className="font-mono">{selectedBoard.boardId}</span>. Select or create a larger physical board so all markers and quiet zones remain outside the paper.
                  </div>
                )}

                <button
                  type="button"
                  onClick={handleSaveCalibration}
                  disabled={
                    isSaving ||
                    !selectedBoard ||
                    Boolean(calibrationFit && !calibrationFit.fitsInsideBoard)
                  }
                  className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 disabled:cursor-not-allowed text-slate-950 font-bold text-xs rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                  style={{ minHeight: '42px' }}
                >
                  <Check className="w-4 h-4" />
                  <span>
                    {isSaving
                      ? 'Saving Calibration...'
                      : isSwitchingSavedBoard
                      ? 'Save Calibration with Selected Board'
                      : 'Save Project Calibration'}
                  </span>
                </button>
              </section>
            </div>

            {/* Right Column: Live Vector Preview & Print Instructions */}
            <div className="lg:col-span-7 space-y-5">
              {selectedBoard || canPreviewLegacy ? (
                <>
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="text-xs font-bold text-slate-100 truncate">
                        {selectedBoard
                          ? `${selectedBoard.name} · ${selectedBoard.boardId}`
                          : `Legacy Sheet · ${legacyRegistration?.boardId}`}
                      </h3>
                      <p className="text-[11px] text-slate-400 mt-0.5 font-mono tabular-nums">
                        {selectedBoard
                          ? `Markers: [${selectedBoard.markers
                              .map((m) => `${m.corner}:${m.id}`)
                              .join(' · ')}]`
                          : `Legacy markers: [${legacyRegistration?.markers
                              .map((m) => `${m.corner}:${m.id}`)
                              .join(' · ')}]`}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 p-1 bg-slate-950 border border-slate-800 rounded-lg shrink-0">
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

                  <RegistrationBoardPreview
                    board={selectedBoard}
                    calibrationSurface={calibrationFit?.drawingSurface ?? null}
                    calibrationOverflows={Boolean(
                      calibrationFit && !calibrationFit.fitsInsideBoard
                    )}
                    config={canPreviewLegacy ? legacyRegistration : null}
                    viewMode={previewMode}
                  />

                  {/* Printing & Physical Placement Instructions */}
                  <section className="pt-4 border-t border-slate-800 space-y-2.5">
                    <h4 className="text-xs font-bold text-slate-100 flex items-center gap-2">
                      <Printer className="w-3.5 h-3.5 text-amber-500" />
                      <span>Printing &amp; Physical Placement Instructions</span>
                    </h4>
                    <ol className="text-xs text-slate-300 space-y-1.5 list-decimal list-inside leading-relaxed">
                      {previewMode === 'board' ? (
                        <li>
                          <strong className="text-slate-100">Assembled Board PDF (1:1 full size):</strong> Page 1 uses a custom{' '}
                          <span className="font-mono text-amber-400">
                            {(() => {
                              const bounds =
                                selectedBoard?.boardBoundsMm ?? legacyRegistration?.boardBoundsMm;
                              if (!bounds) return '';
                              const sz = computeAssembledPdfPageSizeMm(bounds);
                              return `${sz.widthMm} × ${sz.heightMm} mm`;
                            })()}
                          </span>{' '}
                          sheet so all four markers stay at true 1:1 scale for large-format/print-shop printing. Switch to <strong className="text-slate-100">A4 Page 1</strong> for home A4 printing.
                        </li>
                      ) : (
                        <li>
                          <strong className="text-slate-100">Print at 100% / Actual Size</strong> on A4 matte white paper. Disable &ldquo;Fit to Page&rdquo;, &ldquo;Shrink to Fit&rdquo;, or borderless scaling.
                        </li>
                      )}
                      <li>
                        Measure the printed <span className="font-mono text-amber-400">100 mm</span> verification bar at the bottom of Page 1 with a physical ruler to confirm true 1:1 scale.
                      </li>
                      {previewMode === 'board' ||
                      (selectedBoard?.layoutMode ?? legacyRegistration?.layoutMode) ===
                        'integrated-frame' ? (
                        <li>
                          Mount Page 1 flat onto a rigid backing board and secure your drawing paper inside the clear interior so all four outer markers and white quiet zones remain uncovered.
                        </li>
                      ) : (
                        <li>
                          Cut out all four corner tabs along the dashed lines without trimming into the white quiet zone. Align each tab&rsquo;s corner mark with a{' '}
                          <span className="font-mono">
                            {selectedBoard?.markerOffsetFromSurfaceMm ??
                              legacyRegistration?.markerOffsetFromSurfaceMm}{' '}
                            mm
                          </span>{' '}
                          gap and tape flat onto a rigid board.
                        </li>
                      )}
                      <li>
                        Verify squareness: both diagonals (TL↔BR and TR↔BL center-to-center) must measure{' '}
                        <span className="font-mono text-amber-400">
                          {selectedBoard?.verificationDistancesMm.diagonalCenterSpanMm ??
                            legacyRegistration?.verificationDistancesMm
                              .diagonalCenterSpanMm}{' '}
                          mm
                        </span>
                        .
                      </li>
                    </ol>
                  </section>
                </>
              ) : (
                <div className="bg-slate-950 border border-dashed border-slate-800 rounded-xl p-10 text-center space-y-3">
                  <Scan className="w-10 h-10 text-slate-600 mx-auto" />
                  <h3 className="text-sm font-bold text-slate-200">
                    Select or Create a Reusable Board
                  </h3>
                  <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
                    Create one physical ArUco registration board and reuse it across multiple painting projects. Then select your project&rsquo;s drawing paper size and save calibration.
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
