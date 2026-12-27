/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Stage 1.1 Automated Verification Suite for Advanced AR Reusable Boards & Validation.
 *
 * Run with: npx tsx scripts/test-ar-stage1.ts
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  A4_INTEGRATED_USABLE_AREA_MM,
  A4_SHEET_MM,
  DEFAULT_MARKER_OUTER_SIZE_MM,
  LOCAL_AR_BOARDS_KEY,
  LOCAL_AR_META_KEY,
  PAPER_SIZE_PRESETS,
  allocateUniqueMarkerIds,
  applyBoardMetadataUpdate,
  assertBoardIdentityImmutable,
  canFitIntegratedOnA4,
  computeBoardBounds,
  computeBoardGapMm,
  computeBoardInteriorClearArea,
  computeBoardQuietZoneMm,
  computeSurfacePlacementOnBoard,
  createLocalArBoardAtomic,
  createProjectCalibration,
  createRegistrationBoard,
  createRegistrationConfig,
  deleteLocalArBoardSafe,
  extractProjectReferencedBoardIds,
  findProjectsReferencingBoard,
  generateBoardPdfDocument,
  generateMarkerMatrix,
  generateMarkerSvg,
  generateRegistrationPdfDocument,
  isValidArBoardRecord,
  migrateLegacyRegistrationToBoardAndCalibration,
  normalizeUsedBoardIds,
  readLocalArBoards,
  readLocalArMeta,
  reserveNextBoardAndLedger,
  saveExistingLocalArBoardSafe,
  saveMigratedLocalArBoardAtomic,
  updateLocalArBoardMetadata,
  validateBoard,
  validateMarkerIds,
  validateProjectCalibration,
  validateRegistrationConfig,
  withLocalAllocationLock,
} from '../src/ar';
import type { ArDictionaryLedger, IndexedDbLeaseRecord } from '../src/ar/allocation';
import type { ArRegistrationBoard } from '../src/ar/types';

const require = createRequire(import.meta.url);
const { AR } = require('../node_modules/js-aruco2/src/aruco.js');
require('../node_modules/js-aruco2/src/dictionaries/aruco_4x4_1000.js');

/**
 * Render a MarkerMatrixData to an RGBA pixel buffer (with white quiet zone)
 * rotated clockwise by `rotate90CwSteps * 90°`, so we can verify returned ID,
 * Hamming distance, AND exact corner ordering via js-aruco2's AR.Detector.
 */
function renderMatrixToRgba(
  matrix: boolean[][],
  cellPx: number = 24,
  quietModules: number = 2,
  rotate90CwSteps: number = 0
): {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  expectedCorners: Array<{ x: number; y: number }>;
} {
  const n = matrix.length;
  const totalModules = n + quietModules * 2;
  const size = totalModules * cellPx;
  const data = new Uint8ClampedArray(size * size * 4);
  data.fill(255); // Pure white background & quiet zone

  const steps = ((rotate90CwSteps % 4) + 4) % 4;

  // Map source (r, c) into destination rotated clockwise by `steps * 90°`
  const destCoord = (r: number, c: number): [number, number] => {
    let rr = r;
    let cc = c;
    for (let s = 0; s < steps; s++) {
      const nr = cc;
      const nc = n - 1 - rr;
      rr = nr;
      cc = nc;
    }
    return [rr, cc];
  };

  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) {
        const [dr, dc] = destCoord(r, c);
        const y0 = (dr + quietModules) * cellPx;
        const x0 = (dc + quietModules) * cellPx;
        for (let y = y0; y < y0 + cellPx; y++) {
          for (let x = x0; x < x0 + cellPx; x++) {
            const idx = (y * size + x) * 4;
            data[idx] = 0;
            data[idx + 1] = 0;
            data[idx + 2] = 0;
            data[idx + 3] = 255;
          }
        }
      }
    }
  }

  // Exact pixel outer boundaries of the rotated marker square: [TL, TR, BR, BL]
  const minP = quietModules * cellPx;
  const maxP = (quietModules + n) * cellPx - 1;
  const baseCorners = [
    { x: minP, y: minP }, // image TL
    { x: maxP, y: minP }, // image TR
    { x: maxP, y: maxP }, // image BR
    { x: minP, y: maxP }, // image BL
  ];
  // When the marker is rotated CW by `steps` 90° turns, its logical corner 0 (TL)
  // moves to image corner index `steps % 4`, corner 1 (TR) to `(steps + 1) % 4`, etc.
  const expectedCorners = [
    baseCorners[steps % 4],
    baseCorners[(steps + 1) % 4],
    baseCorners[(steps + 2) % 4],
    baseCorners[(steps + 3) % 4],
  ];

  return { width: size, height: size, data, expectedCorners };
}

