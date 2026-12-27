/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Supported genuine ArUco dictionaries.
 *
 * Both dictionaries are sourced verbatim from `js-aruco2` / OpenCV predefined
 * dictionary definitions so generated markers are machine-readable by
 * `js-aruco2`'s `AR.Detector` as well as compatible OpenCV pipelines.
 */
export type ArucoDictionaryId = 'ARUCO_MIP_36h12' | 'ARUCO_4X4_250';

export type MarkerCornerId = 'TL' | 'TR' | 'BR' | 'BL';

export type RegistrationLayoutMode = 'integrated-frame' | 'detachable-tabs';

export type PaperOrientation = 'portrait' | 'landscape';

export type PaperSizePresetId = 'A6' | 'A5' | 'A4' | 'A3' | 'LETTER' | 'CUSTOM';

/**
 * Physical 2D coordinate in millimetres relative to the registration board origin (0, 0).
 * Coordinate convention:
 *   - Origin (0, 0): Outer top-left corner of the rigid registration board frame
 *     (the top-left outer corner of the TL marker's quiet zone).
 *   - +X extends rightward in millimetres.
 *   - +Y extends downward in millimetres (matches SVG, Canvas, and PDF top-down layout).
 */
export interface Point2DMm {
  xMm: number;
  yMm: number;
}

export interface Size2DMm {
  widthMm: number;
  heightMm: number;
}

export interface PaperSizePreset {
  id: Exclude<PaperSizePresetId, 'CUSTOM'>;
  name: string;
  widthMm: number;
  heightMm: number;
  description: string;
}

/**
 * Exact physical placement of a single ArUco registration marker relative to
 * the board origin (0, 0).
 */
export interface RegistrationMarker {
  /** Unique numeric ID within the selected ArUco dictionary. */
  id: number;
  /** Semantic corner slot around the drawing surface. */
  corner: MarkerCornerId;
  /** Human-readable corner name (e.g., "Top-Left"). */
  label: string;
  /** Center of the black outer marker square in mm relative to board origin. */
  centerMm: Point2DMm;
  /** Top-left corner of the black outer marker square in mm relative to board origin. */
  topLeftMm: Point2DMm;
  /** Side length of the black outer marker square (excluding quiet zone) in mm. */
  outerSizeMm: number;
  /** Width of the required pure-white quiet zone margin around each side in mm. */
  quietZoneMm: number;
  /** Total square footprint including quiet zone (outerSizeMm + 2 * quietZoneMm). */
  totalFootprintMm: number;
  /**
   * Four corners of the black outer marker square in clockwise order starting at
   * the marker's local top-left corner: [TL, TR, BR, BL], in mm relative to board origin.
   */
  cornersMm: [Point2DMm, Point2DMm, Point2DMm, Point2DMm];
}

/**
 * Physical dimensions and position of the drawing paper / canvas area inside
 * the four outer ArUco registration markers.
 */
export interface DrawingSurfaceGeometry {
  presetId: PaperSizePresetId;
  name: string;
  orientation: PaperOrientation;
  /** Width of the drawing surface in mm (after applying orientation). */
  widthMm: number;
  /** Height of the drawing surface in mm (after applying orientation). */
  heightMm: number;
  /** Top-left corner of the drawing surface in mm relative to board origin (0, 0). */
  positionMm: Point2DMm;
}

/**
 * Extensibility placeholder for Stage 2+: camera intrinsic calibration parameters.
 * Stored as null/undefined in Stage 1.
 */
export interface CameraCalibrationData {
  cameraMatrix?: number[][];
  distCoeffs?: number[];
  imageSizePx?: { width: number; height: number };
  calibratedAt?: string;
}

/**
 * Extensibility placeholder for Stage 2+: last solved board-to-image homography.
 * Stored as null/undefined in Stage 1.
 */
export interface HomographyData {
  /** 3x3 row-major homography matrix mapping board mm -> camera image pixels. */
  matrix3x3?: number[][];
  reprojectionErrorPx?: number;
  computedAt?: string;
}

/**
 * Extensibility placeholder for Stage 2+: artwork transform stored in physical
 * board millimetres rather than screen pixels.
 */
export interface ArtworkPlacementData {
  originMm?: Point2DMm;
  widthMm?: number;
  heightMm?: number;
  rotationDeg?: number;
  mirroredH?: boolean;
  mirroredV?: boolean;
  updatedAt?: string;
}

