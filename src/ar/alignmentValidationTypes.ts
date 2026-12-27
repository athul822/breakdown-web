/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * TypeScript contracts for Stage 2B.1.1 Physical Alignment Accuracy Validation.
 *
 * Strictly scoped to independent measurement of physical target alignment error
 * using nine known crosshair targets printed on the configured drawing surface.
 * Does NOT alter the homography solver, marker detection pipeline, or store
 * camera images/videos.
 */

import { Point2DPx } from './cameraTypes';
import {
  BoardAlignmentDiagnostics,
  BoardAlignmentStatus,
  LeaveOneMarkerOutValidation,
  Matrix3x3,
  PaperSurfaceSource,
  ReprojectionErrorStats,
} from './homographyTypes';
import { DrawingSurfaceGeometry, MarkerCornerId, Point2DMm } from './types';

export type ValidationTargetId =
  | 'TL'
  | 'TC'
  | 'TR'
  | 'ML'
  | 'C'
  | 'MR'
  | 'BL'
  | 'BC'
  | 'BR';

export interface ValidationTargetFraction {
  id: ValidationTargetId;
  label: string;
  shortLabel: string;
  row: 0 | 1 | 2;
  col: 0 | 1 | 2;
  /** Horizontal fraction of drawing surface width [0..1]. */
  fracX: number;
  /** Vertical fraction of drawing surface height [0..1]. */
  fracY: number;
}

export interface ValidationTargetDefinition extends ValidationTargetFraction {
  /** Target position relative to drawing paper top-left corner (mm). */
  paperMm: Point2DMm;
  /** Target position in the physical registration board coordinate frame (mm). */
  boardMm: Point2DMm;
}

export interface ValidationTargetMeasurement {
  targetId: ValidationTargetId;
  label: string;
  fracX: number;
  fracY: number;
  /** Known physical position on the drawing surface (mm). */
  expectedPaperMm: Point2DMm;
  /** Known physical position in board coordinates (mm). */
  expectedBoardMm: Point2DMm;
  /** Forward homography prediction in native camera-image pixels. */
  predictedImagePx: Point2DPx;
  /** User-tapped printed target centre in native camera-image pixels. */
  observedImagePx: Point2DPx;
  /** Inverse-homography recovered physical coordinate on the board (mm). */
  recoveredBoardMm: Point2DMm;
  /** Inverse-homography recovered physical coordinate relative to paper TL (mm). */
  recoveredPaperMm: Point2DMm;
  /** Horizontal physical error: recoveredBoardMm.xMm - expectedBoardMm.xMm (mm). */
  dxMm: number;
  /** Vertical physical error: recoveredBoardMm.yMm - expectedBoardMm.yMm (mm). */
  dyMm: number;
  /** Euclidean physical alignment error in mm (computed via inverse homography, never constant px/mm). */
  errorMm: number;
  /** Horizontal camera-image error: observedImagePx.x - predictedImagePx.x (px). */
  dxPx: number;
  /** Vertical camera-image error: observedImagePx.y - predictedImagePx.y (px). */
  dyPx: number;
  /** Euclidean camera-image error in native video pixels. */
  errorPx: number;
  /** Board alignment metadata at the exact moment this measurement was recorded. */
  conditionRatio: number | null;
  boardRotationDeg: number | null;
  mirrored: boolean | null;
  measuredAt: string;
  /** 0 on initial capture; increments each time the target is explicitly retaken. */
  retakeCount: number;
}

export interface AlignmentValidationStats {
  completedCount: number;
  totalTargets: 9;
  isComplete: boolean;
  meanErrorMm: number | null;
  rmsErrorMm: number | null;
  maxErrorMm: number | null;
  minErrorMm: number | null;
  meanErrorPx: number | null;
  rmsErrorPx: number | null;
  maxErrorPx: number | null;
  minErrorPx: number | null;
  maxErrorTargetId: ValidationTargetId | null;
  minErrorTargetId: ValidationTargetId | null;
}

export type AlignmentValidationStatus =
  | 'idle'
  | 'active'
  | 'paused-tracking-lost'
  | 'invalidated-board-moved'
  | 'complete';

