/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { canFitIntegratedOnA4, computeBoardInteriorClearArea } from './geometry';
import { getDictionarySpec } from './markerService';
import {
  ArProjectCalibration,
  ArRegistrationBoard,
  ArRegistrationConfig,
  ArucoDictionaryId,
  RegistrationMarker,
  RegistrationValidationResult,
  Size2DMm,
  ValidationIssue,
} from './types';

export const MIN_MARKER_OUTER_SIZE_MM = 15;
export const MAX_MARKER_OUTER_SIZE_MM = 70;
export const MIN_SURFACE_SIZE_MM = 40;
export const MAX_SURFACE_SIZE_MM = 1500;

interface RectMm {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function rectsOverlap(a: RectMm, b: RectMm, epsilon = 1e-4): boolean {
  return (
    a.x1 < b.x2 - epsilon &&
    a.x2 > b.x1 + epsilon &&
    a.y1 < b.y2 - epsilon &&
    a.y2 > b.y1 + epsilon
  );
}

/**
 * Validate a set of four marker IDs against a given ArUco dictionary.
 */
export function validateMarkerIds(
  dictionaryId: ArucoDictionaryId,
  ids: readonly number[]
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  let spec;
  try {
    spec = getDictionarySpec(dictionaryId);
  } catch {
    issues.push({
      code: 'UNKNOWN_DICTIONARY',
      message: `Unsupported ArUco dictionary "${dictionaryId}".`,
      severity: 'error',
    });
    return issues;
  }

  if (ids.length !== 4) {
    issues.push({
      code: 'MARKER_COUNT',
      message: `Exactly 4 markers are required (received ${ids.length}).`,
      severity: 'error',
    });
  }

  const seen = new Set<number>();
  for (const id of ids) {
    if (!Number.isInteger(id) || id < 0 || id >= spec.markerCount) {
      issues.push({
        code: 'MARKER_ID_RANGE',
        message: `Marker ID ${id} is invalid for ${dictionaryId} (must be integer 0–${
          spec.markerCount - 1
        }).`,
        severity: 'error',
      });
    }
    if (seen.has(id)) {
      issues.push({
        code: 'DUPLICATE_MARKER_ID',
        message: `Duplicate marker ID ${id} detected. All four markers must be unique.`,
        severity: 'error',
      });
    }
    seen.add(id);
  }

  return issues;
}

/**
 * Validate physical dimensions, quiet zones, non-overlap, outside-surface
 * placement, and A4 sheet bounds for an ArRegistrationConfig.
 */
export function validateRegistrationConfig(
  config: ArRegistrationConfig
): RegistrationValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  if (!config.projectId || !config.projectId.trim()) {
    errors.push({
      code: 'MISSING_PROJECT_ID',
      message: 'Project ID is required.',
      severity: 'error',
    });
  }

  if (!config.boardId || !config.boardId.trim()) {
    errors.push({
      code: 'MISSING_BOARD_ID',
      message: 'Registration Board ID is required.',
      severity: 'error',
    });
  }

  // Validate marker IDs & dictionary
  const idIssues = validateMarkerIds(
    config.dictionary,
    config.markers.map((m) => m.id)
  );
  errors.push(...idIssues);

  let spec;
  try {
    spec = getDictionarySpec(config.dictionary);
  } catch {
    spec = null;
  }

  // Validate drawing surface dimensions
  const { widthMm: sw, heightMm: sh, positionMm: sp } = config.drawingSurface;
  if (!Number.isFinite(sw) || !Number.isFinite(sh)) {
    errors.push({
      code: 'INVALID_SURFACE_SIZE',
      message: 'Drawing surface width and height must be finite numbers.',
      severity: 'error',
    });
  } else if (
    sw < MIN_SURFACE_SIZE_MM ||
    sh < MIN_SURFACE_SIZE_MM ||
    sw > MAX_SURFACE_SIZE_MM ||
    sh > MAX_SURFACE_SIZE_MM
  ) {
    errors.push({
      code: 'SURFACE_SIZE_OUT_OF_RANGE',
      message: `Drawing surface dimensions must be between ${MIN_SURFACE_SIZE_MM} mm and ${MAX_SURFACE_SIZE_MM} mm.`,
      severity: 'error',
    });
  }

