/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * TypeScript contracts for Stage 2B.1 Homography Calculation, Marker
 * Correspondence Validation, Paper Boundary Projection, and Display Mapping.
 *
 * Scope boundary: geometric mapping and paper boundary preview ONLY.
 * No artwork projection, image warping, or drawing interaction.
 */

import { Point2DPx } from './cameraTypes';
import { DrawingSurfaceGeometry, MarkerCornerId, Point2DMm } from './types';

/**
 * Row-major 3x3 projective homography matrix:
 *   [ h0  h1  h2 ]   [ x ]   [ w * u ]
 *   [ h3  h4  h5 ] * [ y ] = [ w * v ]
 *   [ h6  h7  h8 ]   [ 1 ]   [   w   ]
 */
export type Matrix3x3 = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

export interface HomographyPoint2D {
  x: number;
  y: number;
}

export type HomographyErrorCode =
  | 'INSUFFICIENT_POINTS'
  | 'POINT_COUNT_MISMATCH'
  | 'NON_FINITE_INPUT'
  | 'DUPLICATE_POINTS'
  | 'DEGENERATE_GEOMETRY'
  | 'ILL_CONDITIONED'
  | 'NON_FINITE_RESULT'
  | 'SINGULAR_MATRIX'
  | 'PROJECTIVE_INVERSION'
  | 'BOARD_INCOMPLETE'
  | 'ORIENTATION_AMBIGUOUS'
  | 'CORRESPONDENCE_INVALID'
  | 'MIRROR_HANDEDNESS_MISMATCH'
  | 'MARKER_ROTATION_MISMATCH'
  | 'INVALID_SURFACE';

export interface ReprojectionErrorStats {
  /** Root-mean-square Euclidean error across evaluated points (px). */
  rmsePx: number;
  /** Maximum single-point Euclidean error across evaluated points (px). */
  maxErrorPx: number;
  /** Individual Euclidean residual for each evaluated point (px). */
  perPointErrorsPx: number[];
  /** True for exact 4-point solves where error is zero by algebraic construction. */
  isTrivialZeroFit: boolean;
  /** Explicit explanation of what point set produced this error metric. */
  description: string;
}

export interface LeaveOneMarkerOutValidation {
  /** RMSE across all held-out corners across valid folds (px). */
  rmsePx: number;
  /** Max single-corner held-out error across valid folds (px). */
  maxErrorPx: number;
  /** Per-marker held-out RMSE (px) when that marker was completely excluded from fitting. */
  perMarkerRmsePx: Partial<Record<MarkerCornerId, number>>;
  /** Per-marker held-out max corner error (px). */
  perMarkerMaxPx: Partial<Record<MarkerCornerId, number>>;
  validFoldCount: number;
  totalFolds: number;
  description: string;
}

export interface HomographySolveSuccess {
  ok: true;
  /** Forward 3x3 homography mapping source -> destination. */
  matrix: Matrix3x3;
  /** Inverse 3x3 homography mapping destination -> source. */
  inverse: Matrix3x3;
  /** Point pair count used to fit this homography. */
  pointCount: number;
  /** Ratio lambda_1 / lambda_8 of normalized A^T A (higher = better conditioned). */
  conditionRatio: number;
  /** Smallest singular value sqrt(lambda_0) of normalized DLT matrix A. */
  normalizedMinSingularValue: number;
  /** Residual error on the exact points used to fit this matrix. */
  fitError: ReprojectionErrorStats;
}

export interface HomographySolveFailure {
  ok: false;
  errorCode: HomographyErrorCode;
  message: string;
}

export type HomographySolveResult = HomographySolveSuccess | HomographySolveFailure;

export interface BoardCornerCorrespondence {
  corner: MarkerCornerId;
  markerId: number;
  /** Corner index in physical marker's `cornersMm` [TL=0, TR=1, BR=2, BL=3]. */
  physicalCornerIndex: 0 | 1 | 2 | 3;
  /** Matching corner index in detected `corners` (permuted [1,0,3,2] when mirrored). */
  imageCornerIndex: 0 | 1 | 2 | 3;
  boardMm: Point2DMm;
  imagePx: Point2DPx;
  mirrored: boolean;
}