export type BoardMovementTrigger =
  | 'none'
  | 'physical-mm'
  | 'emergency-px'
  | 'rotation-deg'
  | 'mirror-changed';

export interface BoardMovementCheckResult {
  moved: boolean;
  trigger: BoardMovementTrigger;
  reason: string | null;
  /** Maximum physical marker-center displacement relative to baseline pose (mm). */
  maxShiftMm: number | null;
  /** Per-marker physical displacement relative to baseline pose (mm). */
  perMarkerShiftMm: Partial<Record<MarkerCornerId, number>>;
  /** Maximum image-space marker-center displacement relative to baseline pose (native px). */
  maxShiftPx: number;
  /** Board rotation delta relative to baseline pose (degrees). */
  rotationShiftDeg: number | null;
  /** Provisional physical movement threshold applied (mm). */
  physicalThresholdMm: number;
  /** Emergency pixel jump threshold applied (native px). */
  emergencyPixelThresholdPx: number;
  /** Rotation threshold applied (degrees). */
  rotationThresholdDeg: number;
}

export interface BoardPoseBaseline {
  /** Native camera-image coordinates of the four matched board marker centers. */
  markerCentersPx: Record<MarkerCornerId, Point2DPx>;
  /** Baseline inverse homography mapping native camera px -> physical board mm. */
  imageToBoard: Matrix3x3 | null;
  /** Baseline physical coordinates of the four marker centers recovered via baseline inverse homography (mm). */
  markerBoardMm: Record<MarkerCornerId, Point2DMm> | null;
  mirrored: boolean | null;
  boardRotationDeg: number | null;
  capturedAt: string;
}

export interface ValidationHomographySnapshot {
  status: BoardAlignmentStatus;
  conditionRatio: number | null;
  fitError: ReprojectionErrorStats | null;
  leaveOneMarkerOut: LeaveOneMarkerOutValidation | null;
  centerFitToCornersError: ReprojectionErrorStats | null;
  mirrored: boolean | null;
  boardRotationDeg: number | null;
  capturedAt: string;
}

export interface AlignmentValidationSession {
  sessionId: string;
  boardId: string;
  projectId: string | null;
  calibrationId: string | null;
  drawingSurface: DrawingSurfaceGeometry;
  paperSurfaceSource: PaperSurfaceSource;
  targets: ValidationTargetDefinition[];
  measurements: Partial<Record<ValidationTargetId, ValidationTargetMeasurement>>;
  activeTargetId: ValidationTargetId | null;
  status: AlignmentValidationStatus;
  pauseReason: string | null;
  invalidationReason: string | null;
  baselinePose: BoardPoseBaseline | null;
  lastMovementCheck: BoardMovementCheckResult | null;
  /** Peak physical marker displacement observed during this session (mm). */
  peakMovementMm: number | null;
  /** Peak pixel marker displacement observed during this session (native px). */
  peakMovementPx: number | null;
  /** Count of previously recorded measurements cleared when board movement invalidated the session. */
  invalidatedMeasurementCount: number;
  latestHomographySnapshot: ValidationHomographySnapshot | null;
  cameraResolution: { width: number; height: number } | null;
  devicePixelRatio: number | null;
  startedAt: string;
  completedAt: string | null;
}

export type ValidationErrorCode =
  | 'INVALID_SURFACE'
  | 'INVALID_TARGET'
  | 'TARGET_ALREADY_RECORDED'
  | 'TRACKING_NOT_STABLE'
  | 'HOMOGRAPHY_INVALID'
  | 'BOARD_MOVED'
  | 'NON_FINITE_TAP'
  | 'OUTSIDE_VIDEO_FRAME'
  | 'TRANSFORM_FAILED'
  | 'SESSION_INVALIDATED';

export type ValidationTapResult =
  | {
      ok: true;
      measurement: ValidationTargetMeasurement;
      session: AlignmentValidationSession;
    }
  | {
      ok: false;
      errorCode: ValidationErrorCode;
      message: string;
      session: AlignmentValidationSession;
    };

