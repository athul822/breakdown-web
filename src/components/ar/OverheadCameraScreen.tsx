/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Dedicated Stage 2A Advanced AR camera screen for fixed overhead camera
 * monitoring and live recognition of a saved reusable physical ArUco board.
 *
 * Strictly scoped to Stage 2A:
 *   - Live camera preview & device selection
 *   - Real-time ArUco detection (Web Worker off main thread)
 *   - Saved board matching by marker ID & semantic corner (TL/TR/BR/BL)
 *   - Rotation/mirror orientation check & multi-frame stability indicator
 *
 * Does NOT compute homography, perspective correction, or project artwork.
 */

import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import {
  ArrowLeft,
  Camera,
  CameraOff,
  Check,
  CheckCircle2,
  AlertTriangle,
  Eye,
  EyeOff,
  Lock,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Scan,
  ShieldAlert,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  AlignmentValidationSession,
  ArBoardDetectionController,
  ArDetectionDiagnosticsRecorder,
  ArRegistrationBoard,
  ArTraceMonitorState,
  ArTracePresentationMode,
  ArTraceRealignState,
  BoardAlignmentDiagnostics,
  BoardDetectionResult,
  BoardDetectionStatus,
  CameraService,
  CameraServiceState,
  DEFAULT_CROSSHAIR_GRAB_RADIUS_CSS_PX,
  DEFAULT_DETECTION_LOOP_CONFIG,
  DiagnosticCameraMetadataInput,
  DrawingSurfaceGeometry,
  LiveMappingGeometrySnapshot,
  LockedAlignmentSnapshot,
  ManualAlignmentState,
  MarkerCornerId,
  PaperSurfaceSource,
  Point2DPx,
  PointerEventSnapshot,
  DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
  ReferenceImageAsset,
  ReferenceOverlayProjection,
  ReferenceOverlayTrackingState,
  ReferenceOverlayTransform,
  RenderedCrosshairSnapshot,
  ValidationTargetId,
  VisualViewportSnapshot,
  beginManualRealign,
  buildAlignmentCacheSignature,
  buildCoordinateMappingDiagnostic,
  buildVideoDisplayRectSnapshot,
  cancelManualRealign,
  computeBoardAlignment,
  computeLockedReferenceOverlayProjection,
  computeRectDelta,
  computeReferenceOverlayProjection,
  computeRenderedCanvasCssPoint,
  computeVideoDisplayRect,
  confirmManualAlignment,
  confirmManualRealign,
  createAlignmentValidationSession,
  createInitialMonitorState,
  createLockedAlignmentSnapshot,
  createTraceRealignState,
  doesLockMatchScope,
  evaluatePassiveMonitor,
  getArTraceStatusInfo,
  handleCrosshairPointerDown,
  handleCrosshairPointerMove,
  isSupportedReferenceImageFile,
  mapClientPointToImagePx,
  mapImagePointToDisplay,
  recordLatestMappingDiagnostic,
  recordValidationTap,
  resetReferencePlacement,
  selectValidationTarget,
  setInitialTraceLock,
  setRealignCandidate,
  setRealignCandidateError,
  snapshotClientRect,
  syncValidationSessionWithTracking,
  transformPoint,
} from '../../ar';
import { APP_VERSION } from '../../version';
import AlignmentStatusSection from './AlignmentStatusSection';
import AlignmentValidationPanel from './AlignmentValidationPanel';
import DiagnosticsPanel from './DiagnosticsPanel';
import ReferenceTracingPanel from './ReferenceTracingPanel';

interface OverheadCameraScreenProps {
  /** The saved reusable physical registration board to recognise. */
  board: ArRegistrationBoard;
  /** Physical drawing paper geometry in board mm (falls back to board.referenceSurfaceMm). */
  drawingSurface?: DrawingSurfaceGeometry | null;
  /** Where the active drawing surface geometry originated. */
  paperSurfaceSource?: PaperSurfaceSource;
  /** Optional project name for studio workflow context. */
  projectName?: string | null;
  /** Optional project ID for linking exported validation reports. */
  projectId?: string | null;
  /** Optional project calibration identifier for linking exported validation reports. */
  calibrationId?: string | null;
  /** Optional existing project image URL/data URL to reuse for tracing. */
  projectReferenceImage?: string | null;
  /** Display name for the project's existing reference image. */
  projectReferenceName?: string | null;
  /** Controlled session reference image (persisted across Back/Reopen inside modal). */
  referenceAsset?: ReferenceImageAsset | null;
  /** Controlled tracing overlay transform (persisted across Back/Reopen inside modal). */
  referenceTransform?: ReferenceOverlayTransform | null;
  onReferenceAssetChange?: (next: ReferenceImageAsset | null) => void;
  onReferenceTransformChange?: (next: ReferenceOverlayTransform) => void;
  /** Optional note displayed near the reference controls (e.g. cumulative layer preview caveat). */
  referenceNote?: string | null;
  /** Presentation mode: 'setup' preserves full diagnostics; 'trace' offers a clean artist tracing view. */
  presentationMode?: ArTracePresentationMode;
  /** Whether the active board calibration is currently valid (guarded in trace mode). */
  isCalibrationValid?: boolean;
  /** Optional plain-language reason when calibration is unavailable. */
  calibrationUnavailableMessage?: string | null;
  /** Optional session-persisted locked alignment snapshot for AR Trace mode. */
  initialLockedAlignment?: LockedAlignmentSnapshot | null;
  /** Callback fired ONLY when the user explicitly locks or confirms a new alignment. */
  onLockedAlignmentChange?: (next: LockedAlignmentSnapshot | null) => void;
  /** Optional action to open Advanced AR Setup (disposes camera before invoking). */
  onOpenSetup?: () => void;
  /** Return to the previous screen (stops camera cleanly). */
  onBack: () => void;
  /** Close the entire AR workflow (stops camera cleanly). */
  onClose: () => void;
}

const CORNER_ORDER: readonly MarkerCornerId[] = ['TL', 'TR', 'BR', 'BL'];
const FPS_OPTIONS = [5, 10, 15, 20] as const;
const STABILITY_OPTIONS = [3, 5, 8, 12] as const;

interface StatusDisplayMeta {
  label: string;
  detail: string;
  tone: 'neutral' | 'amber' | 'emerald' | 'red';
}

function getCameraOrDetectionStatusMeta(
  cameraState: CameraServiceState,
  result: BoardDetectionResult | null,
  isPaused: boolean
): StatusDisplayMeta {
  if (cameraState.status === 'waiting-for-permission') {
    return {
      label: 'Waiting for permission',
      detail: 'Approve camera access in your browser prompt to start the overhead feed.',
      tone: 'amber',
    };
  }
  if (cameraState.status === 'permission-denied') {
    return {
      label: 'Camera unavailable',
      detail: cameraState.error?.message || 'Camera permission was denied.',
      tone: 'red',
    };
  }
  if (cameraState.status === 'unavailable') {
    return {
      label: 'Camera unavailable',
      detail: cameraState.error?.message || 'No video input device is available.',
      tone: 'red',
    };
  }
  if (cameraState.status === 'disconnected') {
    return {
      label: 'Camera unavailable',
      detail: cameraState.error?.message || 'Camera was disconnected.',
      tone: 'red',
    };
  }
  if (cameraState.status === 'error') {
    return {
      label: 'Camera unavailable',
      detail: cameraState.error?.message || 'Could not open the selected camera stream.',
      tone: 'red',
    };
  }
  if (cameraState.status === 'idle') {
    return {
      label: 'Waiting for permission',
      detail: 'Start the camera to begin live registration board detection.',
      tone: 'neutral',
    };
  }
  if (isPaused) {
    return {
      label: 'Detection paused',
      detail: 'Live camera preview remains active. Resume detection to continue checking markers.',
      tone: 'neutral',
    };
  }

  const status: BoardDetectionStatus = result?.detectionStatus ?? 'searching';
  switch (status) {
    case 'board-recognised':
      return {
        label: 'Board recognised',
        detail:
          result?.stability.stabilityState === 'holding'
            ? 'Holding recognition lock while a marker momentarily flickered.'
            : result?.orientation.isMirrored
            ? 'All four board markers confirmed (mirrored camera feed detected).'
            : 'All four board markers confirmed and stable.',
        tone: 'emerald',
      };
    case 'four-detected':
      return {
        label: 'Four markers detected',
        detail: 'All four expected markers are visible. Confirming stability across frames...',
        tone: 'emerald',
      };
    case 'three-of-four':
      return {
        label: 'Three of four markers detected',
        detail: 'One corner marker is missing or obscured. Check lighting, glare, and framing.',
        tone: 'amber',
      };
    case 'detecting-markers':
      return {
        label: 'Detecting markers',
        detail: `${result?.detectedMarkers.length ?? 0} of 4 markers from the selected board are currently visible.`,
        tone: 'amber',
      };
    case 'board-orientation-ambiguous':
      return {
        label: 'Board orientation ambiguous',
        detail:
          result?.orientation.ambiguityReason ||
          'All four markers were seen, but their spatial layout could not be verified.',
        tone: 'red',
      };
    case 'board-not-recognised':
      return {
        label: 'Board not recognised',
        detail:
          'Visible marker IDs do not match the selected registration board. Confirm you placed the correct printed board.',
        tone: 'red',
      };
    case 'searching':
    default:
      return {
        label: 'Searching for registration board',
        detail: 'Place the four printed ArUco markers flat within the overhead camera view.',
        tone: 'neutral',
      };
  }
}

/**
 * Draw the projected physical paper boundary quadrilateral and four distinguishable
 * corner indicators (`P-TL`, `P-TR`, `P-BR`, `P-BL`) on a separate layer above markers.
 * Draws ONLY when homography is valid for the current live frame.
 */
function drawPaperAlignmentOverlay(
  ctx: CanvasRenderingContext2D,
  alignment: BoardAlignmentDiagnostics | null,
  mapPt: (x: number, y: number) => { x: number; y: number }
): void {
  if (!alignment || !alignment.valid || !alignment.paperCornersImagePx) return;

  const isLocked = alignment.status === 'valid';
  const strokeColor = isLocked ? '#38bdf8' : '#fbbf24';
  const fillColor = isLocked
    ? 'rgba(56, 189, 248, 0.14)'
    : 'rgba(251, 191, 36, 0.09)';

  const pts = alignment.paperCornersImagePx.map((c) => mapPt(c.imagePx.x, c.imagePx.y));

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  ctx.lineTo(pts[1].x, pts[1].y);
  ctx.lineTo(pts[2].x, pts[2].y);
  ctx.lineTo(pts[3].x, pts[3].y);
  ctx.closePath();
  ctx.fillStyle = fillColor;
  ctx.fill();
  ctx.lineWidth = isLocked ? 2.5 : 2;
  ctx.setLineDash(isLocked ? [] : [8, 5]);
  ctx.strokeStyle = strokeColor;
  ctx.stroke();

  // Four distinguishable diamond corner indicators (distinct from circular marker dots)
  ctx.setLineDash([]);
  ctx.font = 'bold 10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textBaseline = 'middle';

  for (let i = 0; i < 4; i++) {
    const p = pts[i];
    const cornerId = alignment.paperCornersImagePx[i].corner;
    const r = 6;

    ctx.beginPath();
    ctx.moveTo(p.x, p.y - r);
    ctx.lineTo(p.x + r, p.y);
    ctx.lineTo(p.x, p.y + r);
    ctx.lineTo(p.x - r, p.y);
    ctx.closePath();
    ctx.fillStyle = '#082f49';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = strokeColor;
    ctx.stroke();

    const tag = `P-${cornerId}`;
    const textW = ctx.measureText(tag).width;
    const badgeW = textW + 8;
    const badgeH = 16;
    // Offset label gently inward/outward using centroid vector so labels stay clear of edges
    const cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) / 4;
    const cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) / 4;
    const dx = cx - p.x;
    const dy = cy - p.y;
    const dLen = Math.hypot(dx, dy) || 1;
    const lx = p.x + (dx / dLen) * 20;
    const ly = p.y + (dy / dLen) * 18;

    ctx.fillStyle = 'rgba(2, 6, 23, 0.9)';
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(lx - badgeW / 2, ly - badgeH / 2, badgeW, badgeH, 3);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = strokeColor;
    ctx.textAlign = 'center';
    ctx.fillText(tag, lx, ly + 0.5);
  }
  ctx.restore();
}

/**
 * Draw subtle paper-relative placement guide (paper edge + dashed reference
 * image frame) on its own dedicated canvas layer so existing marker and
 * diagnostic overlays remain completely separate.
 */
