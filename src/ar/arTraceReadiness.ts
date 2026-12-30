/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure readiness gate for launching AR Trace from the Trace workflow.
 *
 * Strictly reuses existing `validateBoard` and `validateProjectCalibration`
 * checks. Never substitutes another board, never invents a default paper size,
 * and never reuses calibration from another project.
 */

import type { BreakdownProject } from '../types/project';
import type {
  ArProjectCalibration,
  ArRegistrationBoard,
  DrawingSurfaceGeometry,
} from './types';
import { validateBoard, validateProjectCalibration } from './validation';

export type ArTraceBlockedReason =
  | 'no-project'
  | 'no-calibration'
  | 'legacy-unmigrated'
  | 'boards-load-error'
  | 'board-missing'
  | 'invalid-board'
  | 'invalid-calibration';

export interface EvaluateArTraceReadinessOptions {
  /**
   * True while authentication or AR board library synchronization
   * (localStorage or Firestore subscription) has not yet completed.
   */
  boardsLoading?: boolean;
  /**
   * Optional load error message from AR board synchronization.
   * Kept strictly separate from `board-missing` so transient sync/permission
   * failures are never misreported as deleted boards.
   */
  boardsLoadError?: string | null;
}

export interface ArTraceReadinessReady {
  status: 'ready';
  ready: true;
  projectId: string;
  board: ArRegistrationBoard;
  calibration: ArProjectCalibration;
  drawingSurface: DrawingSurfaceGeometry;
}

export interface ArTraceReadinessLoading {
  status: 'loading';
  ready: false;
  reason: 'boards-loading';
  message: string;
  calibration: ArProjectCalibration;
}

export interface ArTraceReadinessBlocked {
  status: 'blocked';
  ready: false;
  reason: ArTraceBlockedReason;
  message: string;
  details?: string[];
  board?: ArRegistrationBoard;
  calibration?: ArProjectCalibration;
}

export type ArTraceReadinessResult =
  | ArTraceReadinessReady
  | ArTraceReadinessLoading
  | ArTraceReadinessBlocked;

function hasUsableDrawingSurface(
  surface: DrawingSurfaceGeometry | null | undefined
): surface is DrawingSurfaceGeometry {
  if (!surface || typeof surface !== 'object') return false;
  if (!surface.positionMm || typeof surface.positionMm !== 'object') return false;
  return (
    typeof surface.widthMm === 'number' &&
    typeof surface.heightMm === 'number' &&
    typeof surface.positionMm.xMm === 'number' &&
    typeof surface.positionMm.yMm === 'number'
  );
}

/**
 * Evaluate whether AR Trace can safely start for the given active project
 * and loaded reusable physical registration boards.
 */
export function evaluateArTraceReadiness(
  project: BreakdownProject | null | undefined,
  boards: readonly ArRegistrationBoard[],
  options?: EvaluateArTraceReadinessOptions
): ArTraceReadinessResult {
  if (!project) {
    return {
      status: 'blocked',
      ready: false,
      reason: 'no-project',
      message:
        'Save this workspace as a project and configure a physical registration board in Advanced AR Setup before using AR Trace.',
    };
  }

  const calibration = project.arCalibration ?? null;
  if (!calibration) {
    if (project.arRegistration) {
      return {
        status: 'blocked',
        ready: false,
        reason: 'legacy-unmigrated',
        message: `Project "${project.name}" uses a legacy Stage 1 registration (${project.arRegistration.boardId}) that must be migrated in Advanced AR Setup before AR Trace can run.`,
      };
    }

    return {
      status: 'blocked',
      ready: false,
      reason: 'no-calibration',
      message: `No physical registration board calibration is saved for "${project.name}". Open Advanced AR Setup to link a board and configure your paper size.`,
    };
  }

  const calibrationBoardId =
    typeof calibration.boardId === 'string' ? calibration.boardId.trim() : '';

  if (!calibrationBoardId) {
    return {
      status: 'blocked',
      ready: false,
      reason: 'invalid-calibration',
      message:
        'The saved AR calibration is missing its registration board ID. Open Advanced AR Setup to re-save the calibration.',
      details: ['Calibration boardId is empty or missing.'],
      calibration,
    };
  }

  if (options?.boardsLoading) {
    return {
      status: 'loading',
      ready: false,
      reason: 'boards-loading',
      message: 'Loading saved physical registration boards…',
      calibration,
    };
  }

  const matchedBoard = boards.find((b) => b.boardId === calibrationBoardId);

  if (!matchedBoard) {
    const loadError = options?.boardsLoadError?.trim();
    if (loadError) {
      return {
        status: 'blocked',
        ready: false,
        reason: 'boards-load-error',
        message: `Could not verify physical board "${calibrationBoardId}" because the AR board library failed to load.`,
        details: [loadError],
        calibration,
      };
    }

    return {
      status: 'blocked',
      ready: false,
      reason: 'board-missing',
      message: `Saved physical registration board "${calibrationBoardId}" was not found. Open Advanced AR Setup to restore or select a board.`,
      calibration,
    };
  }

  const boardValidation = validateBoard(matchedBoard);
  if (!boardValidation.valid) {
    return {
      status: 'blocked',
      ready: false,
      reason: 'invalid-board',
      message: `Physical registration board "${matchedBoard.name}" (${matchedBoard.boardId}) failed validation. Open Advanced AR Setup to inspect or recreate it.`,
      details: boardValidation.errors.map((e) => e.message),
      board: matchedBoard,
      calibration,
    };
  }

  if (!hasUsableDrawingSurface(calibration.drawingSurface)) {
    return {
      status: 'blocked',
      ready: false,
      reason: 'invalid-calibration',
      message: `The saved paper geometry for "${project.name}" is missing or malformed. Open Advanced AR Setup to recalibrate.`,
      details: ['Saved drawingSurface or its positionMm coordinates are missing or invalid.'],
      board: matchedBoard,
      calibration,
    };
  }

  const calibrationValidation = validateProjectCalibration(matchedBoard, calibration);
  if (!calibrationValidation.valid) {
    return {
      status: 'blocked',
      ready: false,
      reason: 'invalid-calibration',
      message: `The saved AR calibration for "${project.name}" is incompatible with board "${matchedBoard.name}". Open Advanced AR Setup to recalibrate.`,
      details: calibrationValidation.errors.map((e) => e.message),
      board: matchedBoard,
      calibration,
    };
  }

  return {
    status: 'ready',
    ready: true,
    projectId: project.id,
    board: matchedBoard,
    calibration,
    drawingSurface: calibration.drawingSurface,
  };
}