export interface PaperCornerProjection {
  corner: MarkerCornerId;
  label: string;
  boardMm: Point2DMm;
  imagePx: Point2DPx;
}

export type PaperSurfaceSource =
  | 'project-calibration'
  | 'editor-preview'
  | 'board-reference';

export type BoardAlignmentStatus =
  | 'valid'
  | 'acquiring'
  | 'holding'
  | 'tracking-lost'
  | 'ambiguous'
  | 'correspondence-invalid'
  | 'homography-invalid';

export type AlignmentUpdateState = 'updated' | 'cached' | 'cleared';

export interface BoardAlignmentDiagnostics {
  status: BoardAlignmentStatus;
  /** True when a valid, non-ambiguous homography and paper boundary are available for the current live frame. */
  valid: boolean;
  /** True when the board is fully tracked (4/4 live and stability lock confirmed). */
  isStableLock: boolean;
  /** True when all 4 saved board markers & 16 corner correspondences passed validation. */
  correspondenceValid: boolean;
  correspondenceCount: number;
  /** Forward homography: physical board (mm) -> native camera image (px). */
  boardToImage: Matrix3x3 | null;
  /** Inverse homography: native camera image (px) -> physical board (mm). */
  imageToBoard: Matrix3x3 | null;
  conditionRatio: number | null;
  /** In-sample fitting residual across the 16 marker corners (NOT zero-by-construction). */
  fitError: ReprojectionErrorStats | null;
  /** Independent out-of-sample leave-one-marker-out validation error across all 4 markers. */
  leaveOneMarkerOut: LeaveOneMarkerOutValidation | null;
  /** Independent check: 4-point homography fitted to marker centers evaluated on all 16 corners. */
  centerFitToCornersError: ReprojectionErrorStats | null;
  paperSurface: DrawingSurfaceGeometry;
  paperSurfaceSource: PaperSurfaceSource;
  /** Projected physical paper corners ordered clockwise [TL, TR, BR, BL] in native camera image pixels. */
  paperCornersImagePx:
    | [PaperCornerProjection, PaperCornerProjection, PaperCornerProjection, PaperCornerProjection]
    | null;
  paperQuadWinding: 'cw' | 'ccw' | 'degenerate' | 'none';
  mirrored: boolean | null;
  boardRotationDeg: number | null;
  frameWidth: number;
  frameHeight: number;
  errorCode: HomographyErrorCode | null;
  errorMessage: string | null;
  computedAt: string;
  updateState: AlignmentUpdateState;
  coordinateConvention: {
    physicalSpace: 'board-mm-origin-tl-outer-quiet-zone';
    imageSpace: 'native-camera-image-pixels';
    cornerOrder: ['TL', 'TR', 'BR', 'BL'];
    mirroredCornerMap: [1, 0, 3, 2];
  };
}

export type VideoFitMode = 'contain' | 'cover';

/**
 * Exact geometric mapping between native camera image pixels and CSS pixels
 * inside a `<video>` container using `object-contain` or `object-cover`.
 */
export interface VideoDisplayRect {
  fitMode: VideoFitMode;
  containerW: number;
  containerH: number;
  imageW: number;
  imageH: number;
  /** Rendered width of the scaled video frame in CSS px (may exceed containerW for `cover`). */
  renderW: number;
  /** Rendered height of the scaled video frame in CSS px (may exceed containerH for `cover`). */
  renderH: number;
  /** Offset from container top-left to rendered frame top-left in CSS px (negative when cropped by `cover`). */
  offsetX: number;
  offsetY: number;
  /** Scale factor mapping native image px -> CSS display px. */
  scaleX: number;
  scaleY: number;
  /** Amount of native image cropped on each horizontal side (px) for `cover` (0 for `contain`). */
  cropX: number;
  /** Amount of native image cropped on each vertical side (px) for `cover` (0 for `contain`). */
  cropY: number;
}
