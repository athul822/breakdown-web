/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Stage 3.2B.2 — Persistent Manual Alignment Lock & Passive Movement Monitoring.
 *
 * Strictly separates two independent responsibilities for AR Trace mode:
 *
 *   1. LOCKED ALIGNMENT SNAPSHOT (`LockedAlignmentSnapshot`):
 *      Immutable, authoritative projection baseline captured only when the user
 *      explicitly locks an initial alignment or explicitly confirms a Re-align
 *      candidate. Contains board identity, calibration ref, camera config,
 *      locked board-to-image homography, paper geometry, reference image identity,
 *      and placement transform at lock time.
 *
 *   2. PASSIVE MONITORING (`ArTraceMonitorState`):
 *      Read-only observations comparing live camera/marker/movement state against
 *      the locked snapshot. NEVER modifies, replaces, invalidates, or hides the
 *      locked projection.
 *
 *   3. MANUAL RE-ALIGN WORKFLOW (`ArTraceRealignState`):
 *      Captures a candidate alignment without destroying or mutating the active
 *      lock. Only an explicit confirmation replaces the previous lock; cancel or
 *      failure preserves the previous lock untouched.
 */

import {
  DEFAULT_BOARD_MOVEMENT_THRESHOLD_MM,
  DEFAULT_BOARD_ROTATION_THRESHOLD_DEG,
  DEFAULT_EMERGENCY_MOVEMENT_THRESHOLD_PX,
  captureBoardPoseBaseline,
  detectBoardMovement,
} from './alignmentValidationService';
import type { BoardPoseBaseline } from './alignmentValidationTypes';
import type { CameraServiceState, Point2DPx } from './cameraTypes';
import type {
  BoardAlignmentDiagnostics,
  Matrix3x3,
  PaperCornerProjection,
  PaperSurfaceSource,
} from './homographyTypes';
import type { ReferenceImageAsset, ReferenceOverlayTransform } from './referenceOverlayTypes';
import type { DrawingSurfaceGeometry, MarkerCornerId } from './types';

// ---------------------------------------------------------------------------
// 1. Immutable Locked Alignment Snapshot (Authoritative Projection System)
// ---------------------------------------------------------------------------

export interface LockedReferenceImageIdentity {
  src: string;
  name: string;
  origin: 'project' | 'upload';
  naturalWidth: number;
  naturalHeight: number;
}

export interface LockedAlignmentSnapshot {
  readonly lockId: string;
  readonly lockedAt: string;
  readonly boardId: string;
  readonly boardName: string;
  readonly projectId: string | null;
  readonly calibrationId: string | null;
  readonly paperSurfaceSource: PaperSurfaceSource;
  readonly drawingSurface: Readonly<DrawingSurfaceGeometry>;
  readonly cameraDeviceId: string | null;
  readonly cameraDeviceLabel: string | null;
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly mirrored: boolean | null;
  readonly boardRotationDeg: number | null;
  readonly boardToImage: Matrix3x3;
  readonly imageToBoard: Matrix3x3 | null;
  readonly paperCornersImagePx: readonly [
    Readonly<PaperCornerProjection>,
    Readonly<PaperCornerProjection>,
    Readonly<PaperCornerProjection>,
    Readonly<PaperCornerProjection>
  ];
  /** Read-only baseline used exclusively by passive movement monitoring. */
  readonly poseBaseline: Readonly<BoardPoseBaseline> | null;
  /** Reference image identity captured at lock time (if a reference was loaded). */
  readonly referenceImage: Readonly<LockedReferenceImageIdentity> | null;
  /** Reference placement & display settings captured at lock time. */
  readonly referenceTransform: Readonly<ReferenceOverlayTransform>;
}

