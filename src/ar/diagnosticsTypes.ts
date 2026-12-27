/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * TypeScript schema for Stage 2A.2 AR Detection Diagnostics & Export.
 *
 * Stores ONLY structured numeric/text detection measurements — never video,
 * camera frames, image blobs, or base64 image data.
 *
 * Corner coordinate convention:
 *   All exported marker corners preserve the Stage 2A.1 native camera-image
 *   order `[TL, TR, BR, BL]` in original video pixel coordinates (+X right,
 *   +Y down), NOT CSS preview coordinates.
 */

import {
  BoardDetectionStatus,
  BoardOrientationStatus,
  DetectionPassSelection,
  Point2DPx,
  StabilityState,
} from './cameraTypes';
import { ArucoDictionaryId, MarkerCornerId, RegistrationLayoutMode } from './types';

export const DIAGNOSTIC_SCHEMA_VERSION = '1.0';
export const DIAGNOSTIC_CORNER_ORDER: readonly MarkerCornerId[] = ['TL', 'TR', 'BR', 'BL'];

export type DiagnosticRecordingState = 'idle' | 'recording' | 'stopped';

export type DiagnosticStopReason =
  | 'manual'
  | 'max-frames'
  | 'max-duration'
  | 'board-changed'
  | null;

export const DIAGNOSTIC_TEST_LABELS = [
  'Normal overhead position',
  '90-degree rotation',
  '180-degree rotation',
  '270-degree rotation',
  'Camera angle test',
  'Distance test',
  'Normal lighting',
  'Low lighting',
  'Bright lighting',
  'Partial obstruction',
  'Stationary stability test',
  'Custom note',
] as const;

export type DiagnosticTestLabel = (typeof DIAGNOSTIC_TEST_LABELS)[number];

export interface DiagnosticRecordingConfig {
  /** Maximum number of detection frames retained before recording stops safely. */
  maxFrames: number;
  /** Maximum recording duration in milliseconds before recording stops safely. */
  maxDurationMs: number;
  /** Interval in milliseconds for refreshing the compact UI summary while recording. */
  uiUpdateIntervalMs: number;
}

export interface DiagnosticApplicationMetadata {
  name: string;
  version: string | null;
  gitCommit: string | null;
  gitCommitNote: string;
  userAgent: string | null;
  stage: string;
}

export interface DiagnosticCameraInitError {
  timestamp: string;
  code: string;
  message: string;
  rawName?: string;
}

export interface DiagnosticCameraMetadataInput {
  label?: string | null;
  deviceId?: string | null;
  videoWidth?: number | null;
  videoHeight?: number | null;
  processingWidth?: number | null;
  processingHeight?: number | null;
  reportedFrameRate?: number | null;
  facingMode?: string | null;
  mirroredStateObserved?: boolean | null;
  targetDetectionFps?: number | null;
  maxDetectionWidth?: number | null;
  enableMirrorFallback?: boolean | null;
}

export interface DiagnosticCameraReport {
  label: string | null;
  /** True if a deviceId was present at runtime; raw deviceId is intentionally omitted for privacy. */
  deviceIdAvailable: boolean;
  /** Non-reversible short identifier hash (never the raw browser deviceId). */
  deviceIdAnonymized: string | null;
  videoWidth: number | null;
  videoHeight: number | null;
  processingWidth: number | null;
  processingHeight: number | null;
  scaleX: number | null;
  scaleY: number | null;
  /** Frame rate reported by MediaStreamTrack.getSettings(); NOT measured capture FPS. */
  reportedFrameRate: number | null;
  reportedFrameRateNote: string;
  facingMode: string | null;
  /** Observed mirror state across recorded complete detections (null if never established). */
  mirroredStateObserved: 'normal' | 'mirrored' | 'mixed' | null;
  targetDetectionFps: number | null;
  maxDetectionWidth: number | null;
  enableMirrorFallback: boolean | null;
  initializationErrors: DiagnosticCameraInitError[];
  unavailableFields: string[];
}

