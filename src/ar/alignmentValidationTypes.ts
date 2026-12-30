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
  /** Stage 2B.1.2 diagnostic snapshot captured at the moment of this tap. */
  mappingDiagnostic?: TargetPredictionDiagnostic | null;
  /** True when the user dragged and confirmed the pink crosshair manually. */
  manuallyAdjusted?: boolean;
  /** How this observation was recorded ('tap' by default, 'manual-drag' when dragged & confirmed). */
  inputMethod?: ValidationInputMethod;
  /** Original automatically calculated position (native image px) preserved separately when manually adjusted. */
  originalCalculatedImagePx?: Point2DPx | null;
  /** Manually adjusted crosshair position (native image px) when confirmed via drag. */
  manualAdjustedImagePx?: Point2DPx | null;
  /** Native image px difference: manualAdjustedImagePx - originalCalculatedImagePx. */
  manualAdjustmentDeltaPx?: { dx: number; dy: number; distance: number } | null;
  /** Physical mm difference recovered via inverse homography (manualAdjusted - originalCalculated). */
  manualAdjustmentDeltaMm?: { dxMm: number; dyMm: number; distanceMm: number } | null;
}

export type ValidationInputMethod = 'tap' | 'manual-drag';

export interface ManualAlignmentState {
  targetId: ValidationTargetId;
  /** Original automatically calculated target position in native camera-image px (never overwritten). */
  originalImagePx: Point2DPx;
  /** Current manually dragged crosshair position in native camera-image px. */
  adjustedImagePx: Point2DPx;
  /** Difference between adjustedImagePx and originalImagePx (adjusted - original). */
  deltaImagePx: { dx: number; dy: number; distance: number };
  /** True while the user is actively holding/dragging the crosshair. */
  isDragging: boolean;
  /** Active pointerId while dragging (null when released). */
  pointerId: number | null;
  /** Pointer type ('mouse' | 'touch' | 'pen') for the most recent drag interaction. */
  pointerType: string | null;
  /** ISO timestamp of the latest adjustment update. */
  updatedAt: string;
}

