/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Stage 1 Automated Verification Suite for Advanced AR Registration Foundation.
 *
 * Run with: npx tsx scripts/test-ar-stage1.ts
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  A4_SHEET_MM,
  canFitIntegratedOnA4,
  createRegistrationConfig,
  deriveProjectMarkerIds,
  ensureProjectRegistration,
  generateMarkerMatrix,
  generateMarkerSvg,
  generateRegistrationPdfDocument,
  updateRegistrationGeometry,
  validateMarkerIds,
  validateRegistrationConfig,
} from '../src/ar';

const require = createRequire(import.meta.url);
const { AR } = require('../node_modules/js-aruco2/src/aruco.js');
require('../node_modules/js-aruco2/src/dictionaries/aruco_4x4_1000.js');

/**
 * Render a MarkerMatrixData to an RGBA pixel buffer (with white quiet zone)
 * so it can be verified directly by js-aruco2's genuine AR.Detector.
 */
function renderMatrixToRgba(
  matrix: boolean[][],
  cellPx: number = 24,
  quietModules: number = 2,
  rotate90Steps: number = 0
): { width: number; height: number; data: Uint8ClampedArray } {
  const n = matrix.length;
  const totalModules = n + quietModules * 2;
  const size = totalModules * cellPx;
  const data = new Uint8ClampedArray(size * size * 4);
  data.fill(255); // Pure white background & quiet zone

  const getCell = (r: number, c: number): boolean => {
    let rr = r;
    let cc = c;
    for (let s = 0; s < rotate90Steps % 4; s++) {
      const nr = cc;
      const nc = n - 1 - rr;
      rr = nr;
      cc = nc;
    }
    return matrix[rr][cc];
  };

  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (getCell(r, c)) {
        const y0 = (r + quietModules) * cellPx;
        const x0 = (c + quietModules) * cellPx;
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

  return { width: size, height: size, data };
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

// 1. Deterministic marker generation
test('Deterministic ID derivation returns identical 4 unique IDs for same project', () => {
  const a = deriveProjectMarkerIds('project-sunset-001', 'ARUCO_MIP_36h12');
  const b = deriveProjectMarkerIds('project-sunset-001', 'ARUCO_MIP_36h12');
  assert.deepEqual(a, b);
  assert.equal(a.length, 4);
  assert.equal(new Set(a).size, 4);

  const c = deriveProjectMarkerIds('project-venice-002', 'ARUCO_MIP_36h12');
  assert.notDeepEqual(a, c);
});

test('Deterministic registration config preserves boardId, markers, and matrices on repeated generation', () => {
  const ts = '2026-12-27T01:00:00.000Z';
  const cfg1 = createRegistrationConfig({
    projectId: 'project-portrait-42',
    dictionary: 'ARUCO_MIP_36h12',
    paperPresetId: 'A4',
    createdAt: ts,
  });
  const cfg2 = createRegistrationConfig({
    projectId: 'project-portrait-42',
    dictionary: 'ARUCO_MIP_36h12',
    paperPresetId: 'A4',
    createdAt: ts,
  });
  assert.deepEqual(cfg1, cfg2);
  assert.equal(cfg1.markers.length, 4);
  assert.equal(new Set(cfg1.markers.map((m) => m.id)).size, 4);

  const svg1 = generateMarkerSvg(cfg1.dictionary, cfg1.markers[0].id);
  const svg2 = generateMarkerSvg(cfg2.dictionary, cfg2.markers[0].id);
  assert.equal(svg1, svg2);
  assert.ok(svg1.includes('preserveAspectRatio="xMidYMid meet"'));
});

// 2. Genuine ArUco Detector Round-Trip Tests
test('ARUCO_MIP_36h12 generated markers are detected by real js-aruco2 AR.Detector (distance=0, 4 rotations)', () => {
  const detector = new AR.Detector({
    dictionaryName: 'ARUCO_MIP_36h12',
    maxHammingDistance: 5,
  });
  const ids = [0, 17, 123, 249];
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
      const img = renderMatrixToRgba(m.matrix, 24, 2, rot);
      const detected = detector.detect(img);
      assert.equal(
        detected.length,
        1,
        `Expected 1 detected marker for MIP ID ${id} rot=${rot}, got ${detected.length}`
      );
      assert.equal(detected[0].id, id);
      assert.equal(detected[0].hammingDistance, 0);
    }
  }
});