export interface AlignmentValidationExportReport {
  schemaVersion: '1.0';
  reportType: 'ar-physical-alignment-accuracy-validation';
  generatedAt: string;
  note: string;
  boardId: string;
  projectId: string | null;
  calibrationId: string | null;
  paper: {
    name: string;
    presetId: string;
    widthMm: number;
    heightMm: number;
    positionInBoardMm: Point2DMm;
    source: PaperSurfaceSource;
  };
  camera: {
    widthPx: number | null;
    heightPx: number | null;
    devicePixelRatio: number | null;
    fitMode: 'contain';
    imagesOrVideoRecorded: false;
  };
  session: {
    sessionId: string;
    status: AlignmentValidationStatus;
    startedAt: string;
    completedAt: string | null;
    invalidationReason: string | null;
    invalidatedMeasurementCount: number;
  };
  /** Board movement monitoring metrics used to guard measurement integrity. */
  movementDetection: {
    method: 'baseline-inverse-homography-marker-displacement';
    isProvisionalThreshold: true;
    physicalThresholdMm: number;
    emergencyPixelThresholdPx: number;
    rotationThresholdDeg: number;
    peakMovementMm: number | null;
    peakMovementPx: number | null;
    lastCheck: BoardMovementCheckResult | null;
    invalidationReason: string | null;
  };
  /** Physically measured human-tapped alignment errors (strictly separate from homography fit/LOMO metrics). */
  measuredTargetAlignment: AlignmentValidationStats & {
    method: 'inverse-homography-recovery-from-9-printed-crosshair-targets';
    usesConstantPxPerMm: false;
  };
  /** Homography internal diagnostics — NOT physical target accuracy measurements. */
  homographyDiagnostics: {
    status: BoardAlignmentStatus | null;
    conditionRatio: number | null;
    fitError16Corners: ReprojectionErrorStats | null;
    leaveOneMarkerOutValidation: LeaveOneMarkerOutValidation | null;
    centerFitToCornersError: ReprojectionErrorStats | null;
    mirrored: boolean | null;
    boardRotationDeg: number | null;
    capturedAt: string | null;
  };
  targets: Array<{
    targetId: ValidationTargetId;
    label: string;
    fracX: number;
    fracY: number;
    expectedPaperMm: Point2DMm;
    expectedBoardMm: Point2DMm;
    measured: boolean;
    predictedImagePx: Point2DPx | null;
    observedImagePx: Point2DPx | null;
    recoveredBoardMm: Point2DMm | null;
    recoveredPaperMm: Point2DMm | null;
    dxMm: number | null;
    dyMm: number | null;
    errorMm: number | null;
    dxPx: number | null;
    dyPx: number | null;
    errorPx: number | null;
    retakeCount: number;
    measuredAt: string | null;
  }>;
  coordinateConvention: {
    physicalSpace: 'board-mm-origin-tl-outer-quiet-zone';
    paperSpace: 'paper-mm-origin-tl-paper-corner';
    imageSpace: 'native-camera-image-pixels';
    errorDefinition: 'Euclidean distance between expected board coordinate and inverse-homography transformed observed tap coordinate (mm)';
  };
}

export interface ValidationSessionOptions {
  boardId: string;
  projectId?: string | null;
  calibrationId?: string | null;
  drawingSurface: DrawingSurfaceGeometry;
  paperSurfaceSource: PaperSurfaceSource;
  cameraResolution?: { width: number; height: number } | null;
  devicePixelRatio?: number | null;
  startedAt?: string;
  sessionId?: string;
}

export interface AlignmentSyncInput {
  alignment: BoardAlignmentDiagnostics | null;
  markerCentersPx?: Partial<Record<MarkerCornerId, Point2DPx>> | null;
  /** Provisional physical displacement threshold (mm). Default: 0.5 mm. */
  movementThresholdMm?: number;
  /** Emergency pixel jump threshold (native px). */
  emergencyMovementThresholdPx?: number;
  /** @deprecated Use emergencyMovementThresholdPx. Retained for compatibility. */
  movementThresholdPx?: number;
  rotationThresholdDeg?: number;
}
