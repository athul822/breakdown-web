/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Shared TypeScript contracts for Stage 2A fixed overhead camera access
 * and real-time ArUco registration board detection.
 */

import { ArucoDictionaryId, MarkerCornerId } from './types';

// ---------------------------------------------------------------------------
// Camera Lifecycle Types
// ---------------------------------------------------------------------------

export interface Point2DPx {
  x: number;
  y: number;
}

export interface CameraDeviceInfo {
  deviceId: string;
  label: string;
  groupId?: string;
}

export type CameraLifecycleStatus =
  | 'idle'
  | 'waiting-for-permission'
  | 'active'
  | 'permission-denied'
  | 'unavailable'
  | 'disconnected'
  | 'error';

export type CameraErrorCode =
  | 'NOT_SUPPORTED'
  | 'PERMISSION_DENIED'
  | 'DEVICE_NOT_FOUND'
  | 'DEVICE_IN_USE'
  | 'OVERCONSTRAINED'
  | 'DISCONNECTED'
  | 'UNKNOWN';

export interface CameraServiceError {
  code: CameraErrorCode;
  message: string;
  rawName?: string;
}

export interface CameraResolution {
  width: number;
  height: number;
}

export interface CameraServiceState {
  status: CameraLifecycleStatus;
  devices: CameraDeviceInfo[];
  activeDeviceId: string | null;
  activeDeviceLabel: string | null;
  stream: MediaStream | null;
  resolution: CameraResolution | null;
  error: CameraServiceError | null;
}

export interface CameraStartOptions {
  /** Preferred camera deviceId. When omitted, the browser picks the default camera. */
  deviceId?: string | null;
  /** Ideal video width requested from getUserMedia (default 1280). */
  idealWidth?: number;
  /** Ideal video height requested from getUserMedia (default 720). */
  idealHeight?: number;
}

// ---------------------------------------------------------------------------
// Raw Detector Output Types
// ---------------------------------------------------------------------------

export interface RawDetectedMarker {
  id: number;
  /**
   * Corner coordinates in native camera-image pixel space: [TL, TR, BR, BL].
   * For mirrored detections, X coordinates are reflected back into the original
   * camera image and corners are reordered via [1, 0, 3, 2].
   */
  corners: [Point2DPx, Point2DPx, Point2DPx, Point2DPx];
  /** Hamming distance returned by js-aruco2 (0 = exact bit match). */
  hammingDistance: number;
  /** True when the marker pattern matched on a horizontally mirrored frame. */
  mirrored: boolean;
}

export interface CameraTrackMetadata {
  label: string | null;
  deviceId: string | null;
  width: number | null;
  height: number | null;
  /** Frame rate reported by MediaStreamTrack.getSettings() (NOT measured capture FPS). */
  reportedFrameRate: number | null;
  facingMode: string | null;
}

export type DetectionPassSelection = 'normal' | 'mirrored' | 'conflict' | 'none';

export interface RawDetectionFrameOutput {
  markers: RawDetectedMarker[];
  usedMirrorPass: boolean;
  /** Which detection pass supplied the returned markers. */
  selectedPass?: DetectionPassSelection;
  processingMs: number;
  /** Non-null when normal and mirrored passes produced equally strong contradictory matches. */
  passConflict?: string | null;
  error?: string;
}

/**
 * Swappable low-level ArUco frame detection backend.
 * Allows running js-aruco2 inside a Web Worker in the browser and directly
 * via Node `AR.Detector` in automated test suites.
 */
export interface FrameDetectorBackend {
  detectFrame(params: {
    width: number;
    height: number;
    data: Uint8ClampedArray;
    dictionaryId: ArucoDictionaryId;
    maxHammingDistance: number;
    expectedIds: number[];
    enableMirrorFallback: boolean;
  }): Promise<RawDetectionFrameOutput> | RawDetectionFrameOutput;
  dispose(): void;
}

// ---------------------------------------------------------------------------
// Board Matching & Recognition Types
// ---------------------------------------------------------------------------

export interface MatchedBoardMarker {
  /** Numeric ArUco marker ID. */
  id: number;
  /** Semantic corner slot from the saved `ArRegistrationBoard` (never detection index order). */
  corner: MarkerCornerId;
  /** Human-readable corner label (e.g. "Top-Left"). */
  label: string;
  /** Four marker corners in native camera video pixels: [marker TL, TR, BR, BL]. */
  corners: [Point2DPx, Point2DPx, Point2DPx, Point2DPx];
  /** Centroid of the four marker corners in native camera video pixels. */
  center: Point2DPx;
  /** Continuous clockwise angle of marker top edge (TL->TR) in image space, [0, 360). */
  rotationDeg: number;
  /** Nearest 90° clockwise quarter-turn step (0 = 0°, 1 = 90°, 2 = 180°, 3 = 270°). */
  rotationQuarterTurns: 0 | 1 | 2 | 3;
  /** Hamming bit distance from exact dictionary code (0 = exact). */
  hammingDistance: number;
  /** True when matched in a horizontally mirrored camera feed. */
  mirrored: boolean;
}

export interface MissingBoardMarker {
  id: number;
  corner: MarkerCornerId;
  label: string;
}