test('ARUCO_4X4_250 generated markers are detected by real js-aruco2 AR.Detector (OpenCV DICT_4X4_1000, distance=0)', () => {
  const detector = new AR.Detector({ dictionaryName: 'ARUCO_4X4_1000' });
  const ids = [0, 12, 49, 249];
  for (const id of ids) {
    const m = generateMarkerMatrix('ARUCO_4X4_250', id);
    assert.equal(m.totalGridSize, 6);
    for (let rot = 0; rot < 4; rot++) {
      const img = renderMatrixToRgba(m.matrix, 28, 2, rot);
      const detected = detector.detect(img);
      assert.equal(
        detected.length,
        1,
        `Expected 1 detected marker for 4x4 ID ${id} rot=${rot}, got ${detected.length}`
      );
      assert.equal(detected[0].id, id);
      assert.equal(detected[0].hammingDistance, 0);
    }
  }
});

// 3. Board Geometry & Physical A4 Constraint Tests
test('A4 drawing paper never uses integrated-frame and auto-selects detachable-tabs', () => {
  const cfg = createRegistrationConfig({
    projectId: 'project-a4-test',
    paperPresetId: 'A4',
    orientation: 'portrait',
    requestedLayoutMode: 'integrated-frame', // must NOT silently scale down
  });
  assert.equal(cfg.layoutMode, 'detachable-tabs');
  assert.equal(canFitIntegratedOnA4(cfg.boardBoundsMm), false);
  assert.ok(cfg.boardBoundsMm.widthMm > A4_SHEET_MM.widthMm);
  assert.ok(cfg.boardBoundsMm.heightMm > A4_SHEET_MM.heightMm);
});

test('A6 portrait drawing paper fits 1:1 on single A4 integrated-frame sheet', () => {
  const cfg = createRegistrationConfig({
    projectId: 'project-a6-test',
    paperPresetId: 'A6',
    orientation: 'portrait',
    markerOuterSizeMm: 28,
    requestedLayoutMode: 'integrated-frame',
  });
  assert.equal(cfg.layoutMode, 'integrated-frame');
  assert.equal(canFitIntegratedOnA4(cfg.boardBoundsMm), true);
  assert.equal(validateRegistrationConfig(cfg).valid, true);
});

test('All four markers lie strictly outside the drawing surface with exact diagonal symmetry', () => {
  const cfg = createRegistrationConfig({
    projectId: 'project-geom-check',
    paperPresetId: 'A3',
    orientation: 'landscape',
    markerOuterSizeMm: 36,
  });
  const ds = cfg.drawingSurface;
  const sX1 = ds.positionMm.xMm;
  const sY1 = ds.positionMm.yMm;
  const sX2 = sX1 + ds.widthMm;
  const sY2 = sY1 + ds.heightMm;

  for (const m of cfg.markers) {
    const mX1 = m.topLeftMm.xMm;
    const mY1 = m.topLeftMm.yMm;
    const mX2 = mX1 + m.outerSizeMm;
    const mY2 = mY1 + m.outerSizeMm;
    const overlaps = mX1 < sX2 && mX2 > sX1 && mY1 < sY2 && mY2 > sY1;
    assert.equal(overlaps, false, `Marker ${m.corner} must not overlap drawing surface`);
    assert.equal(m.outerSizeMm, 36);
  }

  const [tl, tr, br, bl] = cfg.markers;
  const diag1 = Math.hypot(br.centerMm.xMm - tl.centerMm.xMm, br.centerMm.yMm - tl.centerMm.yMm);
  const diag2 = Math.hypot(bl.centerMm.xMm - tr.centerMm.xMm, bl.centerMm.yMm - tr.centerMm.yMm);
  assert.ok(Math.abs(diag1 - diag2) < 0.01);
  assert.ok(Math.abs(diag1 - cfg.verificationDistancesMm.diagonalCenterSpanMm) < 0.02);
});

// 4. Persistence reuse & geometry update safety
test('ensureProjectRegistration returns existing config verbatim without regenerating', () => {
  const first = ensureProjectRegistration('proj-persist-1', null, {
    paperPresetId: 'A5',
    createdAt: '2026-01-01T10:00:00.000Z',
  });
  assert.equal(first.created, true);

  const reopened = ensureProjectRegistration('proj-persist-1', first.config, {
    paperPresetId: 'A3', // even if different defaults are passed!
    dictionary: 'ARUCO_4X4_250',
  });
  assert.equal(reopened.created, false);
  assert.deepEqual(reopened.config, first.config);
});