/**
 * Coordinate system metadata stored alongside physical millimetre coordinates.
 */
export interface BoardCoordinateSystem {
  unit: 'mm';
  origin: 'board-top-left-outer-quiet-zone';
  xAxis: 'right';
  yAxis: 'down';
  description: string;
}

/**
 * Verification spans between marker centers (mm) for physical squareness checks.
 */
export interface BoardVerificationDistancesMm {
  horizontalCenterSpanMm: number;
  verticalCenterSpanMm: number;
  diagonalCenterSpanMm: number;
}

/**
 * Reusable physical ArUco registration board (Stage 1.1+).
 *
 * Represents a real physical printed board or set of mounted corner tabs that
 * can be reused across multiple painting projects. Its `boardId`, marker IDs,
 * marker dimensions, and marker coordinates MUST NEVER change when another
 * project references it.
 */
export interface ArRegistrationBoard {
  /** Schema version (2 = reusable board independent of project ID). */
  schemaVersion: 2;
  /** Unique persistent physical board identifier (independent of projectId). */
  boardId: string;
  /** User-facing board label (e.g., "Studio A4 Rigid Frame"). */
  name: string;
  /** Consistent ArUco dictionary family used by all four markers. */
  dictionary: ArucoDictionaryId;
  /**
   * Physical layout mode used when printing this board to A4:
   * - `integrated-frame`: all 4 markers and frame fit 1:1 on one A4 sheet.
   * - `detachable-tabs`: full frame exceeds A4; page 1 prints 1:1 detachable tabs
   *   and page 2 provides the assembly blueprint.
   */
  layoutMode: RegistrationLayoutMode;
  /** Printed registration sheet layout version string (e.g., "1.1"). */
  sheetVersion: string;
  /** Outer black marker square side length in mm (identical for all four markers). */
  markerOuterSizeMm: number;
  /** Pure-white quiet zone width outside each edge of the black marker square in mm. */
  quietZoneMm: number;
  /** Physical gap between the nominal reference surface edge and each marker's inner black border in mm. */
  markerOffsetFromSurfaceMm: number;
  /** Explicit coordinate system definition stored alongside numeric coordinates. */
  coordinateSystem: BoardCoordinateSystem;
  /** Total outer bounding dimensions of the rigid registration frame in mm. */
  boardBoundsMm: Size2DMm;
  /** Nominal reference drawing surface the board frame was laid out around. */
  referenceSurfaceMm: DrawingSurfaceGeometry;
  /** Center-to-center marker span and diagonal verification measurements in mm. */
  verificationDistancesMm: BoardVerificationDistancesMm;
  /** Exactly four unique ArUco markers ordered clockwise: [TL, TR, BR, BL]. */
  markers: [RegistrationMarker, RegistrationMarker, RegistrationMarker, RegistrationMarker];
  /** ISO-8601 timestamp when this physical board was first created. */
  createdAt: string;
  /** ISO-8601 timestamp when board metadata (e.g., name) was last updated. */
  updatedAt: string;
  /** Optional source project ID when migrated from a legacy Stage 1 registration. */
  legacySourceProjectId?: string;
}

/**
 * Project-specific Advanced AR calibration referencing a reusable physical board.
 * Stored on `project.arCalibration`.
 */
export interface ArProjectCalibration {
  /** ID of the reusable `ArRegistrationBoard` used by this project. */
  boardId: string;
  /** Physical paper/canvas dimensions and position inside the referenced board's coordinate system. */
  drawingSurface: DrawingSurfaceGeometry;
  /** Extensibility slot for Stage 2+: artwork transform in physical board millimetres. */
  artworkPlacement?: ArtworkPlacementData | null;
  /** Extensibility slot for Stage 2+: camera intrinsic calibration parameters. */
  calibration?: CameraCalibrationData | null;
  /** Extensibility slot for Stage 2+: last solved board-to-image homography. */
  lastHomography?: HomographyData | null;
  /** ISO-8601 timestamp of the most recent calibration update. */
  updatedAt: string;
}

/**
 * Fit check result when placing a project's drawing paper inside an existing physical board.
 */
