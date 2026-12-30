/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Stage 3.2A Automated Verification Suite — AR Trace Readiness Gate
 *
 * Covers:
 *   1. No active saved project
 *   2. Project without AR calibration
 *   3. Referenced physical board missing
 *   4. Invalid board geometry / metadata
 *   5. Invalid paper geometry (overflows board clear area & malformed surface)
 *   6. Legacy Stage 1 calibration requiring migration
 *   7. Valid saved project calibration (exact board, calibration, surface returned)
 *   8. Calibration references the exact matching board when multiple boards exist
 *   9. Never falls back to another board when referenced board is absent
 *  10. Board loading and board load error handled separately from missing board
 *
 * Run with: npx tsx scripts/test-ar-trace-readiness.ts
 */

import assert from 'node:assert/strict';
import {
  DEFAULT_ARUCO_DICTIONARY,
  createProjectCalibration,
  createRegistrationBoard,
  evaluateArTraceReadiness,
} from '../src/ar';
import type {
  ArProjectCalibration,
  ArRegistrationBoard,
  ArRegistrationConfig,
} from '../src/ar/types';
import type { BreakdownProject } from '../src/types/project';

function makeProject(overrides: Partial<BreakdownProject> = {}): BreakdownProject {
  return {
    id: 'proj-alpha',
    name: 'Portrait Study',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    originalImage: 'data:image/png;base64,iVBORw0KGgo=',
    mode: 'value',
    layersCount: 6,
    showOutline: true,
    outlineOpacity: 0.6,
    outlineThreshold: 40,
    selectedPaletteId: 'doms-12',
    ...overrides,
  };
}

function makeBoard(
  name: string,
  paperPresetId: 'A5' | 'A4' | 'A3' = 'A4',
  existingBoards: readonly ArRegistrationBoard[] = []
): ArRegistrationBoard {
  return createRegistrationBoard(
    {
      name,
      dictionary: DEFAULT_ARUCO_DICTIONARY,
      paperPresetId,
      orientation: 'portrait',
    },
    existingBoards
  );
}

function makeLegacyRegistration(board: ArRegistrationBoard, projectId: string): ArRegistrationConfig {
  return {
    schemaVersion: 1,
    sheetVersion: board.sheetVersion,
    projectId,
    boardId: board.boardId,
    dictionary: board.dictionary,
    layoutMode: board.layoutMode,
    markerOuterSizeMm: board.markerOuterSizeMm,
    quietZoneMm: board.quietZoneMm,
    markerOffsetFromSurfaceMm: board.markerOffsetFromSurfaceMm,
    coordinateSystem: { ...board.coordinateSystem },
    boardBoundsMm: { ...board.boardBoundsMm },
    verificationDistancesMm: { ...board.verificationDistancesMm },
    drawingSurface: {
      ...board.referenceSurfaceMm,
      positionMm: { ...board.referenceSurfaceMm.positionMm },
    },
    markers: board.markers,
    createdAt: board.createdAt,
    updatedAt: board.updatedAt,
  };
}

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`PASS [${passed}] ${name}`);
}

const boardA4 = makeBoard('Studio A4 Board', 'A4');
const boardA5 = makeBoard('Travel A5 Board', 'A5', [boardA4]);
const validCalA4 = createProjectCalibration(boardA4, {
  paperPresetId: 'A4',
  orientation: 'portrait',
});
const validCalA5 = createProjectCalibration(boardA5, {
  paperPresetId: 'A5',
  orientation: 'portrait',
});

// 1. No active project
test('Blocks when there is no active saved project', () => {
  const res = evaluateArTraceReadiness(null, [boardA4]);
  assert.equal(res.status, 'blocked');
  assert.equal(res.ready, false);
  assert.equal(res.reason, 'no-project');
});

// 2. Project without AR calibration
test('Blocks when project has no saved AR calibration', () => {
  const project = makeProject({ arCalibration: undefined, arRegistration: undefined });
  const res = evaluateArTraceReadiness(project, [boardA4]);
  assert.equal(res.status, 'blocked');
  assert.equal(res.ready, false);
  assert.equal(res.reason, 'no-calibration');
});

// 3. Referenced board missing
test('Blocks with board-missing when referenced board does not exist', () => {
  const project = makeProject({ arCalibration: validCalA4 });
  const res = evaluateArTraceReadiness(project, []);
  assert.equal(res.status, 'blocked');
  assert.equal(res.ready, false);
  assert.equal(res.reason, 'board-missing');
  assert.ok(res.message.includes(boardA4.boardId));
});