test('updateRegistrationGeometry updates paper size while keeping identical boardId and marker IDs', () => {
  const original = createRegistrationConfig({
    projectId: 'proj-resize-1',
    dictionary: 'ARUCO_MIP_36h12',
    paperPresetId: 'A6',
    markerOuterSizeMm: 28,
    createdAt: '2026-01-01T10:00:00.000Z',
  });
  const updated = updateRegistrationGeometry(original, {
    paperPresetId: 'A4',
    orientation: 'landscape',
    markerOuterSizeMm: 34,
  });

  assert.equal(updated.boardId, original.boardId);
  assert.equal(updated.dictionary, original.dictionary);
  assert.equal(updated.createdAt, original.createdAt);
  assert.deepEqual(
    updated.markers.map((m) => m.id),
    original.markers.map((m) => m.id)
  );
  assert.equal(updated.layoutMode, 'detachable-tabs');
  assert.equal(updated.drawingSurface.widthMm, 297);
  assert.equal(updated.drawingSurface.heightMm, 210);
});

// 5. Validation guards
test('validateMarkerIds rejects duplicate and out-of-range marker IDs', () => {
  assert.ok(validateMarkerIds('ARUCO_MIP_36h12', [1, 1, 2, 3]).some((i) => i.code === 'DUPLICATE_MARKER_ID'));
  assert.ok(validateMarkerIds('ARUCO_MIP_36h12', [0, 1, 2, 999]).some((i) => i.code === 'MARKER_ID_RANGE'));
  assert.ok(validateMarkerIds('ARUCO_4X4_250', [0, 1, 2]).some((i) => i.code === 'MARKER_COUNT'));
  assert.equal(validateMarkerIds('ARUCO_4X4_250', [0, 5, 10, 249]).length, 0);
});

test('validateRegistrationConfig rejects integrated-frame exceeding A4 instead of scaling', () => {
  const validTabs = createRegistrationConfig({
    projectId: 'proj-force-invalid',
    paperPresetId: 'A4',
  });
  const invalidForcedIntegrated = {
    ...validTabs,
    layoutMode: 'integrated-frame' as const,
  };
  const result = validateRegistrationConfig(invalidForcedIntegrated);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.code === 'INTEGRATED_FRAME_EXCEEDS_A4'));
  assert.throws(() => generateRegistrationPdfDocument(invalidForcedIntegrated));
});

// 6. PDF exact A4 dimensions & structural verification
test('PDF generator produces exact 210×297 mm A4 2-page PDFs for both integrated and detachable modes', () => {
  const configs = [
    createRegistrationConfig({
      projectId: 'proj-pdf-integrated',
      paperPresetId: 'A6',
      markerOuterSizeMm: 28,
      requestedLayoutMode: 'integrated-frame',
    }),
    createRegistrationConfig({
      projectId: 'proj-pdf-tabs-a4',
      paperPresetId: 'A4',
      orientation: 'portrait',
      markerOuterSizeMm: 32,
    }),
    createRegistrationConfig({
      projectId: 'proj-pdf-tabs-a3',
      paperPresetId: 'A3',
      orientation: 'landscape',
      markerOuterSizeMm: 40,
      dictionary: 'ARUCO_4X4_250',
    }),
  ];

  for (const cfg of configs) {
    const res = generateRegistrationPdfDocument(cfg);
    assert.equal(res.pageCount, 2);
    assert.ok(Math.abs(res.pageWidthMm - 210) < 0.05, `Expected 210 mm width, got ${res.pageWidthMm}`);
    assert.ok(Math.abs(res.pageHeightMm - 297) < 0.05, `Expected 297 mm height, got ${res.pageHeightMm}`);

    const rawPdf = res.doc.output('arraybuffer');
    assert.ok(rawPdf.byteLength > 4000, `PDF unexpectedly small: ${rawPdf.byteLength} bytes`);
    const header = new TextDecoder().decode(new Uint8Array(rawPdf, 0, 8));
    assert.ok(header.startsWith('%PDF-'), `Invalid PDF header: ${header}`);

    // Verify exact MediaBox in PDF points (210mm = 595.28pt, 297mm = 841.89pt)
    const pdfText = new TextDecoder('latin1').decode(new Uint8Array(rawPdf));
    assert.ok(
      pdfText.includes('/MediaBox [0 0 595.28 841.89]') ||
        pdfText.includes('/MediaBox [0 0 595.27'),
      'PDF MediaBox does not match ISO A4 (595.28 × 841.89 pt)'
    );
  }
});

console.log(`\nTotal passed: ${passed}`);
