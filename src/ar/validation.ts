/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { canFitIntegratedOnA4 } from './geometry';
import { getDictionarySpec } from './markerService';
import {
  ArRegistrationConfig,
  ArucoDictionaryId,
  RegistrationValidationResult,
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
