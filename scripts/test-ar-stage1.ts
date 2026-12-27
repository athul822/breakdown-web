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
  PAPER_SIZE_PRESETS,
  allocateUniqueMarkerIds,
  canFitIntegratedOnA4,
  computeBoardBounds,
  computeBoardGapMm,
  computeBoardInteriorClearArea,
  computeBoardQuietZoneMm,
  computeSurfacePlacementOnBoard,
  createProjectCalibration,
  createRegistrationBoard,
  createRegistrationConfig,
  generateBoardPdfDocument,
  generateMarkerMatrix,
  generateMarkerSvg,
  generateRegistrationPdfDocument,
  migrateLegacyRegistrationToBoardAndCalibration,
  validateBoard,
  validateMarkerIds,
  validateProjectCalibration,
  validateRegistrationConfig,
} from '../src/ar';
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

console.log(`\nTotal passed: ${passed}`);
