/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure Stage 3.2B helpers for the live AR Trace experience.
 *
 * Reuses the existing board movement detector and validation session state
 * machine from `alignmentValidationService.ts` (zero duplicate thresholds)
 * and resolves the selected reference image from `TraceSetup` without
 * mutating project data or requiring re-upload.
 */

import {
  captureBoardPoseBaseline,
  createAlignmentValidationSession,
  detectBoardMovement,
  syncValidationSessionWithTracking,
} from './alignmentValidationService';
import type {
  AlignmentSyncInput,
  AlignmentValidationSession,
  BoardPoseBaseline,
} from './alignmentValidationTypes';
import type { CameraServiceState, Point2DPx } from './cameraTypes';
import type { BoardAlignmentDiagnostics, PaperSurfaceSource } from './homographyTypes';
import type { ReferenceOverlayTrackingState } from './referenceOverlayTypes';
import type { DrawingSurfaceGeometry, MarkerCornerId } from './types';

export type ArTracePresentationMode = 'setup' | 'trace';

/** Default grace period (ms) to preserve the last trusted pose during brief hand occlusion. */
export const DEFAULT_OCCLUSION_GRACE_PERIOD_MS = 2000;

/** Brief confirmation window (ms) showing "Tracking restored" after clean recovery. */
export const DEFAULT_RECOVERY_BANNER_DURATION_MS = 1200;

/**
 * Continuity states for Stage 3.2B.1 AR Trace tracking:
 *  - stable:     All 4 markers visible, valid homography, live lock
 *  - occluded:   1–3 markers temporarily covered; partial markers checked for movement
 *  - holding:    0 markers temporarily visible within grace period
 *  - recovering: 4 markers returned; verifying alignment before resuming live updates
 *  - lost:       Grace expired, camera disconnected/paused, ambiguous, or failed recovery
 *  - moved:      Physical board or camera movement detected (overlay invalidated)
 *  - invalid:    Calibration or homography invalid
 */
export type ArTraceContinuityState =
  | 'stable'
  | 'occluded'
  | 'recovering'
  | 'holding'
  | 'lost'
  | 'moved'
  | 'invalid';

export interface ArTraceContinuitySnapshot {
  state: ArTraceContinuityState;
  lastTrustedAlignment: BoardAlignmentDiagnostics | null;
  lastTrustedBaseline: BoardPoseBaseline | null;
  lastTrustedAtMs: number | null;
  occlusionStartedAtMs: number | null;
  recoveredAtMs: number | null;
  elapsedOccludedMs: number;
  gracePeriodMs: number;
  visibleMarkerCount: number;
  movementReason: string | null;
  failureReason: string | null;
  /** True ONLY when displaying `lastTrustedAlignment` temporarily is safe. */
  canRenderHeldOverlay: boolean;
}

export interface ArTraceContinuityInput {
  nowMs: number;
  cameraStatus: CameraServiceState['status'];
  isPaused: boolean;
  isCalibrationValid: boolean;
  alignment: BoardAlignmentDiagnostics | null;
  markerCentersPx?: Partial<Record<MarkerCornerId, Point2DPx>> | null;
  visibleMarkerCount?: number;
  hasOrientationAmbiguity?: boolean;
  validationStatus?: AlignmentValidationSession['status'] | null;
  gracePeriodMs?: number;
  movementThresholdMm?: number;
  emergencyMovementThresholdPx?: number;
  rotationThresholdDeg?: number;
}

export type ArTraceStatusLabel =
  | 'Initialising camera'
  | 'Searching for registration markers'
  | 'Aligning'
  | 'Tracking stable'
  | 'Tracking restored'
  | 'Marker temporarily covered — alignment held'
  | 'Tracking lost — reposition the board'
  | 'Tracking lost'
  | 'Board movement detected — recalibration required'
  | 'Board movement detected'
  | 'Calibration unavailable';

export interface ArTraceStatusInfo {
  label: ArTraceStatusLabel;
  detail: string;
  tone: 'neutral' | 'amber' | 'emerald' | 'red';
  /** True when the reference overlay is safe to display (live or safely held). */
  overlayTrusted: boolean;
}

