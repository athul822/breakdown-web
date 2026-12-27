/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Stage 2B.1 Automated Verification Suite:
 *   1. Identity transformation
 *   2. Translation
 *   3. Scaling
 *   4. Rotation
 *   5. Perspective transformation
 *   6. Inverse transformation (round-trip)
 *   7. All four supported board rotations (0°, 90°, 180°, 270°) + mirrored view
 *   8. Paper boundary coordinate mapping (A4, A3, A5, custom off-center paper)
 *   9. Incorrect marker correspondence (swapped corners, wrong ID, local rotation, mixed mirror)
 *   10. Degenerate input points (collinear, coincident, duplicate)
 *   11. Non-finite values (NaN, Infinity, -Infinity)
 *   12. Numerical instability (extreme scaling, near-singular, horizon-crossing inversion)
 *   13. Camera-image scaling & display-coordinate mapping (contain & cover + cropping)
 *   14. Independent reprojection error (fit RMSE vs Leave-One-Marker-Out RMSE under noise)
 *   15. Stability & tracking-lost / holding behavior + cache signature reuse
 *   16. End-to-end integration with real js-aruco2 AR.Detector (normal & mirrored 0°–270°)
 *
 * Run with: npx tsx scripts/test-ar-stage2b1.ts
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  BoardDetectionStabilityTracker,
  DEFAULT_MAX_HAMMING_BY_DICTIONARY,
  MIRROR_CORNER_MAP,
  buildAlignmentCacheSignature,
  computeBoardAlignment,
  computeHomography,
  computeSurfacePlacementOnBoard,
  computeVideoDisplayRect,
  createJsArucoInlineBackend,
  createRegistrationBoard,
  generateMarkerMatrix,
  getPaperCornersMm,
  invertHomography,
  mapDisplayPointToImage,
  mapImagePointToDisplay,
  matchBoardMarkers,
  mirrorRgbaHorizontally,
  transformPoint,
} from '../src/ar';
import type { Point2DPx, RawDetectedMarker } from '../src/ar/cameraTypes';
import type { HomographyPoint2D, Matrix3x3 } from '../src/ar/homographyTypes';
import type { ArRegistrationBoard } from '../src/ar/types';

const require = createRequire(import.meta.url);
const { AR } = require('../node_modules/js-aruco2/src/aruco.js');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function assertPtClose(
  actual: HomographyPoint2D | null,
  expected: HomographyPoint2D,
  tol: number,
  label: string
) {
  assert.ok(actual !== null, `${label}: transformed point was null`);
  const d = Math.hypot(actual.x - expected.x, actual.y - expected.y);
  assert.ok(
    d <= tol,
    `${label}: expected (${expected.x.toFixed(4)}, ${expected.y.toFixed(4)}) got (${actual.x.toFixed(4)}, ${actual.y.toFixed(4)}) err=${d.toFixed(5)} > ${tol}`
  );
}

function projectExactBoard(
  board: ArRegistrationBoard,
  H: Matrix3x3,
  mirrored: boolean = false
): RawDetectedMarker[] {
  return board.markers.map((bm) => {
    const physicalImageCorners = bm.cornersMm.map((c) => {
      const p = transformPoint(H, { x: c.xMm, y: c.yMm });
      assert.ok(p !== null, 'Synthetic projection produced null');
      return p;
    }) as [Point2DPx, Point2DPx, Point2DPx, Point2DPx];

    // If mirrored, Stage 2A.1 outputs corners in [1, 0, 3, 2] native CW order
    const corners = mirrored
      ? ([
          physicalImageCorners[MIRROR_CORNER_MAP[0]],
          physicalImageCorners[MIRROR_CORNER_MAP[1]],
          physicalImageCorners[MIRROR_CORNER_MAP[2]],
          physicalImageCorners[MIRROR_CORNER_MAP[3]],
        ] as [Point2DPx, Point2DPx, Point2DPx, Point2DPx])
      : physicalImageCorners;

    return {
      id: bm.id,
      corners,
      hammingDistance: 0,
      mirrored,
    };
  });
}