  // Validate marker size
  const mSize = config.markerOuterSizeMm;
  if (!Number.isFinite(mSize) || mSize < MIN_MARKER_OUTER_SIZE_MM || mSize > MAX_MARKER_OUTER_SIZE_MM) {
    errors.push({
      code: 'MARKER_SIZE_OUT_OF_RANGE',
      message: `Marker outer size must be between ${MIN_MARKER_OUTER_SIZE_MM} mm and ${MAX_MARKER_OUTER_SIZE_MM} mm.`,
      severity: 'error',
    });
  } else if (spec && mSize < spec.recommendedMinOuterMm) {
    warnings.push({
      code: 'MARKER_SIZE_SMALL',
      message: `${config.dictionary} markers below ${spec.recommendedMinOuterMm} mm may be harder to detect reliably at easel distance.`,
      severity: 'warning',
    });
  }

  // Validate quiet zone >= 1 marker module
  const minQuietMm = spec ? mSize / spec.totalGridSize : 2;
  if (!Number.isFinite(config.quietZoneMm) || config.quietZoneMm <= 0) {
    errors.push({
      code: 'INVALID_QUIET_ZONE',
      message: 'Quiet zone width must be a positive number.',
      severity: 'error',
    });
  } else if (config.quietZoneMm + 1e-3 < minQuietMm) {
    warnings.push({
      code: 'QUIET_ZONE_NARROW',
      message: `Quiet zone (${config.quietZoneMm.toFixed(1)} mm) is narrower than 1 marker module (${minQuietMm.toFixed(
        1
      )} mm).`,
      severity: 'warning',
    });
  }

  // Ensure marker offset clears quiet zone so marker never encroaches on drawing paper
  if (!Number.isFinite(config.markerOffsetFromSurfaceMm) || config.markerOffsetFromSurfaceMm < 0) {
    errors.push({
      code: 'INVALID_OFFSET',
      message: 'Marker offset from drawing surface must be non-negative.',
      severity: 'error',
    });
  } else if (config.markerOffsetFromSurfaceMm + 1e-3 < config.quietZoneMm) {
    warnings.push({
      code: 'OFFSET_INSIDE_QUIET_ZONE',
      message: `Marker offset (${config.markerOffsetFromSurfaceMm} mm) is less than quiet zone (${config.quietZoneMm} mm); paper edge may intrude into the white margin.`,
      severity: 'warning',
    });
  }

  // Ensure all 4 markers sit strictly outside the drawing surface rectangle
  const surfaceRect: RectMm = {
    x1: sp.xMm,
    y1: sp.yMm,
    x2: sp.xMm + sw,
    y2: sp.yMm + sh,
  };

  for (const m of config.markers) {
    const markerRect: RectMm = {
      x1: m.topLeftMm.xMm,
      y1: m.topLeftMm.yMm,
      x2: m.topLeftMm.xMm + m.outerSizeMm,
      y2: m.topLeftMm.yMm + m.outerSizeMm,
    };
    if (rectsOverlap(markerRect, surfaceRect)) {
      errors.push({
        code: 'MARKER_OVERLAPS_SURFACE',
        message: `Marker ${m.corner} (ID ${m.id}) overlaps the drawing surface. Markers must remain strictly outside the paper.`,
        severity: 'error',
      });
    }
  }

  // Ensure no two markers overlap each other (including quiet zones)
  for (let i = 0; i < config.markers.length; i++) {
    const a = config.markers[i];
    const rectA: RectMm = {
      x1: a.topLeftMm.xMm - a.quietZoneMm,
      y1: a.topLeftMm.yMm - a.quietZoneMm,
      x2: a.topLeftMm.xMm + a.outerSizeMm + a.quietZoneMm,
      y2: a.topLeftMm.yMm + a.outerSizeMm + a.quietZoneMm,
    };
    for (let j = i + 1; j < config.markers.length; j++) {
      const b = config.markers[j];
      const rectB: RectMm = {
        x1: b.topLeftMm.xMm - b.quietZoneMm,
        y1: b.topLeftMm.yMm - b.quietZoneMm,
        x2: b.topLeftMm.xMm + b.outerSizeMm + b.quietZoneMm,
        y2: b.topLeftMm.yMm + b.outerSizeMm + b.quietZoneMm,
      };
      if (rectsOverlap(rectA, rectB)) {
        errors.push({
          code: 'MARKERS_OVERLAP',
          message: `Markers ${a.corner} and ${b.corner} quiet zones overlap.`,
          severity: 'error',
        });
      }
    }
  }