function assertCornersMatch(
  actual: Array<{ x: number; y: number }>,
  expected: Array<{ x: number; y: number }>,
  tolerancePx: number = 3,
  label: string = ''
) {
  assert.equal(actual.length, 4, `${label}: expected 4 corners`);
  for (let i = 0; i < 4; i++) {
    const dx = Math.abs(actual[i].x - expected[i].x);
    const dy = Math.abs(actual[i].y - expected[i].y);
    assert.ok(
      dx <= tolerancePx && dy <= tolerancePx,
      `${label}: corner ${i} mismatch — actual=(${actual[i].x},${actual[i].y}) expected=(${expected[i].x},${expected[i].y})`
    );
  }
}

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (err: any) {
    console.error(`FAIL  ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

// ---------------------------------------------------------------------------
// 1. Reusable Board Persistence & Unique Collision-Free Marker Allocation
// ---------------------------------------------------------------------------

test('Deterministic board persistence round-trips identically through JSON storage', () => {
  const board = createRegistrationBoard({
    name: 'Studio A4 Rigid Board',
    boardId: 'PB-AR-TEST-0001',
    dictionary: 'ARUCO_MIP_36h12',
    paperPresetId: 'A4',
    orientation: 'portrait',
    markerOuterSizeMm: 32,
    createdAt: '2026-12-27T01:00:00.000Z',
  });

  const serialized = JSON.stringify(board);
  const restored = JSON.parse(serialized) as ArRegistrationBoard;

  assert.deepEqual(restored, board);
  assert.equal(restored.schemaVersion, 2);
  assert.equal(validateBoard(restored).valid, true);
});

test('Creating multiple boards avoids marker-ID collisions across the same user library', () => {
  const boards: ArRegistrationBoard[] = [];
  const seenIds = new Set<number>();

  for (let i = 0; i < 5; i++) {
    const b = createRegistrationBoard(
      {
        name: `Board ${i + 1}`,
        dictionary: 'ARUCO_MIP_36h12',
        paperPresetId: 'A4',
      },
      boards
    );
    assert.equal(b.markers.length, 4);
    for (const m of b.markers) {
      assert.equal(
        seenIds.has(m.id),
        false,
        `Collision detected: marker ID ${m.id} reused across boards`
      );
      seenIds.add(m.id);
    }
    boards.push(b);
  }

  assert.equal(seenIds.size, 20);
  // Ensure board IDs are all unique as well
  assert.equal(new Set(boards.map((b) => b.boardId)).size, 5);
});

test('Board creation avoids colliding with legacy Stage 1 project registrations', () => {
  const legacy = createRegistrationConfig({
    projectId: 'legacy-proj-99',
    dictionary: 'ARUCO_MIP_36h12',
    paperPresetId: 'A4',
    createdAt: '2026-06-01T00:00:00.000Z',
  });
  const legacyIds = new Set(legacy.markers.map((m) => m.id));

  const newBoard = createRegistrationBoard(
    {
      name: 'New Reusable Board',
      dictionary: 'ARUCO_MIP_36h12',
      paperPresetId: 'A4',
    },
    [],
    [legacy]
  );

  for (const m of newBoard.markers) {
    assert.equal(legacyIds.has(m.id), false);
  }
});

test('allocateUniqueMarkerIds throws clearly when dictionary pool is exhausted', () => {
  const almostAll = Array.from({ length: 248 }, (_, i) => i);
  assert.throws(() => allocateUniqueMarkerIds('ARUCO_MIP_36h12', almostAll, 4));
  const twoLeft = allocateUniqueMarkerIds('ARUCO_MIP_36h12', almostAll, 2);
  assert.deepEqual(twoLeft, [248, 249]);
});

// ---------------------------------------------------------------------------
// 2. Reusing One Physical Board Across Multiple Projects
// ---------------------------------------------------------------------------

test('One reusable board can calibrate multiple different projects without altering marker IDs', () => {
  const board = createRegistrationBoard({
    name: 'Shared Easel Board',
    dictionary: 'ARUCO_MIP_36h12',
    paperPresetId: 'A3',
    orientation: 'portrait',
    markerOuterSizeMm: 36,
    createdAt: '2026-12-27T01:00:00.000Z',
  });
  const originalSnapshot = JSON.stringify(board);

  const calA = createProjectCalibration(board, {
    paperPresetId: 'A4',
    orientation: 'portrait',
  });
  const calB = createProjectCalibration(board, {
    paperPresetId: 'A5',
    orientation: 'landscape',
  });
  const calC = createProjectCalibration(board, {
    paperPresetId: 'CUSTOM',
    orientation: 'portrait',
    customSizeMm: { widthMm: 240, heightMm: 320 },
  });

  // All three projects reference the exact same physical board ID
  assert.equal(calA.boardId, board.boardId);
  assert.equal(calB.boardId, board.boardId);
  assert.equal(calC.boardId, board.boardId);

  // Each project calibration passes validation inside the board's clear interior
  assert.equal(validateProjectCalibration(board, calA).valid, true);
  assert.equal(validateProjectCalibration(board, calB).valid, true);
  assert.equal(validateProjectCalibration(board, calC).valid, true);

  // Oversized paper is strictly rejected (never overlaps markers or quiet zones)
  const oversized = computeSurfacePlacementOnBoard(board, 'CUSTOM', 'portrait', {
    widthMm: 500,
    heightMm: 600,
  });
  assert.equal(oversized.fitsInsideBoard, false);
  assert.ok(oversized.overflowWidthMm > 0);
  assert.ok(oversized.overflowHeightMm > 0);
  assert.throws(() =>
    createProjectCalibration(board, {
      paperPresetId: 'CUSTOM',
      orientation: 'portrait',
      customSizeMm: { widthMm: 500, heightMm: 600 },
    })
  );

  // Board itself was never mutated
  assert.equal(JSON.stringify(board), originalSnapshot);
});

test('Legacy Stage 1 registration migrates safely preserving identical boardId, markers, and coords', () => {
  const legacy = createRegistrationConfig({
    projectId: 'project-legacy-01',
    dictionary: 'ARUCO_4X4_250',
    paperPresetId: 'A4',
    orientation: 'portrait',
    markerOuterSizeMm: 32,
    createdAt: '2026-05-10T12:00:00.000Z',
  });

  const { board, calibration } = migrateLegacyRegistrationToBoardAndCalibration(
    legacy,
    'Migrated A4 Frame'
  );

  assert.equal(board.schemaVersion, 2);
  assert.equal(board.boardId, legacy.boardId);
  assert.equal(board.dictionary, legacy.dictionary);
  assert.equal(board.layoutMode, legacy.layoutMode);
  assert.equal(board.createdAt, legacy.createdAt);
  assert.equal(board.legacySourceProjectId, 'project-legacy-01');
  assert.deepEqual(board.boardBoundsMm, legacy.boardBoundsMm);
  assert.deepEqual(board.markers, legacy.markers);
  assert.equal(calibration.boardId, legacy.boardId);
  assert.deepEqual(calibration.drawingSurface, legacy.drawingSurface);
  assert.equal(validateBoard(board).valid, true);
  assert.equal(validateProjectCalibration(board, calibration).valid, true);
});

// ---------------------------------------------------------------------------
// 3. Physical Geometry & Honest A4 Print Bounds (All Presets)
// ---------------------------------------------------------------------------

test('A6 preset description and A4 fit checks are strictly honest (default 32mm vs compact 28mm)', () => {
  const a6Preset = PAPER_SIZE_PRESETS.find((p) => p.id === 'A6');
  assert.ok(a6Preset);
  assert.ok(
    a6Preset.description.includes('28') && a6Preset.description.includes('detachable'),
    'A6 preset description must accurately note compact marker requirement for A4 fit'
  );

  // A6 portrait at DEFAULT 32 mm markers -> 197 × 240 mm > 190 × 235 mm -> MUST NOT claim to fit!
  const q32 = computeBoardQuietZoneMm(DEFAULT_MARKER_OUTER_SIZE_MM); // 6
  const g32 = computeBoardGapMm(q32); // 8
  const a6PortDefault = computeBoardBounds(105, 148, DEFAULT_MARKER_OUTER_SIZE_MM, q32, g32);
  assert.equal(a6PortDefault.widthMm, 197);
  assert.equal(a6PortDefault.heightMm, 240);
  assert.equal(canFitIntegratedOnA4(a6PortDefault), false);

  const a6BoardDefault = createRegistrationBoard({
    name: 'A6 Default 32mm',
    paperPresetId: 'A6',
    orientation: 'portrait',
    markerOuterSizeMm: 32,
    requestedLayoutMode: 'integrated-frame', // must auto-fallback to detachable-tabs, NOT scale
  });
  assert.equal(a6BoardDefault.layoutMode, 'detachable-tabs');
  assert.equal(validateBoard(a6BoardDefault).valid, true);

  // A6 portrait at COMPACT 28 mm markers -> 189 × 232 mm <= 190 × 235 mm -> FITS!
  const q28 = computeBoardQuietZoneMm(28); // 6
  const g28 = computeBoardGapMm(q28); // 8
  const a6PortCompact = computeBoardBounds(105, 148, 28, q28, g28);
  assert.equal(a6PortCompact.widthMm, 189);
  assert.equal(a6PortCompact.heightMm, 232);
  assert.equal(canFitIntegratedOnA4(a6PortCompact), true);
  assert.ok(a6PortCompact.widthMm <= A4_INTEGRATED_USABLE_AREA_MM.widthMm);
  assert.ok(a6PortCompact.heightMm <= A4_INTEGRATED_USABLE_AREA_MM.heightMm);

  const a6BoardCompact = createRegistrationBoard({
    name: 'A6 Compact 28mm',
    paperPresetId: 'A6',
    orientation: 'portrait',
    markerOuterSizeMm: 28,
    requestedLayoutMode: 'integrated-frame',
  });
  assert.equal(a6BoardCompact.layoutMode, 'integrated-frame');
  assert.equal(validateBoard(a6BoardCompact).valid, true);

  // A6 landscape at BOTH 32 mm (240×197) and 28 mm (232×189) exceeds portrait A4 width (190 mm)
  assert.equal(canFitIntegratedOnA4(computeBoardBounds(148, 105, 32, q32, g32)), false);
  assert.equal(canFitIntegratedOnA4(computeBoardBounds(148, 105, 28, q28, g28)), false);
  const a6Landscape = createRegistrationBoard({
    name: 'A6 Landscape',
    paperPresetId: 'A6',
    orientation: 'landscape',
    markerOuterSizeMm: 28,
    requestedLayoutMode: 'integrated-frame',
  });
  assert.equal(a6Landscape.layoutMode, 'detachable-tabs');
});

test('A5, A4, US Letter, A3, and custom presets obey quiet zone, clear-area, and A4 bounds invariants', () => {
  const cases: Array<{
    presetId: 'A5' | 'A4' | 'LETTER' | 'A3' | 'CUSTOM';
    orientation: 'portrait' | 'landscape';
    custom?: { widthMm: number; heightMm: number };
    expectIntegrated: boolean;
  }> = [
    { presetId: 'A5', orientation: 'portrait', expectIntegrated: false },
    { presetId: 'A5', orientation: 'landscape', expectIntegrated: false },
    { presetId: 'A4', orientation: 'portrait', expectIntegrated: false },
    { presetId: 'A4', orientation: 'landscape', expectIntegrated: false },
    { presetId: 'LETTER', orientation: 'portrait', expectIntegrated: false },
    { presetId: 'A3', orientation: 'portrait', expectIntegrated: false },
    { presetId: 'A3', orientation: 'landscape', expectIntegrated: false },
    {
      presetId: 'CUSTOM',
      orientation: 'portrait',
      custom: { widthMm: 80, heightMm: 100 },
      expectIntegrated: true, // 80+92=172 <= 190, 100+92=192 <= 235
    },
    {
      presetId: 'CUSTOM',
      orientation: 'portrait',
      custom: { widthMm: 350, heightMm: 500 },
      expectIntegrated: false,
    },
  ];

  for (const c of cases) {
    const board = createRegistrationBoard({
      name: `Test ${c.presetId} ${c.orientation}`,
      paperPresetId: c.presetId,
      orientation: c.orientation,
      customSizeMm: c.custom,
      markerOuterSizeMm: 32,
      requestedLayoutMode: 'integrated-frame',
    });

    assert.equal(
      board.layoutMode,
      c.expectIntegrated ? 'integrated-frame' : 'detachable-tabs',
      `Unexpected layoutMode for ${c.presetId} ${c.orientation}`
    );

    const validation = validateBoard(board);
    assert.equal(
      validation.valid,
      true,
      `Board invalid for ${c.presetId}: ${validation.errors.map((e) => e.message).join('; ')}`
    );

    // Clear area must contain the reference surface cleanly
    const clear = computeBoardInteriorClearArea(board);
    assert.ok(clear.widthMm >= board.referenceSurfaceMm.widthMm - 1e-3);
    assert.ok(clear.heightMm >= board.referenceSurfaceMm.heightMm - 1e-3);

    // Diagonal symmetry check
    const [tl, tr, br, bl] = board.markers;
    const d1 = Math.hypot(br.centerMm.xMm - tl.centerMm.xMm, br.centerMm.yMm - tl.centerMm.yMm);
    const d2 = Math.hypot(bl.centerMm.xMm - tr.centerMm.xMm, bl.centerMm.yMm - tr.centerMm.yMm);
    assert.ok(Math.abs(d1 - d2) < 0.01);
    assert.ok(Math.abs(d1 - board.verificationDistancesMm.diagonalCenterSpanMm) < 0.02);
  }
});

// ---------------------------------------------------------------------------
// 4. Genuine ArUco Detector Verification (ID, Hamming=0, Corner Ordering, Rotations)
// ---------------------------------------------------------------------------

test('ARUCO_MIP_36h12 markers match js-aruco2 AR.Detector (ID, Hamming=0, exact corner ordering across 4 rotations)', () => {
  const detector = new AR.Detector({
    dictionaryName: 'ARUCO_MIP_36h12',
    maxHammingDistance: 5,
  });

  // Generate an actual reusable board and test its allocated IDs + boundary IDs
  const board = createRegistrationBoard({
    name: 'Detector Check MIP',
    dictionary: 'ARUCO_MIP_36h12',
    paperPresetId: 'A4',
  });
  const ids = [...new Set([...board.markers.map((m) => m.id), 17, 123, 249])];

  for (const id of ids) {
    const m = generateMarkerMatrix('ARUCO_MIP_36h12', id);
    assert.equal(m.totalGridSize, 8);
    // Verify solid black outer border
    for (let i = 0; i < 8; i++) {
      assert.equal(m.matrix[0][i], true);
      assert.equal(m.matrix[7][i], true);
      assert.equal(m.matrix[i][0], true);
      assert.equal(m.matrix[i][7], true);
    }

    for (let rot = 0; rot < 4; rot++) {
      const rendered = renderMatrixToRgba(m.matrix, 24, 2, rot);
      const detected = detector.detect(rendered);
      assert.equal(
        detected.length,
        1,
        `Expected 1 detected marker for MIP ID ${id} rot=${rot}, got ${detected.length}`
      );
      assert.equal(detected[0].id, id);
      assert.equal(detected[0].hammingDistance, 0);
      assertCornersMatch(
        detected[0].corners,
        rendered.expectedCorners,
        3,
        `MIP ID=${id} rot=${rot * 90}°`
      );
    }
  }
});

test('ARUCO_4X4_250 markers match js-aruco2 AR.Detector (ID, Hamming=0, exact corner ordering across 4 rotations)', () => {
  const detector = new AR.Detector({ dictionaryName: 'ARUCO_4X4_1000' });

  const board = createRegistrationBoard({
    name: 'Detector Check 4x4',
    dictionary: 'ARUCO_4X4_250',
    paperPresetId: 'A4',
  });
  const ids = [...new Set([...board.markers.map((m) => m.id), 12, 49, 249])];

  for (const id of ids) {
    const m = generateMarkerMatrix('ARUCO_4X4_250', id);
    assert.equal(m.totalGridSize, 6);
    for (let rot = 0; rot < 4; rot++) {
      const rendered = renderMatrixToRgba(m.matrix, 28, 2, rot);
      const detected = detector.detect(rendered);
      assert.equal(
        detected.length,
        1,
        `Expected 1 detected marker for 4x4 ID ${id} rot=${rot}, got ${detected.length}`
      );
      assert.equal(detected[0].id, id);
      assert.equal(detected[0].hammingDistance, 0);
      assertCornersMatch(
        detected[0].corners,
        rendered.expectedCorners,
        3,
        `4x4 ID=${id} rot=${rot * 90}°`
      );
    }
  }
});

// ---------------------------------------------------------------------------
// 5. Validation Guards
// ---------------------------------------------------------------------------

test('validateMarkerIds rejects duplicate, count-mismatch, and out-of-range marker IDs', () => {
  assert.ok(validateMarkerIds('ARUCO_MIP_36h12', [1, 1, 2, 3]).some((i) => i.code === 'DUPLICATE_MARKER_ID'));
  assert.ok(validateMarkerIds('ARUCO_MIP_36h12', [0, 1, 2, 999]).some((i) => i.code === 'MARKER_ID_RANGE'));
  assert.ok(validateMarkerIds('ARUCO_4X4_250', [0, 1, 2]).some((i) => i.code === 'MARKER_COUNT'));
  assert.equal(validateMarkerIds('ARUCO_4X4_250', [0, 5, 10, 249]).length, 0);
});

test('validateBoard rejects forced integrated-frame exceeding A4 instead of scaling', () => {
  const validTabs = createRegistrationBoard({
    name: 'A4 Tabs',
    paperPresetId: 'A4',
  });
  const forcedIntegrated = {
    ...validTabs,
    layoutMode: 'integrated-frame' as const,
  };
  const result = validateBoard(forcedIntegrated);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.code === 'INTEGRATED_FRAME_EXCEEDS_A4'));
  assert.throws(() => generateBoardPdfDocument(forcedIntegrated));

  // Legacy validator still guards legacy configs too
  const legacyInvalid = {
    ...createRegistrationConfig({ projectId: 'proj-legacy', paperPresetId: 'A4' }),
    layoutMode: 'integrated-frame' as const,
  };
  assert.equal(validateRegistrationConfig(legacyInvalid).valid, false);
  assert.throws(() => generateRegistrationPdfDocument(legacyInvalid));
});

// ---------------------------------------------------------------------------
// 6. PDF Exact A4 Dimensions & Deterministic Reprinting
// ---------------------------------------------------------------------------

test('Reprinting an existing board produces identical SVG matrices, dimensions, and exact A4 PDF bytes', () => {
  const board = createRegistrationBoard({
    name: 'Studio Master A4 Board',
    boardId: 'PB-AR-DEAD-BEEF',
    dictionary: 'ARUCO_MIP_36h12',
    paperPresetId: 'A4',
    orientation: 'portrait',
    markerOuterSizeMm: 32,
    createdAt: '2026-12-27T01:00:00.000Z',
  });

  // Marker SVGs stay identical across reprints
  for (const m of board.markers) {
    const svg1 = generateMarkerSvg(board.dictionary, m.id);
    const svg2 = generateMarkerSvg(board.dictionary, m.id);
    assert.equal(svg1, svg2);
    assert.ok(svg1.includes('preserveAspectRatio="xMidYMid meet"'));
  }

  const pdf1 = generateBoardPdfDocument(board);
  const pdf2 = generateBoardPdfDocument(board);

  assert.equal(pdf1.filename, pdf2.filename);
  assert.equal(pdf1.pageCount, 2);
  assert.equal(pdf2.pageCount, 2);
  assert.ok(Math.abs(pdf1.pageWidthMm - A4_SHEET_MM.widthMm) < 0.05);
  assert.ok(Math.abs(pdf1.pageHeightMm - A4_SHEET_MM.heightMm) < 0.05);

  const bytes1 = new Uint8Array(pdf1.doc.output('arraybuffer'));
  const bytes2 = new Uint8Array(pdf2.doc.output('arraybuffer'));
  assert.equal(bytes1.length, bytes2.length, 'Reprinted PDF byte length changed');

  // jsPDF embeds a random 128-bit trailer /ID [<hex> <hex>] per document instance.
  // Normalize only /ID to verify every page stream, vector marker, coordinate, and dimension is identical.
  const pdfText1 = new TextDecoder('latin1').decode(bytes1);
  const pdfText2 = new TextDecoder('latin1').decode(bytes2);
  const normalizeId = (s: string) =>
    s.replace(/\/ID\s*\[\s*<[0-9A-Fa-f]+>\s*<[0-9A-Fa-f]+>\s*\]/, '/ID [<NORMALIZED> <NORMALIZED>]');
  assert.equal(
    normalizeId(pdfText1),
    normalizeId(pdfText2),
    'Reprinted PDF content streams/dimensions must be identical'
  );

  // Verify exact ISO A4 MediaBox (595.28 × 841.89 pt)
  assert.ok(
    pdfText1.includes('/MediaBox [0 0 595.28 841.89]') ||
      pdfText1.includes('/MediaBox [0 0 595.27'),
    'PDF MediaBox does not match ISO A4 (595.28 × 841.89 pt)'
  );
});

test('PDF generator produces exact 210×297 mm A4 PDFs for integrated A6 compact and detachable A3 boards', () => {
  const boards = [
    createRegistrationBoard({
      name: 'A6 Compact Integrated',
      paperPresetId: 'A6',
      orientation: 'portrait',
      markerOuterSizeMm: 28,
      requestedLayoutMode: 'integrated-frame',
      createdAt: '2026-12-27T01:00:00.000Z',
    }),
    createRegistrationBoard({
      name: 'A3 Landscape Tabs',
      paperPresetId: 'A3',
      orientation: 'landscape',
      markerOuterSizeMm: 40,
      dictionary: 'ARUCO_4X4_250',
      createdAt: '2026-12-27T01:00:00.000Z',
    }),
  ];

  for (const b of boards) {
    const res = generateBoardPdfDocument(b);
    assert.equal(res.pageCount, 2);
    assert.ok(Math.abs(res.pageWidthMm - 210) < 0.05);
    assert.ok(Math.abs(res.pageHeightMm - 297) < 0.05);
    const rawPdf = res.doc.output('arraybuffer');
    const header = new TextDecoder().decode(new Uint8Array(rawPdf, 0, 8));
    assert.ok(header.startsWith('%PDF-'));
    const pdfText = new TextDecoder('latin1').decode(new Uint8Array(rawPdf));
    assert.ok(
      pdfText.includes('/MediaBox [0 0 595.28 841.89]') ||
        pdfText.includes('/MediaBox [0 0 595.27'),
      'PDF MediaBox does not match ISO A4'
    );
  }
});

// ---------------------------------------------------------------------------
// 7. Stage 1.2 — Concurrency, Rollback, Deletion Protection, Integrity & Extended Detector Tests
// ---------------------------------------------------------------------------

/** Minimal in-memory Storage mock supporting failure injection. */
function createMemoryStorage(options?: { failOnKey?: string }): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      if (options?.failOnKey === key) {
        throw new Error(`Simulated QuotaExceededError on ${key}`);
      }
      map.set(key, String(value));
    },
  };
}

/**
 * Simple bilinear downscale + contrast reduction simulating a fixed overhead camera
 * capturing a printed board at lower resolution and softer ink/paper contrast.
 */
function downscaleAndLowerContrast(
  src: { width: number; height: number; data: Uint8ClampedArray },
  targetSize: number,
  blackLevel: number = 38,
  whiteLevel: number = 228
): { width: number; height: number; data: Uint8ClampedArray } {
  const out = new Uint8ClampedArray(targetSize * targetSize * 4);
  const scaleX = (src.width - 1) / (targetSize - 1);
  const scaleY = (src.height - 1) / (targetSize - 1);

  for (let y = 0; y < targetSize; y++) {
    const sy = y * scaleY;
    const y0 = Math.floor(sy);
    const y1 = Math.min(src.height - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < targetSize; x++) {
      const sx = x * scaleX;
      const x0 = Math.floor(sx);
      const x1 = Math.min(src.width - 1, x0 + 1);
      const fx = sx - x0;

      const sample = (px: number, py: number) => src.data[(py * src.width + px) * 4];
      const top = sample(x0, y0) * (1 - fx) + sample(x1, y0) * fx;
      const bot = sample(x0, y1) * (1 - fx) + sample(x1, y1) * fx;
      const gray01 = (top * (1 - fy) + bot * fy) / 255;
      const mapped = Math.round(blackLevel + gray01 * (whiteLevel - blackLevel));

      const idx = (y * targetSize + x) * 4;
      out[idx] = mapped;
      out[idx + 1] = mapped;
      out[idx + 2] = mapped;
      out[idx + 3] = 255;
    }
  }
  return { width: targetSize, height: targetSize, data: out };
}

let asyncPassed = 0;
async function testAsync(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    asyncPassed++;
    console.log(`PASS  ${name}`);
  } catch (err: any) {
    console.error(`FAIL  ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

async function runStage12Tests() {
  await testAsync(
    '[SIMULATED] Concurrent board allocations under optimistic-concurrency transactions produce zero duplicate marker or board IDs',
    async () => {
      // Simulate Firestore optimistic concurrency on arMeta/{dictionary} + arBoards/{boardId}
      let version = 0;
      let ledger: ArDictionaryLedger | null = null;
      const savedBoards = new Map<string, ArRegistrationBoard>();

      async function runSimulatedTransaction(tabName: string): Promise<ArRegistrationBoard> {
        for (let attempt = 0; attempt < 40; attempt++) {
          const readVersion = version;
          const snapshotLedger = ledger ? JSON.parse(JSON.stringify(ledger)) : null;

          // Yield asynchronously to force real interleaving across competing tabs
          await new Promise((r) => setTimeout(r, attempt % 3 === 0 ? 2 : 1));

          const { board, nextLedger } = reserveNextBoardAndLedger({
            request: {
              name: tabName,
              dictionary: 'ARUCO_MIP_36h12',
              paperPresetId: 'A4',
              orientation: 'portrait',
            },
            currentLedger: snapshotLedger,
          });

          if (readVersion !== version || savedBoards.has(board.boardId)) {
            // Conflict — retry with fresh ledger snapshot
            continue;
          }

          // Atomic commit
          ledger = nextLedger;
          savedBoards.set(board.boardId, board);
          version++;
          return board;
        }
        throw new Error(`Exceeded transaction retries for ${tabName}`);
      }

      const results = await Promise.all(
        Array.from({ length: 16 }, (_, i) => runSimulatedTransaction(`Concurrent Tab ${i + 1}`))
      );

      assert.equal(results.length, 16);
      assert.equal(savedBoards.size, 16);

      const allMarkerIds = results.flatMap((b) => b.markers.map((m) => m.id));
      assert.equal(allMarkerIds.length, 64);
      assert.equal(new Set(allMarkerIds).size, 64, 'Duplicate marker IDs detected across concurrent allocations!');
      assert.equal(new Set(results.map((b) => b.boardId)).size, 16, 'Duplicate board IDs detected!');

      assert.ok(ledger !== null);
      const committedLedger = ledger as ArDictionaryLedger;
      assert.equal(committedLedger.usedMarkerIds.length, 64);
      assert.equal(committedLedger.usedBoardIds.length, 16);
    }
  );

  await testAsync(
    '[UNIT] createLocalArBoardAtomic rolls back ledger cleanly and throws when board list write fails',
    async () => {
      const failingStorage = createMemoryStorage({ failOnKey: LOCAL_AR_BOARDS_KEY });
      const lockOpts = { webLocks: null, indexedDB: createSimulatedIdbFactory() };

      await assert.rejects(
        () =>
          createLocalArBoardAtomic(
            { name: 'Should Fail Board', dictionary: 'ARUCO_MIP_36h12', paperPresetId: 'A4' },
            [],
            failingStorage,
            lockOpts
          ),
        /Simulated QuotaExceededError/
      );

      assert.equal(failingStorage.getItem(LOCAL_AR_BOARDS_KEY), null);
      assert.equal(failingStorage.getItem(LOCAL_AR_META_KEY), null, 'Ledger must be rolled back on failure');
    }
  );

  test('[UNIT] reserveNextBoardAndLedger handles dictionary capacity exhaustion without mutating ledger', () => {
    const ledger: ArDictionaryLedger = {
      dictionary: 'ARUCO_MIP_36h12',
      usedMarkerIds: Array.from({ length: 248 }, (_, i) => i),
      usedBoardIds: ['PB-AR-FULL-TEST'],
      updatedAt: '2026-12-27T01:00:00.000Z',
    };
    const snapshot = JSON.stringify(ledger);

    assert.throws(() =>
      reserveNextBoardAndLedger({
        request: { name: 'Overflow Board', dictionary: 'ARUCO_MIP_36h12', paperPresetId: 'A4' },
        currentLedger: ledger,
      })
    );

    assert.equal(JSON.stringify(ledger), snapshot);
  });

  await testAsync(
    '[UNIT] deleteLocalArBoardSafe blocks deletion of referenced boards (calibration & legacy) and keeps deleted IDs reserved',
    async () => {
      const storage = createMemoryStorage();
      const lockOpts = { webLocks: null, indexedDB: createSimulatedIdbFactory() };
      const boardA = await createLocalArBoardAtomic(
        { name: 'Board A', dictionary: 'ARUCO_MIP_36h12', paperPresetId: 'A4' },
        [],
        storage,
        lockOpts
      );
      const boardB = await createLocalArBoardAtomic(
        { name: 'Board B', dictionary: 'ARUCO_MIP_36h12', paperPresetId: 'A4' },
        [],
        storage,
        lockOpts
      );

      const projects = [
        {
          id: 'p-1',
          name: 'Portrait Study',
          arCalibration: { boardId: boardA.boardId },
        },
        {
          id: 'p-2',
          name: 'Legacy Sketch',
          arRegistration: { boardId: boardA.boardId },
        },
      ];

      // Reference detection finds both calibration and legacy references
      const refs = findProjectsReferencingBoard(boardA.boardId, projects);
      assert.equal(refs.length, 2);
      assert.equal(refs[0].source, 'calibration');
      assert.equal(refs[1].source, 'legacy');

      // Deleting referenced board A must throw and name dependent projects
      await assert.rejects(
        () => deleteLocalArBoardSafe(boardA.boardId, projects, storage, lockOpts),
        (err: any) =>
          err instanceof Error &&
          err.message.includes('Portrait Study') &&
          err.message.includes('Legacy Sketch')
      );
      assert.equal(readLocalArBoards(storage).length, 2);

      // Deleting unreferenced board B succeeds
      const deletedMarkerIds = new Set(boardB.markers.map((m) => m.id));
      await deleteLocalArBoardSafe(boardB.boardId, projects, storage, lockOpts);
      const afterDeleteBoards = readLocalArBoards(storage);
      assert.equal(afterDeleteBoards.length, 1);
      assert.equal(afterDeleteBoards[0].boardId, boardA.boardId);

      // Ledger MUST retain deleted board B's marker IDs and boardId
      const metaAfterDelete = readLocalArMeta(storage);
      const mipLedger = metaAfterDelete['ARUCO_MIP_36h12'];
      assert.ok(mipLedger);
      assert.ok(mipLedger.usedBoardIds.includes(boardB.boardId));
      for (const id of deletedMarkerIds) {
        assert.ok(mipLedger.usedMarkerIds.includes(id));
      }

      // Creating Board C must NOT reuse deleted Board B's marker IDs or boardId
      const boardC = await createLocalArBoardAtomic(
        { name: 'Board C', dictionary: 'ARUCO_MIP_36h12', paperPresetId: 'A4' },
        [],
        storage,
        lockOpts
      );
      assert.notEqual(boardC.boardId, boardB.boardId);
      for (const m of boardC.markers) {
        assert.equal(
          deletedMarkerIds.has(m.id),
          false,
          `New board C illegally reused deleted board B's marker ID ${m.id}`
        );
      }
    }
  );

  await testAsync(
    '[UNIT] Data integrity guards reject malformed records, survive corrupted localStorage, and preserve existing boards on legacy import',
    async () => {
      const storage = createMemoryStorage();
      const lockOpts = { webLocks: null, indexedDB: createSimulatedIdbFactory() };
      const validBoard = createRegistrationBoard({
        name: 'Valid Board',
        boardId: 'PB-AR-INTG-0001',
        dictionary: 'ARUCO_MIP_36h12',
        paperPresetId: 'A4',
        createdAt: '2026-12-27T01:00:00.000Z',
      });

      // Invalid variants rejected by isValidArBoardRecord
      assert.equal(isValidArBoardRecord(null), false);
      assert.equal(isValidArBoardRecord({}), false);
      assert.equal(isValidArBoardRecord({ ...validBoard, schemaVersion: 1 }), false);
      assert.equal(isValidArBoardRecord({ ...validBoard, name: '   ' }), false);
      assert.equal(isValidArBoardRecord({ ...validBoard, markers: validBoard.markers.slice(0, 3) }), false);
      assert.equal(isValidArBoardRecord({ ...validBoard, layoutMode: 'integrated-frame' }), false);
      assert.equal(isValidArBoardRecord(validBoard), true);

      // Corrupted JSON does not crash readLocalArBoards
      storage.setItem(LOCAL_AR_BOARDS_KEY, '{not valid json');
      assert.deepEqual(readLocalArBoards(storage), []);

      // Mixed array filters out corrupted entries and keeps valid ones
      storage.setItem(
        LOCAL_AR_BOARDS_KEY,
        JSON.stringify([validBoard, { bad: true }, { ...validBoard, markers: [] }])
      );
      const parsed = readLocalArBoards(storage);
      assert.equal(parsed.length, 1);
      assert.equal(parsed[0].boardId, validBoard.boardId);

      // saveMigratedLocalArBoardAtomic does NOT overwrite an existing valid board
      const conflictingCopy: ArRegistrationBoard = {
        ...validBoard,
        name: 'Should Not Overwrite',
      };
      const returned = await saveMigratedLocalArBoardAtomic(conflictingCopy, storage, lockOpts);
      assert.equal(returned.name, 'Valid Board');

      // Importing a brand-new legacy board saves it AND reserves its marker IDs in the ledger
      const legacy = createRegistrationConfig({
        projectId: 'legacy-proj-mig',
        dictionary: 'ARUCO_4X4_250',
        paperPresetId: 'A4',
        createdAt: '2026-04-01T00:00:00.000Z',
      });
      const { board: migrated } = migrateLegacyRegistrationToBoardAndCalibration(legacy, 'Legacy A4');
      await saveMigratedLocalArBoardAtomic(migrated, storage, lockOpts);
      const meta = readLocalArMeta(storage)['ARUCO_4X4_250'];
      assert.ok(meta);
      assert.ok(meta.usedBoardIds.includes(migrated.boardId));
      for (const m of migrated.markers) {
        assert.ok(meta.usedMarkerIds.includes(m.id));
      }
    }
  );

  test('Stage 1.2 required PDF & geometry matrix (A6 compact/detachable, A5 min-15mm fallback, A4 fallback/detachable, A3 landscape, max 48mm tabs)', () => {
    // Verify A5 cannot fit integrated on A4 even at minimum 15mm markers
    const q15 = computeBoardQuietZoneMm(15);
    const g15 = computeBoardGapMm(q15);
    const a5MinBounds = computeBoardBounds(148, 210, 15, q15, g15);
    assert.equal(canFitIntegratedOnA4(a5MinBounds), false);

    const configs: Array<{
      name: string;
      paperPresetId: 'A6' | 'A5' | 'A4' | 'A3';
      orientation: 'portrait' | 'landscape';
      markerOuterSizeMm: number;
      requestedLayoutMode: 'integrated-frame' | 'detachable-tabs';
      expectedLayoutMode: 'integrated-frame' | 'detachable-tabs';
    }> = [
      {
        name: 'A6 Compact Integrated',
        paperPresetId: 'A6',
        orientation: 'portrait',
        markerOuterSizeMm: 28,
        requestedLayoutMode: 'integrated-frame',
        expectedLayoutMode: 'integrated-frame',
      },
      {
        name: 'A6 Detachable 32mm',
        paperPresetId: 'A6',
        orientation: 'portrait',
        markerOuterSizeMm: 32,
        requestedLayoutMode: 'integrated-frame',
        expectedLayoutMode: 'detachable-tabs',
      },
      {
        name: 'A5 Integrated Attempt Min 15mm',
        paperPresetId: 'A5',
        orientation: 'portrait',
        markerOuterSizeMm: 15,
        requestedLayoutMode: 'integrated-frame',
        expectedLayoutMode: 'detachable-tabs',
      },
      {
        name: 'A5 Detachable 32mm',
        paperPresetId: 'A5',
        orientation: 'portrait',
        markerOuterSizeMm: 32,
        requestedLayoutMode: 'detachable-tabs',
        expectedLayoutMode: 'detachable-tabs',
      },
      {
        name: 'A4 Integrated Attempt 32mm',
        paperPresetId: 'A4',
        orientation: 'portrait',
        markerOuterSizeMm: 32,
        requestedLayoutMode: 'integrated-frame',
        expectedLayoutMode: 'detachable-tabs',
      },
      {
        name: 'A4 Detachable Max 48mm',
        paperPresetId: 'A4',
        orientation: 'portrait',
        markerOuterSizeMm: 48,
        requestedLayoutMode: 'detachable-tabs',
        expectedLayoutMode: 'detachable-tabs',
      },
      {
        name: 'A3 Landscape Detachable 40mm',
        paperPresetId: 'A3',
        orientation: 'landscape',
        markerOuterSizeMm: 40,
        requestedLayoutMode: 'detachable-tabs',
        expectedLayoutMode: 'detachable-tabs',
      },
    ];

    for (const cfg of configs) {
      const board = createRegistrationBoard({
        name: cfg.name,
        paperPresetId: cfg.paperPresetId,
        orientation: cfg.orientation,
        markerOuterSizeMm: cfg.markerOuterSizeMm,
        requestedLayoutMode: cfg.requestedLayoutMode,
        createdAt: '2026-12-27T01:00:00.000Z',
      });
      assert.equal(board.layoutMode, cfg.expectedLayoutMode, `${cfg.name} layoutMode mismatch`);
      assert.equal(validateBoard(board).valid, true, `${cfg.name} failed validation`);

      // Ensure detachable tab box fits inside A4 2x2 quadrant (90 x 99.5 mm)
      if (board.layoutMode === 'detachable-tabs') {
        const footprint = board.markerOuterSizeMm + 2 * board.quietZoneMm;
        const datumPad = Math.min(Math.max(board.markerOffsetFromSurfaceMm - board.quietZoneMm, 0) + 5, 10);
        const tabW = footprint + datumPad + 6;
        const tabH = footprint + datumPad + 14;
        assert.ok(tabW <= 90, `${cfg.name}: tabW ${tabW}mm exceeds 90mm quadrant`);
        assert.ok(tabH <= 99.5, `${cfg.name}: tabH ${tabH}mm exceeds 99.5mm quadrant`);
      }

      const pdf = generateBoardPdfDocument(board);
      assert.equal(pdf.pageCount, 2, `${cfg.name}: expected 2 PDF pages`);
      assert.ok(Math.abs(pdf.pageWidthMm - 210) < 0.05);
      assert.ok(Math.abs(pdf.pageHeightMm - 297) < 0.05);
      const raw = new Uint8Array(pdf.doc.output('arraybuffer'));
      const text = new TextDecoder('latin1').decode(raw);
      assert.ok(
        text.includes('/MediaBox [0 0 595.28 841.89]') ||
          text.includes('/MediaBox [0 0 595.27'),
        `${cfg.name}: PDF MediaBox is not ISO A4`
      );
    }
  });

  test('Extended js-aruco2 check: 10 consecutive boards (40 IDs) across 4 rotations, multi-scale, and simulated camera downscale/contrast', () => {
    const mipDetector = new AR.Detector({ dictionaryName: 'ARUCO_MIP_36h12', maxHammingDistance: 5 });
    const d4Detector = new AR.Detector({ dictionaryName: 'ARUCO_4X4_1000' });

    const checks: Array<{
      dict: 'ARUCO_MIP_36h12' | 'ARUCO_4X4_250';
      detector: any;
    }> = [
      { dict: 'ARUCO_MIP_36h12', detector: mipDetector },
      { dict: 'ARUCO_4X4_250', detector: d4Detector },
    ];

    for (const { dict, detector } of checks) {
      const library: ArRegistrationBoard[] = [];
      for (let i = 0; i < 10; i++) {
        const b = createRegistrationBoard(
          { name: `${dict} #${i + 1}`, dictionary: dict, paperPresetId: 'A4' },
          library
        );
        library.push(b);
      }

      const allocatedIds = library.flatMap((b) => b.markers.map((m) => m.id));
      assert.equal(new Set(allocatedIds).size, 40);

      for (const id of allocatedIds) {
        const m = generateMarkerMatrix(dict, id);
        for (let rot = 0; rot < 4; rot++) {
          const img = renderMatrixToRgba(m.matrix, 20, 2, rot);
          const detected = detector.detect(img);
          assert.equal(detected.length, 1, `${dict} ID=${id} rot=${rot}`);
          assert.equal(detected[0].id, id);
          assert.equal(detected[0].hammingDistance, 0);
        }
      }

      // Multi-scale check on representative board IDs
      const sampleIds = library[0].markers.map((m) => m.id);
      for (const cellPx of [10, 16, 24, 32]) {
        for (const id of sampleIds) {
          const m = generateMarkerMatrix(dict, id);
          const img = renderMatrixToRgba(m.matrix, cellPx, 2, 0);
          const detected = detector.detect(img);
          assert.equal(detected.length, 1, `${dict} scale cellPx=${cellPx} ID=${id}`);
          assert.equal(detected[0].id, id);
          assert.equal(detected[0].hammingDistance, 0);

          // Realistic overhead camera downscale + lower contrast
          const degraded = downscaleAndLowerContrast(img, Math.max(72, Math.round(img.width * 0.65)));
          const degDetected = detector.detect(degraded);
          assert.equal(degDetected.length, 1, `${dict} degraded cellPx=${cellPx} ID=${id}`);
          assert.equal(degDetected[0].id, id);
        }
      }
    }
  });

  // -------------------------------------------------------------------------
  // Stage 1.2.1 — Local Lock Fallback, Board Identity Immutability, & 2-Phase Reference Safety
  // -------------------------------------------------------------------------

  await testAsync(
    '[UNIT] withLocalAllocationLock fails explicitly when neither Web Locks nor IndexedDB is available',
    async () => {
      let ran = false;
      await assert.rejects(
        () =>
          withLocalAllocationLock(
            () => {
              ran = true;
            },
            { webLocks: null, indexedDB: null }
          ),
        /neither Web Locks API nor IndexedDB/
      );
      assert.equal(ran, false, 'Callback must never run unlocked when no safe lock backend exists');
    }
  );

  await testAsync(
    '[SIMULATED] IndexedDB fallback lock strictly serializes concurrent allocations across two separate browser contexts without Web Locks',
    async () => {
      // One shared backing store simulating the browser origin's IndexedDB across Tab A & Tab B
      const sharedStore = new Map<string, IndexedDbLeaseRecord>();
      const tabAIdb = createSimulatedIdbFactory(sharedStore);
      const tabBIdb = createSimulatedIdbFactory(sharedStore);
      const sharedLocalStorage = createMemoryStorage();

      let activeInCritical = 0;
      let maxConcurrent = 0;

      const allocateFromTab = async (tabIdb: IDBFactory, label: string) => {
        return createLocalArBoardAtomic(
          { name: label, dictionary: 'ARUCO_MIP_36h12', paperPresetId: 'A4' },
          [],
          sharedLocalStorage,
          { webLocks: null, indexedDB: tabIdb, leaseTtlMs: 2000, timeoutMs: 4000 }
        );
      };

      // Also verify mutual exclusion directly under interleaved async critical sections
      const lockCheckPromises = Array.from({ length: 6 }, (_, i) =>
        withLocalAllocationLock(
          async () => {
            activeInCritical++;
            maxConcurrent = Math.max(maxConcurrent, activeInCritical);
            await new Promise((r) => setTimeout(r, 10));
            activeInCritical--;
            return i;
          },
          { webLocks: null, indexedDB: i % 2 === 0 ? tabAIdb : tabBIdb, timeoutMs: 4000 }
        )
      );
      await Promise.all(lockCheckPromises);
      assert.equal(maxConcurrent, 1, 'IndexedDB fallback allowed overlapping critical sections!');

      // Run 12 concurrent allocations alternating across simulated Tab A and Tab B
      const boards = await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          allocateFromTab(i % 2 === 0 ? tabAIdb : tabBIdb, `Tab ${i % 2 === 0 ? 'A' : 'B'} Board ${i}`)
        )
      );

      assert.equal(boards.length, 12);
      const allMarkerIds = boards.flatMap((b) => b.markers.map((m) => m.id));
      assert.equal(new Set(allMarkerIds).size, 48, 'Duplicate marker IDs under IndexedDB fallback!');
      assert.equal(new Set(boards.map((b) => b.boardId)).size, 12, 'Duplicate board IDs under IndexedDB fallback!');
      assert.equal(sharedStore.size, 0, 'IndexedDB lease must be released cleanly after all operations');
    }
  );

  await testAsync(
    '[SIMULATED] IndexedDB fallback lock safely reclaims an expired stale lease left by a crashed tab',
    async () => {
      const sharedStore = new Map<string, IndexedDbLeaseRecord>();
      sharedStore.set('paint-breakdown-ar-board-alloc', {
        id: 'paint-breakdown-ar-board-alloc',
        owner: 'crashed-tab-owner',
        expiresAt: Date.now() - 500, // already expired
      });

      const idb = createSimulatedIdbFactory(sharedStore);
      const result = await withLocalAllocationLock(
        () => 'reclaimed-ok',
        { webLocks: null, indexedDB: idb, leaseTtlMs: 2000, timeoutMs: 1000 }
      );
      assert.equal(result, 'reclaimed-ok');
      assert.equal(sharedStore.size, 0);
    }
  );

  await testAsync(
    '[UNIT] Board identity immutability protects marker IDs, dictionary, dimensions, and blocks bypassing allocation',
    async () => {
      const storage = createMemoryStorage();
      const lockOpts = { webLocks: null, indexedDB: createSimulatedIdbFactory() };
      const created = await createLocalArBoardAtomic(
        { name: 'Master Board', dictionary: 'ARUCO_MIP_36h12', paperPresetId: 'A4' },
        [],
        storage,
        lockOpts
      );

      // Renaming via metadata update succeeds and keeps ALL physical identity fields identical
      const renamed = await updateLocalArBoardMetadata(
        created.boardId,
        { name: 'Studio Easel Frame v1', updatedAt: '2026-12-27T05:00:00.000Z' },
        storage,
        lockOpts
      );
      assert.equal(renamed.name, 'Studio Easel Frame v1');
      assertBoardIdentityImmutable(created, renamed);
      assert.deepEqual(renamed.markers, created.markers);
      assert.equal(renamed.dictionary, created.dictionary);
      assert.deepEqual(renamed.boardBoundsMm, created.boardBoundsMm);

      // Empty name rejected
      await assert.rejects(
        () => updateLocalArBoardMetadata(created.boardId, { name: '   ' }, storage, lockOpts),
        /empty/
      );

      // Changing marker IDs via saveExistingLocalArBoardSafe throws
      const mutatedMarker = {
        ...renamed,
        markers: [
          { ...renamed.markers[0], id: renamed.markers[0].id + 10 },
          renamed.markers[1],
          renamed.markers[2],
          renamed.markers[3],
        ] as ArRegistrationBoard['markers'],
      };
      assert.throws(() => assertBoardIdentityImmutable(renamed, mutatedMarker));
      await assert.rejects(
        () => saveExistingLocalArBoardSafe(mutatedMarker, storage, lockOpts),
        /marker IDs|marker positions/
      );

      // Changing dictionary or dimensions throws
      const mutatedDims = { ...renamed, markerOuterSizeMm: 40 };
      assert.throws(() => assertBoardIdentityImmutable(renamed, mutatedDims), /dimensions/);

      const mutatedDict = { ...renamed, dictionary: 'ARUCO_4X4_250' as const };
      assert.throws(() => assertBoardIdentityImmutable(renamed, mutatedDict), /dictionary/);

      // Saving an unknown board ID cannot bypass atomic allocation
      const rogueBoard = createRegistrationBoard({
        name: 'Bypass Attempt',
        boardId: 'PB-AR-ROGUE-9999',
        dictionary: 'ARUCO_MIP_36h12',
        paperPresetId: 'A4',
      });
      await assert.rejects(
        () => saveExistingLocalArBoardSafe(rogueBoard, storage, lockOpts),
        /does not exist/
      );
      assert.equal(readLocalArBoards(storage).length, 1);

      // applyBoardMetadataUpdate leaves original untouched
      const preview = applyBoardMetadataUpdate(created, { name: 'Preview Rename' });
      assert.equal(created.name, 'Master Board');
      assert.equal(preview.name, 'Preview Rename');
      assertBoardIdentityImmutable(created, preview);
    }
  );

  await testAsync(
    '[SIMULATED] 2-phase cloud deletion & project-reference protocol handles all 5 race scenarios cleanly',
    async () => {
      // Faithful in-memory simulation of the Firestore 2-phase protocol in src/lib/firebase.ts
      // NOTE: This is a SIMULATED transaction test, NOT a real Firestore Emulator integration test.
      type SimBoardDoc = ArRegistrationBoard & {
        lifecycleState: 'active' | 'deleting';
        referencedByProjectIds: string[];
        deletingStartedAt?: string;
      };
      type SimProjectDoc = {
        id: string;
        name: string;
        arCalibration?: { boardId: string } | null;
        arRegistration?: { boardId: string } | null;
      };

      const boards = new Map<string, SimBoardDoc>();
      const projects = new Map<string, SimProjectDoc>();
      const ledger = new Set<number>();
      let version = 0;

      const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

      // Simulated serializable transaction helper
      const runSimTx = async <T>(fn: () => Promise<T> | T): Promise<T> => {
        for (let attempt = 0; attempt < 20; attempt++) {
          const startVer = version;
          const result = await fn();
          if (startVer === version) {
            version++;
            return result;
          }
        }
        throw new Error('Transaction retry limit exceeded');
      };

      const simSaveProject = async (proj: SimProjectDoc) => {
        return runSimTx(() => {
          const prev = projects.get(proj.id);
          const prevIds = prev ? extractProjectReferencedBoardIds(prev) : [];
          const nextIds = extractProjectReferencedBoardIds(proj);
          const prevCalId = prev?.arCalibration?.boardId ?? null;
          const nextCalId = proj.arCalibration?.boardId ?? null;

          for (const bid of nextIds) {
            const b = boards.get(bid);
            if (b && b.lifecycleState === 'deleting') {
              throw new Error(`Board ${bid} is currently being deleted`);
            }
            if (!b && nextCalId === bid && prevCalId !== bid) {
              throw new Error(`Board ${bid} does not exist`);
            }
          }

          for (const bid of nextIds) {
            const b = boards.get(bid);
            if (b) {
              b.referencedByProjectIds = normalizeUsedBoardIds([...b.referencedByProjectIds, proj.id]);
              b.lifecycleState = 'active';
            }
          }
          for (const bid of prevIds) {
            if (!nextIds.includes(bid)) {
              const b = boards.get(bid);
              if (b) {
                b.referencedByProjectIds = b.referencedByProjectIds.filter((id) => id !== proj.id);
              }
            }
          }
          projects.set(proj.id, clone(proj));
        });
      };

      const simDeleteProject = async (projectId: string) => {
        return runSimTx(() => {
          const prev = projects.get(projectId);
          if (!prev) return;
          for (const bid of extractProjectReferencedBoardIds(prev)) {
            const b = boards.get(bid);
            if (b) {
              b.referencedByProjectIds = b.referencedByProjectIds.filter((id) => id !== projectId);
            }
          }
          projects.delete(projectId);
        });
      };

      const simDeleteBoard = async (boardId: string, onAfterPhase1?: () => Promise<void>) => {
        // Phase 1: Claim 'deleting' if no recorded refs
        const claimed = await runSimTx(() => {
          const b = boards.get(boardId);
          if (!b) throw new Error(`Board ${boardId} not found`);
          if (b.referencedByProjectIds.length > 0) return false;
          b.lifecycleState = 'deleting';
          b.deletingStartedAt = new Date().toISOString();
          return true;
        });

        if (!claimed) {
          const liveRefs = findProjectsReferencingBoard(boardId, Array.from(projects.values()));
          if (liveRefs.length > 0) {
            throw new Error(
              `Blocked deletion: ${liveRefs.map((r) => r.projectName).join(', ')}`
            );
          }
          await runSimTx(() => {
            const b = boards.get(boardId);
            if (!b) throw new Error(`Board ${boardId} not found`);
            b.referencedByProjectIds = [];
            b.lifecycleState = 'deleting';
          });
        }

        // Hook simulating a concurrent tab attempting to attach a project mid-deletion
        if (onAfterPhase1) {
          await onAfterPhase1();
        }

        // Phase 2: Full scan for legacy / pre-ledger references
        const refs = findProjectsReferencingBoard(boardId, Array.from(projects.values()));
        if (refs.length > 0) {
          await runSimTx(() => {
            const b = boards.get(boardId);
            if (!b) return;
            b.lifecycleState = 'active';
            delete b.deletingStartedAt;
            b.referencedByProjectIds = normalizeUsedBoardIds([
              ...b.referencedByProjectIds,
              ...refs.map((r) => r.projectId),
            ]);
          });
          throw new Error(
            `Blocked deletion (Phase 2): ${refs.map((r) => r.projectName).join(', ')}`
          );
        }

        // Phase 3: Reserve marker IDs & delete
        await runSimTx(() => {
          const b = boards.get(boardId);
          if (!b) return;
          if (b.referencedByProjectIds.length > 0) {
            b.lifecycleState = 'active';
            throw new Error('Concurrent reference added');
          }
          for (const m of b.markers) ledger.add(m.id);
          boards.delete(boardId);
        });
      };

      const seedBoard = (name: string, boardId: string): SimBoardDoc => {
        const b = createRegistrationBoard({
          name,
          boardId,
          dictionary: 'ARUCO_MIP_36h12',
          paperPresetId: 'A4',
        });
        const doc: SimBoardDoc = { ...b, lifecycleState: 'active', referencedByProjectIds: [] };
        boards.set(boardId, doc);
        return doc;
      };

      // Scenario 1: Project referencing a board before deletion -> blocked
      const b1 = seedBoard('Board 1', 'PB-SIM-0001');
      await simSaveProject({ id: 'p1', name: 'Sunset', arCalibration: { boardId: b1.boardId } });
      await assert.rejects(() => simDeleteBoard(b1.boardId), /Sunset/);
      assert.equal(boards.has(b1.boardId), true);

      // Scenario 2: Project attempting to reference a board DURING deletion -> save rejected, delete succeeds
      const b2 = seedBoard('Board 2', 'PB-SIM-0002');
      let concurrentSaveRejected = false;
      await simDeleteBoard(b2.boardId, async () => {
        try {
          await simSaveProject({
            id: 'p-race',
            name: 'Racing Project',
            arCalibration: { boardId: b2.boardId },
          });
        } catch (err: any) {
          concurrentSaveRejected = /currently being deleted/.test(err.message);
        }
      });
      assert.equal(concurrentSaveRejected, true, 'Concurrent project save during deletion must be rejected');
      assert.equal(boards.has(b2.boardId), false);
      assert.equal(projects.has('p-race'), false);
      for (const m of b2.markers) assert.equal(ledger.has(m.id), true);

      // Scenario 3: Removing project reference and then deleting the board -> succeeds
      await simDeleteProject('p1');
      assert.equal(boards.get(b1.boardId)!.referencedByProjectIds.length, 0);
      await simDeleteBoard(b1.boardId);
      assert.equal(boards.has(b1.boardId), false);
      for (const m of b1.markers) assert.equal(ledger.has(m.id), true);

      // Scenario 4: Legacy arRegistration reference NOT yet in referencedByProjectIds -> Phase 2 catches & rolls back
      const b3 = seedBoard('Board 3', 'PB-SIM-0003');
      projects.set('p-legacy', {
        id: 'p-legacy',
        name: 'Legacy Oil Study',
        arRegistration: { boardId: b3.boardId },
      });
      assert.equal(boards.get(b3.boardId)!.referencedByProjectIds.length, 0);
      await assert.rejects(() => simDeleteBoard(b3.boardId), /Legacy Oil Study/);
      assert.equal(boards.get(b3.boardId)!.lifecycleState, 'active', 'Phase 2 failure must roll back to active');
      assert.deepEqual(boards.get(b3.boardId)!.referencedByProjectIds, ['p-legacy']);

      // Scenario 5: Multiple projects referencing the same board -> blocked until ALL removed
      const b4 = seedBoard('Board 4', 'PB-SIM-0004');
      await simSaveProject({ id: 'pm-1', name: 'Alpha', arCalibration: { boardId: b4.boardId } });
      await simSaveProject({ id: 'pm-2', name: 'Beta', arCalibration: { boardId: b4.boardId } });
      await assert.rejects(
        () => simDeleteBoard(b4.boardId),
        (err: any) => err.message.includes('Alpha') && err.message.includes('Beta')
      );
      await simSaveProject({ id: 'pm-1', name: 'Alpha', arCalibration: null });
      await assert.rejects(() => simDeleteBoard(b4.boardId), /Beta/);
      await simDeleteProject('pm-2');
      await simDeleteBoard(b4.boardId);
      assert.equal(boards.has(b4.boardId), false);
    }
  );

  console.log(`\nTotal passed: ${passed + asyncPassed} (${passed} sync, ${asyncPassed} async)`);
  console.log('Categories: Unit & Geometry/PDF/Detector tests + Simulated cross-tab/transaction concurrency tests.');
  console.log('Note: Real Firestore Emulator integration tests were NOT run (Java runtime is not installed in this environment).');
}