function makeRotationMatrix(
  deg: number,
  scale: number,
  tx: number,
  ty: number,
  cx: number,
  cy: number
): Matrix3x3 {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad) * scale;
  const s = Math.sin(rad) * scale;
  // Move (cx,cy)->(0,0), rotate+scale, move to (tx,ty)
  return [
    c, -s, tx - (c * cx - s * cy),
    s, c, ty - (s * cx + c * cy),
    0, 0, 1,
  ];
}

function stampMarker(
  canvas: { width: number; height: number; data: Uint8ClampedArray },
  matrix: boolean[][],
  originX: number,
  originY: number,
  cellPx: number,
  rotate90CwSteps: number = 0
): void {
  const n = matrix.length;
  const steps = ((rotate90CwSteps % 4) + 4) % 4;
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
      if (!matrix[r][c]) continue;
      const [dr, dc] = destCoord(r, c);
      for (let y = originY + dr * cellPx; y < originY + (dr + 1) * cellPx; y++) {
        for (let x = originX + dc * cellPx; x < originX + (dc + 1) * cellPx; x++) {
          const idx = (y * canvas.width + x) * 4;
          canvas.data[idx] = 0;
          canvas.data[idx + 1] = 0;
          canvas.data[idx + 2] = 0;
          canvas.data[idx + 3] = 255;
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

let syncPassed = 0;
let asyncPassed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    syncPassed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    console.error(`FAIL  ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

async function testAsync(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    asyncPassed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    console.error(`FAIL  ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

async function runTests() {
  const unitSquare: HomographyPoint2D[] = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ];

  // 1. Identity
  test('1. Identity transformation', () => {
    const res = computeHomography(unitSquare, unitSquare);
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.fitError.isTrivialZeroFit, true);
    assertPtClose(transformPoint(res.matrix, { x: 42.5, y: 73.25 }), { x: 42.5, y: 73.25 }, 1e-6, 'identity');
  });

  // 2. Translation
  test('2. Translation transformation', () => {
    const dst = unitSquare.map((p) => ({ x: p.x + 250, y: p.y - 120 }));
    const res = computeHomography(unitSquare, dst);
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assertPtClose(transformPoint(res.matrix, { x: 30, y: 80 }), { x: 280, y: -40 }, 1e-6, 'translation');
  });

  // 3. Scaling
  test('3. Anisotropic scaling transformation', () => {
    const dst = unitSquare.map((p) => ({ x: p.x * 3.5, y: p.y * 2.25 }));
    const res = computeHomography(unitSquare, dst);
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assertPtClose(transformPoint(res.matrix, { x: 40, y: 60 }), { x: 140, y: 135 }, 1e-6, 'scaling');
  });

  // 4. Rotation
  test('4. Rotation transformation (37° CW + offset)', () => {
    const Htrue = makeRotationMatrix(37, 1.8, 500, 350, 50, 50);
    const dst = unitSquare.map((p) => transformPoint(Htrue, p)!);
    const res = computeHomography(unitSquare, dst);
    assert.equal(res.ok, true);
    if (!res.ok) return;
    const probe = { x: 25, y: 75 };
    assertPtClose(transformPoint(res.matrix, probe), transformPoint(Htrue, probe)!, 1e-5, 'rotation');
  });

  // 5. Perspective transformation
  test('5. True perspective (projective trapezoid) transformation', () => {
    const Htrue: Matrix3x3 = [
      2.1, 0.25, 180,
      -0.12, 1.85, 95,
      0.0007, 0.0004, 1,
    ];
    const dst = unitSquare.map((p) => transformPoint(Htrue, p)!);
    const res = computeHomography(unitSquare, dst);
    assert.equal(res.ok, true);
    if (!res.ok) return;
    for (const probe of [{ x: 10, y: 20 }, { x: 50, y: 50 }, { x: 92, y: 88 }]) {
      assertPtClose(transformPoint(res.matrix, probe), transformPoint(Htrue, probe)!, 1e-5, 'perspective');
    }
  });

  // 6. Inverse transformation
  test('6. Inverse transformation round-trip accuracy', () => {
    const Htrue: Matrix3x3 = [
      1.9, -0.35, 310,
      0.22, 2.05, 140,
      0.00055, -0.00035, 1,
    ];
    const dst = unitSquare.map((p) => transformPoint(Htrue, p)!);
    const res = computeHomography(unitSquare, dst);
    assert.equal(res.ok, true);
    if (!res.ok) return;
    for (const probe of [{ x: 0, y: 0 }, { x: 33.3, y: 66.7 }, { x: 95, y: 12 }]) {
      const fwd = transformPoint(res.matrix, probe)!;
      const back = transformPoint(res.inverse, fwd);
      assertPtClose(back, probe, 1e-5, 'inverse round-trip');
    }
  });

  // 7. All four board rotations (0°, 90°, 180°, 270°) + horizontally mirrored feed
  const boardA4 = createRegistrationBoard({
    name: 'A4 Studio Board',
    boardId: 'PB-AR-2B1-A4',
    dictionary: 'ARUCO_MIP_36h12',
    paperPresetId: 'A4',
  });
  const cxA4 = boardA4.boardBoundsMm.widthMm / 2;
  const cyA4 = boardA4.boardBoundsMm.heightMm / 2;

  test('7. All four supported board rotations (0°, 90°, 180°, 270°) and mirrored view project paper accurately', () => {
    const paperMm = getPaperCornersMm(boardA4.referenceSurfaceMm)!;

    for (const deg of [0, 90, 180, 270]) {
      // Normal feed with subtle perspective
      const Hrot = makeRotationMatrix(deg, 1.7, 640, 360, cxA4, cyA4);
      const Hpersp: Matrix3x3 = [
        Hrot[0], Hrot[1], Hrot[2],
        Hrot[3], Hrot[4], Hrot[5],
        0.0003, 0.0002, 1,
      ];
      const rawNormal = projectExactBoard(boardA4, Hpersp, false);
      const detNormal = matchBoardMarkers({
        board: boardA4,
        rawMarkers: rawNormal,
        frameWidth: 1280,
        frameHeight: 720,
        processingMs: 10,
        usedMirrorPass: false,
        stabilityTracker: new BoardDetectionStabilityTracker({ requiredConsecutiveFrames: 1 }),
      });
      const alnNormal = computeBoardAlignment({
        board: boardA4,
        drawingSurface: boardA4.referenceSurfaceMm,
        paperSurfaceSource: 'project-calibration',
        detection: detNormal,
      });
      assert.equal(alnNormal.valid, true, `rot=${deg}° normal failed: ${alnNormal.errorMessage}`);
      assert.equal(alnNormal.status, 'valid');
      assert.equal(alnNormal.paperQuadWinding, 'cw');
      assert.equal(alnNormal.correspondenceCount, 16);
      assert.ok(alnNormal.leaveOneMarkerOut !== null);
      assert.ok(alnNormal.leaveOneMarkerOut!.rmsePx < 1e-3);

      for (let i = 0; i < 4; i++) {
        const expectedPt = transformPoint(Hpersp, { x: paperMm[i].xMm, y: paperMm[i].yMm })!;
        assertPtClose(
          alnNormal.paperCornersImagePx![i].imagePx,
          expectedPt,
          1e-3,
          `normal rot=${deg}° paper[${i}]`
        );
      }

      // Horizontally mirrored feed
      const Hflip: Matrix3x3 = [-1, 0, 1280, 0, 1, 0, 0, 0, 1];
      const multiply = (a: Matrix3x3, b: Matrix3x3): Matrix3x3 => [
        a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
        a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
        a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
        a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
        a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
        a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
        a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
        a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
        a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
      ];
      const Hmir = multiply(Hflip, Hrot);
      const rawMir = projectExactBoard(boardA4, Hmir, true);
      const detMir = matchBoardMarkers({
        board: boardA4,
        rawMarkers: rawMir,
        frameWidth: 1280,
        frameHeight: 720,
        processingMs: 10,
        usedMirrorPass: true,
        stabilityTracker: new BoardDetectionStabilityTracker({ requiredConsecutiveFrames: 1 }),
      });
      const alnMir = computeBoardAlignment({
        board: boardA4,
        drawingSurface: boardA4.referenceSurfaceMm,
        detection: detMir,
      });
      assert.equal(alnMir.valid, true, `rot=${deg}° mirrored failed: ${alnMir.errorMessage}`);
      assert.equal(alnMir.mirrored, true);
      assert.equal(alnMir.paperQuadWinding, 'ccw');
      for (let i = 0; i < 4; i++) {
        const expectedPt = transformPoint(Hmir, { x: paperMm[i].xMm, y: paperMm[i].yMm })!;
        assertPtClose(
          alnMir.paperCornersImagePx![i].imagePx,
          expectedPt,
          1e-3,
          `mirrored rot=${deg}° paper[${i}]`
        );
      }
    }
  });

  // 8. Paper boundary mapping for multiple board/paper sizes (no hardcoded A4!)
  test('8. Maps A3, A5-on-A3, and off-center custom paper boundaries accurately without A4 assumptions', () => {
    const boardA3 = createRegistrationBoard({
      name: 'Large A3 Board',
      boardId: 'PB-AR-2B1-A3',
      dictionary: 'ARUCO_4X4_250',
      paperPresetId: 'A3',
      orientation: 'landscape',
    });
    const H: Matrix3x3 = [1.5, 0.1, 100, -0.05, 1.4, 80, 0.0002, 0.00015, 1];
    const det = matchBoardMarkers({
      board: boardA3,
      rawMarkers: projectExactBoard(boardA3, H, false),
      frameWidth: 1920,
      frameHeight: 1080,
      processingMs: 12,
      usedMirrorPass: false,
      stabilityTracker: new BoardDetectionStabilityTracker({ requiredConsecutiveFrames: 1 }),
    });

    // A5 portrait centered inside A3 landscape board
    const a5Fit = computeSurfacePlacementOnBoard(boardA3, 'A5', 'portrait');
    const alnA5 = computeBoardAlignment({
      board: boardA3,
      drawingSurface: a5Fit.drawingSurface,
      paperSurfaceSource: 'project-calibration',
      detection: det,
    });
    assert.equal(alnA5.valid, true);
    const a5CornersMm = getPaperCornersMm(a5Fit.drawingSurface)!;
    for (let i = 0; i < 4; i++) {
      assertPtClose(
        alnA5.paperCornersImagePx![i].imagePx,
        transformPoint(H, { x: a5CornersMm[i].xMm, y: a5CornersMm[i].yMm })!,
        1e-3,
        `A5-on-A3 corner[${i}]`
      );
    }

    // Custom off-center paper rectangle
    const customSurface = {
      presetId: 'CUSTOM' as const,
      name: 'Custom Sketch Card',
      orientation: 'portrait' as const,
      widthMm: 120,
      heightMm: 180,
      positionMm: {
        xMm: a5Fit.clearAreaMm.xMm + 15,
        yMm: a5Fit.clearAreaMm.yMm + 25,
      },
    };
    const alnCustom = computeBoardAlignment({
      board: boardA3,
      drawingSurface: customSurface,
      paperSurfaceSource: 'project-calibration',
      detection: det,
    });
    assert.equal(alnCustom.valid, true);
    const customMm = getPaperCornersMm(customSurface)!;
    for (let i = 0; i < 4; i++) {
      assertPtClose(
        alnCustom.paperCornersImagePx![i].imagePx,
        transformPoint(H, { x: customMm[i].xMm, y: customMm[i].yMm })!,
        1e-3,
        `custom off-center corner[${i}]`
      );
    }
  });

  // 9. Incorrect marker correspondence
  test('9. Rejects swapped corners, wrong marker IDs, locally rotated markers, and mixed mirror states', () => {
    const H = makeRotationMatrix(0, 1.5, 640, 360, cxA4, cyA4);
    const validRaw = projectExactBoard(boardA4, H, false);

    // A. Swap TL and TR corner positions (bowtie quad)
    const swapped = validRaw.map((m) => ({ ...m }));
    const tmpCorners = swapped[0].corners;
    swapped[0].corners = swapped[1].corners;
    swapped[1].corners = tmpCorners;
    const detSwapped = matchBoardMarkers({
      board: boardA4,
      rawMarkers: swapped,
      frameWidth: 1280,
      frameHeight: 720,
      processingMs: 5,
      usedMirrorPass: false,
      stabilityTracker: new BoardDetectionStabilityTracker({ requiredConsecutiveFrames: 1 }),
    });
    const alnSwapped = computeBoardAlignment({
      board: boardA4,
      drawingSurface: boardA4.referenceSurfaceMm,
      detection: detSwapped,
    });
    assert.equal(alnSwapped.valid, false);
    assert.equal(alnSwapped.status, 'ambiguous');

    // B. Wrong marker ID substituted
    const wrongId = validRaw.map((m, idx) => (idx === 0 ? { ...m, id: 249 } : m));
    const detWrong = matchBoardMarkers({
      board: boardA4,
      rawMarkers: wrongId,
      frameWidth: 1280,
      frameHeight: 720,
      processingMs: 5,
      usedMirrorPass: false,
      stabilityTracker: new BoardDetectionStabilityTracker({ requiredConsecutiveFrames: 1 }),
    });
    const alnWrong = computeBoardAlignment({
      board: boardA4,
      drawingSurface: boardA4.referenceSurfaceMm,
      detection: detWrong,
    });
    assert.equal(alnWrong.valid, false);
    assert.equal(alnWrong.correspondenceValid, false);

    // C. One marker rotated 90° relative to the board blueprint
    const rotatedOne = validRaw.map((m, idx) => {
      if (idx !== 2) return m;
      const c = m.corners;
      return { ...m, corners: [c[1], c[2], c[3], c[0]] as [Point2DPx, Point2DPx, Point2DPx, Point2DPx] };
    });
    const detRotOne = matchBoardMarkers({
      board: boardA4,
      rawMarkers: rotatedOne,
      frameWidth: 1280,
      frameHeight: 720,
      processingMs: 5,
      usedMirrorPass: false,
      stabilityTracker: new BoardDetectionStabilityTracker({ requiredConsecutiveFrames: 1 }),
    });
    const alnRotOne = computeBoardAlignment({
      board: boardA4,
      drawingSurface: boardA4.referenceSurfaceMm,
      detection: detRotOne,
    });
    assert.equal(alnRotOne.valid, false);
    assert.equal(alnRotOne.errorCode, 'MARKER_ROTATION_MISMATCH');

    // D. Mixed mirror/normal marker flags
    const mixed = validRaw.map((m, idx) => (idx === 1 ? { ...m, mirrored: true } : m));
    const detMixed = matchBoardMarkers({
      board: boardA4,
      rawMarkers: mixed,
      frameWidth: 1280,
      frameHeight: 720,
      processingMs: 5,
      usedMirrorPass: true,
      stabilityTracker: new BoardDetectionStabilityTracker({ requiredConsecutiveFrames: 1 }),
    });
    const alnMixed = computeBoardAlignment({
      board: boardA4,
      drawingSurface: boardA4.referenceSurfaceMm,
      detection: detMixed,
    });
    assert.equal(alnMixed.valid, false);
  });

  // 10. Degenerate input points
  test('10. Rejects collinear, duplicate, and insufficient input points', () => {
    const collinear = [
      { x: 0, y: 0 },
      { x: 10, y: 10 },
      { x: 20, y: 20 },
      { x: 30, y: 30 },
    ];
    assert.equal(computeHomography(collinear, unitSquare).ok, false);
    assert.equal(computeHomography(unitSquare, collinear).ok, false);

    const dup = [
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ];
    const dupRes = computeHomography(dup, unitSquare);
    assert.equal(dupRes.ok, false);
    if (!dupRes.ok) assert.equal(dupRes.errorCode, 'DUPLICATE_POINTS');

    assert.equal(computeHomography(unitSquare.slice(0, 3), unitSquare.slice(0, 3)).ok, false);
    assert.equal(computeHomography(unitSquare, unitSquare.slice(0, 3)).ok, false);
  });

  // 11. Non-finite values
  test('11. Rejects NaN, Infinity, and -Infinity cleanly', () => {
    const badSrc = [...unitSquare];
    badSrc[1] = { x: NaN, y: 0 };
    const r1 = computeHomography(badSrc, unitSquare);
    assert.equal(r1.ok, false);
    if (!r1.ok) assert.equal(r1.errorCode, 'NON_FINITE_INPUT');

    const badDst = [...unitSquare];
    badDst[2] = { x: Infinity, y: -Infinity };
    const r2 = computeHomography(unitSquare, badDst);
    assert.equal(r2.ok, false);
    if (!r2.ok) assert.equal(r2.errorCode, 'NON_FINITE_INPUT');

    assert.equal(invertHomography([1, 0, NaN, 0, 1, 0, 0, 0, 1]), null);
    assert.equal(transformPoint([1, 0, 0, 0, 1, 0, 0, 0, 1], { x: NaN, y: 5 }), null);
  });

  // 12. Numerical instability
  test('12. Handles extreme coordinate scale, singular matrices, and horizon-crossing inversions safely', () => {
    // Extreme scale offset (1e6 offset with tiny relative variation) — Hartley normalization must stabilize!
    const hugeOffset = unitSquare.map((p) => ({ x: 1e6 + p.x, y: -1e6 + p.y }));
    const scaledDst = unitSquare.map((p) => ({ x: p.x * 2, y: p.y * 2 }));
    const stableRes = computeHomography(hugeOffset, scaledDst);
    assert.equal(stableRes.ok, true);
    if (stableRes.ok) {
      assertPtClose(
        transformPoint(stableRes.matrix, { x: 1e6 + 50, y: -1e6 + 50 }),
        { x: 100, y: 100 },
        1e-3,
        'huge offset stability'
      );
    }

    // Singular matrix inversion must fail cleanly
    assert.equal(invertHomography([1, 2, 3, 2, 4, 6, 3, 6, 9]), null);

    // Twisted bowtie quad (crosses vanishing line / flips orientation)
    const bowtieDst = [
      { x: 0, y: 0 },
      { x: 100, y: 100 },
      { x: 100, y: 0 },
      { x: 0, y: 100 },
    ];
    // For 4-pt solve without mirror, either projective inversion or inverted Jacobian happens
    const twist = computeHomography(unitSquare, bowtieDst);
    if (twist.ok) {
      // Ensure caller can still detect it via projective inversion / negative winding
      assert.ok(twist.conditionRatio > 0);
    } else {
      assert.equal(twist.errorCode, 'PROJECTIVE_INVERSION');
    }

    // Nearly flat sliver quad (rank-deficient / degenerate)
    const sliver = [
      { x: 0, y: 0 },
      { x: 1000, y: 0 },
      { x: 1000, y: 0.1 },
      { x: 0, y: 0.1 },
    ];
    assert.equal(computeHomography(unitSquare, sliver).ok, false);
  });

  // 13. Camera-image scaling & display-coordinate mapping (contain & cover)
  test('13. Maps image pixels to CSS display coordinates accurately for contain and cover modes', () => {
    // Letterboxed contain: wide 16:9 image (1920x1080) inside square 500x500 container
    const contain = computeVideoDisplayRect(500, 500, 1920, 1080, 'contain');
    assert.equal(contain.renderW, 500);
    assert.ok(Math.abs(contain.renderH - 281.25) < 1e-4);
    assert.ok(Math.abs(contain.offsetY - 109.375) < 1e-4);
    assert.equal(contain.cropX, 0);
    assert.equal(contain.cropY, 0);
    const dispCenter = mapImagePointToDisplay({ x: 960, y: 540 }, contain);
    assertPtClose(dispCenter, { x: 250, y: 250 }, 1e-4, 'contain center');
    assertPtClose(mapDisplayPointToImage(dispCenter, contain), { x: 960, y: 540 }, 1e-4, 'contain round-trip');

    // Cropped cover: wide 16:9 image (1920x1080) inside square 500x500 container
    const cover = computeVideoDisplayRect(500, 500, 1920, 1080, 'cover');
    assert.equal(cover.renderH, 500);
    assert.ok(Math.abs(cover.renderW - 888.888888) < 1e-3);
    assert.ok(cover.offsetX < 0);
    assert.ok(cover.cropX > 400);
    assert.equal(cover.cropY, 0);
    const coverCorner = mapImagePointToDisplay({ x: cover.cropX, y: 0 }, cover);
    assertPtClose(coverCorner, { x: 0, y: 0 }, 1e-3, 'cover left crop edge');
    assertPtClose(mapDisplayPointToImage({ x: 250, y: 250 }, cover), { x: 960, y: 540 }, 1e-3, 'cover round-trip');
  });

  // 14. Independent validation error vs fitting error under realistic noise
  test('14. Distinguishes fit RMSE from independent Leave-One-Marker-Out RMSE under corner noise', () => {
    const H = makeRotationMatrix(12, 1.65, 640, 360, cxA4, cyA4);
    const noisyRaw = projectExactBoard(boardA4, H, false).map((m, idx) =>
      idx === 2
        ? {
            ...m,
            // Shift BR marker corners systematically by +3px X to simulate corner bias/noise
            corners: m.corners.map((c) => ({ x: c.x + 3, y: c.y })) as [
              Point2DPx,
              Point2DPx,
              Point2DPx,
              Point2DPx,
            ],
          }
        : m
    );

    const det = matchBoardMarkers({
      board: boardA4,
      rawMarkers: noisyRaw,
      frameWidth: 1280,
      frameHeight: 720,
      processingMs: 11,
      usedMirrorPass: false,
      stabilityTracker: new BoardDetectionStabilityTracker({ requiredConsecutiveFrames: 1 }),
    });
    const aln = computeBoardAlignment({
      board: boardA4,
      drawingSurface: boardA4.referenceSurfaceMm,
      detection: det,
    });
    assert.equal(aln.valid, true);
    assert.equal(aln.fitError!.isTrivialZeroFit, false);
    assert.ok(aln.fitError!.rmsePx > 0.1, '16-corner fit RMSE must reflect noise');
    assert.ok(
      aln.leaveOneMarkerOut!.rmsePx > aln.fitError!.rmsePx,
      'Independent LOMO RMSE must exceed in-sample fit RMSE under systematic outlier error'
    );
    assert.equal(aln.leaveOneMarkerOut!.validFoldCount, 4);
    assert.ok(aln.leaveOneMarkerOut!.perMarkerRmsePx.BR! > 2.0);
  });

  // 15. Stability / holding / tracking-lost & cache signature
  test('15. Respects acquiring/holding/tracking-lost states and stable cache signatures', () => {
    const H = makeRotationMatrix(0, 1.6, 640, 360, cxA4, cyA4);
    const fullRaw = projectExactBoard(boardA4, H, false);
    const tracker = new BoardDetectionStabilityTracker({
      requiredConsecutiveFrames: 2,
      maxMissedFramesBeforeLost: 3,
    });

    const f1 = matchBoardMarkers({
      board: boardA4,
      rawMarkers: fullRaw,
      frameWidth: 1280,
      frameHeight: 720,
      processingMs: 8,
      usedMirrorPass: false,
      stabilityTracker: tracker,
    });
    const a1 = computeBoardAlignment({
      board: boardA4,
      drawingSurface: boardA4.referenceSurfaceMm,
      detection: f1,
    });
    assert.equal(a1.status, 'acquiring');
    assert.equal(a1.valid, true);

    const f2 = matchBoardMarkers({
      board: boardA4,
      rawMarkers: fullRaw,
      frameWidth: 1280,
      frameHeight: 720,
      processingMs: 8,
      usedMirrorPass: false,
      stabilityTracker: tracker,
    });
    const a2 = computeBoardAlignment({
      board: boardA4,
      drawingSurface: boardA4.referenceSurfaceMm,
      detection: f2,
    });
    assert.equal(a2.status, 'valid');
    assert.equal(a2.isStableLock, true);

    // Same detection repeated keeps identical signature for caching
    const sig1 = buildAlignmentCacheSignature(boardA4, boardA4.referenceSurfaceMm, f2);
    const sig2 = buildAlignmentCacheSignature(boardA4, boardA4.referenceSurfaceMm, f2);
    assert.equal(sig1, sig2);

    // Single dropout frame -> holding (live paper boundary paused, NOT stale valid!)
    const fDrop = matchBoardMarkers({
      board: boardA4,
      rawMarkers: fullRaw.slice(0, 3),
      frameWidth: 1280,
      frameHeight: 720,
      processingMs: 8,
      usedMirrorPass: false,
      stabilityTracker: tracker,
    });
    assert.equal(fDrop.stability.stabilityState, 'holding');
    const aDrop = computeBoardAlignment({
      board: boardA4,
      drawingSurface: boardA4.referenceSurfaceMm,
      detection: fDrop,
    });
    assert.equal(aDrop.valid, false);
    assert.equal(aDrop.status, 'holding');
    assert.equal(aDrop.paperCornersImagePx, null);
  });

  // 16. End-to-end integration with real js-aruco2 AR.Detector (normal & mirrored across 0°/90°/180°/270°)
  await testAsync('16. Integration: real js-aruco2 -> matchBoardMarkers -> computeBoardAlignment (normal & mirrored 0°–270°)', async () => {
    const backend = createJsArucoInlineBackend(AR);
    const intBoard = createRegistrationBoard({
      name: 'Square Integration Board',
      boardId: 'PB-AR-2B1-INT',
      dictionary: 'ARUCO_MIP_36h12',
      paperPresetId: 'CUSTOM',
      customSizeMm: { widthMm: 100, heightMm: 100 },
    });

    const cellPx = 10;
    const gridModules = generateMarkerMatrix(intBoard.dictionary, intBoard.markers[0].id).totalGridSize;
    const markerPx = gridModules * cellPx;
    const width = 560;
    const height = 560;
    const baseSlots = [
      { x: 60, y: 60 },
      { x: width - 60 - markerPx, y: 60 },
      { x: width - 60 - markerPx, y: height - 60 - markerPx },
      { x: 60, y: height - 60 - markerPx },
    ];

    for (const rot of [0, 1, 2, 3] as const) {
      for (const mirrored of [false, true]) {
        const data = new Uint8ClampedArray(width * height * 4).fill(255);
        for (let i = 0; i < 4; i++) {
          const mat = generateMarkerMatrix(intBoard.dictionary, intBoard.markers[i].id).matrix;
          const slot = baseSlots[(i + rot) % 4];
          stampMarker({ width, height, data }, mat, slot.x, slot.y, cellPx, rot);
        }
        const imgData = mirrored ? mirrorRgbaHorizontally(data, width, height) : data;
        const raw = await backend.detectFrame({
          width,
          height,
          data: imgData,
          dictionaryId: intBoard.dictionary,
          maxHammingDistance: DEFAULT_MAX_HAMMING_BY_DICTIONARY[intBoard.dictionary],
          expectedIds: intBoard.markers.map((m) => m.id),
          enableMirrorFallback: true,
        });
        assert.equal(raw.markers.length, 4);

        const det = matchBoardMarkers({
          board: intBoard,
          rawMarkers: raw.markers,
          frameWidth: width,
          frameHeight: height,
          processingMs: raw.processingMs,
          usedMirrorPass: raw.usedMirrorPass,
          selectedPass: raw.selectedPass,
          passConflict: raw.passConflict,
          stabilityTracker: new BoardDetectionStabilityTracker({ requiredConsecutiveFrames: 1 }),
        });

        const aln = computeBoardAlignment({
          board: intBoard,
          drawingSurface: intBoard.referenceSurfaceMm,
          paperSurfaceSource: 'project-calibration',
          detection: det,
        });
        assert.equal(
          aln.valid,
          true,
          `rot=${rot * 90}° mirrored=${mirrored} failed: ${aln.errorMessage}`
        );
        assert.equal(aln.paperQuadWinding, mirrored ? 'ccw' : 'cw');
        assert.ok(aln.leaveOneMarkerOut !== null && aln.leaveOneMarkerOut.rmsePx < 3.0);

        // Every projected paper corner must sit strictly inside the 560x560 image
        for (const pc of aln.paperCornersImagePx!) {
          assert.ok(pc.imagePx.x > 60 && pc.imagePx.x < width - 60);
          assert.ok(pc.imagePx.y > 60 && pc.imagePx.y < height - 60);
        }
      }
    }
    backend.dispose();
  });

  console.log(`\nTotal Stage 2B.1 passed: ${syncPassed + asyncPassed} (${syncPassed} sync, ${asyncPassed} async)`);
  console.log('Note: Automated tests use synthetic geometry and synthetic js-aruco2 images.');
  console.log('They do NOT substitute for physical overhead camera verification.');
}

void runTests();