export interface CreateLockedAlignmentParams {
  boardId: string;
  boardName: string;
  projectId?: string | null;
  calibrationId?: string | null;
  paperSurfaceSource: PaperSurfaceSource;
  drawingSurface: DrawingSurfaceGeometry;
  alignment: BoardAlignmentDiagnostics;
  markerCentersPx?: Partial<Record<MarkerCornerId, Point2DPx>> | null;
  cameraDeviceId?: string | null;
  cameraDeviceLabel?: string | null;
  referenceImage?: ReferenceImageAsset | null;
  referenceTransform: ReferenceOverlayTransform;
  lockedAt?: string;
  lockId?: string;
}

export type CreateLockedAlignmentResult =
  | { ok: true; snapshot: LockedAlignmentSnapshot }
  | { ok: false; reason: string };

function cloneAndFreezeMatrix(m: Matrix3x3): Matrix3x3 {
  return Object.freeze([
    m[0], m[1], m[2],
    m[3], m[4], m[5],
    m[6], m[7], m[8],
  ] as const);
}

function cloneAndFreezeSurface(s: DrawingSurfaceGeometry): Readonly<DrawingSurfaceGeometry> {
  return Object.freeze({
    ...s,
    positionMm: Object.freeze({
      xMm: s.positionMm.xMm,
      yMm: s.positionMm.yMm,
    }),
  });
}

function cloneAndFreezePaperCorners(
  corners: [
    PaperCornerProjection,
    PaperCornerProjection,
    PaperCornerProjection,
    PaperCornerProjection
  ]
): LockedAlignmentSnapshot['paperCornersImagePx'] {
  return Object.freeze(
    corners.map((c) =>
      Object.freeze({
        corner: c.corner,
        label: c.label,
        boardMm: Object.freeze({ xMm: c.boardMm.xMm, yMm: c.boardMm.yMm }),
        imagePx: Object.freeze({ x: c.imagePx.x, y: c.imagePx.y }),
      })
    )
  ) as unknown as LockedAlignmentSnapshot['paperCornersImagePx'];
}

function cloneAndFreezeBaseline(
  baseline: BoardPoseBaseline | null
): Readonly<BoardPoseBaseline> | null {
  if (!baseline) return null;
  const centers = Object.freeze({
    TL: Object.freeze({ ...baseline.markerCentersPx.TL }),
    TR: Object.freeze({ ...baseline.markerCentersPx.TR }),
    BR: Object.freeze({ ...baseline.markerCentersPx.BR }),
    BL: Object.freeze({ ...baseline.markerCentersPx.BL }),
  });
  const boardMm = baseline.markerBoardMm
    ? Object.freeze({
        TL: Object.freeze({ ...baseline.markerBoardMm.TL }),
        TR: Object.freeze({ ...baseline.markerBoardMm.TR }),
        BR: Object.freeze({ ...baseline.markerBoardMm.BR }),
        BL: Object.freeze({ ...baseline.markerBoardMm.BL }),
      })
    : null;
  return Object.freeze({
    markerCentersPx: centers,
    imageToBoard: baseline.imageToBoard ? cloneAndFreezeMatrix(baseline.imageToBoard) : null,
    markerBoardMm: boardMm,
    mirrored: baseline.mirrored,
    boardRotationDeg: baseline.boardRotationDeg,
    capturedAt: baseline.capturedAt,
  });
}