export interface TraceSetupReferenceLike {
  imageUrls: string[];
  originalImageUrl?: string | null;
  viewType?: 'original' | 'breakdown' | 'layers';
  layers?: {
    isSoloMode: boolean;
    activeIndex: number | null;
    timelineProgress: number;
    masks: unknown[];
  } | null;
}

export interface ResolvedTraceReference {
  src: string | null;
  name: string;
  isCumulativeLayerNote: boolean;
}

export type ActiveCameraOwner = 'none' | 'standard-trace' | 'ar-trace' | 'ar-setup';

/**
 * Determine which single view may own the camera at any moment.
 * Enforces strict mutual exclusion between Standard Trace, AR Trace,
 * and Advanced AR Setup.
 */
export function resolveActiveCameraOwner(flags: {
  hasStandardTrace: boolean;
  hasArTrace: boolean;
  hasAdvancedArSetup: boolean;
  isHandingOffToSetup?: boolean;
}): ActiveCameraOwner {
  if (flags.isHandingOffToSetup) return 'none';
  if (flags.hasAdvancedArSetup) return 'ar-setup';
  if (flags.hasArTrace) return 'ar-trace';
  if (flags.hasStandardTrace) return 'standard-trace';
  return 'none';
}

/**
 * Extract the selected reference image URL and friendly display label from
 * the Trace workflow's `TraceSetup` payload without mutating any project field.
 */
export function resolveTraceSetupReferenceImage(
  traceSetup: TraceSetupReferenceLike | null | undefined,
  projectName?: string | null
): ResolvedTraceReference {
  const baseName = projectName?.trim() || 'Project reference';
  if (!traceSetup) {
    return {
      src: null,
      name: baseName,
      isCumulativeLayerNote: false,
    };
  }

  const firstUrl =
    Array.isArray(traceSetup.imageUrls) && typeof traceSetup.imageUrls[0] === 'string'
      ? traceSetup.imageUrls[0].trim()
      : '';
  const fallbackOriginal =
    typeof traceSetup.originalImageUrl === 'string' ? traceSetup.originalImageUrl.trim() : '';

  const src = firstUrl || fallbackOriginal || null;
  const usedOriginalFallback = !firstUrl && Boolean(fallbackOriginal);

  if (usedOriginalFallback || traceSetup.viewType === 'original') {
    return {
      src,
      name: `${baseName} (Original)`,
      isCumulativeLayerNote: false,
    };
  }

  if (traceSetup.viewType === 'breakdown') {
    return {
      src,
      name: `${baseName} (Posterized)`,
      isCumulativeLayerNote: false,
    };
  }

  if (traceSetup.viewType === 'layers') {
    if (traceSetup.layers?.isSoloMode) {
      const layerNum =
        typeof traceSetup.layers.activeIndex === 'number'
          ? traceSetup.layers.activeIndex + 1
          : null;
      return {
        src,
        name: layerNum ? `${baseName} (Layer ${layerNum})` : `${baseName} (Solo layer)`,
        isCumulativeLayerNote: false,
      };
    }

    return {
      src,
      name: `${baseName} (Layer 1 preview)`,
      isCumulativeLayerNote: Array.isArray(traceSetup.imageUrls) && traceSetup.imageUrls.length > 1,
    };
  }

  return {
    src,
    name: baseName,
    isCumulativeLayerNote: false,
  };
}

/**
 * Create a passive board-movement guard session for live AR Trace mode.
 * Reuses the exact `AlignmentValidationSession` state machine so existing
 * physical-mm, emergency-px, rotation, and mirror checks run unchanged.
 */
export function createTraceMovementGuard(options: {
  boardId: string;
  drawingSurface: DrawingSurfaceGeometry;
  paperSurfaceSource: PaperSurfaceSource;
  projectId?: string | null;
  calibrationId?: string | null;
}): AlignmentValidationSession {
  return createAlignmentValidationSession(
    {
      boardId: options.boardId,
      drawingSurface: options.drawingSurface,
      paperSurfaceSource: options.paperSurfaceSource,
      projectId: options.projectId ?? null,
      calibrationId: options.calibrationId ?? null,
      sessionId: `trace-guard-${Date.now().toString(36)}`,
    },
    true
  );
}