export interface DiagnosticBoardReport {
  boardId: string;
  name: string;
  dictionary: ArucoDictionaryId;
  boardSchemaVersion: number;
  layoutVersion: string;
  layoutMode: RegistrationLayoutMode;
  markerOuterSizeMm: number;
  quietZoneMm: number;
  expectedMarkers: Array<{
    id: number;
    corner: MarkerCornerId;
    label: string;
  }>;
  coordinateConvention: {
    space: 'native-camera-image-pixels';
    origin: 'top-left';
    xAxis: 'right';
    yAxis: 'down';
    cornerOrder: ['TL', 'TR', 'BR', 'BL'];
    note: string;
  };
}

export interface DiagnosticSessionInfo {
  sessionId: string;
  recordingState: DiagnosticRecordingState;
  stopReason: DiagnosticStopReason;
  startedAt: string | null;
  endedAt: string | null;
  durationMs: number;
  totalFramesRecorded: number;
  limitConfig: {
    maxFrames: number;
    maxDurationMs: number;
  };
  limitReached: boolean;
}

export interface DiagnosticRecordedMarker {
  id: number;
  isExpected: boolean;
  /** Semantic corner slot from the saved board, or null for unexpected markers. */
  corner: MarkerCornerId | null;
  /** Four corners in native camera-image pixels ordered [TL, TR, BR, BL]. */
  corners: [Point2DPx, Point2DPx, Point2DPx, Point2DPx];
  center: Point2DPx;
  rotationDeg: number;
  rotationQuarterTurns: 0 | 1 | 2 | 3;
  hammingDistance: number;
  mirrored: boolean;
}

export interface DiagnosticFrameRecord {
  frameSeq: number;
  timestamp: string;
  elapsedMs: number;
  processingMs: number;
  frameWidth: number;
  frameHeight: number;
  processingWidth: number | null;
  processingHeight: number | null;
  scaleX: number | null;
  scaleY: number | null;
  detectedMarkerIds: number[];
  expectedMarkerIds: number[];
  missingExpectedMarkerIds: number[];
  unexpectedMarkerIds: number[];
  expectedMarkerCount: number;
  allExpectedDetected: boolean;
  boardOrientation: BoardOrientationStatus;
  boardRotationDeg: number | null;
  quadWinding: 'cw' | 'ccw' | 'degenerate' | 'none';
  orientationAmbiguous: boolean;
  ambiguityReason: string | null;
  selectedPass: DetectionPassSelection | null;
  usedMirrorPass: boolean;
  passConflict: string | null;
  detectionStatus: BoardDetectionStatus;
  frameStatus: BoardDetectionStatus;
  stabilityState: StabilityState;
  error: string | null;
  markers: DiagnosticRecordedMarker[];
}

export interface DiagnosticCornerStdDev {
  cornerIndex: 0 | 1 | 2 | 3;
  cornerName: MarkerCornerId;
  stdDevXPx: number;
  stdDevYPx: number;
  radialStdDevPx: number;
}

export interface DiagnosticMarkerStats {
  id: number;
  corner: MarkerCornerId;
  label: string;
  detectionCount: number;
  totalFrames: number;
  detectionPercentage: number | null;
  /** Consecutive detection streak active at the end of recording. */
  endingConsecutiveStreak: number;
  longestConsecutiveStreak: number;
  missingFrames: number;
  avgCenterPx: Point2DPx | null;
  /** Rotation-invariant mean opposite-edge width: ((|TR-TL| + |BR-BL|) / 2) averaged over detected frames. */
  avgWidthPx: number | null;
  /** Rotation-invariant mean opposite-edge height: ((|BR-TR| + |BL-TL|) / 2) averaged over detected frames. */
  avgHeightPx: number | null;
  minWidthPx: number | null;
  maxWidthPx: number | null;
  minHeightPx: number | null;
  maxHeightPx: number | null;
  /** Mean corner Euclidean displacement between consecutive frames (frameSeq === prevSeq + 1). */
  avgCornerDisplacementPx: number | null;
  /** Mean across the 4 corners of radial RMS distance from each corner's mean position (detected frames only). */
  cornerPositionStdDevPx: number | null;
  cornerStdDevDetail: DiagnosticCornerStdDev[] | null;
  /** Max single-corner Euclidean displacement between consecutive frames (frameSeq === prevSeq + 1). */
  maxCornerDisplacementPx: number | null;
  consecutivePairCount: number;
  nonConsecutiveGaps: number;
  measurementNotes: string;
}