export interface ClientRectSnapshot {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface VideoDisplayRectSnapshot {
  x: number;
  y: number;
  width: number;
  height: number;
  scaleX: number;
  scaleY: number;
  containerW: number;
  containerH: number;
  imageW: number;
  imageH: number;
  fitMode: 'contain' | 'cover';
}

export interface VisualViewportSnapshot {
  width: number;
  height: number;
  offsetLeft: number;
  offsetTop: number;
  pageLeft: number;
  pageTop: number;
  scale: number;
}

export interface RenderedCrosshairSnapshot {
  targetId: ValidationTargetId;
  /** Predicted target coordinate in native camera-image px used in the last overlay draw. */
  predictedImagePx: Point2DPx;
  /** Coordinate passed into ctx.moveTo()/ctx.arc() inside drawValidationTargetOverlay (rounded-CSS draw space). */
  drawContextCssPx: Point2DPx;
  /**
   * Effective crosshair centre in actual canvas CSS layout box after accounting for
   * backing-store stretching: drawContextCssPx * overlayDrawDpr * (canvasCss / canvasBacking).
   */
  renderedCanvasCssPx: Point2DPx;
  overlayDrawCssSize: { width: number; height: number };
  canvasCssSize: { width: number; height: number };
  canvasBackingSize: { width: number; height: number };
  overlayDrawDpr: number;
  frameWidth: number;
  frameHeight: number;
  renderedAt: string;
}

export interface PointerEventSnapshot {
  pointerType: string | null;
  clientX: number;
  clientY: number;
  pageX: number | null;
  pageY: number | null;
  screenX: number | null;
  screenY: number | null;
  offsetX: number | null;
  offsetY: number | null;
}

export interface CoordinateDeltaSummary {
  sampleCount: number;
  avgDeltaDisplayCssPx: { dx: number; dy: number } | null;
  avgDeltaOverlayDrawCssPx: { dx: number; dy: number } | null;
  avgDeltaRenderedCrosshairCssPx: { dx: number; dy: number } | null;
  avgDeltaOverlayVsDisplayCssPx: { dx: number; dy: number } | null;
}

export interface CoordinateMappingDiagnostic {
  /** Raw DOM pointer event coordinates in CSS pixels. */
  clientX: number;
  clientY: number;
  /** Overlay canvas getBoundingClientRect() in CSS pixels. */
  canvasRect: ClientRectSnapshot;
  /** Local pointer coordinates relative to canvas top-left in CSS pixels. */
  localCanvasCssPx: Point2DPx;
  /** Pointer coordinates relative to displayed video image top-left in CSS pixels. */
  localVideoImageCssPx?: Point2DPx | null;
  /** Extended raw DOM pointer event metadata (for zoom/scrcpy investigation). */
  pointerEvent?: PointerEventSnapshot | null;
  /** `nativeEvent.offsetX/Y - (clientX/Y - rect.left/top)` in CSS px (0 when aligned). */
  offsetVsClientLocalDelta?: Point2DPx | null;
  /** Browser visualViewport snapshot at tap time (catches pinch/browser zoom). */
  visualViewport?: VisualViewportSnapshot | null;
  /** Actual crosshair coordinate recorded during the most recent overlay canvas draw. */
  renderedCrosshair?: RenderedCrosshairSnapshot | null;
  /** Video element getBoundingClientRect() in CSS pixels (if available). */
  videoRect: ClientRectSnapshot | null;
  /** Delta between videoRect and canvasRect (video - canvas) in CSS pixels. */
  videoVsCanvasRectDelta: ClientRectSnapshot | null;
  /** Native `<video>` stream dimensions (`videoWidth` / `videoHeight`). */
  videoNativeSize: { width: number; height: number } | null;
  /** Frame dimensions passed into `mapClientPointToImagePx()`. */
  mappingFrameSize: { width: number; height: number };
  /** Overlay canvas CSS layout dimensions (`rect.width` / `rect.height`). */
  canvasCssSize: { width: number; height: number };
  /** Integer-rounded CSS dimensions used by `drawDetectionOverlay()`. */
  overlayDrawCssSize: { width: number; height: number } | null;
  /** Overlay canvas backing-store dimensions (`canvas.width` / `canvas.height`). */
  canvasBackingSize: { width: number; height: number } | null;
  /** Raw `window.devicePixelRatio` at tap time. */
  devicePixelRatio: number | null;
  /** Clamped DPR used by `drawDetectionOverlay()` (`Math.min(dpr, 2)`). */
  overlayDrawDpr: number | null;
  /** Active fit mode used for pointer mapping. */
  fitMode: 'contain' | 'cover';
  /** Computed CSS `object-fit` on the `<video>` element (if available). */
  videoComputedObjectFit: string | null;
  /** Calculated video display rectangle within the canvas container (CSS px). */
  displayRect: VideoDisplayRectSnapshot | null;
  /** Mapping outcome. */
  mappingStatus: 'ok' | 'rejected';
  rejectionReason: 'NON_FINITE_TAP' | 'OUTSIDE_VIDEO_FRAME' | null;
  rejectionMessage: string | null;
  /** Mapped native camera-image coordinates (null when rejected). */
  mappedImagePx: Point2DPx | null;
  /** ISO timestamp of this pointer event. */
  capturedAt: string;
}

export interface TargetPredictionDiagnostic {
  targetId: ValidationTargetId;
  expectedPaperMm: Point2DMm;
  expectedBoardMm: Point2DMm;
  expectedImagePx: Point2DPx | null;
  /** Forward-predicted crosshair position in display CSS px (using mapping displayRect). */
  predictedDisplayCssPx: Point2DPx | null;
  /** Forward-predicted crosshair position in display CSS px (using overlayDrawCssSize rounding). */
  predictedOverlayDrawCssPx: Point2DPx | null;
  /** Coordinate actually passed into ctx drawing calls on the last frame before tap. */
  renderedCrosshairDrawContextCssPx?: Point2DPx | null;
  /** Effective rendered crosshair centre in canvas CSS layout box (accounts for backing-store stretch). */
  actualRenderedCrosshairCssPx?: Point2DPx | null;
  /** Observed pointer position in local canvas CSS px. */
  observedDisplayCssPx: Point2DPx | null;
  /** Observed pointer position relative to displayed video image top-left in CSS px. */
  observedVideoImageCssPx?: Point2DPx | null;
  /** Observed pointer position in native image px. */
  observedImagePx: Point2DPx | null;
  /** Observed minus predicted display position in CSS px. */
  deltaCssPx: { dx: number; dy: number; distance: number } | null;
  /** Observed minus predicted overlay-draw (rounded CSS) position in CSS px. */
  deltaVsOverlayDrawCssPx?: { dx: number; dy: number; distance: number } | null;
  /** Observed minus actual rendered crosshair centre in canvas CSS px. */
  deltaVsRenderedCrosshairCssPx?: { dx: number; dy: number; distance: number } | null;
  /** Observed minus predicted difference in native image px. */
  deltaImagePx: { dx: number; dy: number; distance: number } | null;
  /** Recovered minus expected difference in physical mm. */
  deltaMm: { dxMm: number; dyMm: number; distanceMm: number } | null;
  /** Full pointer & geometry snapshot captured for this tap. */
  tapGeometry: CoordinateMappingDiagnostic | null;
}

export interface LiveMappingGeometrySnapshot {
  videoNativeSize: { width: number; height: number } | null;
  alignmentFrameSize: { width: number; height: number } | null;
  canvasRect: ClientRectSnapshot | null;
  videoRect: ClientRectSnapshot | null;
  videoVsCanvasRectDelta: ClientRectSnapshot | null;
  canvasCssSize: { width: number; height: number } | null;
  overlayDrawCssSize: { width: number; height: number } | null;
  canvasBackingSize: { width: number; height: number } | null;
  devicePixelRatio: number | null;
  overlayDrawDpr: number | null;
  fitMode: 'contain' | 'cover';
  videoComputedObjectFit: string | null;
  displayRect: VideoDisplayRectSnapshot | null;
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
  /** Latest pointer-to-image coordinate mapping attempt (including rejected letterbox taps). */
  latestMappingDiagnostic?: CoordinateMappingDiagnostic | null;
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
    manuallyAdjusted?: boolean;
    inputMethod?: ValidationInputMethod | null;
    originalCalculatedImagePx?: Point2DPx | null;
    manualAdjustedImagePx?: Point2DPx | null;
    manualAdjustmentDeltaPx?: { dx: number; dy: number; distance: number } | null;
    manualAdjustmentDeltaMm?: { dxMm: number; dyMm: number; distanceMm: number } | null;
  }>;
  coordinateConvention: {
    physicalSpace: 'board-mm-origin-tl-outer-quiet-zone';
    paperSpace: 'paper-mm-origin-tl-paper-corner';
    imageSpace: 'native-camera-image-pixels';
    errorDefinition: 'Euclidean distance between expected board coordinate and inverse-homography transformed observed tap coordinate (mm)';
  };
  /** Stage 2B.1.2/2B.1.3 diagnostic-only layer for reproducing pointer-to-image coordinate mapping. */
  coordinateMappingDiagnostics: {
    diagnosticVersion: '1.0';
    description: string;
    summary?: CoordinateDeltaSummary;
    latestTapAttempt: CoordinateMappingDiagnostic | null;
    perTarget: TargetPredictionDiagnostic[];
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