// 4. Invalid board
test('Blocks with invalid-board when referenced board fails validateBoard', () => {
  const corruptedBoard: ArRegistrationBoard = {
    ...boardA4,
    name: '   ', // triggers MISSING_BOARD_NAME in validateBoard
  };
  const project = makeProject({ arCalibration: validCalA4 });
  const res = evaluateArTraceReadiness(project, [corruptedBoard]);
  assert.equal(res.status, 'blocked');
  assert.equal(res.ready, false);
  assert.equal(res.reason, 'invalid-board');
  assert.ok((res.details?.length ?? 0) > 0);
});

// 5. Invalid paper geometry
test('Blocks with invalid-calibration when paper exceeds board clear area', () => {
  const oversizedCal: ArProjectCalibration = {
    ...validCalA5,
    drawingSurface: {
      ...validCalA5.drawingSurface,
      presetId: 'CUSTOM',
      name: 'Oversized Custom',
      widthMm: boardA5.boardBoundsMm.widthMm + 100,
      heightMm: boardA5.boardBoundsMm.heightMm + 100,
    },
  };
  const project = makeProject({ arCalibration: oversizedCal });
  const res = evaluateArTraceReadiness(project, [boardA5]);
  assert.equal(res.status, 'blocked');
  assert.equal(res.ready, false);
  assert.equal(res.reason, 'invalid-calibration');
  assert.ok((res.details?.length ?? 0) > 0);
});

// 5b. Malformed drawingSurface does not throw
test('Blocks safely with invalid-calibration when drawingSurface is malformed', () => {
  const malformedCal = {
    ...validCalA4,
    drawingSurface: undefined as unknown as ArProjectCalibration['drawingSurface'],
  };
  const project = makeProject({ arCalibration: malformedCal });
  const res = evaluateArTraceReadiness(project, [boardA4]);
  assert.equal(res.status, 'blocked');
  assert.equal(res.ready, false);
  assert.equal(res.reason, 'invalid-calibration');
});

// 6. Legacy calibration without migration
test('Blocks with legacy-unmigrated when project only has Stage 1 arRegistration', () => {
  const project = makeProject({
    arCalibration: undefined,
    arRegistration: makeLegacyRegistration(boardA4, 'proj-alpha'),
  });
  const res = evaluateArTraceReadiness(project, [boardA4]);
  assert.equal(res.status, 'blocked');
  assert.equal(res.ready, false);
  assert.equal(res.reason, 'legacy-unmigrated');
  assert.ok(res.message.includes(boardA4.boardId));
});

// 7. Valid saved project calibration
test('Returns ready with exact board, calibration, and drawingSurface', () => {
  const project = makeProject({ arCalibration: validCalA4 });
  const res = evaluateArTraceReadiness(project, [boardA4]);
  assert.equal(res.status, 'ready');
  assert.equal(res.ready, true);
  assert.equal(res.projectId, project.id);
  assert.equal(res.board.boardId, boardA4.boardId);
  assert.equal(res.calibration.boardId, validCalA4.boardId);
  assert.deepEqual(res.drawingSurface, validCalA4.drawingSurface);
});

// 8. Calibration references the exact correct board among multiple boards
test('Selects the exact referenced board when multiple boards are loaded', () => {
  const project = makeProject({ arCalibration: validCalA5 });
  const res = evaluateArTraceReadiness(project, [boardA4, boardA5]);
  assert.equal(res.status, 'ready');
  assert.equal(res.ready, true);
  assert.equal(res.board.boardId, boardA5.boardId);
  assert.equal(res.board.name, 'Travel A5 Board');
  assert.notEqual(res.board.boardId, boardA4.boardId);
});

// 9. Never falls back to another board
test('Never falls back to another available board if referenced board is missing', () => {
  const project = makeProject({ arCalibration: validCalA5 });
  const res = evaluateArTraceReadiness(project, [boardA4]);
  assert.equal(res.status, 'blocked');
  assert.equal(res.ready, false);
  assert.equal(res.reason, 'board-missing');
  assert.equal(res.board, undefined);
  assert.ok(res.message.includes(boardA5.boardId));
});

// 10. Board loading & sync error handled separately from missing board
test('Returns loading status while AR boards are synchronizing', () => {
  const project = makeProject({ arCalibration: validCalA4 });
  const res = evaluateArTraceReadiness(project, [], { boardsLoading: true });
  assert.equal(res.status, 'loading');
  assert.equal(res.ready, false);
  assert.equal(res.reason, 'boards-loading');
});

test('Returns boards-load-error instead of board-missing when board sync fails', () => {
  const project = makeProject({ arCalibration: validCalA4 });
  const res = evaluateArTraceReadiness(project, [], {
    boardsLoading: false,
    boardsLoadError: 'Missing or insufficient permissions.',
  });
  assert.equal(res.status, 'blocked');
  assert.equal(res.ready, false);
  assert.equal(res.reason, 'boards-load-error');
  assert.deepEqual(res.details, ['Missing or insufficient permissions.']);
});

console.log(`\nALL ${passed} TESTS PASSED`);