function drawReferenceGuideCanvas(
  canvas: HTMLCanvasElement,
  projection: ReferenceOverlayProjection | null
): void {
  const rect = canvas.getBoundingClientRect();
  const cssW = Math.max(1, Math.round(rect.width));
  const cssH = Math.max(1, Math.round(rect.height));
  const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;

  const targetW = Math.round(cssW * dpr);
  const targetH = Math.round(cssH * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  if (
    !projection ||
    !projection.shouldRenderGuide ||
    !projection.paperCornersDisplayPx ||
    !projection.imageCornersDisplayPx
  ) {
    return;
  }

  const p = projection.paperCornersDisplayPx;
  const imgPts = projection.imageCornersDisplayPx;

  ctx.save();
  // Subtle crisp frame around the physical paper clip region
  ctx.beginPath();
  ctx.moveTo(p[0].x, p[0].y);
  ctx.lineTo(p[1].x, p[1].y);
  ctx.lineTo(p[2].x, p[2].y);
  ctx.lineTo(p[3].x, p[3].y);
  ctx.closePath();
  ctx.strokeStyle = 'rgba(245, 158, 11, 0.5)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Dashed outline showing full transformed reference image placement bounds
  // (helps artist see position & rotation even when scaled beyond paper edges)
  ctx.beginPath();
  ctx.moveTo(imgPts[0].x, imgPts[0].y);
  ctx.lineTo(imgPts[1].x, imgPts[1].y);
  ctx.lineTo(imgPts[2].x, imgPts[2].y);
  ctx.lineTo(imgPts[3].x, imgPts[3].y);
  ctx.closePath();
  ctx.setLineDash([6, 4]);
  ctx.strokeStyle = projection.exceedsPaperBounds
    ? 'rgba(251, 191, 36, 0.72)'
    : 'rgba(253, 224, 71, 0.45)';
  ctx.lineWidth = 1.25;
  ctx.stroke();
  ctx.restore();
}

/**
 * Extract native camera-image marker centers keyed by board corner ID.
 */
function extractMarkerCenters(
  result: BoardDetectionResult | null
): Partial<Record<MarkerCornerId, Point2DPx>> | null {
  if (!result || result.detectedMarkers.length === 0) return null;
  const out: Partial<Record<MarkerCornerId, Point2DPx>> = {};
  for (const m of result.detectedMarkers) {
    out[m.corner] = { x: m.center.x, y: m.center.y };
  }
  return out;
}

/**
 * Draw the nine Stage 2B.1.1 physical validation target crosshairs (predicted
 * positions from the live homography) plus any recorded observed tap positions
 * connected by error vector lines. Hidden when live homography is unavailable
 * so stale crosshairs are never shown.
 */
function drawValidationTargetOverlay(
  ctx: CanvasRenderingContext2D,
  session: AlignmentValidationSession | null,
  alignment: BoardAlignmentDiagnostics | null,
  mapPt: (x: number, y: number) => { x: number; y: number },
  renderCapture?: {
    targetMap: Partial<Record<ValidationTargetId, RenderedCrosshairSnapshot>>;
    overlayDrawCssSize: { width: number; height: number };
    canvasCssSize: { width: number; height: number };
    canvasBackingSize: { width: number; height: number };
    overlayDrawDpr: number;
    frameWidth: number;
    frameHeight: number;
    renderedAt: string;
  },
  manualAlignment: ManualAlignmentState | null = null
): void {
  if (!session || session.status === 'idle' || session.status === 'invalidated-board-moved') {
    return;
  }
  if (!alignment || !alignment.valid || !alignment.boardToImage) {
    return;
  }

  ctx.save();
  ctx.font = 'bold 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textBaseline = 'middle';

  for (const t of session.targets) {
    const predictedImg = transformPoint(alignment.boardToImage, {
      x: t.boardMm.xMm,
      y: t.boardMm.yMm,
    });
    if (!predictedImg) continue;

    const p = mapPt(predictedImg.x, predictedImg.y);
    if (renderCapture) {
      renderCapture.targetMap[t.id] = {
        targetId: t.id,
        predictedImagePx: { x: predictedImg.x, y: predictedImg.y },
        drawContextCssPx: { x: p.x, y: p.y },
        renderedCanvasCssPx: computeRenderedCanvasCssPoint(
          p,
          renderCapture.overlayDrawDpr,
          renderCapture.canvasCssSize,
          renderCapture.canvasBackingSize
        ),
        overlayDrawCssSize: { ...renderCapture.overlayDrawCssSize },
        canvasCssSize: { ...renderCapture.canvasCssSize },
        canvasBackingSize: { ...renderCapture.canvasBackingSize },
        overlayDrawDpr: renderCapture.overlayDrawDpr,
        frameWidth: renderCapture.frameWidth,
        frameHeight: renderCapture.frameHeight,
        renderedAt: renderCapture.renderedAt,
      };
    }
    const m = session.measurements[t.id];
    const isActive = session.status === 'active' && session.activeTargetId === t.id;

    // Color distinguishes active target (fuchsia), measured (emerald), pending (slate/cyan)
    const color = isActive ? '#e879f9' : m ? '#34d399' : '#67e8f9';
    const arm = isActive ? 14 : 9;
    const gap = isActive ? 4 : 3;

    // If measured, draw thin error line from predicted position to actual tapped centre
    if (m) {
      const obs = mapPt(m.observedImagePx.x, m.observedImagePx.y);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(obs.x, obs.y);
      ctx.strokeStyle = 'rgba(244, 114, 182, 0.9)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([]);
      ctx.stroke();

      // Observed tap hollow ring
      ctx.beginPath();
      ctx.arc(obs.x, obs.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(2, 6, 23, 0.8)';
      ctx.fill();
      ctx.strokeStyle = '#f472b6';
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }

    // Active target highlight halo & optional manually dragged crosshair
    const activeDraft =
      isActive && manualAlignment && manualAlignment.targetId === t.id
        ? manualAlignment
        : null;

    if (activeDraft) {
      const adj = mapPt(activeDraft.adjustedImagePx.x, activeDraft.adjustedImagePx.y);

      // Keep a subtle reference marker at the ORIGINAL automatically calculated position
      ctx.strokeStyle = 'rgba(232, 121, 249, 0.5)';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
      ctx.stroke();

      // Connector line from original calculated position -> manually adjusted position
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(adj.x, adj.y);
      ctx.strokeStyle = 'rgba(244, 114, 182, 0.85)';
      ctx.lineWidth = 1.3;
      ctx.stroke();
      ctx.setLineDash([]);

      // Expanded grab halo at the adjusted position (clear active feedback while dragging)
      const isDraggingNow = activeDraft.isDragging;
      ctx.beginPath();
      ctx.arc(adj.x, adj.y, isDraggingNow ? 24 : 20, 0, Math.PI * 2);
      ctx.fillStyle = isDraggingNow
        ? 'rgba(244, 114, 182, 0.2)'
        : 'rgba(232, 121, 249, 0.08)';
      ctx.fill();
      ctx.strokeStyle = isDraggingNow ? '#f9a8d4' : 'rgba(244, 114, 182, 0.85)';
      ctx.lineWidth = isDraggingNow ? 2.4 : 1.8;
      if (!isDraggingNow) ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);

      // Split crosshair arms around adjusted position (precise centre sight window)
      const adjColor = isDraggingNow ? '#f9a8d4' : '#f472b6';
      const adjArm = isDraggingNow ? 16 : 14;
      const adjGap = 4.5;
      ctx.strokeStyle = adjColor;
      ctx.lineWidth = isDraggingNow ? 2.4 : 2.1;
      ctx.beginPath();
      ctx.moveTo(adj.x - adjArm, adj.y);
      ctx.lineTo(adj.x - adjGap, adj.y);
      ctx.moveTo(adj.x + adjGap, adj.y);
      ctx.lineTo(adj.x + adjArm, adj.y);
      ctx.moveTo(adj.x, adj.y - adjArm);
      ctx.lineTo(adj.x, adj.y - adjGap);
      ctx.moveTo(adj.x, adj.y + adjGap);
      ctx.lineTo(adj.x, adj.y + adjArm);
      ctx.stroke();

      // Pinpoint centre dot for exact sub-pixel visual alignment
      ctx.beginPath();
      ctx.arc(adj.x, adj.y, 1.8, 0, Math.PI * 2);
      ctx.fillStyle = '#fdf2f8';
      ctx.fill();
      ctx.strokeStyle = adjColor;
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Compact badge indicating drag / pending confirmation state
      const draftLabel = isDraggingNow ? `${t.id} · Dragging` : `${t.id} · Adjust`;
      const draftTextW = ctx.measureText(draftLabel).width;
      const dbw = draftTextW + 6;
      const dbh = 13;
      const dbx = adj.x + 10;
      const dby = adj.y - adjArm - 6;
      ctx.fillStyle = 'rgba(2, 6, 23, 0.92)';
      ctx.strokeStyle = adjColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(dbx, dby, dbw, dbh, 3);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = adjColor;
      ctx.textAlign = 'left';
      ctx.fillText(draftLabel, dbx + 3, dby + dbh / 2 + 0.3);
      continue;
    }

    if (isActive) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 20, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(232, 121, 249, 0.06)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(232, 121, 249, 0.72)';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Split crosshair arms around predicted position
    ctx.strokeStyle = color;
    ctx.lineWidth = isActive ? 2.2 : 1.6;
    ctx.beginPath();
    ctx.moveTo(p.x - arm, p.y);
    ctx.lineTo(p.x - gap, p.y);
    ctx.moveTo(p.x + gap, p.y);
    ctx.lineTo(p.x + arm, p.y);
    ctx.moveTo(p.x, p.y - arm);
    ctx.lineTo(p.x, p.y - gap);
    ctx.moveTo(p.x, p.y + gap);
    ctx.lineTo(p.x, p.y + arm);
    ctx.stroke();

    // Small center ring
    ctx.beginPath();
    ctx.arc(p.x, p.y, isActive ? 3.5 : 2.5, 0, Math.PI * 2);
    ctx.fillStyle = isActive ? 'rgba(232, 121, 249, 0.35)' : 'rgba(2, 6, 23, 0.75)';
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Hide the green measurement label box on recorded targets so adjacent points stay unobstructed
    if (m && !isActive) {
      continue;
    }

    // Compact label badge offset above-right of crosshair
    const label = t.id;
    const textW = ctx.measureText(label).width;
    const bw = textW + 6;
    const bh = 13;
    const bx = p.x + 8;
    const by = p.y - arm - 4;
    ctx.fillStyle = 'rgba(2, 6, 23, 0.88)';
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, 3);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = color;
    ctx.textAlign = 'left';
    ctx.fillText(label, bx + 3, by + bh / 2 + 0.3);
  }
  ctx.restore();
}

/**
 * Render marker outlines, semantic corner labels (TL/TR/BR/BL), rotation anchor dots,
 * unknown-marker warnings, the Stage 2B.1 projected paper boundary, and the
 * optional Stage 2B.1.1 validation crosshair targets directly onto the overlay canvas.
 */