export interface BoardSurfaceFitResult {
  fitsInsideBoard: boolean;
  /** Safe interior clear area strictly inside all four markers and their quiet zones (mm). */
  clearAreaMm: {
    xMm: number;
    yMm: number;
    widthMm: number;
    heightMm: number;
  };
  /** Positive if the paper width exceeds the board's clear interior width (mm). */
  overflowWidthMm: number;
  /** Positive if the paper height exceeds the board's clear interior height (mm). */
  overflowHeightMm: number;
  /** Proposed drawing surface centered inside the board's coordinate system. */
  drawingSurface: DrawingSurfaceGeometry;
}

/**
 * Complete persisted Stage 1 legacy project-specific registration configuration.
 * Retained strictly for backward compatibility with projects created before reusable
 * boards were introduced. New projects should reference an `ArRegistrationBoard`
 * via `ArProjectCalibration` instead.
 *
 * @deprecated Use `ArRegistrationBoard` + `ArProjectCalibration` for new setups.
 */
export interface ArRegistrationConfig {
  /** Schema version for future migrations. */
  schemaVersion: 1;
  /** Printed registration sheet layout version string (e.g., "1.0"). */
  sheetVersion: string;
  /** Owning BreakdownProject ID. */
  projectId: string;
  /** Deterministic human-readable registration board identifier (e.g., "PB-AR-..."). */
  boardId: string;
  /** Consistent ArUco dictionary family used by all four markers. */
  dictionary: ArucoDictionaryId;
  /**
   * Physical layout mode:
   * - `integrated-frame`: all 4 markers and drawing surface outline fit 1:1 on one A4 sheet.
   * - `detachable-tabs`: drawing surface + frame exceeds A4; page 1 prints 1:1 detachable
   *   corner marker tabs and page 2 provides the full physical assembly blueprint.
   */
  layoutMode: RegistrationLayoutMode;
  /** Outer black marker square side length in mm (identical for all four markers). */
  markerOuterSizeMm: number;
  /** Pure-white quiet zone width outside each edge of the black marker square in mm. */
  quietZoneMm: number;
  /** Clear physical gap between the drawing paper edge and each marker's inner black border in mm. */
  markerOffsetFromSurfaceMm: number;
  /** Explicit coordinate system definition stored alongside numeric coordinates. */
  coordinateSystem: BoardCoordinateSystem;
  /** Total outer bounding dimensions of the rigid registration frame in mm. */
  boardBoundsMm: Size2DMm;
  /** Center-to-center marker span and diagonal verification measurements in mm. */
  verificationDistancesMm: BoardVerificationDistancesMm;
  /** Drawing surface physical size and position relative to board origin (0, 0). */
  drawingSurface: DrawingSurfaceGeometry;
  /** Exactly four unique ArUco markers ordered clockwise: [TL, TR, BR, BL]. */
  markers: [RegistrationMarker, RegistrationMarker, RegistrationMarker, RegistrationMarker];
  /** ISO-8601 timestamp when this project's registration board was first created. */
  createdAt: string;
  /** ISO-8601 timestamp of the most recent geometry update (marker IDs remain unchanged). */
  updatedAt: string;

  // --- Extensibility slots for future stages (unused in Stage 1) ---
  calibration?: CameraCalibrationData | null;
  lastHomography?: HomographyData | null;
  artworkPlacement?: ArtworkPlacementData | null;
}

export interface ValidationIssue {
  code: string;
  message: string;
  severity: 'error' | 'warning';
}

export interface RegistrationValidationResult {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export interface MarkerMatrixData {
  dictionary: ArucoDictionaryId;
  id: number;
  /** Number of inner data bits per side (e.g., 6 for ARUCO_MIP_36h12, 4 for ARUCO_4X4_250). */
  dataBitsSize: number;
  /** Total marker grid side including 1-module black border (dataBitsSize + 2). */
  totalGridSize: number;
  /** Recommended quiet zone in modules (default 1 module on every side). */
  quietZoneModules: number;
  /**
   * 2D boolean grid of size `totalGridSize × totalGridSize` (including the solid black border).
   * `true` = black module, `false` = white module.
   */
  matrix: boolean[][];
}

export interface ArucoDictionarySpec {
  id: ArucoDictionaryId;
  displayName: string;
  compatibilityNote: string;
  dataBitsSize: number;
  totalGridSize: number;
  nBits: number;
  minHammingDistance: number;
  markerCount: number;
  recommendedMinOuterMm: number;
}
