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
  createAlignmentValidationSession,
  syncValidationSessionWithTracking,
} from './alignmentValidationService';
import type {
  AlignmentSyncInput,
  AlignmentValidationSession,
} from './alignmentValidationTypes';
import type { CameraServiceState, Point2DPx } from './cameraTypes';
import type { BoardAlignmentDiagnostics, PaperSurfaceSource } from './homographyTypes';
import type { ReferenceOverlayTrackingState } from './referenceOverlayTypes';
import type { DrawingSurfaceGeometry } from './types';

export type ArTracePresentationMode = 'setup' | 'trace';

export type ArTraceStatusLabel =
  | 'Initialising camera'
  | 'Searching for registration markers'
  | 'Aligning'
  | 'Tracking stable'
  | 'Tracking lost'
  | 'Board movement detected'
  | 'Calibration unavailable';

export interface ArTraceStatusInfo {
  label: ArTraceStatusLabel;
  detail: string;
  tone: 'neutral' | 'amber' | 'emerald' | 'red';
  /** True when the reference overlay is safe to display. */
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
}): ArTraceStatusInfo {
  if (!params.isCalibrationValid) {
    return {
      label: 'Calibration unavailable',
      detail:
        params.calibrationUnavailableMessage ||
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

  if (params.trackingState === 'invalidated-board-moved') {
    return {
      label: 'Board movement detected',
      detail:
        'The board or camera shifted. Overlay hidden — keep the board steady and tap Re-lock Alignment.',
      tone: 'red',
      overlayTrusted: false,
    };
  }

  if (params.trackingState === 'aligned' && params.alignment?.valid && params.alignment.isStableLock) {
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
        params.trackingState === 'holding'
          ? 'A marker briefly dropped out — reference hidden until all four lock again.'
          : 'Four markers seen — confirming stable pose before showing the reference.',
      tone: 'amber',
      overlayTrusted: false,
    };
  }

  if (params.trackingState === 'ambiguous') {
    return {
      label: 'Tracking lost',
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
      label: 'Tracking lost',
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