export interface DiagnosticLatencyStats {
  count: number;
  minMs: number | null;
  avgMs: number | null;
  medianMs: number | null;
  p95Ms: number | null;
  maxMs: number | null;
}

export interface DiagnosticBoardCenterMovement {
  sampleCount: number;
  meanCenterPx: Point2DPx;
  avgDisplacementFromMeanPx: number;
  maxDisplacementFromMeanPx: number;
  stdDevPx: number;
  pathLengthPx: number;
  note: string;
}

export interface DiagnosticSummaryStats {
  totalFrames: number;
  completeBoardFrames: number;
  partialDetectionFrames: number;
  noDetectionFrames: number;
  ambiguousFrames: number;
  errorFrames: number;
  framesWithUnexpectedMarkers: number;
  completeDetectionPercentage: number | null;
  partialDetectionPercentage: number | null;
  noDetectionPercentage: number | null;
  processingLatency: DiagnosticLatencyStats;
  /** Detection callbacks per second over the recording duration; NOT camera capture FPS. */
  measuredDetectionCallbackRateHz: number | null;
  detectionRateNote: string;
  longestCompleteBoardStreak: number;
  averageCornerJitterPx: number | null;
  maxCornerJitterPx: number | null;
  boardCenterMovement: DiagnosticBoardCenterMovement | null;
  passSelectionCounts: {
    normal: number;
    mirrored: number;
    conflict: number;
    none: number;
    unknown: number;
  };
}

export interface DiagnosticAnnotation {
  id: string;
  timestamp: string;
  elapsedMs: number;
  label: DiagnosticTestLabel;
  note: string | null;
  detectedMarkerIds: number[];
  missingExpectedMarkerIds: number[];
  boardOrientation: BoardOrientationStatus | null;
  boardRotationDeg: number | null;
  detectionStatus: BoardDetectionStatus | null;
}

export interface DiagnosticErrorEntry {
  timestamp: string;
  source: 'camera' | 'detector' | 'recorder';
  frameSeq: number | null;
  code?: string;
  message: string;
}

export interface DiagnosticReport {
  humanReadableSummary: string;
  schemaVersion: string;
  session: DiagnosticSessionInfo;
  application: DiagnosticApplicationMetadata;
  board: DiagnosticBoardReport;
  camera: DiagnosticCameraReport;
  summary: DiagnosticSummaryStats;
  markerStatistics: DiagnosticMarkerStats[];
  annotations: DiagnosticAnnotation[];
  frames: DiagnosticFrameRecord[];
  warnings: string[];
  errors: DiagnosticErrorEntry[];
}

export interface DiagnosticLiveSummary {
  recordingState: DiagnosticRecordingState;
  stopReason: DiagnosticStopReason;
  elapsedMs: number;
  limitReached: boolean;
  maxFrames: number;
  maxDurationMs: number;
  totalFrames: number;
  completeFrames: number;
  partialFrames: number;
  noDetectionFrames: number;
  ambiguousFrames: number;
  errorFrames: number;
  currentDetectedIds: number[];
  currentMissingIds: number[];
  currentUnexpectedIds: number[];
  currentOrientation: BoardOrientationStatus | null;
  currentBoardRotationDeg: number | null;
  currentProcessingMs: number | null;
  currentStabilityState: StabilityState | null;
  currentDetectionStatus: BoardDetectionStatus | null;
  currentSelectedPass: DetectionPassSelection | null;
  annotationCount: number;
  lastWarning: string | null;
}