  // Verify A4 single-sheet compatibility — never allow silent scaling
  if (
    config.layoutMode === 'integrated-frame' &&
    !canFitIntegratedOnA4(config.boardBoundsMm)
  ) {
    errors.push({
      code: 'INTEGRATED_FRAME_EXCEEDS_A4',
      message: `Integrated board (${config.boardBoundsMm.widthMm} × ${config.boardBoundsMm.heightMm} mm) exceeds the usable 1:1 A4 print area. Switch to Detachable Corner Tabs instead of scaling markers.`,
      severity: 'error',
    });
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

function validateMarkersGeometry(params: {
  dictionary: ArucoDictionaryId;
  markers: readonly RegistrationMarker[];
  markerOuterSizeMm: number;
  quietZoneMm: number;
  markerOffsetFromSurfaceMm: number;
  boardBoundsMm: Size2DMm;
  surface: { xMm: number; yMm: number; widthMm: number; heightMm: number };
  layoutMode: 'integrated-frame' | 'detachable-tabs';
}): { errors: ValidationIssue[]; warnings: ValidationIssue[] } {
  const {
    dictionary,
    markers,
    markerOuterSizeMm,
    quietZoneMm,
    markerOffsetFromSurfaceMm,
    boardBoundsMm,
    surface,
    layoutMode,
  } = params;
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  errors.push(
    ...validateMarkerIds(
      dictionary,
      markers.map((m) => m.id)
    )
  );

  let spec;
  try {
    spec = getDictionarySpec(dictionary);
  } catch {
    spec = null;
  }

  if (
    !Number.isFinite(surface.widthMm) ||
    !Number.isFinite(surface.heightMm)
  ) {
    errors.push({
      code: 'INVALID_SURFACE_SIZE',
      message: 'Drawing surface width and height must be finite numbers.',
      severity: 'error',
    });
  } else if (
    surface.widthMm < MIN_SURFACE_SIZE_MM ||
    surface.heightMm < MIN_SURFACE_SIZE_MM ||
    surface.widthMm > MAX_SURFACE_SIZE_MM ||
    surface.heightMm > MAX_SURFACE_SIZE_MM
  ) {
    errors.push({
      code: 'SURFACE_SIZE_OUT_OF_RANGE',
      message: `Drawing surface dimensions must be between ${MIN_SURFACE_SIZE_MM} mm and ${MAX_SURFACE_SIZE_MM} mm.`,
      severity: 'error',
    });
  }

  if (
    !Number.isFinite(markerOuterSizeMm) ||
    markerOuterSizeMm < MIN_MARKER_OUTER_SIZE_MM ||
    markerOuterSizeMm > MAX_MARKER_OUTER_SIZE_MM
  ) {
    errors.push({
      code: 'MARKER_SIZE_OUT_OF_RANGE',
      message: `Marker outer size must be between ${MIN_MARKER_OUTER_SIZE_MM} mm and ${MAX_MARKER_OUTER_SIZE_MM} mm.`,
      severity: 'error',
    });
  } else if (spec && markerOuterSizeMm < spec.recommendedMinOuterMm) {
    warnings.push({
      code: 'MARKER_SIZE_SMALL',
      message: `${dictionary} markers below ${spec.recommendedMinOuterMm} mm may be harder to detect reliably at easel distance.`,
      severity: 'warning',
    });
  }

  const minQuietMm = spec ? markerOuterSizeMm / spec.totalGridSize : 2;
  if (!Number.isFinite(quietZoneMm) || quietZoneMm <= 0) {
    errors.push({
      code: 'INVALID_QUIET_ZONE',
      message: 'Quiet zone width must be a positive number.',
      severity: 'error',
    });
  } else if (quietZoneMm + 1e-3 < minQuietMm) {
    warnings.push({
      code: 'QUIET_ZONE_NARROW',
      message: `Quiet zone (${quietZoneMm.toFixed(1)} mm) is narrower than 1 marker module (${minQuietMm.toFixed(1)} mm).`,
      severity: 'warning',
    });
  }

  if (!Number.isFinite(markerOffsetFromSurfaceMm) || markerOffsetFromSurfaceMm < 0) {
    errors.push({
      code: 'INVALID_OFFSET',
      message: 'Marker offset from drawing surface must be non-negative.',
      severity: 'error',
    });
  } else if (markerOffsetFromSurfaceMm + 1e-3 < quietZoneMm) {
    warnings.push({
      code: 'OFFSET_INSIDE_QUIET_ZONE',
      message: `Marker offset (${markerOffsetFromSurfaceMm} mm) is less than quiet zone (${quietZoneMm} mm); paper edge may intrude into the white margin.`,
      severity: 'warning',
    });
  }

  const surfaceRect: RectMm = {
    x1: surface.xMm,
    y1: surface.yMm,
    x2: surface.xMm + surface.widthMm,
    y2: surface.yMm + surface.heightMm,
  };

  for (const m of markers) {
    // Check black square stays strictly outside drawing surface
    const markerRect: RectMm = {
      x1: m.topLeftMm.xMm,
      y1: m.topLeftMm.yMm,
      x2: m.topLeftMm.xMm + m.outerSizeMm,
      y2: m.topLeftMm.yMm + m.outerSizeMm,
    };
    if (rectsOverlap(markerRect, surfaceRect)) {
      errors.push({
        code: 'MARKER_OVERLAPS_SURFACE',
        message: `Marker ${m.corner} (ID ${m.id}) overlaps the drawing surface. Markers must remain strictly outside the paper.`,
        severity: 'error',
      });
    }

    // Check full quiet zone footprint stays inside board outer bounds
    const quietRect: RectMm = {
      x1: m.topLeftMm.xMm - m.quietZoneMm,
      y1: m.topLeftMm.yMm - m.quietZoneMm,
      x2: m.topLeftMm.xMm + m.outerSizeMm + m.quietZoneMm,
      y2: m.topLeftMm.yMm + m.outerSizeMm + m.quietZoneMm,
    };
    if (
      quietRect.x1 < -1e-3 ||
      quietRect.y1 < -1e-3 ||
      quietRect.x2 > boardBoundsMm.widthMm + 1e-3 ||
      quietRect.y2 > boardBoundsMm.heightMm + 1e-3
    ) {
      errors.push({
        code: 'QUIET_ZONE_OUTSIDE_BOARD',
        message: `Marker ${m.corner} (ID ${m.id}) quiet zone extends outside the board bounds (${boardBoundsMm.widthMm} × ${boardBoundsMm.heightMm} mm).`,
        severity: 'error',
      });
    }

    // Check marker quiet zone does not overlap drawing surface
    if (rectsOverlap(quietRect, surfaceRect)) {
      errors.push({
        code: 'QUIET_ZONE_OVERLAPS_SURFACE',
        message: `Marker ${m.corner} (ID ${m.id}) quiet zone overlaps the drawing surface.`,
        severity: 'error',
      });
    }

    // Verify uniform marker outer size
    if (Math.abs(m.outerSizeMm - markerOuterSizeMm) > 1e-3) {
      errors.push({
        code: 'MARKER_SIZE_MISMATCH',
        message: `Marker ${m.corner} (ID ${m.id}) outer size (${m.outerSizeMm} mm) does not match board marker size (${markerOuterSizeMm} mm).`,
        severity: 'error',
      });
    }
  }

  for (let i = 0; i < markers.length; i++) {
    const a = markers[i];
    const rectA: RectMm = {
      x1: a.topLeftMm.xMm - a.quietZoneMm,
      y1: a.topLeftMm.yMm - a.quietZoneMm,
      x2: a.topLeftMm.xMm + a.outerSizeMm + a.quietZoneMm,
      y2: a.topLeftMm.yMm + a.outerSizeMm + a.quietZoneMm,
    };
    for (let j = i + 1; j < markers.length; j++) {
      const b = markers[j];
      const rectB: RectMm = {
        x1: b.topLeftMm.xMm - b.quietZoneMm,
        y1: b.topLeftMm.yMm - b.quietZoneMm,
        x2: b.topLeftMm.xMm + b.outerSizeMm + b.quietZoneMm,
        y2: b.topLeftMm.yMm + b.outerSizeMm + b.quietZoneMm,
      };
      if (rectsOverlap(rectA, rectB)) {
        errors.push({
          code: 'MARKERS_OVERLAP',
          message: `Markers ${a.corner} and ${b.corner} quiet zones overlap.`,
          severity: 'error',
        });
      }
    }
  }

  if (layoutMode === 'integrated-frame' && !canFitIntegratedOnA4(boardBoundsMm)) {
    errors.push({
      code: 'INTEGRATED_FRAME_EXCEEDS_A4',
      message: `Integrated board (${boardBoundsMm.widthMm} × ${boardBoundsMm.heightMm} mm) exceeds the usable 1:1 A4 print area (190 × 235 mm). Switch to Detachable Corner Tabs instead of scaling markers.`,
      severity: 'error',
    });
  }

  return { errors, warnings };
}

/**
 * Validate a reusable physical `ArRegistrationBoard` (schemaVersion 2).
 */
export function validateBoard(board: ArRegistrationBoard): RegistrationValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  if (!board.boardId || !board.boardId.trim()) {
    errors.push({
      code: 'MISSING_BOARD_ID',
      message: 'Registration Board ID is required.',
      severity: 'error',
    });
  }

  if (!board.name || !board.name.trim()) {
    errors.push({
      code: 'MISSING_BOARD_NAME',
      message: 'Registration Board name is required.',
      severity: 'error',
    });
  }

  if (board.schemaVersion !== 2) {
    errors.push({
      code: 'INVALID_SCHEMA_VERSION',
      message: `Unsupported board schema version: ${String(board.schemaVersion)}.`,
      severity: 'error',
    });
  }

  const geomCheck = validateMarkersGeometry({
    dictionary: board.dictionary,
    markers: board.markers,
    markerOuterSizeMm: board.markerOuterSizeMm,
    quietZoneMm: board.quietZoneMm,
    markerOffsetFromSurfaceMm: board.markerOffsetFromSurfaceMm,
    boardBoundsMm: board.boardBoundsMm,
    surface: {
      xMm: board.referenceSurfaceMm.positionMm.xMm,
      yMm: board.referenceSurfaceMm.positionMm.yMm,
      widthMm: board.referenceSurfaceMm.widthMm,
      heightMm: board.referenceSurfaceMm.heightMm,
    },
    layoutMode: board.layoutMode,
  });

  errors.push(...geomCheck.errors);
  warnings.push(...geomCheck.warnings);

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

/**
 * Validate a project-specific `ArProjectCalibration` against the reusable
 * physical `ArRegistrationBoard` it references.
 */
export function validateProjectCalibration(
  board: ArRegistrationBoard,
  calibration: ArProjectCalibration
): RegistrationValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  if (!calibration.boardId || calibration.boardId !== board.boardId) {
    errors.push({
      code: 'BOARD_ID_MISMATCH',
      message: `Calibration references board "${calibration.boardId}" which does not match "${board.boardId}".`,
      severity: 'error',
    });
  }

  const { widthMm: sw, heightMm: sh, positionMm: sp } = calibration.drawingSurface;
  if (!Number.isFinite(sw) || !Number.isFinite(sh)) {
    errors.push({
      code: 'INVALID_SURFACE_SIZE',
      message: 'Drawing surface width and height must be finite numbers.',
      severity: 'error',
    });
  } else if (
    sw < MIN_SURFACE_SIZE_MM ||
    sh < MIN_SURFACE_SIZE_MM ||
    sw > MAX_SURFACE_SIZE_MM ||
    sh > MAX_SURFACE_SIZE_MM
  ) {
    errors.push({
      code: 'SURFACE_SIZE_OUT_OF_RANGE',
      message: `Drawing surface dimensions must be between ${MIN_SURFACE_SIZE_MM} mm and ${MAX_SURFACE_SIZE_MM} mm.`,
      severity: 'error',
    });
  }

  const clearArea = computeBoardInteriorClearArea(board);
  const surfaceRect: RectMm = {
    x1: sp.xMm,
    y1: sp.yMm,
    x2: sp.xMm + sw,
    y2: sp.yMm + sh,
  };

  if (
    surfaceRect.x1 < clearArea.xMm - 1e-3 ||
    surfaceRect.y1 < clearArea.yMm - 1e-3 ||
    surfaceRect.x2 > clearArea.xMm + clearArea.widthMm + 1e-3 ||
    surfaceRect.y2 > clearArea.yMm + clearArea.heightMm + 1e-3
  ) {
    errors.push({
      code: 'PAPER_EXCEEDS_BOARD_CLEAR_AREA',
      message: `Drawing paper (${sw} × ${sh} mm) exceeds the clear interior area (${clearArea.widthMm} × ${clearArea.heightMm} mm) inside board ${board.boardId}'s markers and quiet zones. Select a larger board or create a new board sized for this paper.`,
      severity: 'error',
    });
  }

  for (const m of board.markers) {
    const quietRect: RectMm = {
      x1: m.topLeftMm.xMm - m.quietZoneMm,
      y1: m.topLeftMm.yMm - m.quietZoneMm,
      x2: m.topLeftMm.xMm + m.outerSizeMm + m.quietZoneMm,
      y2: m.topLeftMm.yMm + m.outerSizeMm + m.quietZoneMm,
    };
    if (rectsOverlap(surfaceRect, quietRect)) {
      errors.push({
        code: 'MARKER_OVERLAPS_SURFACE',
        message: `Drawing paper intrudes into marker ${m.corner} (ID ${m.id}) or its white quiet zone.`,
        severity: 'error',
      });
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}