export interface UnknownDetectedMarker {
  id: number;
  corners: [Point2DPx, Point2DPx, Point2DPx, Point2DPx];
  center: Point2DPx;
  rotationDeg: number;
  rotationQuarterTurns: 0 | 1 | 2 | 3;
  hammingDistance: number;
  mirrored: boolean;
}

export type BoardOrientationStatus =
  | 'incomplete'
  | 'normal'
  | 'mirrored'
  | 'ambiguous';

export type BoardDetectionStatus =
  | 'searching'
  | 'board-not-recognised'
  | 'detecting-markers'
  | 'three-of-four'
  | 'four-detected'
  | 'board-recognised'
  | 'board-orientation-ambiguous';

export type StabilityState = 'idle' | 'acquiring' | 'stable' | 'holding' | 'lost';

export interface BoardOrientationAnalysis {
  orientationStatus: BoardOrientationStatus;
  /** Winding of the quad formed by marker centers TL -> TR -> BR -> BL in image space. */
  quadWinding: 'cw' | 'ccw' | 'degenerate' | 'none';
  /** Signed polygon area (px^2) of TL -> TR -> BR -> BL (+ = CW, - = CCW in image space). */
  signedAreaPx2: number;
  /** Estimated board rotation in degrees [0, 360) from center(TL) -> center(TR). */
  boardRotationDeg: number | null;
  /** True when the image appears horizontally mirrored relative to physical board layout. */
  isMirrored: boolean;
  /** Human-readable explanation when orientation is ambiguous. */
  ambiguityReason: string | null;
}

export interface BoardDetectionStabilityConfig {
  /** Consecutive valid, non-ambiguous 4-marker frames required to confirm board recognition. */
  requiredConsecutiveFrames: number;
  /** Consecutive missed/invalid frames allowed before dropping a confirmed recognition lock. */
  maxMissedFramesBeforeLost: number;
  /** Sliding window length used to calculate stability ratio (0..1). */
  windowSize: number;
}

export interface BoardDetectionStabilitySnapshot {
  stabilityState: StabilityState;
  consecutiveValidFrames: number;
  consecutiveInvalidFrames: number;
  requiredConsecutiveFrames: number;
  maxMissedFramesBeforeLost: number;
  /** Progress toward initial recognition lock (0..1). */
  lockProgress: number;
  /** Fraction of recent window frames that had a valid, non-ambiguous 4-marker match (0..1). */
  stabilityRatio: number;
  isStable: boolean;
}

export interface BoardDetectionResult {
  boardId: string;
  boardName: string;
  dictionary: ArucoDictionaryId;
  /** Frame dimensions in native camera video pixels. */
  frameWidth: number;
  frameHeight: number;
  /** Working frame dimensions fed to js-aruco2 before scaling corners back to native video pixels. */
  processingFrameWidth?: number;
  processingFrameHeight?: number;
  /** Scale factor applied to map detector X coordinates to native video pixels (frameWidth / processingFrameWidth). */
  detectionScaleX?: number;
  /** Scale factor applied to map detector Y coordinates to native video pixels (frameHeight / processingFrameHeight). */
  detectionScaleY?: number;
  /** Markers matched to the selected saved board's IDs and semantic corners. */
  detectedMarkers: MatchedBoardMarker[];
  /** Selected board markers not currently detected. */
  missingMarkers: MissingBoardMarker[];
  /** Detected markers whose IDs do not belong to the selected board. */
  unknownMarkers: UnknownDetectedMarker[];
  /** Orientation verification result when matching corners are evaluated. */
  orientation: BoardOrientationAnalysis;
  /** Single-frame raw status before stability hysteresis is applied. */
  frameStatus: BoardDetectionStatus;
  /** Stabilised status used by the UI to avoid flickering between recognised/unrecognised. */
  detectionStatus: BoardDetectionStatus;
  /** Stability tracker snapshot for indicator UI. */
  stability: BoardDetectionStabilitySnapshot;
  /** ISO-8601 timestamp of this detection pass. */
  detectedAt: string;
  /** ISO-8601 timestamp of the most recent pass where all 4 board markers were validly seen. */
  lastDetectedAt: string | null;
  /** Processing duration for the marker detection pass in milliseconds. */
  processingMs: number;
  /** True when the detector ran the horizontally mirrored fallback pass. */
  usedMirrorPass: boolean;
  /** Which pass supplied the matched/returned markers ('normal' | 'mirrored' | 'conflict' | 'none'). */
  selectedPass?: DetectionPassSelection;
  /** Non-null when normal and mirrored passes produced equally strong contradictory matches. */
  passConflict?: string | null;
  /** Non-fatal frame error message if the detector encountered a transient failure. */
  error?: string;
}

export interface DetectionLoopConfig {
  /** Target detection rate in frames per second (default 10 FPS). */
  targetFps: number;
  /** Maximum working width for detection downscaling (default 960 px). */
  maxDetectionWidth: number;
  /** Allow automatic fallback pass on horizontally mirrored frames (default true). */
  enableMirrorFallback: boolean;
  /** Stability threshold configuration. */
  stability: BoardDetectionStabilityConfig;
}