/**
 * Minimal in-memory IDBFactory simulation sharing a single backing Map across
 * simulated browser tabs/contexts to test the IndexedDB lease fallback in Node.
 */
function createSimulatedIdbFactory(
  backingStore: Map<string, IndexedDbLeaseRecord> = new Map()
): IDBFactory {
  const cloneVal = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

  const makeDatabase = (): IDBDatabase => {
    const db = {
      objectStoreNames: { contains: () => true },
      createObjectStore: () => ({} as IDBObjectStore),
      close: () => {},
      transaction: () => {
        const tx: any = {
          error: null,
          oncomplete: null,
          onerror: null,
          onabort: null,
          aborted: false,
          abort() {
            tx.aborted = true;
            queueMicrotask(() => tx.onabort?.({}));
          },
          objectStore: () => ({
            get(key: string) {
              const req: any = { result: undefined, onsuccess: null, onerror: null };
              queueMicrotask(() => {
                if (tx.aborted) return;
                const val = backingStore.get(key);
                req.result = val ? cloneVal(val) : undefined;
                req.onsuccess?.({});
                // Commit after all queued microtasks on this tick finish
                queueMicrotask(() => {
                  if (!tx.aborted && !tx._committed) {
                    tx._committed = true;
                    tx.oncomplete?.({});
                  }
                });
              });
              return req;
            },
            put(value: IndexedDbLeaseRecord) {
              backingStore.set(value.id, cloneVal(value));
              return {} as IDBRequest;
            },
            delete(key: string) {
              backingStore.delete(key);
              return {} as IDBRequest;
            },
          }),
        };
        return tx as IDBTransaction;
      },
    };
    return db as unknown as IDBDatabase;
  };

  return {
    open() {
      const req: any = {
        result: undefined,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null,
      };
      queueMicrotask(() => {
        req.result = makeDatabase();
        req.onupgradeneeded?.({});
        req.onsuccess?.({});
      });
      return req;
    },
  } as unknown as IDBFactory;
}

runStage12Tests();