function isPositiveFinite(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

/**
 * Create a deeply frozen, immutable `LockedAlignmentSnapshot` from a valid
 * live alignment computed by the existing homography pipeline.
 */
export function createLockedAlignmentSnapshot(
  params: CreateLockedAlignmentParams
): CreateLockedAlignmentResult {
  const { alignment, drawingSurface } = params;

  if (!alignment || !alignment.valid || alignment.status !== 'valid') {
    return {
      ok: false,
      reason:
        alignment?.errorMessage ||
        'All four registration markers must be detected with a valid alignment before locking.',
    };
  }

  if (!alignment.boardToImage || !alignment.boardToImage.every(Number.isFinite)) {
    return {
      ok: false,
      reason: 'Locked homography matrix is missing or invalid.',
    };
  }

  if (!alignment.paperCornersImagePx || alignment.paperCornersImagePx.length !== 4) {
    return {
      ok: false,
      reason: 'Projected paper corners are incomplete.',
    };
  }

  if (!isPositiveFinite(alignment.frameWidth) || !isPositiveFinite(alignment.frameHeight)) {
    return {
      ok: false,
      reason: 'Camera frame dimensions must be valid positive numbers before locking.',
    };
  }

  if (!isPositiveFinite(drawingSurface.widthMm) || !isPositiveFinite(drawingSurface.heightMm)) {
    return {
      ok: false,
      reason: 'Drawing surface dimensions are invalid.',
    };
  }

  const lockedAt = params.lockedAt ?? new Date().toISOString();
  const lockId =
    params.lockId ??
    `lock-${params.boardId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

  const baseline = params.markerCentersPx
    ? captureBoardPoseBaseline(params.markerCentersPx, alignment, lockedAt)
    : null;

  const refImage: Readonly<LockedReferenceImageIdentity> | null = params.referenceImage
    ? Object.freeze({
        src: params.referenceImage.src,
        name: params.referenceImage.name,
        origin: params.referenceImage.origin,
        naturalWidth: params.referenceImage.naturalWidth,
        naturalHeight: params.referenceImage.naturalHeight,
      })
    : null;

  const refTransform: Readonly<ReferenceOverlayTransform> = Object.freeze({
    opacity: params.referenceTransform.opacity,
    scale: params.referenceTransform.scale,
    offsetXFrac: params.referenceTransform.offsetXFrac,
    offsetYFrac: params.referenceTransform.offsetYFrac,
    rotationDeg: params.referenceTransform.rotationDeg,
    visible: params.referenceTransform.visible,
    showPlacementGuide: params.referenceTransform.showPlacementGuide,
  });

  const snapshot: LockedAlignmentSnapshot = Object.freeze({
    lockId,
    lockedAt,
    boardId: params.boardId,
    boardName: params.boardName,
    projectId: params.projectId ?? null,
    calibrationId: params.calibrationId ?? null,
    paperSurfaceSource: params.paperSurfaceSource,
    drawingSurface: cloneAndFreezeSurface(drawingSurface),
    cameraDeviceId: params.cameraDeviceId ?? null,
    cameraDeviceLabel: params.cameraDeviceLabel ?? null,
    frameWidth: alignment.frameWidth,
    frameHeight: alignment.frameHeight,
    mirrored: alignment.mirrored,
    boardRotationDeg: alignment.boardRotationDeg,
    boardToImage: cloneAndFreezeMatrix(alignment.boardToImage),
    imageToBoard: alignment.imageToBoard ? cloneAndFreezeMatrix(alignment.imageToBoard) : null,
    paperCornersImagePx: cloneAndFreezePaperCorners(alignment.paperCornersImagePx),
    poseBaseline: cloneAndFreezeBaseline(baseline),
    referenceImage: refImage,
    referenceTransform: refTransform,
  });

  return { ok: true, snapshot };
}

/** Build a stable key scoping an in-session lock to one exact project/board/calibration. */
export function buildArTraceLockScopeKey(params: {
  projectId: string | null | undefined;
  boardId: string | null | undefined;
  calibrationId: string | null | undefined;
}): string {
  return `${params.projectId ?? 'none'}:${params.boardId ?? 'none'}:${params.calibrationId ?? 'none'}`;
}

/** Check whether a saved lock belongs to the active project, board, and calibration. */
export function doesLockMatchScope(
  lock: Readonly<LockedAlignmentSnapshot> | null | undefined,
  scope: {
    projectId: string | null | undefined;
    boardId: string | null | undefined;
    calibrationId: string | null | undefined;
  }
): boolean {
  if (!lock) return false;
  return (
    lock.projectId === (scope.projectId ?? null) &&
    lock.boardId === (scope.boardId ?? null) &&
    lock.calibrationId === (scope.calibrationId ?? null)
  );
}

// ---------------------------------------------------------------------------
// 2. Passive Monitoring System (Strictly Read-Only Against the Lock)
// ---------------------------------------------------------------------------

export type ArTraceMonitorStatus =
  | 'unlocked'
  | 'normal'
  | 'occluded'
  | 'markers-unavailable'
  | 'movement-detected'
  | 'realign-required'
  | 'camera-config-changed'
  | 'camera-unavailable'
  | 'paused';

export type ArTraceMovementSeverity = 'none' | 'minor' | 'significant';

export interface ArTraceMonitorState {
  status: ArTraceMonitorStatus;
  headline: string;
  detail: string;
  tone: 'neutral' | 'emerald' | 'amber' | 'red';
  visibleMarkerCount: number;
  cameraStatus: CameraServiceState['status'];
  /** True ONLY when actual physical/pixel/rotation/mirror shift was observed on visible markers. */
  movementDetected: boolean;
  movementSeverity: ArTraceMovementSeverity;
  movementReason: string | null;
  cameraConfigChanged: boolean;
  cameraConfigChangeReason: string | null;
  maxShiftMm: number | null;
  maxShiftPx: number;
  rotationShiftDeg: number | null;
  /** True ONLY when live camera matches lock config and all 4 markers currently verify the locked pose. */
  accuracyVerified: boolean;
  /** True ONLY for meaningful movement or camera configuration changes (no occlusion nag popups). */
  prominentWarning: boolean;
  observedAtMs: number;
}

export interface EvaluatePassiveMonitorInput {
  lock: Readonly<LockedAlignmentSnapshot> | null;
  previousMonitor?: ArTraceMonitorState | null;
  cameraStatus: CameraServiceState['status'];
  cameraErrorMessage?: string | null;
  cameraDeviceId?: string | null;
  frameWidth?: number | null;
  frameHeight?: number | null;
  isPaused: boolean;
  alignment: BoardAlignmentDiagnostics | null;
  markerCentersPx?: Partial<Record<MarkerCornerId, Point2DPx>> | null;
  visibleMarkerCount?: number;
  nowMs?: number;
  movementThresholdMm?: number;
  emergencyMovementThresholdPx?: number;
  rotationThresholdDeg?: number;
}

function countVisibleMarkers(
  markerCentersPx?: Partial<Record<MarkerCornerId, Point2DPx>> | null,
  explicitCount?: number
): number {
  if (typeof explicitCount === 'number' && Number.isFinite(explicitCount)) {
    return Math.max(0, Math.min(4, Math.round(explicitCount)));
  }
  if (!markerCentersPx) return 0;
  let count = 0;
  for (const key of ['TL', 'TR', 'BR', 'BL'] as const) {
    const pt = markerCentersPx[key];
    if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) count++;
  }
  return count;
}

export function createInitialMonitorState(
  nowMs: number = Date.now()
): ArTraceMonitorState {
  return {
    status: 'unlocked',
    headline: 'Ready to lock alignment',
    detail: 'Show all four registration markers, adjust your reference if needed, and tap Lock Alignment.',
    tone: 'neutral',
    visibleMarkerCount: 0,
    cameraStatus: 'idle',
    movementDetected: false,
    movementSeverity: 'none',
    movementReason: null,
    cameraConfigChanged: false,
    cameraConfigChangeReason: null,
    maxShiftMm: null,
    maxShiftPx: 0,
    rotationShiftDeg: null,
    accuracyVerified: false,
    prominentWarning: false,
    observedAtMs: nowMs,
  };
}

/**
 * Evaluate passive monitoring against an immutable `LockedAlignmentSnapshot`.
 *
 * Guarantees:
 *  - Never mutates `lock` or computes/replaces any homography.
 *  - Never reports movement as confirmed fact when 0 markers are visible.
 *  - Detects resolution, orientation (width/height swap), or camera device changes.
 *  - Reuses existing `detectBoardMovement()` thresholds unchanged.
 */
export function evaluatePassiveMonitor(
  input: EvaluatePassiveMonitorInput
): ArTraceMonitorState {
  const nowMs = input.nowMs ?? Date.now();
  const visibleMarkerCount = countVisibleMarkers(input.markerCentersPx, input.visibleMarkerCount);
  const { lock, previousMonitor } = input;

  // Unlocked (initial setup before user locks an alignment)
  if (!lock) {
    if (
      input.cameraStatus === 'permission-denied' ||
      input.cameraStatus === 'unavailable' ||
      input.cameraStatus === 'disconnected' ||
      input.cameraStatus === 'error'
    ) {
      return {
        ...createInitialMonitorState(nowMs),
        status: 'camera-unavailable',
        cameraStatus: input.cameraStatus,
        visibleMarkerCount,
        headline: 'Camera unavailable',
        detail:
          input.cameraErrorMessage ||
          'Overhead camera is unavailable. Reconnect or check camera permissions.',
        tone: 'red',
      };
    }

    if (input.isPaused) {
      return {
        ...createInitialMonitorState(nowMs),
        status: 'paused',
        cameraStatus: input.cameraStatus,
        visibleMarkerCount,
        headline: 'Detection paused',
        detail: 'Resume detection to align all four markers before locking.',
        tone: 'neutral',
      };
    }

    return {
      ...createInitialMonitorState(nowMs),
      cameraStatus: input.cameraStatus,
      visibleMarkerCount,
      tone:
        visibleMarkerCount === 4 && input.alignment?.valid && input.alignment.isStableLock
          ? 'emerald'
          : 'amber',
      headline:
        visibleMarkerCount === 4 && input.alignment?.valid && input.alignment.isStableLock
          ? 'Ready to lock alignment'
          : visibleMarkerCount === 4
          ? 'Stabilising markers'
          : 'Searching for registration markers',
      detail:
        visibleMarkerCount === 4 && input.alignment?.valid && input.alignment.isStableLock
          ? 'All four markers are steady. Tap Lock Alignment to save this projection and start tracing.'
          : visibleMarkerCount === 4
          ? 'Four markers detected — confirming steady pose before locking.'
          : `${visibleMarkerCount}/4 markers visible. Position all four corners inside the camera view to lock alignment.`,
    };
  }

  // From here onward, `lock` is active — monitoring is strictly observational.

  // 1. Camera disconnected / unavailable (preserve lock!)
  if (
    input.cameraStatus === 'permission-denied' ||
    input.cameraStatus === 'unavailable' ||
    input.cameraStatus === 'disconnected' ||
    input.cameraStatus === 'error'
  ) {
    return {
      status: 'camera-unavailable',
      headline: 'Camera unavailable',
      detail:
        input.cameraErrorMessage ||
        'Saved alignment retained; live camera feed is unavailable. Reconnect to resume monitoring.',
      tone: 'red',
      visibleMarkerCount: 0,
      cameraStatus: input.cameraStatus,
      movementDetected: previousMonitor?.movementDetected ?? false,
      movementSeverity: previousMonitor?.movementSeverity ?? 'none',
      movementReason: previousMonitor?.movementReason ?? null,
      cameraConfigChanged: previousMonitor?.cameraConfigChanged ?? false,
      cameraConfigChangeReason: previousMonitor?.cameraConfigChangeReason ?? null,
      maxShiftMm: previousMonitor?.maxShiftMm ?? null,
      maxShiftPx: previousMonitor?.maxShiftPx ?? 0,
      rotationShiftDeg: previousMonitor?.rotationShiftDeg ?? null,
      accuracyVerified: false,
      prominentWarning: false,
      observedAtMs: nowMs,
    };
  }

  // 2. Camera initialising / waiting for permission (preserve lock!)
  if (input.cameraStatus === 'idle' || input.cameraStatus === 'waiting-for-permission') {
    return {
      status: 'camera-unavailable',
      headline: 'Camera unavailable',
      detail: 'Saved alignment retained while reconnecting to the overhead camera.',
      tone: 'amber',
      visibleMarkerCount: 0,
      cameraStatus: input.cameraStatus,
      movementDetected: false,
      movementSeverity: 'none',
      movementReason: null,
      cameraConfigChanged: false,
      cameraConfigChangeReason: null,
      maxShiftMm: null,
      maxShiftPx: 0,
      rotationShiftDeg: null,
      accuracyVerified: false,
      prominentWarning: false,
      observedAtMs: nowMs,
    };
  }

  // 3. Check camera configuration mismatch (resolution, orientation aspect swap, or device switch)
  const liveW = input.frameWidth && input.frameWidth > 0 ? input.frameWidth : input.alignment?.frameWidth ?? 0;
  const liveH = input.frameHeight && input.frameHeight > 0 ? input.frameHeight : input.alignment?.frameHeight ?? 0;
  const resolutionChanged =
    liveW > 0 && liveH > 0 && (liveW !== lock.frameWidth || liveH !== lock.frameHeight);
  const deviceChanged =
    Boolean(lock.cameraDeviceId) &&
    Boolean(input.cameraDeviceId) &&
    input.cameraDeviceId !== lock.cameraDeviceId;

  if (resolutionChanged || deviceChanged) {
    const orientationSwapped =
      resolutionChanged &&
      ((lock.frameWidth > lock.frameHeight && liveW < liveH) ||
        (lock.frameWidth < lock.frameHeight && liveW > liveH));
    const changeReason = deviceChanged
      ? 'Active camera device changed since alignment was locked. The saved alignment may no longer be valid. Re-align when ready.'
      : orientationSwapped
      ? `Camera orientation changed (${lock.frameWidth}×${lock.frameHeight} → ${liveW}×${liveH}). The saved alignment may no longer be valid. Re-align when ready.`
      : `Camera resolution changed (${lock.frameWidth}×${lock.frameHeight} → ${liveW}×${liveH}). The saved alignment may no longer be valid. Re-align when ready.`;

    return {
      status: 'camera-config-changed',
      headline: 'Re-alignment required',
      detail: changeReason,
      tone: 'red',
      visibleMarkerCount,
      cameraStatus: input.cameraStatus,
      movementDetected: false,
      movementSeverity: 'significant',
      movementReason: null,
      cameraConfigChanged: true,
      cameraConfigChangeReason: changeReason,
      maxShiftMm: null,
      maxShiftPx: 0,
      rotationShiftDeg: null,
      accuracyVerified: false,
      prominentWarning: true,
      observedAtMs: nowMs,
    };
  }

  // 4. Detection paused by user (preserve lock!)
  if (input.isPaused) {
    return {
      status: 'paused',
      headline: 'Alignment locked',
      detail: 'Monitoring paused. Saved alignment remains active.',
      tone: 'neutral',
      visibleMarkerCount,
      cameraStatus: input.cameraStatus,
      movementDetected: previousMonitor?.movementDetected ?? false,
      movementSeverity: previousMonitor?.movementSeverity ?? 'none',
      movementReason: previousMonitor?.movementReason ?? null,
      cameraConfigChanged: false,
      cameraConfigChangeReason: null,
      maxShiftMm: previousMonitor?.maxShiftMm ?? null,
      maxShiftPx: previousMonitor?.maxShiftPx ?? 0,
      rotationShiftDeg: previousMonitor?.rotationShiftDeg ?? null,
      accuracyVerified: false,
      prominentWarning: false,
      observedAtMs: nowMs,
    };
  }

  // 5. Passive movement check whenever at least 1 marker is visible and lock has a pose baseline
  if (visibleMarkerCount >= 1 && lock.poseBaseline && input.markerCentersPx && input.alignment) {
    const checkAlignment: BoardAlignmentDiagnostics =
      visibleMarkerCount < 4
        ? {
            ...input.alignment,
            // Preserve baseline mirror/rotation metadata on incomplete frames so default
            // false/null fields on `tracking-lost` never emit false mirror-flip warnings.
            mirrored: lock.poseBaseline.mirrored,
            boardRotationDeg: lock.poseBaseline.boardRotationDeg,
          }
        : input.alignment;

    const movementCheck = detectBoardMovement(
      lock.poseBaseline,
      checkAlignment,
      input.markerCentersPx,
      {
        movementThresholdMm: input.movementThresholdMm,
        emergencyMovementThresholdPx: input.emergencyMovementThresholdPx,
        rotationThresholdDeg: input.rotationThresholdDeg,
      }
    );

    if (movementCheck.moved) {
      const mmThresh =
        input.movementThresholdMm ?? DEFAULT_BOARD_MOVEMENT_THRESHOLD_MM;
      const pxThresh =
        input.emergencyMovementThresholdPx ?? DEFAULT_EMERGENCY_MOVEMENT_THRESHOLD_PX;
      const rotThresh =
        input.rotationThresholdDeg ?? DEFAULT_BOARD_ROTATION_THRESHOLD_DEG;

      const isSignificant =
        movementCheck.trigger === 'mirror-changed' ||
        (movementCheck.maxShiftMm !== null && movementCheck.maxShiftMm >= mmThresh * 3) ||
        movementCheck.maxShiftPx >= pxThresh * 1.5 ||
        (movementCheck.rotationShiftDeg !== null &&
          movementCheck.rotationShiftDeg >= rotThresh * 1.5);

      return {
        status: isSignificant ? 'realign-required' : 'movement-detected',
        headline: isSignificant ? 'Re-alignment required' : 'Setup movement detected',
        detail:
          'Setup movement detected. The saved alignment may no longer match the physical setup. Re-align when ready.',
        tone: isSignificant ? 'red' : 'amber',
        visibleMarkerCount,
        cameraStatus: input.cameraStatus,
        movementDetected: true,
        movementSeverity: isSignificant ? 'significant' : 'minor',
        movementReason:
          movementCheck.reason ||
          'Setup movement detected relative to the locked alignment.',
        cameraConfigChanged: false,
        cameraConfigChangeReason: null,
        maxShiftMm: movementCheck.maxShiftMm,
        maxShiftPx: movementCheck.maxShiftPx,
        rotationShiftDeg: movementCheck.rotationShiftDeg,
        accuracyVerified: false,
        prominentWarning: true,
        observedAtMs: nowMs,
      };
    }
  }

  // 6. All 4 markers visible and consistent with locked baseline (never auto-updates lock!)
  if (
    visibleMarkerCount === 4 &&
    input.alignment?.valid &&
    input.alignment.status !== 'ambiguous'
  ) {
    return {
      status: 'normal',
      headline: 'Alignment locked',
      detail: 'Saved projection is active and monitoring matches the locked setup.',
      tone: 'emerald',
      visibleMarkerCount,
      cameraStatus: input.cameraStatus,
      movementDetected: false,
      movementSeverity: 'none',
      movementReason: null,
      cameraConfigChanged: false,
      cameraConfigChangeReason: null,
      maxShiftMm: 0,
      maxShiftPx: 0,
      rotationShiftDeg: 0,
      accuracyVerified: true,
      prominentWarning: false,
      observedAtMs: nowMs,
    };
  }

  // 7. Temporary partial occlusion (1–3 markers) or full marker loss (0 markers)
  // Cannot confirm movement without sufficient tracking evidence — report unavailability honestly.
  return {
    status: visibleMarkerCount >= 1 ? 'occluded' : 'markers-unavailable',
    headline: 'Markers temporarily unavailable',
    detail: 'Markers temporarily unavailable. Using saved alignment.',
    tone: 'amber',
    visibleMarkerCount,
    cameraStatus: input.cameraStatus,
    movementDetected: false,
    movementSeverity: 'none',
    movementReason: null,
    cameraConfigChanged: false,
    cameraConfigChangeReason: null,
    maxShiftMm: null,
    maxShiftPx: 0,
    rotationShiftDeg: null,
    accuracyVerified: false,
    prominentWarning: false,
    observedAtMs: nowMs,
  };
}

// ---------------------------------------------------------------------------
// 3. Explicit Manual Re-align Workflow (Never Destroys Previous Lock Early)
// ---------------------------------------------------------------------------

export interface ArTraceRealignState {
  activeLock: LockedAlignmentSnapshot | null;
  mode: 'tracing' | 'realigning';
  candidate: LockedAlignmentSnapshot | null;
  candidateError: string | null;
  candidateUpdatedAt: string | null;
}

export function createTraceRealignState(
  initialLock: LockedAlignmentSnapshot | null = null
): ArTraceRealignState {
  return {
    activeLock: initialLock,
    mode: 'tracing',
    candidate: null,
    candidateError: null,
    candidateUpdatedAt: null,
  };
}

/** Commit the very first lock (or replace when unlocked). */
export function setInitialTraceLock(
  state: ArTraceRealignState,
  snapshot: LockedAlignmentSnapshot
): ArTraceRealignState {
  return {
    activeLock: snapshot,
    mode: 'tracing',
    candidate: null,
    candidateError: null,
    candidateUpdatedAt: null,
  };
}

/**
 * Enter explicit manual Re-align mode while preserving `activeLock` intact.
 */
export function beginManualRealign(state: ArTraceRealignState): ArTraceRealignState {
  return {
    ...state,
    mode: 'realigning',
    candidate: null,
    candidateError: null,
    candidateUpdatedAt: null,
  };
}

/**
 * Store a candidate alignment calculated during Re-align mode.
 * NEVER modifies or replaces `activeLock`.
 */
export function setRealignCandidate(
  state: ArTraceRealignState,
  candidate: LockedAlignmentSnapshot
): ArTraceRealignState {
  if (state.mode !== 'realigning') return state;
  return {
    ...state,
    candidate,
    candidateError: null,
    candidateUpdatedAt: candidate.lockedAt,
  };
}

/**
 * Record a candidate alignment failure during Re-align mode.
 * NEVER clears or modifies `activeLock`.
 */
export function setRealignCandidateError(
  state: ArTraceRealignState,
  errorMessage: string
): ArTraceRealignState {
  if (state.mode !== 'realigning') return state;
  return {
    ...state,
    candidate: null,
    candidateError: errorMessage,
    candidateUpdatedAt: new Date().toISOString(),
  };
}

/**
 * Explicitly confirm and promote the candidate alignment into `activeLock`.
 * If no valid candidate exists, returns unchanged state preserving previous lock.
 */
export function confirmManualRealign(
  state: ArTraceRealignState
): { ok: true; state: ArTraceRealignState } | { ok: false; state: ArTraceRealignState; reason: string } {
  if (state.mode !== 'realigning') {
    return {
      ok: false,
      state,
      reason: 'Re-align mode is not active.',
    };
  }
  if (!state.candidate) {
    return {
      ok: false,
      state: {
        ...state,
        candidateError:
          state.candidateError ||
          'No valid candidate alignment is ready yet. Show all four markers before confirming.',
      },
      reason: 'No valid candidate alignment is available to confirm.',
    };
  }
  return {
    ok: true,
    state: {
      activeLock: state.candidate,
      mode: 'tracing',
      candidate: null,
      candidateError: null,
      candidateUpdatedAt: null,
    },
  };
}

/**
 * Cancel Re-align mode and preserve the exact previous `activeLock`.
 */
export function cancelManualRealign(state: ArTraceRealignState): ArTraceRealignState {
  return {
    activeLock: state.activeLock,
    mode: 'tracing',
    candidate: null,
    candidateError: null,
    candidateUpdatedAt: null,
  };
}