/**
 * Synchronize the passive AR Trace board-movement guard against the latest
 * live alignment and marker positions. Delegates directly to
 * `syncValidationSessionWithTracking` (no duplicated movement thresholds).
 */
export function syncTraceMovementGuard(
  session: AlignmentValidationSession,
  input: AlignmentSyncInput
): AlignmentValidationSession {
  return syncValidationSessionWithTracking(session, input);
}

/**
 * Create a clean initial AR Trace occlusion-continuity state.
 */
export function createTraceContinuityState(
  gracePeriodMs: number = DEFAULT_OCCLUSION_GRACE_PERIOD_MS
): ArTraceContinuitySnapshot {
  const safeGrace =
    typeof gracePeriodMs === 'number' && Number.isFinite(gracePeriodMs) && gracePeriodMs >= 0
      ? gracePeriodMs
      : DEFAULT_OCCLUSION_GRACE_PERIOD_MS;
  return {
    state: 'lost',
    lastTrustedAlignment: null,
    lastTrustedBaseline: null,
    lastTrustedAtMs: null,
    occlusionStartedAtMs: null,
    recoveredAtMs: null,
    elapsedOccludedMs: 0,
    gracePeriodMs: safeGrace,
    visibleMarkerCount: 0,
    movementReason: null,
    failureReason: null,
    canRenderHeldOverlay: false,
  };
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

/**
 * Advance the conservative AR Trace tracking-continuity state machine.
 *
 * Design guarantees:
 *  - Never computes a new homography from fewer than 4 markers.
 *  - Reuses existing `detectBoardMovement()` on BOTH partial visible markers (1–3)
 *    during occlusion AND recovered 4-marker frames before resuming live updates.
 *  - Immediately invalidates and clears held projections on confirmed movement,
 *    camera disconnection/pause, invalid calibration, or orientation ambiguity.
 *  - Holds the last trusted projection only within `gracePeriodMs` (default 2000 ms)
 *    and transitions cleanly to `lost` once the grace period expires.
 */
export function updateTraceContinuity(
  prev: ArTraceContinuitySnapshot,
  input: ArTraceContinuityInput
): ArTraceContinuitySnapshot {
  const gracePeriodMs =
    typeof input.gracePeriodMs === 'number' &&
    Number.isFinite(input.gracePeriodMs) &&
    input.gracePeriodMs >= 0
      ? input.gracePeriodMs
      : prev.gracePeriodMs;
  const visibleMarkerCount = countVisibleMarkers(input.markerCentersPx, input.visibleMarkerCount);
  const { nowMs, alignment, markerCentersPx } = input;

  // 1. Calibration invalid — hard stop immediately
  if (!input.isCalibrationValid) {
    return {
      ...createTraceContinuityState(gracePeriodMs),
      state: 'invalid',
      visibleMarkerCount,
      failureReason: 'Calibration is unavailable or invalid.',
    };
  }

  // 2. Confirmed physical movement stays latched until explicit re-lock
  if (input.validationStatus === 'invalidated-board-moved' || prev.state === 'moved') {
    return {
      ...createTraceContinuityState(gracePeriodMs),
      state: 'moved',
      visibleMarkerCount,
      movementReason: prev.movementReason || 'Physical board or camera movement detected.',
      failureReason: prev.movementReason || 'Physical board or camera movement detected.',
    };
  }

  // 3. Camera disconnected / unavailable / paused — never hold overlay
  if (input.cameraStatus !== 'active' || input.isPaused) {
    return {
      ...createTraceContinuityState(gracePeriodMs),
      state: 'lost',
      visibleMarkerCount,
      failureReason: input.isPaused
        ? 'Detection is paused.'
        : 'Camera is disconnected or unavailable.',
    };
  }

  // 4. Orientation ambiguity or conflicting detections — never hold through contradictory geometry
  if (input.hasOrientationAmbiguity || alignment?.status === 'ambiguous') {
    return {
      ...createTraceContinuityState(gracePeriodMs),
      state: 'lost',
      visibleMarkerCount,
      failureReason:
        alignment?.errorMessage || 'Marker orientation is ambiguous; tracking paused for safety.',
    };
  }

  // 5. Partial-marker movement safety check (1–3 visible markers while holding/occluded)
  // Uses baseline's mirrored/rotation metadata so default false/null fields on incomplete
  // `tracking-lost` alignments never trigger false mirror flips.
  if (
    visibleMarkerCount >= 1 &&
    visibleMarkerCount < 4 &&
    prev.lastTrustedBaseline &&
    markerCentersPx &&
    alignment
  ) {
    const partialMovementAlignment: BoardAlignmentDiagnostics = {
      ...alignment,
      mirrored: prev.lastTrustedBaseline.mirrored,
      boardRotationDeg: prev.lastTrustedBaseline.boardRotationDeg,
    };
    const partialCheck = detectBoardMovement(
      prev.lastTrustedBaseline,
      partialMovementAlignment,
      markerCentersPx,
      {
        movementThresholdMm: input.movementThresholdMm,
        emergencyMovementThresholdPx: input.emergencyMovementThresholdPx,
        rotationThresholdDeg: input.rotationThresholdDeg,
      }
    );
    if (partialCheck.moved) {
      return {
        ...createTraceContinuityState(gracePeriodMs),
        state: 'moved',
        visibleMarkerCount,
        movementReason: partialCheck.reason,
        failureReason: partialCheck.reason,
      };
    }
  }

  // 6. All 4 markers visible
  if (visibleMarkerCount === 4 && alignment) {
    if (
      alignment.status === 'correspondence-invalid' ||
      alignment.status === 'homography-invalid' ||
      !alignment.valid ||
      !alignment.boardToImage
    ) {
      return {
        ...createTraceContinuityState(gracePeriodMs),
        state: 'invalid',
        visibleMarkerCount,
        failureReason:
          alignment.errorMessage || 'Computed homography is invalid for the visible markers.',
      };
    }

    // Validate recovered 4-marker alignment against last trusted pose before trusting live updates
    if (prev.lastTrustedBaseline && markerCentersPx) {
      const recoveryCheck = detectBoardMovement(
        prev.lastTrustedBaseline,
        alignment,
        markerCentersPx,
        {
          movementThresholdMm: input.movementThresholdMm,
          emergencyMovementThresholdPx: input.emergencyMovementThresholdPx,
          rotationThresholdDeg: input.rotationThresholdDeg,
        }
      );
      if (recoveryCheck.moved) {
        return {
          ...createTraceContinuityState(gracePeriodMs),
          state: 'moved',
          visibleMarkerCount,
          movementReason: recoveryCheck.reason,
          failureReason: recoveryCheck.reason,
        };
      }
    }

    const wasInterrupted =
      prev.state === 'occluded' || prev.state === 'holding' || prev.state === 'recovering';

    if (alignment.isStableLock) {
      const nextBaseline =
        (markerCentersPx
          ? captureBoardPoseBaseline(markerCentersPx, alignment, new Date(nowMs).toISOString())
          : null) ?? prev.lastTrustedBaseline;
      return {
        state: 'stable',
        lastTrustedAlignment: alignment,
        lastTrustedBaseline: nextBaseline,
        lastTrustedAtMs: nowMs,
        occlusionStartedAtMs: null,
        recoveredAtMs: wasInterrupted ? nowMs : prev.recoveredAtMs,
        elapsedOccludedMs: 0,
        gracePeriodMs,
        visibleMarkerCount,
        movementReason: null,
        failureReason: null,
        canRenderHeldOverlay: false,
      };
    }

    // 4 markers returned and passed movement check, still confirming multi-frame stability lock
    if (prev.lastTrustedAlignment && prev.occlusionStartedAtMs !== null) {
      const elapsedOccludedMs = Math.max(0, nowMs - prev.occlusionStartedAtMs);
      if (elapsedOccludedMs <= gracePeriodMs) {
        return {
          ...prev,
          state: 'recovering',
          elapsedOccludedMs,
          gracePeriodMs,
          visibleMarkerCount,
          movementReason: null,
          failureReason: null,
          canRenderHeldOverlay: true,
        };
      }
      return {
        ...createTraceContinuityState(gracePeriodMs),
        state: 'lost',
        visibleMarkerCount,
        failureReason: 'Tracking did not stabilize before the grace period expired.',
      };
    }

    // Initial acquisition (no prior trusted pose yet)
    return {
      ...prev,
      state: 'lost',
      elapsedOccludedMs: 0,
      gracePeriodMs,
      visibleMarkerCount,
      canRenderHeldOverlay: false,
    };
  }

  // 7. Incomplete marker detection (< 4 markers): hold last trusted pose strictly within grace period
  const canHold =
    prev.lastTrustedAlignment != null &&
    (prev.state === 'stable' ||
      prev.state === 'occluded' ||
      prev.state === 'holding' ||
      prev.state === 'recovering');

  if (canHold) {
    const occlusionStartedAtMs = prev.occlusionStartedAtMs ?? nowMs;
    const elapsedOccludedMs = Math.max(0, nowMs - occlusionStartedAtMs);
    if (elapsedOccludedMs <= gracePeriodMs) {
      return {
        ...prev,
        state: visibleMarkerCount >= 1 ? 'occluded' : 'holding',
        occlusionStartedAtMs,
        elapsedOccludedMs,
        gracePeriodMs,
        visibleMarkerCount,
        movementReason: null,
        failureReason: null,
        canRenderHeldOverlay: true,
      };
    }

    // Grace period expired — clear last trusted projection and warn artist
    return {
      ...createTraceContinuityState(gracePeriodMs),
      state: 'lost',
      visibleMarkerCount,
      elapsedOccludedMs,
      failureReason: 'Tracking lost beyond the temporary occlusion grace period.',
    };
  }

  return {
    ...createTraceContinuityState(gracePeriodMs),
    state: 'lost',
    visibleMarkerCount,
  };
}

/**
 * Compute plain-language, artist-friendly AR Trace tracking status metadata.
 */
export function getArTraceStatusInfo(params: {
  cameraStatus: CameraServiceState['status'];
  cameraErrorMessage?: string | null;
  isPaused: boolean;
  isCalibrationValid: boolean;
  calibrationUnavailableMessage?: string | null;
  alignment: BoardAlignmentDiagnostics | null;
  trackingState: ReferenceOverlayTrackingState;
  detectedCornerCount?: number;
  markerCentersPx?: Partial<Record<'TL' | 'TR' | 'BR' | 'BL', Point2DPx>> | null;
  continuity?: ArTraceContinuitySnapshot | null;
  nowMs?: number;
}): ArTraceStatusInfo {
  if (!params.isCalibrationValid || params.continuity?.state === 'invalid') {
    return {
      label: 'Calibration unavailable',
      detail:
        params.calibrationUnavailableMessage ||
        params.continuity?.failureReason ||
        'Open Advanced AR Setup to restore a valid physical board calibration.',
      tone: 'red',
      overlayTrusted: false,
    };
  }

  if (
    params.cameraStatus === 'idle' ||
    params.cameraStatus === 'waiting-for-permission'
  ) {
    return {
      label: 'Initialising camera',
      detail: 'Starting overhead camera feed for registration marker tracking.',
      tone: 'amber',
      overlayTrusted: false,
    };
  }

  if (
    params.cameraStatus === 'permission-denied' ||
    params.cameraStatus === 'unavailable' ||
    params.cameraStatus === 'disconnected' ||
    params.cameraStatus === 'error'
  ) {
    return {
      label: 'Tracking lost',
      detail:
        params.cameraErrorMessage ||
        'Overhead camera is unavailable. Reconnect or check camera permissions.',
      tone: 'red',
      overlayTrusted: false,
    };
  }

  if (params.isPaused) {
    return {
      label: 'Tracking lost',
      detail: 'Detection is paused. Resume detection to align the reference image.',
      tone: 'neutral',
      overlayTrusted: false,
    };
  }

  if (
    params.trackingState === 'invalidated-board-moved' ||
    params.continuity?.state === 'moved'
  ) {
    return {
      label: 'Board movement detected — recalibration required',
      detail:
        params.continuity?.movementReason ||
        'The board or camera shifted. Overlay hidden — keep the board steady and tap Re-lock Alignment.',
      tone: 'red',
      overlayTrusted: false,
    };
  }

  if (params.continuity) {
    const c = params.continuity;
    if (c.state === 'occluded' || c.state === 'holding' || c.state === 'recovering') {
      return {
        label: 'Marker temporarily covered — alignment held',
        detail:
          c.state === 'recovering'
            ? 'Markers visible again — verifying alignment before resuming live tracking.'
            : 'Keeping the last trusted alignment briefly while your hand covers a marker.',
        tone: 'amber',
        overlayTrusted: true,
      };
    }

    if (c.state === 'stable' && params.trackingState === 'aligned') {
      const now = params.nowMs ?? Date.now();
      const justRecovered =
        c.recoveredAtMs !== null && now - c.recoveredAtMs <= DEFAULT_RECOVERY_BANNER_DURATION_MS;
      return {
        label: justRecovered ? 'Tracking restored' : 'Tracking stable',
        detail: justRecovered
          ? 'All four markers verified and live alignment resumed.'
          : 'All four markers are locked and the reference overlay is aligned to your paper.',
        tone: 'emerald',
        overlayTrusted: true,
      };
    }

    if (c.state === 'lost' && c.failureReason) {
      return {
        label: 'Tracking lost — reposition the board',
        detail: c.failureReason,
        tone: 'amber',
        overlayTrusted: false,
      };
    }
  }

  if (
    params.trackingState === 'aligned' &&
    params.alignment?.valid &&
    params.alignment.isStableLock
  ) {
    return {
      label: 'Tracking stable',
      detail: 'All four markers are locked and the reference overlay is aligned to your paper.',
      tone: 'emerald',
      overlayTrusted: true,
    };
  }

  if (params.trackingState === 'acquiring' || params.trackingState === 'holding') {
    return {
      label: 'Aligning',
      detail:
        params.trackingState === 'acquiring'
          ? 'Four markers seen — confirming stable pose before showing the reference.'
          : 'Confirming marker stability before showing the reference.',
      tone: 'amber',
      overlayTrusted: false,
    };
  }

  if (params.trackingState === 'occluded' || params.trackingState === 'recovering') {
    return {
      label: 'Marker temporarily covered — alignment held',
      detail: 'Keeping the last trusted alignment briefly while markers are covered.',
      tone: 'amber',
      overlayTrusted: true,
    };
  }

  if (params.trackingState === 'ambiguous') {
    return {
      label: 'Tracking lost — reposition the board',
      detail: 'Marker orientation is ambiguous. Keep the board flat under the camera.',
      tone: 'amber',
      overlayTrusted: false,
    };
  }

  if (
    params.trackingState === 'correspondence-invalid' ||
    params.trackingState === 'homography-invalid'
  ) {
    return {
      label: 'Tracking lost — reposition the board',
      detail: 'Could not compute a reliable alignment from the visible markers.',
      tone: 'amber',
      overlayTrusted: false,
    };
  }

  const count = params.detectedCornerCount ?? 0;
  if (count === 0) {
    return {
      label: 'Searching for registration markers',
      detail: 'Position all four printed corner markers inside the camera view.',
      tone: 'amber',
      overlayTrusted: false,
    };
  }

  return {
    label: 'Tracking lost',
    detail: `Only ${count} of 4 markers visible — show all four corners to restore alignment.`,
    tone: 'amber',
    overlayTrusted: false,
  };
}