function drawDetectionOverlay(
  canvas: HTMLCanvasElement,
  video: HTMLVideoElement,
  result: BoardDetectionResult | null,
  alignment: BoardAlignmentDiagnostics | null,
  showPaperOverlay: boolean,
  validationSession: AlignmentValidationSession | null = null,
  renderedCrosshairsOut: Partial<Record<ValidationTargetId, RenderedCrosshairSnapshot>> | null = null,
  manualAlignment: ManualAlignmentState | null = null
): void {
  const rect = canvas.getBoundingClientRect();
  const cssW = Math.max(1, Math.round(rect.width));
  const cssH = Math.max(1, Math.round(rect.height));
  const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;

  const targetW = Math.round(cssW * dpr);
  const targetH = Math.round(cssH * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  if (!result || video.videoWidth <= 0 || video.videoHeight <= 0) return;

  const displayRect = computeVideoDisplayRect(
    cssW,
    cssH,
    result.frameWidth,
    result.frameHeight,
    'contain'
  );
  const mapPt = (x: number, y: number) => mapImagePointToDisplay({ x, y }, displayRect);

  // 0. Draw Stage 2B.1 projected paper boundary layer beneath marker badges
  if (showPaperOverlay) {
    drawPaperAlignmentOverlay(ctx, alignment, mapPt);
  }

  // 0b. Draw Stage 2B.1.1 predicted validation target crosshairs above paper boundary
  if (renderedCrosshairsOut) {
    for (const k of Object.keys(renderedCrosshairsOut) as ValidationTargetId[]) {
      delete renderedCrosshairsOut[k];
    }
  }
  if (validationSession) {
    drawValidationTargetOverlay(
      ctx,
      validationSession,
      alignment,
      mapPt,
      renderedCrosshairsOut
        ? {
            targetMap: renderedCrosshairsOut,
            overlayDrawCssSize: { width: cssW, height: cssH },
            canvasCssSize: { width: rect.width, height: rect.height },
            canvasBackingSize: { width: canvas.width, height: canvas.height },
            overlayDrawDpr: dpr,
            frameWidth: result.frameWidth,
            frameHeight: result.frameHeight,
            renderedAt: new Date().toISOString(),
          }
        : undefined,
      manualAlignment
    );
  }

  // 1. Draw subtle dashed connecting frame when all 4 matched board markers are present
  if (result.detectedMarkers.length === 4) {
    const byCorner = new Map(result.detectedMarkers.map((m) => [m.corner, m]));
    const tl = byCorner.get('TL');
    const tr = byCorner.get('TR');
    const br = byCorner.get('BR');
    const bl = byCorner.get('BL');
    if (tl && tr && br && bl) {
      const centers = [tl, tr, br, bl].map((m) => mapPt(m.center.x, m.center.y));
      const frameColor =
        result.orientation.orientationStatus === 'ambiguous'
          ? 'rgba(248, 113, 113, 0.8)'
          : result.detectionStatus === 'board-recognised'
          ? 'rgba(52, 211, 153, 0.7)'
          : 'rgba(251, 191, 36, 0.7)';

      ctx.save();
      ctx.strokeStyle = frameColor;
      ctx.lineWidth = 2;
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      ctx.moveTo(centers[0].x, centers[0].y);
      ctx.lineTo(centers[1].x, centers[1].y);
      ctx.lineTo(centers[2].x, centers[2].y);
      ctx.lineTo(centers[3].x, centers[3].y);
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
    }
  }

  // 2. Draw matched board markers
  const matchedStroke =
    result.orientation.orientationStatus === 'ambiguous'
      ? '#f87171'
      : result.detectionStatus === 'board-recognised' || result.detectionStatus === 'four-detected'
      ? '#34d399'
      : '#f59e0b';

  const matchedFill =
    result.orientation.orientationStatus === 'ambiguous'
      ? 'rgba(248, 113, 113, 0.14)'
      : result.detectionStatus === 'board-recognised' || result.detectionStatus === 'four-detected'
      ? 'rgba(16, 185, 129, 0.14)'
      : 'rgba(245, 158, 11, 0.12)';

  ctx.font = 'bold 12px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textBaseline = 'middle';

  for (const m of result.detectedMarkers) {
    const pts = m.corners.map((c) => mapPt(c.x, c.y));

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    ctx.lineTo(pts[1].x, pts[1].y);
    ctx.lineTo(pts[2].x, pts[2].y);
    ctx.lineTo(pts[3].x, pts[3].y);
    ctx.closePath();
    ctx.fillStyle = matchedFill;
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = matchedStroke;
    ctx.stroke();

    // Mark the marker's logical top-left corner (index 0) to confirm rotation visually
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = '#0f172a';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = matchedStroke;
    ctx.stroke();

    // Label pill centered over marker
    const center = mapPt(m.center.x, m.center.y);
    const label = `${m.corner} #${m.id}`;
    const textW = ctx.measureText(label).width;
    const boxW = textW + 14;
    const boxH = 22;
    const boxX = center.x - boxW / 2;
    const boxY = center.y - boxH / 2;

    ctx.fillStyle = 'rgba(2, 6, 23, 0.88)';
    ctx.strokeStyle = matchedStroke;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(boxX, boxY, boxW, boxH, 5);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = matchedStroke;
    ctx.textAlign = 'center';
    ctx.fillText(label, center.x, center.y + 0.5);
    ctx.restore();
  }

  // 3. Draw unknown/mismatched markers with dashed red outlines
  for (const u of result.unknownMarkers) {
    const pts = u.corners.map((c) => mapPt(c.x, c.y));
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    ctx.lineTo(pts[1].x, pts[1].y);
    ctx.lineTo(pts[2].x, pts[2].y);
    ctx.lineTo(pts[3].x, pts[3].y);
    ctx.closePath();
    ctx.fillStyle = 'rgba(239, 68, 68, 0.1)';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = '#ef4444';
    ctx.stroke();

    const center = mapPt(u.center.x, u.center.y);
    const label = `UNK #${u.id}`;
    const textW = ctx.measureText(label).width;
    const boxW = textW + 12;
    const boxH = 20;
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(69, 10, 10, 0.9)';
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(center.x - boxW / 2, center.y - boxH / 2, boxW, boxH, 4);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fca5a5';
    ctx.textAlign = 'center';
    ctx.fillText(label, center.x, center.y + 0.5);
    ctx.restore();
  }
}

function buildResultUiSignature(r: BoardDetectionResult): string {
  const matchedSig = r.detectedMarkers
    .map((m) => `${m.corner}:${m.id}:${m.rotationQuarterTurns}:${m.mirrored ? 1 : 0}`)
    .join(',');
  const unknownSig = r.unknownMarkers
    .map((u) => u.id)
    .sort((a, b) => a - b)
    .join(',');
  return [
    r.detectionStatus,
    r.frameStatus,
    r.stability.stabilityState,
    r.stability.consecutiveValidFrames,
    r.stability.consecutiveInvalidFrames,
    Math.round(r.stability.stabilityRatio * 100),
    r.orientation.orientationStatus,
    matchedSig,
    unknownSig,
    r.error ?? '',
  ].join('|');
}

export default function OverheadCameraScreen({
  board,
  drawingSurface,
  paperSurfaceSource = 'board-reference',
  projectName,
  projectId = null,
  calibrationId = null,
  projectReferenceImage = null,
  projectReferenceName = null,
  referenceAsset: controlledReferenceAsset,
  referenceTransform: controlledReferenceTransform,
  onReferenceAssetChange,
  onReferenceTransformChange,
  referenceNote = null,
  presentationMode = 'setup',
  isCalibrationValid = true,
  calibrationUnavailableMessage = null,
  initialLockedAlignment = null,
  onLockedAlignmentChange,
  onOpenSetup,
  onBack,
  onClose,
}: OverheadCameraScreenProps) {
  const isTraceMode = presentationMode === 'trace';
  const activeSurface = drawingSurface ?? board.referenceSurfaceMm;

  const videoStageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  // Dedicated Stage 3 rendering layers (strictly separate from diagnostic overlayCanvasRef)
  const refClipContainerRef = useRef<HTMLDivElement | null>(null);
  const refImageElRef = useRef<HTMLImageElement | null>(null);
  const refGuideCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cameraServiceRef = useRef<CameraService | null>(null);
  const controllerRef = useRef<ArBoardDetectionController | null>(null);
  const recorderRef = useRef<ArDetectionDiagnosticsRecorder | null>(null);
  const latestResultRef = useRef<BoardDetectionResult | null>(null);
  const latestAlignmentRef = useRef<BoardAlignmentDiagnostics | null>(null);
  const validationSessionRef = useRef<AlignmentValidationSession | null>(null);
  const renderedCrosshairsRef = useRef<Partial<Record<ValidationTargetId, RenderedCrosshairSnapshot>>>({});
  const manualAlignmentRef = useRef<ManualAlignmentState | null>(null);
  const manualGrabOffsetCssRef = useRef<Point2DPx>({ x: 0, y: 0 });
  const alignmentCacheRef = useRef<{
    sig: string;
    alignment: BoardAlignmentDiagnostics;
  } | null>(null);
  const activeBoardRef = useRef<ArRegistrationBoard>(board);
  const activeSurfaceRef = useRef<DrawingSurfaceGeometry>(activeSurface);
  const activeSurfaceSourceRef = useRef<PaperSurfaceSource>(paperSurfaceSource);
  const isTraceModeRef = useRef<boolean>(isTraceMode);
  const isCalibrationValidRef = useRef<boolean>(isCalibrationValid);
  const isPausedRef = useRef<boolean>(false);
  const cameraStatusRef = useRef<CameraServiceState['status']>('idle');
  const onLockedAlignmentChangeRef = useRef(onLockedAlignmentChange);
  const projectIdRef = useRef<string | null>(projectId);
  const calibrationIdRef = useRef<string | null>(calibrationId);
  const initialMatchingLock =
    isTraceMode &&
    doesLockMatchScope(initialLockedAlignment, {
      projectId,
      boardId: board.boardId,
      calibrationId,
    })
      ? initialLockedAlignment
      : null;
  const realignStateRef = useRef<ArTraceRealignState>(
    createTraceRealignState(initialMatchingLock)
  );
  const traceMonitorRef = useRef<ArTraceMonitorState>(createInitialMonitorState());
  isTraceModeRef.current = isTraceMode;
  isCalibrationValidRef.current = isCalibrationValid;
  onLockedAlignmentChangeRef.current = onLockedAlignmentChange;
  projectIdRef.current = projectId;
  calibrationIdRef.current = calibrationId;
  const showPaperOverlayRef = useRef<boolean>(true);
  const lastUiSignatureRef = useRef<string>('');
  const lastUiPushMsRef = useRef<number>(0);
  const [diagSyncKey, setDiagSyncKey] = useState<string>('');

  // Stage 3 reference image & transform state (supports controlled persistence from AdvancedArSetupModal)
  const [localRefAsset, setLocalRefAsset] = useState<ReferenceImageAsset | null>(() =>
    projectReferenceImage
      ? {
          src: projectReferenceImage,
          name: projectReferenceName || 'Project reference',
          origin: 'project',
          naturalWidth: 0,
          naturalHeight: 0,
        }
      : null
  );
  const [localRefTransform, setLocalRefTransform] = useState<ReferenceOverlayTransform>(
    DEFAULT_REFERENCE_OVERLAY_TRANSFORM
  );
  const localBlobUrlsRef = useRef<Set<string>>(new Set());

  const refAsset =
    controlledReferenceAsset !== undefined ? controlledReferenceAsset : localRefAsset;
  const refTransform =
    controlledReferenceTransform !== undefined && controlledReferenceTransform !== null
      ? controlledReferenceTransform
      : localRefTransform;

  const setRefAsset = useCallback(
    (next: ReferenceImageAsset | null) => {
      if (onReferenceAssetChange) {
        onReferenceAssetChange(next);
      } else {
        setLocalRefAsset(next);
      }
    },
    [onReferenceAssetChange]
  );

  const setRefTransform = useCallback(
    (next: ReferenceOverlayTransform) => {
      if (onReferenceTransformChange) {
        onReferenceTransformChange(next);
      } else {
        setLocalRefTransform(next);
      }
    },
    [onReferenceTransformChange]
  );

  const [refImageError, setRefImageError] = useState<string | null>(null);
  const [refImageLoadedSize, setRefImageLoadedSize] = useState<{
    src: string;
    width: number;
    height: number;
  } | null>(null);
  const [isTracingMode, setIsTracingMode] = useState<boolean>(false);
  const [uiRefTrackingState, setUiRefTrackingState] =
    useState<ReferenceOverlayTrackingState>('tracking-lost');
  const [uiRealignState, setUiRealignState] = useState<ArTraceRealignState>(() =>
    createTraceRealignState(initialMatchingLock)
  );
  const [uiTraceMonitor, setUiTraceMonitor] = useState<ArTraceMonitorState>(() =>
    createInitialMonitorState()
  );
  const [uiRefExceedsPaper, setUiRefExceedsPaper] = useState<boolean>(false);

  const refAssetRef = useRef<ReferenceImageAsset | null>(refAsset);
  const refTransformRef = useRef<ReferenceOverlayTransform>(refTransform);
  const refLoadedSizeRef = useRef<{ src: string; width: number; height: number } | null>(
    refImageLoadedSize
  );
  refAssetRef.current = refAsset;
  refTransformRef.current = refTransform;
  refLoadedSizeRef.current = refImageLoadedSize;

  const [cameraState, setCameraState] = useState<CameraServiceState>({
    status: 'idle',
    devices: [],
    activeDeviceId: null,
    activeDeviceLabel: null,
    stream: null,
    resolution: null,
    error: null,
  });
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [uiResult, setUiResult] = useState<BoardDetectionResult | null>(null);
  const [uiAlignment, setUiAlignment] = useState<BoardAlignmentDiagnostics | null>(null);
  const [validationSession, setValidationSession] =
    useState<AlignmentValidationSession | null>(null);
  const [manualAlignment, setManualAlignment] =
    useState<ManualAlignmentState | null>(null);
  const [validationTapFeedback, setValidationTapFeedback] = useState<{
    type: 'error' | 'info';
    text: string;
  } | null>(null);
  const [showPaperOverlay, setShowPaperOverlay] = useState<boolean>(true);
  const [detectorError, setDetectorError] = useState<string | null>(null);
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [targetFps, setTargetFps] = useState<number>(DEFAULT_DETECTION_LOOP_CONFIG.targetFps);
  const [stabilityFrames, setStabilityFrames] = useState<number>(
    DEFAULT_DETECTION_LOOP_CONFIG.stability.requiredConsecutiveFrames
  );

  /**
   * Synchronize the dedicated Stage 3 reference image & guide canvas layers
   * directly via DOM refs — zero React re-renders per camera tracking frame.
   */
  const syncReferenceOverlayLayer = useCallback((): ReferenceOverlayProjection => {
    const stageEl = videoStageRef.current;
    const clipEl = refClipContainerRef.current;
    const imgEl = refImageElRef.current;
    const guideCanvas = refGuideCanvasRef.current;

    const currentAsset = refAssetRef.current;
    const loaded = refLoadedSizeRef.current;
    const hasDecodedImage = Boolean(
      currentAsset && loaded && loaded.src === currentAsset.src && loaded.width > 0 && loaded.height > 0
    );

    const rect = stageEl?.getBoundingClientRect();
    const containerW = rect ? rect.width : 0;
    const containerH = rect ? rect.height : 0;

    let projection: ReferenceOverlayProjection;

    if (isTraceModeRef.current) {
      const realign = realignStateRef.current;
      const lockedForDisplay =
        realign.mode === 'realigning' && realign.candidate
          ? realign.candidate
          : realign.activeLock;

      if (lockedForDisplay) {
        // Authoritative locked projection: strictly independent of live marker
        // detection, occlusion, tracking loss, and passive movement warnings.
        projection = computeLockedReferenceOverlayProjection({
          lockedSnapshot: lockedForDisplay,
          imageWidthPx: hasDecodedImage && loaded ? loaded.width : 0,
          imageHeightPx: hasDecodedImage && loaded ? loaded.height : 0,
          hasImage: Boolean(currentAsset),
          transform: refTransformRef.current,
          containerW,
          containerH,
          fitMode: 'contain',
        });
      } else {
        // Unlocked initial framing preview before the user taps Lock Alignment.
        projection = computeReferenceOverlayProjection({
          alignment: !isCalibrationValidRef.current ? null : latestAlignmentRef.current,
          drawingSurface: activeSurfaceRef.current,
          imageWidthPx: hasDecodedImage && loaded ? loaded.width : 0,
          imageHeightPx: hasDecodedImage && loaded ? loaded.height : 0,
          hasImage: Boolean(currentAsset),
          transform: refTransformRef.current,
          containerW,
          containerH,
          fitMode: 'contain',
          validationSession: null,
        });
      }
    } else {
      // Advanced AR Setup mode retains strict live-4-marker validation unchanged.
      projection = computeReferenceOverlayProjection({
        alignment: latestAlignmentRef.current,
        drawingSurface: activeSurfaceRef.current,
        imageWidthPx: hasDecodedImage && loaded ? loaded.width : 0,
        imageHeightPx: hasDecodedImage && loaded ? loaded.height : 0,
        hasImage: Boolean(currentAsset),
        transform: refTransformRef.current,
        containerW,
        containerH,
        fitMode: 'contain',
        validationSession: validationSessionRef.current,
      });
    }

    // Never pretend a frozen/disconnected camera frame is live; keep lock data preserved.
    const hideOverDisconnectedCamera =
      isTraceModeRef.current && cameraStatusRef.current !== 'active';

    if (clipEl && imgEl) {
      if (
        !hideOverDisconnectedCamera &&
        projection.shouldRenderImage &&
        hasDecodedImage &&
        loaded &&
        projection.cssMatrix3d &&
        projection.cssClipPolygon
      ) {
        clipEl.style.display = 'block';
        clipEl.style.clipPath = projection.cssClipPolygon;
        imgEl.style.width = `${loaded.width}px`;
        imgEl.style.height = `${loaded.height}px`;
        imgEl.style.opacity = String(refTransformRef.current.opacity);
        imgEl.style.transform = projection.cssMatrix3d;
      } else {
        clipEl.style.display = 'none';
        clipEl.style.clipPath = '';
        imgEl.style.transform = '';
      }
    }

    if (guideCanvas) {
      drawReferenceGuideCanvas(guideCanvas, hideOverDisconnectedCamera ? null : projection);
    }

    return projection;
  }, []);

  // Clear overlay helper
  const clearOverlay = useCallback(() => {
    const canvas = overlayCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    const clipEl = refClipContainerRef.current;
    if (clipEl) {
      clipEl.style.display = 'none';
      clipEl.style.clipPath = '';
    }
    const guideCanvas = refGuideCanvasRef.current;
    if (guideCanvas) {
      const gCtx = guideCanvas.getContext('2d');
      if (gCtx) gCtx.clearRect(0, 0, guideCanvas.width, guideCanvas.height);
    }
  }, []);

  // Initialize CameraService and DetectionController once and guarantee full cleanup on unmount
  useEffect(() => {
    const cameraService = new CameraService();
    cameraServiceRef.current = cameraService;

    const recorder = new ArDetectionDiagnosticsRecorder({ board });
    recorderRef.current = recorder;

    const controller = new ArBoardDetectionController({
      board,
      config: {
        targetFps: DEFAULT_DETECTION_LOOP_CONFIG.targetFps,
        maxDetectionWidth: DEFAULT_DETECTION_LOOP_CONFIG.maxDetectionWidth,
        enableMirrorFallback: true,
        stability: {
          ...DEFAULT_DETECTION_LOOP_CONFIG.stability,
        },
      },
      callbacks: {
        onResult: (result) => {
          latestResultRef.current = result;
          // O(1) diagnostic recording strictly outside React render cycle
          recorderRef.current?.recordFrame(result);

          // Stage 2B.1 homography & paper boundary projection (cached when detection is unchanged)
          const alignSig = buildAlignmentCacheSignature(
            activeBoardRef.current,
            activeSurfaceRef.current,
            result
          );
          let alignment: BoardAlignmentDiagnostics;
          if (alignmentCacheRef.current && alignmentCacheRef.current.sig === alignSig) {
            alignment = {
              ...alignmentCacheRef.current.alignment,
              updateState: 'cached',
            };
          } else {
            alignment = computeBoardAlignment({
              board: activeBoardRef.current,
              drawingSurface: activeSurfaceRef.current,
              paperSurfaceSource: activeSurfaceSourceRef.current,
              detection: result,
              requireLiveFourMarkers: true,
            });
            alignmentCacheRef.current = { sig: alignSig, alignment };
          }
          latestAlignmentRef.current = alignment;

          // Sync Stage 2B.1.1 validation session (setup mode only)
          const markerCenters = extractMarkerCenters(result);
          const currentValidation = validationSessionRef.current;
          if (!isTraceModeRef.current && currentValidation) {
            const nextValidation = syncValidationSessionWithTracking(currentValidation, {
              alignment,
              markerCentersPx: markerCenters,
            });
            if (nextValidation.status === 'invalidated-board-moved') {
              explicitRetakeTargetRef.current = null;
              manualAlignmentRef.current = null;
              manualGrabOffsetCssRef.current = { x: 0, y: 0 };
              setManualAlignment(null);
            }
            validationSessionRef.current = nextValidation;
            if (
              nextValidation.status !== currentValidation.status ||
              nextValidation.pauseReason !== currentValidation.pauseReason ||
              nextValidation.invalidationReason !== currentValidation.invalidationReason ||
              Boolean(nextValidation.baselinePose) !== Boolean(currentValidation.baselinePose)
            ) {
              setValidationSession(nextValidation);
            }
          }

          // Stage 3.2B.2 AR Trace: strictly passive monitoring & candidate capture.
          // NEVER mutates, clears, or replaces `realignStateRef.current.activeLock`.
          let realignChanged = false;
          if (isTraceModeRef.current) {
            const liveCamState = cameraServiceRef.current?.getState();
            const currentRealign = realignStateRef.current;

            if (currentRealign.mode === 'realigning' && isCalibrationValidRef.current) {
              if (
                result.detectedMarkers.length === 4 &&
                alignment.valid &&
                alignment.status === 'valid' &&
                alignment.isStableLock
              ) {
                const candidateRes = createLockedAlignmentSnapshot({
                  boardId: activeBoardRef.current.boardId,
                  boardName: activeBoardRef.current.name,
                  projectId: projectIdRef.current,
                  calibrationId: calibrationIdRef.current,
                  paperSurfaceSource: activeSurfaceSourceRef.current,
                  drawingSurface: activeSurfaceRef.current,
                  alignment,
                  markerCentersPx: markerCenters,
                  cameraDeviceId: liveCamState?.activeDeviceId ?? null,
                  cameraDeviceLabel: liveCamState?.activeDeviceLabel ?? null,
                  referenceImage: refAssetRef.current,
                  referenceTransform: refTransformRef.current,
                });
                if (candidateRes.ok) {
                  realignStateRef.current = setRealignCandidate(
                    currentRealign,
                    candidateRes.snapshot
                  );
                  realignChanged = true;
                } else {
                  realignStateRef.current = setRealignCandidateError(
                    currentRealign,
                    candidateRes.reason
                  );
                  realignChanged = true;
                }
              } else if (
                result.detectedMarkers.length === 4 &&
                (alignment.status === 'correspondence-invalid' ||
                  alignment.status === 'homography-invalid' ||
                  alignment.status === 'ambiguous')
              ) {
                realignStateRef.current = setRealignCandidateError(
                  currentRealign,
                  alignment.errorMessage ||
                    'Could not compute a valid candidate alignment from the visible markers.'
                );
                realignChanged = true;
              }
            }

            const nextMonitor = evaluatePassiveMonitor({
              lock: realignStateRef.current.activeLock,
              previousMonitor: traceMonitorRef.current,
              cameraStatus: liveCamState?.status ?? cameraStatusRef.current,
              cameraErrorMessage: liveCamState?.error?.message ?? null,
              cameraDeviceId: liveCamState?.activeDeviceId ?? null,
              frameWidth: result.frameWidth,
              frameHeight: result.frameHeight,
              isPaused: isPausedRef.current,
              alignment,
              markerCentersPx: markerCenters,
              visibleMarkerCount: result.detectedMarkers.length,
              nowMs: Date.now(),
            });
            traceMonitorRef.current = nextMonitor;
          }

          // Draw overlay immediately via refs without triggering React re-renders
          // In AR Trace mode, never render the 9 validation target crosshairs.
          const video = videoRef.current;
          const canvas = overlayCanvasRef.current;
          if (video && canvas) {
            drawDetectionOverlay(
              canvas,
              video,
              result,
              isTraceModeRef.current && !isCalibrationValidRef.current ? null : alignment,
              showPaperOverlayRef.current,
              isTraceModeRef.current ? null : validationSessionRef.current,
              renderedCrosshairsRef.current,
              isTraceModeRef.current ? null : manualAlignmentRef.current
            );
          }

          // Update dedicated Stage 3 reference overlay layer strictly via refs (zero React re-renders)
          const refProjection = syncReferenceOverlayLayer();

          // Update React state only when semantic detection/alignment/monitor state changes or at max ~2 Hz
          const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
          const mon = traceMonitorRef.current;
          const rs = realignStateRef.current;
          const sig = `${buildResultUiSignature(result)}|aln:${alignment.status}:${
            alignment.valid ? 1 : 0
          }:${alignment.errorCode ?? ''}|ref:${refProjection.trackingState}:${
            refProjection.exceedsPaperBounds ? 1 : 0
          }|mon:${isTraceModeRef.current ? `${mon.status}:${mon.accuracyVerified ? 1 : 0}:${rs.mode}:${rs.candidate ? 1 : 0}:${rs.candidateError ?? ''}` : 'n'}`;
          if (realignChanged || sig !== lastUiSignatureRef.current || now - lastUiPushMsRef.current >= 500) {
            lastUiSignatureRef.current = sig;
            lastUiPushMsRef.current = now;
            setUiResult(result);
            setUiAlignment(alignment);
            setUiRefTrackingState(refProjection.trackingState);
            setUiRefExceedsPaper(refProjection.exceedsPaperBounds);
            if (isTraceModeRef.current) {
              setUiTraceMonitor(mon);
              if (realignChanged) {
                setUiRealignState(rs);
              }
            }
            if (!result.error) {
              setDetectorError(null);
            }
          }
        },
        onError: (msg) => {
          setDetectorError(msg);
        },
      },
    });
    controllerRef.current = controller;

    const unsubscribe = cameraService.subscribe((next) => {
      cameraStatusRef.current = next.status;
      setCameraState(next);
      if (next.activeDeviceId) {
        setSelectedDeviceId(next.activeDeviceId);
      }
      if (next.error) {
        recorderRef.current?.recordCameraError(next.error);
      }

      const video = videoRef.current;
      if (next.status === 'active' && next.stream && video) {
        if (video.srcObject !== next.stream) {
          video.srcObject = next.stream;
          void video.play().catch(() => {
            // Autoplay may resolve once loadedmetadata fires
          });
        }
        if (isTraceModeRef.current) {
          // Camera reconnected — resume monitoring passively without altering activeLock.
          const nextMon = evaluatePassiveMonitor({
            lock: realignStateRef.current.activeLock,
            previousMonitor: traceMonitorRef.current,
            cameraStatus: 'active',
            cameraDeviceId: next.activeDeviceId,
            frameWidth: next.resolution?.width ?? 0,
            frameHeight: next.resolution?.height ?? 0,
            isPaused: isPausedRef.current,
            alignment: latestAlignmentRef.current,
            markerCentersPx: extractMarkerCenters(latestResultRef.current),
            visibleMarkerCount: latestResultRef.current?.detectedMarkers.length ?? 0,
            nowMs: Date.now(),
          });
          traceMonitorRef.current = nextMon;
          setUiTraceMonitor(nextMon);
          syncReferenceOverlayLayer();
        }
        controller.start(video);
      } else {
        if (video && video.srcObject) {
          video.srcObject = null;
        }
        controller.stop();
        latestResultRef.current = null;
        latestAlignmentRef.current = null;
        alignmentCacheRef.current = null;
        lastUiSignatureRef.current = '';
        if (isTraceModeRef.current) {
          // Preserve activeLock strictly intact across camera disconnection/reconnection!
          const nextMon = evaluatePassiveMonitor({
            lock: realignStateRef.current.activeLock,
            previousMonitor: traceMonitorRef.current,
            cameraStatus: next.status,
            cameraErrorMessage: next.error?.message ?? null,
            cameraDeviceId: next.activeDeviceId,
            isPaused: isPausedRef.current,
            alignment: null,
            markerCentersPx: null,
            visibleMarkerCount: 0,
            nowMs: Date.now(),
          });
          traceMonitorRef.current = nextMon;
          setUiTraceMonitor(nextMon);
        }
        setUiResult(null);
        setUiAlignment(null);
        setUiRefTrackingState('tracking-lost');
        setUiRefExceedsPaper(false);
        if (!isTraceModeRef.current && validationSessionRef.current) {
          const paused = syncValidationSessionWithTracking(validationSessionRef.current, {
            alignment: null,
          });
          validationSessionRef.current = paused;
          setValidationSession(paused);
        }
        clearOverlay();
      }
    });

    // Request default camera immediately upon opening the dedicated camera screen
    void cameraService.start();

    return () => {
      unsubscribe();
      controller.dispose();
      controllerRef.current = null;
      cameraService.dispose();
      cameraServiceRef.current = null;
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
    };
    // Intentionally mounted once per camera session; board changes are synced below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep controller, alignment refs & diagnostics recorder synced if caller changes the active board or surface
  useEffect(() => {
    activeBoardRef.current = board;
    activeSurfaceRef.current = activeSurface;
    activeSurfaceSourceRef.current = paperSurfaceSource;
    alignmentCacheRef.current = null;
    latestAlignmentRef.current = null;
    manualAlignmentRef.current = null;
    manualGrabOffsetCssRef.current = { x: 0, y: 0 };
    setManualAlignment(null);
    setValidationTapFeedback(null);
    setUiAlignment(null);

    if (isTraceMode) {
      // Preserve activeLock if it belongs to this exact project/board/calibration.
      const keepExisting = doesLockMatchScope(realignStateRef.current.activeLock, {
        projectId,
        boardId: board.boardId,
        calibrationId,
      });
      if (!keepExisting) {
        const nextRealign = createTraceRealignState(null);
        realignStateRef.current = nextRealign;
        setUiRealignState(nextRealign);
      }
      const nextMon = evaluatePassiveMonitor({
        lock: realignStateRef.current.activeLock,
        cameraStatus: cameraStatusRef.current,
        isPaused: isPausedRef.current,
        alignment: null,
        markerCentersPx: null,
        visibleMarkerCount: 0,
        nowMs: Date.now(),
      });
      traceMonitorRef.current = nextMon;
      setUiTraceMonitor(nextMon);
      validationSessionRef.current = null;
      setValidationSession(null);
    } else {
      validationSessionRef.current = null;
      setValidationSession(null);
    }
  }, [
    board,
    activeSurface,
    paperSurfaceSource,
    isTraceMode,
    isCalibrationValid,
    projectId,
    calibrationId,
  ]);

  useEffect(() => {
    showPaperOverlayRef.current = showPaperOverlay;
    const video = videoRef.current;
    const canvas = overlayCanvasRef.current;
    if (video && canvas && latestResultRef.current) {
      drawDetectionOverlay(
        canvas,
        video,
        latestResultRef.current,
        isTraceMode && !isCalibrationValid ? null : latestAlignmentRef.current,
        showPaperOverlay,
        isTraceMode ? null : validationSessionRef.current,
        renderedCrosshairsRef.current,
        isTraceMode ? null : manualAlignmentRef.current
      );
    }
    const proj = syncReferenceOverlayLayer();
    setUiRefTrackingState(proj.trackingState);
    setUiRefExceedsPaper(proj.exceedsPaperBounds);
  }, [
    showPaperOverlay,
    validationSession,
    manualAlignment,
    isTraceMode,
    isCalibrationValid,
    syncReferenceOverlayLayer,
  ]);

  // Revoke any locally created blob URLs on unmount
  useEffect(() => {
    const urls = localBlobUrlsRef.current;
    return () => {
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  // Load/clear reference <img> element whenever selected asset src changes
  useEffect(() => {
    const imgEl = refImageElRef.current;
    if (!imgEl) return;
    if (!refAsset?.src) {
      imgEl.removeAttribute('src');
      setRefImageLoadedSize(null);
      syncReferenceOverlayLayer();
      return;
    }
    if (imgEl.getAttribute('src') !== refAsset.src) {
      setRefImageError(null);
      setRefImageLoadedSize(null);
      imgEl.src = refAsset.src;
    } else if (imgEl.complete && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
      setRefImageLoadedSize({
        src: refAsset.src,
        width: imgEl.naturalWidth,
        height: imgEl.naturalHeight,
      });
    }
  }, [refAsset?.src, syncReferenceOverlayLayer]);

  // Immediately re-project reference layer when controls or decoded image dimensions change
  useEffect(() => {
    const proj = syncReferenceOverlayLayer();
    setUiRefTrackingState(proj.trackingState);
    setUiRefExceedsPaper(proj.exceedsPaperBounds);
  }, [refTransform, refImageLoadedSize, isTracingMode, activeSurface, syncReferenceOverlayLayer]);

  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    controller.setBoard(board);
    recorderRef.current?.setBoard(board);
    setDiagSyncKey(`${board.boardId}:${Date.now()}`);
    lastUiSignatureRef.current = '';
    latestResultRef.current = null;
    latestAlignmentRef.current = null;
    alignmentCacheRef.current = null;
    if (isTraceMode) {
      const keepExisting = doesLockMatchScope(realignStateRef.current.activeLock, {
        projectId,
        boardId: board.boardId,
        calibrationId,
      });
      if (!keepExisting) {
        const nextRealign = createTraceRealignState(null);
        realignStateRef.current = nextRealign;
        setUiRealignState(nextRealign);
      }
      validationSessionRef.current = null;
      setValidationSession(null);
    } else {
      validationSessionRef.current = null;
      setValidationSession(null);
    }
    manualAlignmentRef.current = null;
    manualGrabOffsetCssRef.current = { x: 0, y: 0 };
    setManualAlignment(null);
    setValidationTapFeedback(null);
    setUiResult(null);
    setUiAlignment(null);
    if (!isTraceMode || !realignStateRef.current.activeLock) {
      clearOverlay();
    } else {
      syncReferenceOverlayLayer();
    }
  }, [
    board,
    activeSurface,
    paperSurfaceSource,
    isTraceMode,
    isCalibrationValid,
    projectId,
    calibrationId,
    clearOverlay,
  ]);

  // Keep detection loop parameters synced
  useEffect(() => {
    controllerRef.current?.updateConfig({ targetFps });
  }, [targetFps]);

  useEffect(() => {
    controllerRef.current?.updateConfig({
      stability: {
        ...DEFAULT_DETECTION_LOOP_CONFIG.stability,
        requiredConsecutiveFrames: stabilityFrames,
      },
    });
  }, [stabilityFrames]);

  // Redraw overlays smoothly on container resize (including Android orientation/viewport changes)
  useEffect(() => {
    const handleResize = () => {
      const video = videoRef.current;
      const canvas = overlayCanvasRef.current;
      if (video && canvas && latestResultRef.current) {
        drawDetectionOverlay(
          canvas,
          video,
          latestResultRef.current,
          isTraceModeRef.current && !isCalibrationValidRef.current
            ? null
            : latestAlignmentRef.current,
          showPaperOverlayRef.current,
          isTraceModeRef.current ? null : validationSessionRef.current,
          renderedCrosshairsRef.current,
          isTraceModeRef.current ? null : manualAlignmentRef.current
        );
      }
      syncReferenceOverlayLayer();
    };
    window.addEventListener('resize', handleResize);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && videoStageRef.current) {
      observer = new ResizeObserver(handleResize);
      observer.observe(videoStageRef.current);
    }
    return () => {
      window.removeEventListener('resize', handleResize);
      observer?.disconnect();
    };
  }, [syncReferenceOverlayLayer]);

  const handleRefImageLoad = useCallback(
    (e: React.SyntheticEvent<HTMLImageElement>) => {
      const img = e.currentTarget;
      const current = refAssetRef.current;
      if (!current || img.getAttribute('src') !== current.src) return;
      if (img.naturalWidth <= 0 || img.naturalHeight <= 0) {
        setRefImageError('The selected image has invalid dimensions and cannot be aligned.');
        setRefImageLoadedSize(null);
        return;
      }
      setRefImageError(null);
      const nextLoaded = {
        src: current.src,
        width: img.naturalWidth,
        height: img.naturalHeight,
      };
      refLoadedSizeRef.current = nextLoaded;
      setRefImageLoadedSize(nextLoaded);
      if (current.naturalWidth !== img.naturalWidth || current.naturalHeight !== img.naturalHeight) {
        setRefAsset({
          ...current,
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
        });
      }
      void img.decode?.().catch(() => {
        // Already loaded via onload; safe no-op if decode rejects on older WebViews
      });
      syncReferenceOverlayLayer();
    },
    [setRefAsset, syncReferenceOverlayLayer]
  );

  const handleRefImageError = useCallback(() => {
    const current = refAssetRef.current;
    if (!current) return;
    setRefImageLoadedSize(null);
    refLoadedSizeRef.current = null;
    setRefImageError(
      `Could not load "${current.name}". Choose a valid PNG, JPG, or JPEG image.`
    );
    syncReferenceOverlayLayer();
  }, [syncReferenceOverlayLayer]);

  const handleSelectReferenceFile = useCallback(
    (file: File) => {
      if (!isSupportedReferenceImageFile(file)) {
        setRefImageError(
          `Unsupported file format (${file.name}). Select a PNG, JPG, or JPEG image.`
        );
        return;
      }
      setRefImageError(null);
      const objectUrl = URL.createObjectURL(file);
      if (!onReferenceAssetChange) {
        localBlobUrlsRef.current.add(objectUrl);
        if (refAsset?.origin === 'upload' && localBlobUrlsRef.current.has(refAsset.src)) {
          URL.revokeObjectURL(refAsset.src);
          localBlobUrlsRef.current.delete(refAsset.src);
        }
      }
      setRefAsset({
        src: objectUrl,
        name: file.name,
        origin: 'upload',
        naturalWidth: 0,
        naturalHeight: 0,
      });
    },
    [onReferenceAssetChange, refAsset, setRefAsset]
  );

  const handleUseProjectReference = useCallback(() => {
    if (!projectReferenceImage) return;
    setRefImageError(null);
    if (!onReferenceAssetChange && refAsset?.origin === 'upload' && localBlobUrlsRef.current.has(refAsset.src)) {
      URL.revokeObjectURL(refAsset.src);
      localBlobUrlsRef.current.delete(refAsset.src);
    }
    setRefAsset({
      src: projectReferenceImage,
      name: projectReferenceName || 'Project reference',
      origin: 'project',
      naturalWidth: 0,
      naturalHeight: 0,
    });
  }, [onReferenceAssetChange, projectReferenceImage, projectReferenceName, refAsset, setRefAsset]);

  const handleRemoveReference = useCallback(() => {
    setRefImageError(null);
    setIsTracingMode(false);
    setRefImageLoadedSize(null);
    refLoadedSizeRef.current = null;
    if (!onReferenceAssetChange && refAsset?.origin === 'upload' && localBlobUrlsRef.current.has(refAsset.src)) {
      URL.revokeObjectURL(refAsset.src);
      localBlobUrlsRef.current.delete(refAsset.src);
    }
    setRefAsset(null);
  }, [onReferenceAssetChange, refAsset, setRefAsset]);

  const handleResetReferencePlacement = useCallback(() => {
    setRefTransform(resetReferencePlacement(refTransformRef.current));
  }, [setRefTransform]);

  const handleVideoLoadedMetadata = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.videoWidth > 0 && video.videoHeight > 0) {
      cameraServiceRef.current?.updateResolution(video.videoWidth, video.videoHeight);
    }
    void video.play().catch(() => {});
  };

  const handleSelectCamera = async (nextDeviceId: string) => {
    if (!nextDeviceId || !cameraServiceRef.current) return;
    setSelectedDeviceId(nextDeviceId);
    setDetectorError(null);
    controllerRef.current?.resetStability();
    lastUiSignatureRef.current = '';
    latestResultRef.current = null;
    latestAlignmentRef.current = null;
    alignmentCacheRef.current = null;
    setUiResult(null);
    setUiAlignment(null);
    clearOverlay();
    await cameraServiceRef.current.switchCamera(nextDeviceId);
  };

  const handleRetryCamera = async () => {
    if (!cameraServiceRef.current) return;
    setDetectorError(null);
    controllerRef.current?.resetStability();
    await cameraServiceRef.current.start({
      deviceId: selectedDeviceId || undefined,
    });
  };

  const handleRefreshDevices = async () => {
    await cameraServiceRef.current?.enumerateDevices();
  };

  const handleTogglePause = () => {
    const controller = controllerRef.current;
    if (!controller) return;
    if (isPaused) {
      isPausedRef.current = false;
      controller.resume();
      setIsPaused(false);
    } else {
      isPausedRef.current = true;
      controller.pause();
      setIsPaused(true);
    }
    if (isTraceModeRef.current) {
      // Pausing monitoring never modifies or clears the locked projection.
      const nextMon = evaluatePassiveMonitor({
        lock: realignStateRef.current.activeLock,
        previousMonitor: traceMonitorRef.current,
        cameraStatus: cameraStatusRef.current,
        cameraDeviceId: cameraServiceRef.current?.getState().activeDeviceId ?? null,
        isPaused: isPausedRef.current,
        alignment: latestAlignmentRef.current,
        markerCentersPx: extractMarkerCenters(latestResultRef.current),
        visibleMarkerCount: latestResultRef.current?.detectedMarkers.length ?? 0,
        nowMs: Date.now(),
      });
      traceMonitorRef.current = nextMon;
      setUiTraceMonitor(nextMon);
      syncReferenceOverlayLayer();
    }
  };

  const clearManualAlignment = useCallback(() => {
    manualAlignmentRef.current = null;
    manualGrabOffsetCssRef.current = { x: 0, y: 0 };
    setManualAlignment(null);
  }, []);

  const handleStartValidation = useCallback(() => {
    const latestAlignment = latestAlignmentRef.current;
    const latestResult = latestResultRef.current;
    const session = createAlignmentValidationSession(
      {
        boardId: board.boardId,
        projectId,
        calibrationId,
        drawingSurface: activeSurface,
        paperSurfaceSource,
        cameraResolution:
          latestResult && latestResult.frameWidth > 0 && latestResult.frameHeight > 0
            ? { width: latestResult.frameWidth, height: latestResult.frameHeight }
            : cameraState.resolution,
        devicePixelRatio:
          typeof window !== 'undefined' ? window.devicePixelRatio || 1 : null,
      },
      true
    );
    const synced = syncValidationSessionWithTracking(session, {
      alignment: latestAlignment,
      markerCentersPx: extractMarkerCenters(latestResult),
    });
    clearManualAlignment();
    validationSessionRef.current = synced;
    setValidationSession(synced);
    setValidationTapFeedback(null);
  }, [board.boardId, projectId, calibrationId, activeSurface, paperSurfaceSource, cameraState.resolution, clearManualAlignment]);

  const handleCancelValidation = useCallback(() => {
    clearManualAlignment();
    validationSessionRef.current = null;
    setValidationSession(null);
    setValidationTapFeedback(null);
  }, [clearManualAlignment]);

  const handleResetValidation = useCallback(() => {
    handleStartValidation();
  }, [handleStartValidation]);

  const explicitRetakeTargetRef = useRef<ValidationTargetId | null>(null);

  const handleSelectValidationTarget = useCallback(
    (targetId: ValidationTargetId, allowRetake: boolean) => {
      const current = validationSessionRef.current;
      if (!current) return;
      clearManualAlignment();
      explicitRetakeTargetRef.current = allowRetake ? targetId : null;
      const updated = selectValidationTarget(current, targetId, false);
      validationSessionRef.current = updated;
      setValidationSession(updated);
      setValidationTapFeedback(
        allowRetake
          ? { type: 'info', text: `Retake ready — tap or drag the pink crosshair onto ${targetId}.` }
          : null
      );
    },
    [clearManualAlignment]
  );

  const getLiveMappingGeometry = useCallback((): LiveMappingGeometrySnapshot => {
    const canvas = overlayCanvasRef.current;
    const video = videoRef.current;
    const latestAlignment = latestAlignmentRef.current;
    const latestResult = latestResultRef.current;
    const canvasRect = canvas ? snapshotClientRect(canvas.getBoundingClientRect()) : null;
    const videoRect = video ? snapshotClientRect(video.getBoundingClientRect()) : null;
    const videoNativeSize =
      video && video.videoWidth > 0 && video.videoHeight > 0
        ? { width: video.videoWidth, height: video.videoHeight }
        : null;
    const alignmentFrameSize =
      latestAlignment && latestAlignment.frameWidth > 0 && latestAlignment.frameHeight > 0
        ? { width: latestAlignment.frameWidth, height: latestAlignment.frameHeight }
        : latestResult && latestResult.frameWidth > 0 && latestResult.frameHeight > 0
        ? { width: latestResult.frameWidth, height: latestResult.frameHeight }
        : null;
    const frameW = alignmentFrameSize?.width ?? videoNativeSize?.width ?? 0;
    const frameH = alignmentFrameSize?.height ?? videoNativeSize?.height ?? 0;
    const rawDpr =
      typeof window !== 'undefined' ? window.devicePixelRatio || 1 : null;
    const overlayDrawDpr = rawDpr !== null ? Math.min(rawDpr, 2) : null;
    const overlayDrawCssSize = canvasRect
      ? {
          width: Math.max(1, Math.round(canvasRect.width)),
          height: Math.max(1, Math.round(canvasRect.height)),
        }
      : null;
    const canvasBackingSize = canvas
      ? { width: canvas.width, height: canvas.height }
      : null;
    const videoComputedObjectFit =
      video && typeof window !== 'undefined'
        ? window.getComputedStyle(video).objectFit || null
        : null;
    const displayRect =
      canvasRect && frameW > 0 && frameH > 0
        ? buildVideoDisplayRectSnapshot(
            canvasRect.width,
            canvasRect.height,
            frameW,
            frameH,
            'contain'
          )
        : null;

    return {
      videoNativeSize,
      alignmentFrameSize,
      canvasRect,
      videoRect,
      videoVsCanvasRectDelta: computeRectDelta(videoRect, canvasRect),
      canvasCssSize: canvasRect
        ? { width: canvasRect.width, height: canvasRect.height }
        : null,
      overlayDrawCssSize,
      canvasBackingSize,
      devicePixelRatio: rawDpr,
      overlayDrawDpr,
      fitMode: 'contain',
      videoComputedObjectFit,
      displayRect,
    };
  }, []);

  const handleOverlayPointerDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const session = validationSessionRef.current;
      if (!session || session.status !== 'active' || !session.activeTargetId) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;

      const canvas = overlayCanvasRef.current;
      const video = videoRef.current;
      const latestAlignment = latestAlignmentRef.current;
      const latestResult = latestResultRef.current;
      if (!canvas || !latestAlignment?.valid || !latestAlignment.boardToImage) return;

      const activeTarget = session.targets.find((t) => t.id === session.activeTargetId);
      if (!activeTarget) return;

      const predictedImg = transformPoint(latestAlignment.boardToImage, {
        x: activeTarget.boardMm.xMm,
        y: activeTarget.boardMm.yMm,
      });
      if (!predictedImg) return;

      const frameW = latestAlignment.frameWidth || latestResult?.frameWidth || 0;
      const frameH = latestAlignment.frameHeight || latestResult?.frameHeight || 0;
      if (frameW <= 0 || frameH <= 0) return;

      const rect = canvas.getBoundingClientRect();
      const grabResult = handleCrosshairPointerDown({
        pointerId: e.pointerId,
        pointerType: e.pointerType || 'mouse',
        clientX: e.clientX,
        clientY: e.clientY,
        containerRect: rect,
        imageW: frameW,
        imageH: frameH,
        targetId: activeTarget.id,
        predictedImagePx: predictedImg,
        existingManualState: manualAlignmentRef.current,
        grabRadiusCssPx: DEFAULT_CROSSHAIR_GRAB_RADIUS_CSS_PX,
        fitMode: 'contain',
        setPointerCapture: (id) => canvas.setPointerCapture?.(id),
      });

      if (!grabResult.grabbed) return;

      e.preventDefault();
      manualGrabOffsetCssRef.current = grabResult.grabOffsetCssPx;
      manualAlignmentRef.current = grabResult.state;
      setManualAlignment(grabResult.state);
      setValidationTapFeedback(null);

      if (video && latestResult) {
        drawDetectionOverlay(
          canvas,
          video,
          latestResult,
          latestAlignment,
          showPaperOverlayRef.current,
          session,
          renderedCrosshairsRef.current,
          grabResult.state
        );
      }
    },
    []
  );

  const handleOverlayPointerMove = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const currentDraft = manualAlignmentRef.current;
      if (!currentDraft || !currentDraft.isDragging || currentDraft.pointerId !== e.pointerId) {
        return;
      }

      const canvas = overlayCanvasRef.current;
      const video = videoRef.current;
      const latestAlignment = latestAlignmentRef.current;
      const latestResult = latestResultRef.current;
      if (!canvas) return;

      const frameW = latestAlignment?.frameWidth || latestResult?.frameWidth || 0;
      const frameH = latestAlignment?.frameHeight || latestResult?.frameHeight || 0;
      if (frameW <= 0 || frameH <= 0) return;

      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const nextDraft = handleCrosshairPointerMove({
        state: currentDraft,
        pointerId: e.pointerId,
        clientX: e.clientX,
        clientY: e.clientY,
        grabOffsetCssPx: manualGrabOffsetCssRef.current,
        containerRect: rect,
        imageW: frameW,
        imageH: frameH,
        fitMode: 'contain',
        isDragging: true,
      });
      if (!nextDraft) return;

      manualAlignmentRef.current = nextDraft;
      if (video && latestResult) {
        drawDetectionOverlay(
          canvas,
          video,
          latestResult,
          latestAlignment,
          showPaperOverlayRef.current,
          validationSessionRef.current,
          renderedCrosshairsRef.current,
          nextDraft
        );
      }
    },
    []
  );

  const handleOverlayPointerCancel = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const currentDraft = manualAlignmentRef.current;
      if (!currentDraft || !currentDraft.isDragging || currentDraft.pointerId !== e.pointerId) {
        return;
      }
      const canvas = overlayCanvasRef.current;
      if (canvas) {
        try {
          canvas.releasePointerCapture?.(e.pointerId);
        } catch {
          // Safe no-op if capture already ended.
        }
      }
      const released: ManualAlignmentState = {
        ...currentDraft,
        isDragging: false,
        pointerId: null,
        updatedAt: new Date().toISOString(),
      };
      manualAlignmentRef.current = released;
      setManualAlignment(released);
    },
    []
  );

  const handleConfirmManualAlignment = useCallback(() => {
    const session = validationSessionRef.current;
    const draft = manualAlignmentRef.current;
    const latestAlignment = latestAlignmentRef.current;
    const latestResult = latestResultRef.current;
    const canvas = overlayCanvasRef.current;
    const video = videoRef.current;
    if (!session || session.status !== 'active' || !draft || draft.targetId !== session.activeTargetId) {
      return;
    }

    const frameW = latestAlignment?.frameWidth || latestResult?.frameWidth || 0;
    const frameH = latestAlignment?.frameHeight || latestResult?.frameHeight || 0;

    let mappingDiagnostic: ReturnType<typeof buildCoordinateMappingDiagnostic> | null = null;
    if (canvas && frameW > 0 && frameH > 0) {
      const rect = canvas.getBoundingClientRect();
      const videoRect = video ? snapshotClientRect(video.getBoundingClientRect()) : null;
      const rawDpr =
        typeof window !== 'undefined' ? window.devicePixelRatio || 1 : null;
      const overlayDrawDpr = rawDpr !== null ? Math.min(rawDpr, 2) : null;
      const overlayDrawCssSize = {
        width: Math.max(1, Math.round(rect.width)),
        height: Math.max(1, Math.round(rect.height)),
      };
      const videoNativeSize = video
        ? { width: video.videoWidth, height: video.videoHeight }
        : null;
      const videoComputedObjectFit =
        video && typeof window !== 'undefined'
          ? window.getComputedStyle(video).objectFit || null
          : null;
      const displayRect = computeVideoDisplayRect(rect.width, rect.height, frameW, frameH, 'contain');
      const localCss = mapImagePointToDisplay(draft.adjustedImagePx, displayRect);
      const clientX = rect.left + localCss.x;
      const clientY = rect.top + localCss.y;
      const vv = typeof window !== 'undefined' ? window.visualViewport : null;
      mappingDiagnostic = buildCoordinateMappingDiagnostic({
        clientX,
        clientY,
        canvasRect: {
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
        },
        videoRect,
        videoNativeSize,
        mappingFrameSize: { width: frameW, height: frameH },
        overlayDrawCssSize,
        canvasBackingSize: { width: canvas.width, height: canvas.height },
        devicePixelRatio: rawDpr,
        overlayDrawDpr,
        fitMode: 'contain',
        videoComputedObjectFit,
        pointerEvent: {
          pointerType: draft.pointerType,
          clientX,
          clientY,
          pageX: null,
          pageY: null,
          screenX: null,
          screenY: null,
          offsetX: localCss.x,
          offsetY: localCss.y,
        },
        visualViewport: vv
          ? {
              width: vv.width,
              height: vv.height,
              offsetLeft: vv.offsetLeft,
              offsetTop: vv.offsetTop,
              pageLeft: vv.pageLeft,
              pageTop: vv.pageTop,
              scale: vv.scale,
            }
          : null,
        renderedCrosshair: renderedCrosshairsRef.current[draft.targetId] ?? null,
        mappedResult: {
          ok: true,
          imagePx: { ...draft.adjustedImagePx },
          displayCssPx: localCss,
        },
      });
    }

    const allowRetake = explicitRetakeTargetRef.current === draft.targetId;
    const result = confirmManualAlignment(session, draft, latestAlignment, {
      allowRetake,
      markerCentersPx: extractMarkerCenters(latestResult),
      mappingDiagnostic,
    });

    if (result.ok) {
      explicitRetakeTargetRef.current = null;
      clearManualAlignment();
      setValidationTapFeedback(null);
    } else if (result.session.status === 'invalidated-board-moved') {
      clearManualAlignment();
      setValidationTapFeedback({ type: 'error', text: result.message });
    } else {
      setValidationTapFeedback({ type: 'error', text: result.message });
    }

    validationSessionRef.current = result.session;
    setValidationSession(result.session);

    if (canvas && video && latestResult) {
      drawDetectionOverlay(
        canvas,
        video,
        latestResult,
        latestAlignment,
        showPaperOverlayRef.current,
        result.session,
        renderedCrosshairsRef.current,
        manualAlignmentRef.current
      );
    }
  }, [clearManualAlignment]);

  const handleOverlayPointerUp = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const session = validationSessionRef.current;
      const canvas = overlayCanvasRef.current;
      const video = videoRef.current;
      const latestAlignment = latestAlignmentRef.current;
      const latestResult = latestResultRef.current;

      // Finish an active manual crosshair drag and retain position awaiting Confirm Alignment
      const currentDraft = manualAlignmentRef.current;
      if (currentDraft && currentDraft.isDragging && currentDraft.pointerId === e.pointerId) {
        e.preventDefault();
        const frameW = latestAlignment?.frameWidth || latestResult?.frameWidth || 0;
        const frameH = latestAlignment?.frameHeight || latestResult?.frameHeight || 0;
        const nextDraft =
          canvas && frameW > 0 && frameH > 0
            ? handleCrosshairPointerMove({
                state: currentDraft,
                pointerId: e.pointerId,
                clientX: e.clientX,
                clientY: e.clientY,
                grabOffsetCssPx: manualGrabOffsetCssRef.current,
                containerRect: canvas.getBoundingClientRect(),
                imageW: frameW,
                imageH: frameH,
                fitMode: 'contain',
                isDragging: false,
                releasePointerCapture: (id) => canvas.releasePointerCapture?.(id),
              })
            : {
                ...currentDraft,
                isDragging: false,
                pointerId: null,
                updatedAt: new Date().toISOString(),
              };

        if (nextDraft) {
          manualAlignmentRef.current = nextDraft;
          setManualAlignment(nextDraft);
          if (canvas && video && latestResult) {
            drawDetectionOverlay(
              canvas,
              video,
              latestResult,
              latestAlignment,
              showPaperOverlayRef.current,
              session,
              renderedCrosshairsRef.current,
              nextDraft
            );
          }
        }
        return;
      }

      if (!session || session.status !== 'active' || !session.activeTargetId) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (!canvas) return;

      const frameW = latestAlignment?.frameWidth || latestResult?.frameWidth || 0;
      const frameH = latestAlignment?.frameHeight || latestResult?.frameHeight || 0;
      const rect = canvas.getBoundingClientRect();
      const videoRect = video ? snapshotClientRect(video.getBoundingClientRect()) : null;
      const rawDpr =
        typeof window !== 'undefined' ? window.devicePixelRatio || 1 : null;
      const overlayDrawDpr = rawDpr !== null ? Math.min(rawDpr, 2) : null;
      const overlayDrawCssSize = {
        width: Math.max(1, Math.round(rect.width)),
        height: Math.max(1, Math.round(rect.height)),
      };
      const videoNativeSize = video
        ? { width: video.videoWidth, height: video.videoHeight }
        : null;
      const videoComputedObjectFit =
        video && typeof window !== 'undefined'
          ? window.getComputedStyle(video).objectFit || null
          : null;

      const mapped = mapClientPointToImagePx(
        e.clientX,
        e.clientY,
        rect,
        frameW,
        frameH,
        'contain'
      );

      const nativeEvt = e.nativeEvent;
      const pointerEvent: PointerEventSnapshot = {
        pointerType: e.pointerType || null,
        clientX: e.clientX,
        clientY: e.clientY,
        pageX: typeof e.pageX === 'number' && Number.isFinite(e.pageX) ? e.pageX : null,
        pageY: typeof e.pageY === 'number' && Number.isFinite(e.pageY) ? e.pageY : null,
        screenX: typeof e.screenX === 'number' && Number.isFinite(e.screenX) ? e.screenX : null,
        screenY: typeof e.screenY === 'number' && Number.isFinite(e.screenY) ? e.screenY : null,
        offsetX:
          nativeEvt && typeof nativeEvt.offsetX === 'number' && Number.isFinite(nativeEvt.offsetX)
            ? nativeEvt.offsetX
            : null,
        offsetY:
          nativeEvt && typeof nativeEvt.offsetY === 'number' && Number.isFinite(nativeEvt.offsetY)
            ? nativeEvt.offsetY
            : null,
      };
      const vv = typeof window !== 'undefined' ? window.visualViewport : null;
      const visualViewport: VisualViewportSnapshot | null = vv
        ? {
            width: vv.width,
            height: vv.height,
            offsetLeft: vv.offsetLeft,
            offsetTop: vv.offsetTop,
            pageLeft: vv.pageLeft,
            pageTop: vv.pageTop,
            scale: vv.scale,
          }
        : null;
      const renderedCrosshair =
        renderedCrosshairsRef.current[session.activeTargetId] ?? null;

      const mappingDiagnostic = buildCoordinateMappingDiagnostic({
        clientX: e.clientX,
        clientY: e.clientY,
        canvasRect: {
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
        },
        videoRect,
        videoNativeSize,
        mappingFrameSize: { width: frameW, height: frameH },
        overlayDrawCssSize,
        canvasBackingSize: { width: canvas.width, height: canvas.height },
        devicePixelRatio: rawDpr,
        overlayDrawDpr,
        fitMode: 'contain',
        videoComputedObjectFit,
        pointerEvent,
        visualViewport,
        renderedCrosshair,
        mappedResult: mapped,
      });

      if (!mapped.ok) {
        const updatedWithReject = recordLatestMappingDiagnostic(session, mappingDiagnostic);
        validationSessionRef.current = updatedWithReject;
        setValidationSession(updatedWithReject);
        setValidationTapFeedback({ type: 'error', text: mapped.message });
        return;
      }

      const allowRetake = explicitRetakeTargetRef.current === session.activeTargetId;
      const tapResult = recordValidationTap(
        session,
        session.activeTargetId,
        mapped.imagePx,
        latestAlignment,
        {
          allowRetake,
          markerCentersPx: extractMarkerCenters(latestResult),
          mappingDiagnostic,
        }
      );

      if (tapResult.ok) {
        explicitRetakeTargetRef.current = null;
        clearManualAlignment();
      }

      validationSessionRef.current = tapResult.session;
      setValidationSession(tapResult.session);

      if (!tapResult.ok) {
        const updatedWithDiag = recordLatestMappingDiagnostic(
          tapResult.session,
          mappingDiagnostic
        );
        validationSessionRef.current = updatedWithDiag;
        setValidationSession(updatedWithDiag);
        setValidationTapFeedback({ type: 'error', text: tapResult.message });
        return;
      }

      setValidationTapFeedback(null);
      if (video && latestResult) {
        drawDetectionOverlay(
          canvas,
          video,
          latestResult,
          latestAlignment,
          showPaperOverlayRef.current,
          tapResult.session,
          renderedCrosshairsRef.current,
          manualAlignmentRef.current
        );
      }
    },
    [clearManualAlignment]
  );

  const handleSafeBack = () => {
    controllerRef.current?.dispose();
    cameraServiceRef.current?.dispose();
    if (videoRef.current) videoRef.current.srcObject = null;
    onBack();
  };

  const handleSafeClose = () => {
    controllerRef.current?.dispose();
    cameraServiceRef.current?.dispose();
    if (videoRef.current) videoRef.current.srcObject = null;
    onClose();
  };

  const handleSafeOpenSetup = () => {
    controllerRef.current?.dispose();
    cameraServiceRef.current?.dispose();
    if (videoRef.current) videoRef.current.srcObject = null;
    onOpenSetup?.();
  };

  const handleLockInitialAlignment = useCallback(() => {
    if (!isTraceMode || !isCalibrationValid) return;
    const latestAlignment = latestAlignmentRef.current;
    const latestResult = latestResultRef.current;
    const liveCamState = cameraServiceRef.current?.getState();
    const res = createLockedAlignmentSnapshot({
      boardId: activeBoardRef.current.boardId,
      boardName: activeBoardRef.current.name,
      projectId: projectIdRef.current,
      calibrationId: calibrationIdRef.current,
      paperSurfaceSource: activeSurfaceSourceRef.current,
      drawingSurface: activeSurfaceRef.current,
      alignment: latestAlignment as BoardAlignmentDiagnostics,
      markerCentersPx: extractMarkerCenters(latestResult),
      cameraDeviceId: liveCamState?.activeDeviceId ?? null,
      cameraDeviceLabel: liveCamState?.activeDeviceLabel ?? null,
      referenceImage: refAssetRef.current,
      referenceTransform: refTransformRef.current,
    });
    if (!res.ok) {
      const nextMon: ArTraceMonitorState = {
        ...traceMonitorRef.current,
        headline: 'Ready to lock alignment',
        detail: res.reason,
        tone: 'amber',
      };
      traceMonitorRef.current = nextMon;
      setUiTraceMonitor(nextMon);
      return;
    }
    const nextState = setInitialTraceLock(realignStateRef.current, res.snapshot);
    realignStateRef.current = nextState;
    setUiRealignState(nextState);
    onLockedAlignmentChangeRef.current?.(res.snapshot);

    const nextMon = evaluatePassiveMonitor({
      lock: res.snapshot,
      cameraStatus: liveCamState?.status ?? cameraStatusRef.current,
      cameraDeviceId: liveCamState?.activeDeviceId ?? null,
      frameWidth: latestResult?.frameWidth ?? res.snapshot.frameWidth,
      frameHeight: latestResult?.frameHeight ?? res.snapshot.frameHeight,
      isPaused: isPausedRef.current,
      alignment: latestAlignment,
      markerCentersPx: extractMarkerCenters(latestResult),
      visibleMarkerCount: latestResult?.detectedMarkers.length ?? 0,
      nowMs: Date.now(),
    });
    traceMonitorRef.current = nextMon;
    setUiTraceMonitor(nextMon);
    lastUiSignatureRef.current = '';
    syncReferenceOverlayLayer();
  }, [isTraceMode, isCalibrationValid, syncReferenceOverlayLayer]);

  const handleBeginRealign = useCallback(() => {
    if (!isTraceMode || !isCalibrationValid) return;
    // Never destroys activeLock — preserves previous alignment until confirmed.
    controllerRef.current?.resetStability();
    const nextState = beginManualRealign(realignStateRef.current);
    realignStateRef.current = nextState;
    setUiRealignState(nextState);
    lastUiSignatureRef.current = '';
    syncReferenceOverlayLayer();
  }, [isTraceMode, isCalibrationValid, syncReferenceOverlayLayer]);

  const handleConfirmRealign = useCallback(() => {
    if (!isTraceMode) return;
    const result = confirmManualRealign(realignStateRef.current);
    realignStateRef.current = result.state;
    setUiRealignState(result.state);
    if (!result.ok) {
      return;
    }
    const newLock = result.state.activeLock;
    onLockedAlignmentChangeRef.current?.(newLock);
    const liveCamState = cameraServiceRef.current?.getState();
    const latestResult = latestResultRef.current;
    const nextMon = evaluatePassiveMonitor({
      lock: newLock,
      cameraStatus: liveCamState?.status ?? cameraStatusRef.current,
      cameraDeviceId: liveCamState?.activeDeviceId ?? null,
      frameWidth: latestResult?.frameWidth ?? newLock?.frameWidth ?? 0,
      frameHeight: latestResult?.frameHeight ?? newLock?.frameHeight ?? 0,
      isPaused: isPausedRef.current,
      alignment: latestAlignmentRef.current,
      markerCentersPx: extractMarkerCenters(latestResult),
      visibleMarkerCount: latestResult?.detectedMarkers.length ?? 0,
      nowMs: Date.now(),
    });
    traceMonitorRef.current = nextMon;
    setUiTraceMonitor(nextMon);
    lastUiSignatureRef.current = '';
    syncReferenceOverlayLayer();
  }, [isTraceMode, syncReferenceOverlayLayer]);

  const handleCancelRealign = useCallback(() => {
    if (!isTraceMode) return;
    const nextState = cancelManualRealign(realignStateRef.current);
    realignStateRef.current = nextState;
    setUiRealignState(nextState);
    lastUiSignatureRef.current = '';
    syncReferenceOverlayLayer();
  }, [isTraceMode, syncReferenceOverlayLayer]);

  const getCameraMetadata = useCallback((): DiagnosticCameraMetadataInput => {
    const meta = cameraServiceRef.current?.getTrackMetadata();
    const cfg = controllerRef.current?.getConfig();
    const latest = latestResultRef.current;
    return {
      label: meta?.label ?? null,
      deviceId: meta?.deviceId ?? null,
      videoWidth: latest?.frameWidth || meta?.width || null,
      videoHeight: latest?.frameHeight || meta?.height || null,
      processingWidth: latest?.processingFrameWidth ?? null,
      processingHeight: latest?.processingFrameHeight ?? null,
      reportedFrameRate: meta?.reportedFrameRate ?? null,
      facingMode: meta?.facingMode ?? null,
      mirroredStateObserved:
        latest?.orientation.orientationStatus === 'mirrored'
          ? true
          : latest?.orientation.orientationStatus === 'normal'
          ? false
          : null,
      targetDetectionFps: cfg?.targetFps ?? null,
      maxDetectionWidth: cfg?.maxDetectionWidth ?? null,
      enableMirrorFallback: cfg?.enableMirrorFallback ?? null,
    };
  }, []);

  const statusMeta = useMemo(() => {
    if (!isTraceMode) {
      return getCameraOrDetectionStatusMeta(cameraState, uiResult, isPaused);
    }
    if (!isCalibrationValid) {
      return getArTraceStatusInfo({
        cameraStatus: cameraState.status,
        cameraErrorMessage: cameraState.error?.message ?? null,
        isPaused,
        isCalibrationValid: false,
        calibrationUnavailableMessage,
        alignment: uiAlignment,
        trackingState: uiRefTrackingState,
        detectedCornerCount: uiResult?.detectedMarkers.length ?? 0,
      });
    }
    return {
      label: uiTraceMonitor.headline,
      detail: uiTraceMonitor.detail,
      tone: uiTraceMonitor.tone,
    };
  }, [
    isTraceMode,
    cameraState,
    uiResult,
    isPaused,
    isCalibrationValid,
    calibrationUnavailableMessage,
    uiAlignment,
    uiRefTrackingState,
    uiTraceMonitor,
  ]);

  const matchedByCorner = useMemo(() => {
    const map = new Map<MarkerCornerId, BoardDetectionResult['detectedMarkers'][number]>();
    if (uiResult) {
      for (const m of uiResult.detectedMarkers) {
        map.set(m.corner, m);
      }
    }
    return map;
  }, [uiResult]);

  const statusBorderClass =
    statusMeta.tone === 'emerald'
      ? 'border-emerald-700/70 bg-emerald-950/30 text-emerald-200'
      : statusMeta.tone === 'amber'
      ? 'border-amber-700/70 bg-amber-950/30 text-amber-200'
      : statusMeta.tone === 'red'
      ? 'border-red-800/70 bg-red-950/35 text-red-200'
      : 'border-slate-800 bg-slate-950 text-slate-200';

  const statusIcon =
    statusMeta.tone === 'emerald' ? (
      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
    ) : statusMeta.tone === 'amber' ? (
      <Scan className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
    ) : statusMeta.tone === 'red' ? (
      <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
    ) : (
      <Camera className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
    );

  const lockPercent = Math.round((uiResult?.stability.lockProgress ?? 0) * 100);
  const ratioPercent = Math.round((uiResult?.stability.stabilityRatio ?? 0) * 100);

  return (
    <div
      className="fixed inset-0 z-[75] flex flex-col bg-slate-950 text-slate-100"
      role="dialog"
      aria-modal="true"
      aria-labelledby="overhead-camera-title"
    >
      {/* Top Bar */}
      <header className="px-3.5 sm:px-5 py-2.5 sm:py-3 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-2 sm:gap-4 shrink-0">
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={handleSafeBack}
            className="flex items-center gap-1.5 px-2.5 py-2 sm:py-1.5 bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            style={isTraceMode ? { minHeight: '40px' } : undefined}
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>{isTraceMode ? 'Back' : 'Back to Setup'}</span>
          </button>
          <div className="min-w-0">
            <h2
              id="overhead-camera-title"
              className="text-sm font-bold text-slate-100 truncate flex items-center gap-2"
            >
              {isTraceMode ? (
                <Scan className="w-4 h-4 text-emerald-400 shrink-0" />
              ) : (
                <Camera className="w-4 h-4 text-amber-500 shrink-0" />
              )}
              <span className="truncate">
                {isTraceMode ? 'AR Trace' : 'Overhead Camera Check'}
              </span>
              {!isTraceMode && (
                <span className="text-[10px] font-mono font-normal text-slate-400 tabular-nums shrink-0" title="App version">
                  v{APP_VERSION}
                </span>
              )}
            </h2>
            <p className="text-[11px] text-slate-400 truncate">
              {board.name}
              {isTraceMode ? (
                <>
                  <span className="mx-1.5" aria-hidden="true">·</span>
                  <span>
                    {activeSurface.name} ({activeSurface.orientation})
                  </span>
                </>
              ) : (
                <>
                  <span className="mx-1.5" aria-hidden="true">·</span>
                  <span className="font-mono text-amber-400">{board.boardId}</span>
                </>
              )}
              {projectName && !isTraceMode ? (
                <>
                  <span className="mx-1.5" aria-hidden="true">·</span>
                  <span>{projectName}</span>
                </>
              ) : null}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isTraceMode && onOpenSetup && (
            <button
              type="button"
              onClick={handleSafeOpenSetup}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              style={{ minHeight: '38px' }}
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-amber-400" />
              <span>AR Setup</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleSafeClose}
            className="p-2 text-slate-400 hover:text-slate-100 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer shrink-0"
            aria-label={isTraceMode ? 'Close AR Trace' : 'Close camera screen'}
            style={isTraceMode ? { minWidth: '40px', minHeight: '40px' } : undefined}
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </header>

      {/* Main Workspace */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-y-auto lg:overflow-hidden overscroll-contain">
        {/* Live Video Preview Area */}
        <div
          ref={videoStageRef}
          className={`relative w-full shrink-0 lg:shrink lg:flex-1 lg:h-auto lg:max-h-none lg:min-h-[320px] bg-black flex items-center justify-center overflow-hidden ${
            isTraceMode
              ? isTracingMode
                ? 'h-[72dvh] min-h-[340px] max-h-none'
                : 'h-[58dvh] min-h-[300px] max-h-[620px]'
              : isTracingMode
              ? 'h-[66vh] min-h-[320px] max-h-none'
              : 'h-[46vh] min-h-[260px] max-h-[480px]'
          }`}
        >
          {/* Layer 1: Live overhead camera feed (untouched) */}
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            onLoadedMetadata={handleVideoLoadedMetadata}
            className={`w-full h-full object-contain ${
              cameraState.status === 'active' ? 'opacity-100' : 'opacity-0'
            }`}
          />

          {/* Layer 2: Dedicated Stage 3 perspective-aligned reference image (clipped to paper quad) */}
          <div
            ref={refClipContainerRef}
            aria-hidden="true"
            className="absolute inset-0 pointer-events-none overflow-hidden"
            style={{ display: 'none' }}
          >
            <img
              ref={refImageElRef}
              alt=""
              decoding="async"
              draggable={false}
              onLoad={handleRefImageLoad}
              onError={handleRefImageError}
              className="absolute top-0 left-0 max-w-none max-h-none select-none pointer-events-none"
              style={{ transformOrigin: '0 0' }}
            />
          </div>

          {/* Layer 2b: Dedicated Stage 3 placement guide canvas (paper edge + dashed image bounds) */}
          <canvas
            ref={refGuideCanvasRef}
            aria-hidden="true"
            className="absolute inset-0 w-full h-full pointer-events-none"
          />

          {/* Layer 3: Existing marker, paper boundary, validation crosshair & manual drag canvas */}
          <canvas
            ref={overlayCanvasRef}
            onPointerDown={handleOverlayPointerDown}
            onPointerMove={handleOverlayPointerMove}
            onPointerUp={handleOverlayPointerUp}
            onPointerCancel={handleOverlayPointerCancel}
            className={`absolute inset-0 w-full h-full ${
              !isTraceMode &&
              validationSession?.status === 'active' &&
              validationSession.activeTargetId &&
              cameraState.status === 'active'
                ? manualAlignment?.isDragging
                  ? 'pointer-events-auto cursor-grabbing touch-none'
                  : 'pointer-events-auto cursor-crosshair touch-none'
                : 'pointer-events-none'
            }`}
          />

          {/* Stage 3.2B.2 AR Trace Persistent Status Pill & Manual Lock / Re-align Controls */}
          {isTraceMode && cameraState.status === 'active' && isCalibrationValid && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 max-w-[calc(100%-24px)] flex flex-col items-center gap-2 z-10">
              {uiRealignState.mode === 'realigning' ? (
                <div className="flex flex-col items-center gap-2">
                  <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border bg-sky-950/92 border-sky-500/75 text-sky-100 text-[11px] font-bold shadow-lg whitespace-nowrap pointer-events-none">
                    <Scan className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                    <span>
                      {uiRealignState.candidate
                        ? 'Candidate ready — confirm to replace lock'
                        : 'Re-aligning — show all 4 markers'}
                    </span>
                  </div>
                  {uiRealignState.candidateError && (
                    <div className="px-3 py-1 rounded-lg bg-red-950/92 border border-red-500/70 text-[10px] text-red-100 text-center max-w-xs shadow-lg">
                      {uiRealignState.candidateError} Previous lock preserved.
                    </div>
                  )}
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleConfirmRealign}
                      disabled={!uiRealignState.candidate}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-45 disabled:cursor-not-allowed text-slate-950 text-xs font-bold shadow-xl cursor-pointer transition-colors"
                      style={{ minHeight: '40px' }}
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>Confirm New Alignment</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCancelRealign}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-600 text-slate-100 text-xs font-semibold shadow-xl cursor-pointer transition-colors"
                      style={{ minHeight: '40px' }}
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Cancel</span>
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div
                    className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-[11px] font-bold shadow-lg whitespace-nowrap pointer-events-none ${
                      statusMeta.tone === 'emerald'
                        ? 'bg-emerald-950/92 border-emerald-500/70 text-emerald-100'
                        : statusMeta.tone === 'red'
                        ? 'bg-red-950/92 border-red-500/75 text-red-100'
                        : statusMeta.tone === 'amber'
                        ? 'bg-amber-950/92 border-amber-500/75 text-amber-100'
                        : 'bg-slate-950/92 border-slate-700 text-slate-200'
                    }`}
                  >
                    {uiRealignState.activeLock ? (
                      <Lock
                        className={`w-3 h-3 shrink-0 ${
                          statusMeta.tone === 'emerald'
                            ? 'text-emerald-400'
                            : statusMeta.tone === 'red'
                            ? 'text-red-400'
                            : statusMeta.tone === 'amber'
                            ? 'text-amber-400'
                            : 'text-slate-400'
                        }`}
                      />
                    ) : (
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          statusMeta.tone === 'emerald'
                            ? 'bg-emerald-400'
                            : statusMeta.tone === 'red'
                            ? 'bg-red-400'
                            : statusMeta.tone === 'amber'
                            ? 'bg-amber-400'
                            : 'bg-slate-400'
                        }`}
                      />
                    )}
                    <span>{statusMeta.label}</span>
                  </div>

                  {!uiRealignState.activeLock &&
                    uiAlignment?.valid &&
                    uiAlignment.status === 'valid' &&
                    uiAlignment.isStableLock && (
                      <button
                        type="button"
                        onClick={handleLockInitialAlignment}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold shadow-xl cursor-pointer transition-colors"
                        style={{ minHeight: '40px' }}
                      >
                        <Lock className="w-3.5 h-3.5" />
                        <span>Lock Alignment</span>
                      </button>
                    )}

                  {uiRealignState.activeLock && uiTraceMonitor.prominentWarning && (
                    <button
                      type="button"
                      onClick={handleBeginRealign}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold shadow-xl cursor-pointer transition-colors"
                      style={{ minHeight: '40px' }}
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Re-align</span>
                    </button>
                  )}
                </>
              )}
            </div>
          )}

          {/* Stage 3.2B Calibration Unavailable Guard Overlay */}
          {isTraceMode && !isCalibrationValid && (
            <div className="absolute inset-0 z-20 flex items-center justify-center p-6 bg-slate-950/95">
              <div className="max-w-md w-full text-center space-y-4">
                <AlertTriangle className="w-10 h-10 text-red-400 mx-auto" />
                <div className="space-y-1.5">
                  <h3 className="text-sm font-bold text-slate-100">Calibration unavailable</h3>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    {calibrationUnavailableMessage ||
                      'This project no longer has a valid saved physical board calibration. Overlay rendering is disabled.'}
                  </p>
                </div>
                {onOpenSetup && (
                  <button
                    type="button"
                    onClick={handleSafeOpenSetup}
                    className="inline-flex items-center gap-2 px-4 py-2.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs rounded-lg transition-colors cursor-pointer"
                    style={{ minHeight: '42px' }}
                  >
                    <SlidersHorizontal className="w-4 h-4" />
                    <span>Open Advanced AR Setup</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Tracing Mode Status Banner in Setup mode (warns artist immediately if tracking is lost) */}
          {!isTraceMode &&
            cameraState.status === 'active' &&
            isTracingMode &&
            !validationSession &&
            refAsset &&
            uiRefTrackingState !== 'aligned' && (
              <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3 py-1.5 rounded-lg bg-amber-950/92 border border-amber-500/75 text-[11px] font-semibold text-amber-100 pointer-events-none shadow-lg whitespace-nowrap">
                {uiRefTrackingState === 'invalidated-board-moved'
                  ? 'Board moved — overlay stopped until re-aligned'
                  : uiRefTrackingState === 'acquiring'
                  ? 'Acquiring board lock — reference hidden'
                  : uiRefTrackingState === 'holding'
                  ? 'Marker obscured — reference hidden'
                  : 'Tracking lost — show all 4 markers to align'}
              </div>
            )}

          {/* Compact Floating Tracing Bar */}
          {cameraState.status === 'active' &&
            isTracingMode &&
            (isTraceMode ? isCalibrationValid : !validationSession) &&
            refAsset && (
              <div className="absolute bottom-11 left-1/2 -translate-x-1/2 w-[calc(100%-24px)] max-w-md flex items-center gap-2.5 px-3 py-2 rounded-lg bg-slate-950/92 border border-amber-500/60 shadow-xl z-10">
                <button
                  type="button"
                  onClick={() =>
                    setRefTransform({ ...refTransformRef.current, visible: !refTransformRef.current.visible })
                  }
                  className="p-2 sm:p-1.5 rounded bg-slate-900 border border-slate-700 hover:bg-slate-800 text-slate-100 cursor-pointer shrink-0 flex items-center justify-center"
                  style={isTraceMode ? { minWidth: '40px', minHeight: '40px' } : undefined}
                  aria-label={refTransform.visible ? 'Hide reference overlay' : 'Show reference overlay'}
                  title={refTransform.visible ? 'Hide reference' : 'Show reference'}
                >
                  {refTransform.visible ? (
                    <Eye className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-amber-400" />
                  ) : (
                    <EyeOff className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-slate-500" />
                  )}
                </button>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={Math.round(refTransform.opacity * 100)}
                  onChange={(e) =>
                    setRefTransform({
                      ...refTransformRef.current,
                      opacity: Number(e.target.value) / 100,
                    })
                  }
                  aria-label="Tracing reference opacity"
                  className="flex-1 h-2 sm:h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-amber-500 min-w-[80px]"
                />
                <span className="text-[11px] font-mono text-amber-400 tabular-nums w-9 text-right shrink-0">
                  {Math.round(refTransform.opacity * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setIsTracingMode(false)}
                  className="inline-flex items-center gap-1 px-3 sm:px-2.5 py-2 sm:py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] font-semibold text-slate-100 cursor-pointer whitespace-nowrap shrink-0"
                  style={isTraceMode ? { minHeight: '40px' } : undefined}
                >
                  <Pencil className="w-3 h-3 text-amber-400" />
                  <span>Adjust</span>
                </button>
              </div>
            )}

          {/* Active Validation Tap / Drag Prompt Banner (setup mode only) */}
          {!isTraceMode &&
            cameraState.status === 'active' &&
            validationSession?.status === 'active' &&
            validationSession.activeTargetId && (
              <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3 py-1.5 rounded-lg bg-slate-950/90 border border-fuchsia-500/70 text-[11px] font-semibold text-fuchsia-100 pointer-events-none shadow-lg whitespace-nowrap">
                {manualAlignment?.isDragging ? (
                  <>
                    Dragging crosshair:{' '}
                    <span className="font-mono text-pink-300">
                      {validationSession.activeTargetId}
                    </span>{' '}
                    — release to confirm
                  </>
                ) : (
                  <>
                    Tap target or drag pink crosshair:{' '}
                    <span className="font-mono text-fuchsia-300">
                      {validationSession.activeTargetId}
                    </span>
                  </>
                )}
              </div>
            )}

          {/* Manual Alignment Confirmation Bar (setup mode only) */}
          {!isTraceMode &&
            cameraState.status === 'active' &&
            validationSession?.status === 'active' &&
            manualAlignment &&
            manualAlignment.targetId === validationSession.activeTargetId &&
            !manualAlignment.isDragging && (
              <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-2 px-3 py-2 rounded-lg bg-slate-950/95 border border-pink-500/75 shadow-xl whitespace-nowrap z-10">
                <span className="text-[11px] font-mono text-pink-200 tabular-nums">
                  {manualAlignment.targetId} Δ (
                  {manualAlignment.deltaImagePx.dx >= 0 ? '+' : ''}
                  {manualAlignment.deltaImagePx.dx.toFixed(1)},{' '}
                  {manualAlignment.deltaImagePx.dy >= 0 ? '+' : ''}
                  {manualAlignment.deltaImagePx.dy.toFixed(1)}) px
                </span>
                <button
                  type="button"
                  onClick={clearManualAlignment}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] font-semibold text-slate-200 cursor-pointer"
                  title="Reset crosshair to automatically calculated position"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Reset</span>
                </button>
                <button
                  type="button"
                  onClick={handleConfirmManualAlignment}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-pink-600 hover:bg-pink-500 text-[11px] font-bold text-white cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>Confirm Alignment</span>
                </button>
              </div>
            )}

          {!isTraceMode &&
            cameraState.status === 'active' &&
            validationSession?.status === 'paused-tracking-lost' && (
              <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3 py-1.5 rounded-lg bg-amber-950/90 border border-amber-500/70 text-[11px] font-semibold text-amber-100 pointer-events-none shadow-lg whitespace-nowrap">
                Validation paused — restore all 4 markers
              </div>
            )}

          {/* Non-active Camera State Overlay */}
          {cameraState.status !== 'active' && (
            <div className="absolute inset-0 flex items-center justify-center p-6 bg-slate-950/95">
              <div className="max-w-md w-full text-center space-y-4">
                {cameraState.status === 'waiting-for-permission' ? (
                  <Camera className="w-10 h-10 text-amber-500 mx-auto" />
                ) : (
                  <CameraOff className="w-10 h-10 text-red-400 mx-auto" />
                )}
                <div className="space-y-1.5">
                  <h3 className="text-sm font-bold text-slate-100">{statusMeta.label}</h3>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    {statusMeta.detail}
                  </p>
                  {isTraceMode && uiRealignState.activeLock && (
                    <p className="text-[11px] font-semibold text-emerald-300 pt-1 flex items-center justify-center gap-1.5">
                      <Lock className="w-3 h-3 shrink-0" />
                      <span>Saved alignment preserved — reconnect to resume monitoring.</span>
                    </p>
                  )}
                </div>
                {cameraState.status !== 'waiting-for-permission' && (
                  <button
                    type="button"
                    onClick={handleRetryCamera}
                    className="inline-flex items-center gap-2 px-4 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs rounded-lg transition-colors cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>
                      {cameraState.status === 'permission-denied'
                        ? 'Try Camera Again'
                        : 'Open Camera'}
                    </span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Subtle Bottom Camera Readout (only when active) */}
          {cameraState.status === 'active' && (
            <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between gap-3 pointer-events-none">
              <div className="px-2.5 py-1 bg-slate-950/85 border border-slate-800 rounded-md text-[11px] font-mono text-slate-300 tabular-nums truncate">
                {cameraState.resolution
                  ? `${cameraState.resolution.width} × ${cameraState.resolution.height} px`
                  : 'Starting stream...'}
                {uiResult ? ` · ${Math.round(uiResult.processingMs)} ms` : ''}
                {uiResult?.orientation.isMirrored ? ' · mirrored' : ''}
              </div>
              <div className="px-2.5 py-1 bg-slate-950/85 border border-slate-800 rounded-md text-[11px] font-mono text-slate-300 tabular-nums">
                {uiResult ? `${uiResult.detectedMarkers.length}/4 corners` : '0/4 corners'}
              </div>
            </div>
          )}
        </div>

        {/* Side Panel: Controls, Status & Corner Breakdown */}
        <aside className="w-full lg:w-[360px] lg:min-h-0 lg:h-full bg-slate-900 border-t lg:border-t-0 lg:border-l border-slate-800 lg:overflow-y-auto p-5 pb-10 lg:pb-5 space-y-5 shrink-0">
          {/* Primary Detection Status */}
          <section className={`rounded-xl border p-3.5 space-y-1.5 ${statusBorderClass}`}>
            <div className="flex items-start gap-2.5">
              {statusIcon}
              <div className="min-w-0">
                <h3 className="text-xs font-bold leading-tight">{statusMeta.label}</h3>
                <p className="text-[11px] opacity-85 mt-1 leading-relaxed">
                  {statusMeta.detail}
                </p>
              </div>
            </div>
          </section>

          {/* Stability Indicator (setup mode only) */}
          {!isTraceMode && (
          <section className="space-y-2 pb-4 border-b border-slate-800">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-slate-200">Detection Stability</span>
              <span className="font-mono text-[11px] tabular-nums text-slate-400">
                {uiResult
                  ? `${uiResult.stability.consecutiveValidFrames}/${uiResult.stability.requiredConsecutiveFrames} frames`
                  : `0/${stabilityFrames} frames`}
              </span>
            </div>
            <div className="h-2 bg-slate-950 rounded-full overflow-hidden border border-slate-800">
              <div
                className={`h-full transition-all duration-150 ${
                  uiResult?.stability.isStable
                    ? 'bg-emerald-500'
                    : uiResult?.frameStatus === 'four-detected'
                    ? 'bg-amber-400'
                    : 'bg-slate-600'
                }`}
                style={{ width: `${lockPercent}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span className="capitalize">
                {uiResult?.stability.stabilityState === 'holding'
                  ? 'Holding lock (brief dropout)'
                  : uiResult?.stability.stabilityState ?? 'Idle'}
              </span>
              <span className="font-mono tabular-nums">
                Recent window: {ratioPercent}%
              </span>
            </div>
          </section>
          )}

          {/* Camera Selection & Controls */}
          <section className="space-y-3 pb-4 border-b border-slate-800">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="ar-camera-select"
                className="text-xs font-bold text-slate-200"
              >
                Overhead Camera
              </label>
              <button
                type="button"
                onClick={handleRefreshDevices}
                className="text-[11px] text-slate-400 hover:text-amber-400 flex items-center gap-1 cursor-pointer"
                title="Refresh connected cameras"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Refresh</span>
              </button>
            </div>

            <select
              id="ar-camera-select"
              value={selectedDeviceId}
              onChange={(e) => void handleSelectCamera(e.target.value)}
              disabled={cameraState.devices.length === 0}
              className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-slate-100 focus:outline-none focus:border-amber-500/70 disabled:opacity-50"
            >
              {cameraState.devices.length === 0 ? (
                <option value="">No cameras detected</option>
              ) : (
                cameraState.devices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label}
                  </option>
                ))
              )}
            </select>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={handleTogglePause}
                disabled={cameraState.status !== 'active'}
                className="flex items-center justify-center gap-1.5 py-2 px-3 bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-100 text-xs font-semibold rounded-lg transition-colors cursor-pointer disabled:opacity-40"
              >
                {isPaused ? (
                  <>
                    <Play className="w-3.5 h-3.5 text-amber-400" />
                    <span>Resume</span>
                  </>
                ) : (
                  <>
                    <Pause className="w-3.5 h-3.5 text-amber-400" />
                    <span>Pause</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={handleRetryCamera}
                className="flex items-center justify-center gap-1.5 py-2 px-3 bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-100 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5 text-slate-400" />
                <span>Reconnect</span>
              </button>
            </div>

            {!isTraceMode && (
            <div className="grid grid-cols-2 gap-2 pt-1">
              <div className="space-y-1">
                <label
                  htmlFor="ar-fps-select"
                  className="text-[11px] text-slate-400 block"
                >
                  Scan Rate
                </label>
                <select
                  id="ar-fps-select"
                  value={targetFps}
                  onChange={(e) => setTargetFps(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-xs font-mono text-slate-200"
                >
                  {FPS_OPTIONS.map((fps) => (
                    <option key={fps} value={fps}>
                      {fps} FPS
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="ar-stability-select"
                  className="text-[11px] text-slate-400 block"
                >
                  Lock Threshold
                </label>
                <select
                  id="ar-stability-select"
                  value={stabilityFrames}
                  onChange={(e) => setStabilityFrames(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-xs font-mono text-slate-200"
                >
                  {STABILITY_OPTIONS.map((count) => (
                    <option key={count} value={count}>
                      {count} frames
                    </option>
                  ))}
                </select>
              </div>
            </div>
            )}
          </section>

          {/* Reference Image Tracing Controls (shared across Setup & Trace modes) */}
          <ReferenceTracingPanel
            imageAsset={refAsset}
            imageError={refImageError}
            hasProjectImage={Boolean(projectReferenceImage)}
            projectImageName={projectReferenceName ?? null}
            drawingSurface={activeSurface}
            transform={refTransform}
            trackingState={uiRefTrackingState}
            exceedsPaperBounds={uiRefExceedsPaper}
            isTracingMode={isTracingMode}
            lockSummary={
              isTraceMode
                ? {
                    isLocked: Boolean(uiRealignState.activeLock),
                    label:
                      uiRealignState.mode === 'realigning'
                        ? uiRealignState.candidate
                          ? 'Candidate ready'
                          : 'Re-aligning'
                        : uiTraceMonitor.headline,
                    detail:
                      uiRealignState.mode === 'realigning'
                        ? uiRealignState.candidate
                          ? 'Review the candidate projection and confirm to replace your saved lock.'
                          : uiRealignState.candidateError ||
                            'Show all four markers to calculate a new candidate. Your previous lock is preserved.'
                        : uiTraceMonitor.detail,
                    tone:
                      uiRealignState.mode === 'realigning'
                        ? uiRealignState.candidate
                          ? 'emerald'
                          : uiRealignState.candidateError
                          ? 'red'
                          : 'amber'
                        : uiTraceMonitor.tone,
                    accuracyVerified:
                      uiRealignState.mode !== 'realigning' && uiTraceMonitor.accuracyVerified,
                  }
                : null
            }
            onSelectFile={handleSelectReferenceFile}
            onUseProjectImage={handleUseProjectReference}
            onRemoveImage={handleRemoveReference}
            onChangeTransform={setRefTransform}
            onResetPlacement={handleResetReferencePlacement}
            onToggleTracingMode={() => setIsTracingMode((prev) => !prev)}
          />

          {isTraceMode && referenceNote && (
            <p className="text-[11px] text-slate-400 leading-relaxed -mt-2 px-1">
              {referenceNote}
            </p>
          )}

          {/* Trace Mode Lock & Re-align workspace actions */}
          {isTraceMode && (
            <section className="space-y-2 pb-4 border-b border-slate-800">
              <div className="grid grid-cols-1 gap-2">
                {uiRealignState.mode === 'realigning' ? (
                  <>
                    <button
                      type="button"
                      onClick={handleConfirmRealign}
                      disabled={!uiRealignState.candidate}
                      className="w-full flex items-center justify-center gap-2 py-2.5 px-3 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-45 disabled:cursor-not-allowed text-slate-950 text-xs font-bold rounded-lg transition-colors cursor-pointer"
                      style={{ minHeight: '42px' }}
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>Confirm New Alignment</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCancelRealign}
                      className="w-full flex items-center justify-center gap-2 py-2.5 px-3 bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
                      style={{ minHeight: '42px' }}
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Cancel Re-align</span>
                    </button>
                  </>
                ) : uiRealignState.activeLock ? (
                  <button
                    type="button"
                    onClick={handleBeginRealign}
                    disabled={!isCalibrationValid}
                    className={`w-full flex items-center justify-center gap-2 py-2.5 px-3 text-xs font-bold rounded-lg transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                      uiTraceMonitor.prominentWarning
                        ? 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                        : 'bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-100'
                    }`}
                    style={{ minHeight: '42px' }}
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Re-align</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleLockInitialAlignment}
                    disabled={
                      !isCalibrationValid ||
                      !uiAlignment?.valid ||
                      uiAlignment.status !== 'valid' ||
                      !uiAlignment.isStableLock
                    }
                    className="w-full flex items-center justify-center gap-2 py-2.5 px-3 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-45 disabled:cursor-not-allowed text-slate-950 text-xs font-bold rounded-lg transition-colors cursor-pointer"
                    style={{ minHeight: '42px' }}
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>Lock Alignment</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setShowPaperOverlay((prev) => !prev)}
                  className="w-full flex items-center justify-center gap-2 py-2.5 px-3 bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
                  style={{ minHeight: '42px' }}
                >
                  {showPaperOverlay ? (
                    <Eye className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <EyeOff className="w-3.5 h-3.5 text-slate-500" />
                  )}
                  <span>{showPaperOverlay ? 'Hide Paper Outline' : 'Show Paper Outline'}</span>
                </button>
                {onOpenSetup && (
                  <button
                    type="button"
                    onClick={handleSafeOpenSetup}
                    className="w-full flex items-center justify-center gap-2 py-2.5 px-3 bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
                    style={{ minHeight: '42px' }}
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5 text-amber-400" />
                    <span>Open Advanced AR Setup</span>
                  </button>
                )}
              </div>
            </section>
          )}

          {/* Setup-only diagnostics, validation, and technical corner table */}
          {!isTraceMode && (
            <>
              {/* Stage 2B.1 Paper Alignment Preview & Homography Diagnostics */}
              <AlignmentStatusSection
                alignment={uiAlignment}
                paperName={activeSurface.name}
                paperWidthMm={activeSurface.widthMm}
                paperHeightMm={activeSurface.heightMm}
                paperSurfaceSource={paperSurfaceSource}
                showPaperOverlay={showPaperOverlay}
                onTogglePaperOverlay={() => setShowPaperOverlay((prev) => !prev)}
              />

              {/* Stage 2B.1.1 Physical Alignment Accuracy Test */}
              <AlignmentValidationPanel
                boardId={board.boardId}
                projectName={projectName}
                drawingSurface={activeSurface}
                alignment={uiAlignment}
                session={validationSession}
                tapFeedback={validationTapFeedback}
                getLiveMappingGeometry={getLiveMappingGeometry}
                onStartValidation={handleStartValidation}
                onCancelValidation={handleCancelValidation}
                onResetValidation={handleResetValidation}
                onSelectTarget={handleSelectValidationTarget}
              />

              {/* Stage 2A.2 Diagnostics & Report Export */}
              <DiagnosticsPanel
                recorderRef={recorderRef}
                latestResultRef={latestResultRef}
                getCameraMetadata={getCameraMetadata}
                syncKey={diagSyncKey}
              />

              {/* Saved Board Corner Match Table */}
              <section className="space-y-2.5 pb-4 border-b border-slate-800">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-bold text-slate-200">Board Corners</h3>
                  <span className="text-[10px] font-mono text-slate-400">
                    {board.dictionary}
                  </span>
                </div>
                <div className="space-y-1.5">
                  {CORNER_ORDER.map((corner) => {
                    const expected = board.markers.find((m) => m.corner === corner)!;
                    const matched = matchedByCorner.get(corner);
                    return (
                      <div
                        key={corner}
                        className={`px-3 py-2 rounded-lg border flex items-center justify-between gap-2 text-xs ${
                          matched
                            ? 'bg-emerald-950/20 border-emerald-800/50'
                            : 'bg-slate-950 border-slate-800'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-bold text-slate-100">
                              {corner}
                            </span>
                            <span className="text-[11px] text-slate-400 truncate">
                              {expected.label}
                            </span>
                          </div>
                          <div className="text-[10px] font-mono text-slate-500 mt-0.5 tabular-nums">
                            Expected ID #{expected.id}
                            {matched ? ` · ${Math.round(matched.rotationDeg)}°` : ''}
                          </div>
                        </div>
                        <span
                          className={`text-[11px] font-semibold shrink-0 ${
                            matched ? 'text-emerald-400' : 'text-slate-500'
                          }`}
                        >
                          {matched ? 'Detected' : 'Missing'}
                        </span>
                      </div>
                    );
                  })}
                </div>
                {uiResult?.orientation.boardRotationDeg != null && (
                  <p className="text-[11px] font-mono text-slate-400 tabular-nums">
                    Board angle: {Math.round(uiResult.orientation.boardRotationDeg)}° ·{' '}
                    {uiResult.orientation.isMirrored ? 'Mirrored view' : 'Normal view'}
                  </p>
                )}
              </section>
            </>
          )}

          {/* Missing Marker Warning (suppressed while actively tracing a locked alignment) */}
          {(!isTraceMode || !uiRealignState.activeLock || uiRealignState.mode === 'realigning') &&
            uiResult &&
            uiResult.missingMarkers.length > 0 &&
            uiResult.detectedMarkers.length > 0 && (
              <section className="rounded-lg border border-amber-800/60 bg-amber-950/25 p-3 text-[11px] text-amber-200 space-y-1">
                <div className="font-bold flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>Missing Markers ({uiResult.missingMarkers.length})</span>
                </div>
                <p className="text-amber-200/85 font-mono">
                  {uiResult.missingMarkers.map((m) => `${m.corner} (#${m.id})`).join(', ')}
                </p>
              </section>
            )}

          {/* Unknown Marker Warning */}
          {uiResult && uiResult.unknownMarkers.length > 0 && (
            <section className="rounded-lg border border-red-900/60 bg-red-950/30 p-3 text-[11px] text-red-200 space-y-1">
              <div className="font-bold flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 text-red-400 shrink-0" />
                <span>Unknown Markers ({uiResult.unknownMarkers.length})</span>
              </div>
              <p className="text-red-200/85 leading-relaxed">
                Detected IDs not belonging to <span className="font-mono">{board.boardId}</span>:{' '}
                <span className="font-mono">
                  {uiResult.unknownMarkers.map((m) => `#${m.id}`).join(', ')}
                </span>
              </p>
            </section>
          )}

          {/* Detector Error Warning */}
          {detectorError && (
            <section className="rounded-lg border border-red-900/60 bg-red-950/30 p-3 text-[11px] text-red-200">
              <div className="font-bold">Detector error</div>
              <p className="mt-0.5 opacity-90">{detectorError}</p>
            </section>
          )}

          {/* Last Successful Detection Timestamp (setup mode only) */}
          {!isTraceMode && (
            <p className="text-[11px] text-slate-500">
              Last full 4-marker sighting:{' '}
              <span className="font-mono text-slate-400">
                {uiResult?.lastDetectedAt
                  ? new Date(uiResult.lastDetectedAt).toLocaleTimeString()
                  : 'None yet'}
              </span>
            </p>
          )}
        </aside>
      </div>
    </div>
  );
}
