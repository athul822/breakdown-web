/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Stage 3 Automated Verification Suite — Advanced AR Reference Image Tracing
 *
 * Verifies:
 *   1. Reference image corner mapping to calibrated paper quadrilateral
 *   2. Portrait & landscape paper handling (A4, A5, A3, custom off-center)
 *   3. Strict image aspect-ratio preservation across mismatched orientations
 *   4. Proportional scale, paper-relative position, and rotation transforms
 *   5. Reset restores placement/scale/rotation while preserving opacity/visibility
 *   6. Exact CSS clip-path polygon matches calibrated paper boundary & overflow detection
 *   7. Tracking-safety gate hides overlay on acquiring/holding/lost/invalid/board-moved
 *   8. Dynamic overlay update when homography changes (shift/tilt/rotation/mirror)
 *   9. Parsed CSS matrix3d(...) projects image corners identically to live homography
 *  10. Supported file-type validation (PNG, JPG, JPEG) & invalid image dimension failures
 *
 * Run with: npx tsx scripts/test-ar-stage3-tracing.ts
 */

import assert from 'node:assert/strict';
import {
  DEFAULT_ARUCO_DICTIONARY,
  DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
  MIRROR_CORNER_MAP,
  computeBaseFittedImageSizeMm,
  computeBoardAlignment,
  computeReferenceCornersMm,
  computeReferenceOverlayProjection,
  computeSurfacePlacementOnBoard,
  computeVideoDisplayRect,
  createRegistrationBoard,
  evaluateReferenceOverlayTrackingState,
  isSupportedReferenceImageFile,
  mapImagePointToDisplay,
  resetReferencePlacement,
  transformPoint,
} from '../src/ar';
import type { BoardAlignmentDiagnostics, Matrix3x3 } from '../src/ar/homographyTypes';
import type { BoardDetectionResult, MatchedBoardMarker, Point2DPx } from '../src/ar/cameraTypes';
import type { ArRegistrationBoard, DrawingSurfaceGeometry } from '../src/ar/types';

function assertClose(actual: number, expected: number, tol: number, label: string) {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label}: expected ${expected.toFixed(5)}, got ${actual.toFixed(5)} (diff=${Math.abs(
      actual - expected
    ).toFixed(6)} > ${tol})`
  );
}

function assertPtClose(
  actual: { x: number; y: number } | null | undefined,
  expected: { x: number; y: number },
  tol: number,
  label: string
) {
  assert.ok(actual != null, `${label}: point is null/undefined`);
  const d = Math.hypot(actual.x - expected.x, actual.y - expected.y);
  assert.ok(
    d <= tol,
    `${label}: expected (${expected.x.toFixed(3)}, ${expected.y.toFixed(3)}), got (${actual.x.toFixed(
      3
    )}, ${actual.y.toFixed(3)}) err=${d.toFixed(5)} > ${tol}`
  );
}

/** Parse CSS `matrix3d(...)` and project 2D point (u, v, 0, 1) with perspective divide. */
function applyCssMatrix3d(matrix3dCss: string, u: number, v: number): { x: number; y: number; w: number } {
  const m = matrix3dCss.match(/^matrix3d\((.+)\)$/);
  assert.ok(m, `Invalid matrix3d format: ${matrix3dCss}`);
  const vals = m[1].split(',').map((s) => parseFloat(s.trim()));
  assert.equal(vals.length, 16, 'matrix3d must contain exactly 16 numbers');
  // Column-major order
  const x = vals[0] * u + vals[4] * v + vals[12];
  const y = vals[1] * u + vals[5] * v + vals[13];
  const w = vals[3] * u + vals[7] * v + vals[15];
  assert.ok(w > 0, `CSS matrix3d must yield strictly positive w > 0, got ${w}`);
  return { x: x / w, y: y / w, w };
}

/** Parse CSS `polygon(x0px y0px, ...)` into numeric points. */
function parseCssPolygon(poly: string): Array<{ x: number; y: number }> {
  const m = poly.match(/^polygon\((.+)\)$/);
  assert.ok(m, `Invalid clip-path polygon format: ${poly}`);
  return m[1].split(',').map((pair) => {
    const [xs, ys] = pair.trim().split(/\s+/);
    return { x: parseFloat(xs), y: parseFloat(ys) };
  });
}

function buildValidAlignment(
  board: ArRegistrationBoard,
  drawingSurface: DrawingSurfaceGeometry,
  H: Matrix3x3,
  options?: {
    frameWidth?: number;
    frameHeight?: number;
    mirrored?: boolean;
    stable?: boolean;
    stabilityState?: BoardDetectionResult['stability']['stabilityState'];
  }
): BoardAlignmentDiagnostics {
  const frameWidth = options?.frameWidth ?? 1280;
  const frameHeight = options?.frameHeight ?? 720;
  const mirrored = options?.mirrored ?? false;
  const stable = options?.stable ?? true;
  const stabilityState = options?.stabilityState ?? (stable ? 'locked' : 'acquiring');

  const detectedMarkers: MatchedBoardMarker[] = board.markers.map((bm) => {
    const physCorners = bm.cornersMm.map((c) => {
      const p = transformPoint(H, { x: c.xMm, y: c.yMm });
      assert.ok(p !== null, 'Synthetic marker projection failed');
      return p;
    }) as [Point2DPx, Point2DPx, Point2DPx, Point2DPx];

    const corners = mirrored
      ? ([
          physCorners[MIRROR_CORNER_MAP[0]],
          physCorners[MIRROR_CORNER_MAP[1]],
          physCorners[MIRROR_CORNER_MAP[2]],
          physCorners[MIRROR_CORNER_MAP[3]],
        ] as [Point2DPx, Point2DPx, Point2DPx, Point2DPx])
      : physCorners;

    const center = transformPoint(H, { x: bm.centerMm.xMm, y: bm.centerMm.yMm })!;
    const rotRad = Math.atan2(corners[1].y - corners[0].y, corners[1].x - corners[0].x);
    return {
      id: bm.id,
      corner: bm.corner,
      label: bm.label,
      corners,
      center,
      rotationDeg: (rotRad * 180) / Math.PI,
      rotationQuarterTurns: 0,
      mirrored,
      hammingDistance: 0,
      sideLengthPx: 60,
    };
  });

  const detection: BoardDetectionResult = {
    boardId: board.boardId,
    dictionary: board.dictionary,
    detectionStatus: stable ? 'board-recognised' : 'four-detected',
    frameStatus: 'four-detected',
    detectedMarkers,
    missingMarkers: [],
    unknownMarkers: [],
    totalRawMarkers: 4,
    orientation: {
      isMirrored: mirrored,
      orientationStatus: mirrored ? 'mirrored' : 'normal',
      boardRotationDeg: 0,
      ambiguityReason: null,
    },
    stability: {
      stabilityState,
      isStable: stable,
      consecutiveValidFrames: stable ? 5 : 2,
      consecutiveInvalidFrames: 0,
      requiredConsecutiveFrames: 5,
      recentWindowSize: 5,
      recentValidCount: stable ? 5 : 2,
      stabilityRatio: stable ? 1 : 0.4,
      lockProgress: stable ? 1 : 0.4,
    },
    passConflict: null,
    frameWidth,
    frameHeight,
    processingFrameWidth: frameWidth,
    processingFrameHeight: frameHeight,
    processingMs: 12,
    detectedAt: '2026-12-30T00:00:00.000Z',
    lastDetectedAt: '2026-12-30T00:00:00.000Z',
    error: null,
  };

  return computeBoardAlignment({
    board,
    drawingSurface,
    detection,
  });
}

// ---------------------------------------------------------------------------
// Test Runner
// ---------------------------------------------------------------------------

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

const boardA3 = createRegistrationBoard({
  boardId: 'BOARD-STAGE3-TEST',
  name: 'Stage 3 Test Board',
  dictionary: DEFAULT_ARUCO_DICTIONARY,
  paperPresetId: 'A3',
  orientation: 'landscape',
  markerIds: [10, 11, 12, 13],
  markerOuterSizeMm: 32,
});

const a4Portrait = computeSurfacePlacementOnBoard(boardA3, 'A4', 'portrait').drawingSurface;
const a4Landscape = computeSurfacePlacementOnBoard(boardA3, 'A4', 'landscape').drawingSurface;
const a5Portrait = computeSurfacePlacementOnBoard(boardA3, 'A5', 'portrait').drawingSurface;
const customOffCenter: DrawingSurfaceGeometry = {
  presetId: 'CUSTOM',
  name: 'Custom Off-Center',
  orientation: 'landscape',
  widthMm: 180,
  heightMm: 120,
  positionMm: { xMm: 95, yMm: 72 },
};

// Perspective homography mapping board mm -> 1280x720 camera px
const perspectiveH: Matrix3x3 = [
  1.95, 0.24, 175,
  -0.14, 1.82, 55,
  0.00035, 0.00028, 1.0,
];

// Shifted & tilted homography (simulating board movement within camera view)
const shiftedH: Matrix3x3 = [
  1.72, -0.35, 290,
  0.29, 1.65, 25,
  -0.00022, 0.00041, 1.0,
];

// Mirrored homography (horizontal flip around x=640)
const mirrorFlip: Matrix3x3 = [-1, 0, 1280, 0, 1, 0, 0, 0, 1];
const mirroredH: Matrix3x3 = [
  mirrorFlip[0] * perspectiveH[0] + mirrorFlip[2] * perspectiveH[6],
  mirrorFlip[0] * perspectiveH[1] + mirrorFlip[2] * perspectiveH[7],
  mirrorFlip[0] * perspectiveH[2] + mirrorFlip[2] * perspectiveH[8],
  perspectiveH[3],
  perspectiveH[4],
  perspectiveH[5],
  perspectiveH[6],
  perspectiveH[7],
  perspectiveH[8],
];

// 1. Exact corner mapping when image aspect ratio matches paper aspect ratio
test('1. Maps reference image corners exactly onto calibrated paper quadrilateral', () => {
  const alignment = buildValidAlignment(boardA3, a4Portrait, perspectiveH);
  assert.equal(alignment.status, 'valid');

  // Image aspect matches A4 portrait (210:297)
  const proj = computeReferenceOverlayProjection({
    alignment,
    drawingSurface: a4Portrait,
    imageWidthPx: 2100,
    imageHeightPx: 2970,
    hasImage: true,
    transform: DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
    containerW: 960,
    containerH: 720,
    fitMode: 'contain',
  });

  assert.equal(proj.shouldRenderImage, true);
  assert.equal(proj.trackingState, 'aligned');
  assert.equal(proj.exceedsPaperBounds, false);
  assert.ok(proj.paperCornersDisplayPx && proj.imageCornersDisplayPx && proj.cssMatrix3d);

  for (let i = 0; i < 4; i++) {
    assertPtClose(
      proj.imageCornersDisplayPx[i],
      proj.paperCornersDisplayPx[i],
      0.01,
      `Corner ${i} matches paper corner`
    );
  }
});

// 2. Portrait and landscape paper handling + off-center custom paper
test('2. Handles portrait, landscape, and off-center custom paper geometries accurately', () => {
  for (const surface of [a4Portrait, a4Landscape, a5Portrait, customOffCenter]) {
    const alignment = buildValidAlignment(boardA3, surface, perspectiveH);
    const proj = computeReferenceOverlayProjection({
      alignment,
      drawingSurface: surface,
      imageWidthPx: surface.widthMm * 10,
      imageHeightPx: surface.heightMm * 10,
      hasImage: true,
      transform: DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
      containerW: 800,
      containerH: 600,
    });
    assert.equal(proj.shouldRenderImage, true, `${surface.name} should render`);
    assert.ok(proj.imageCornersDisplayPx && proj.paperCornersDisplayPx);
    for (let i = 0; i < 4; i++) {
      assertPtClose(
        proj.imageCornersDisplayPx[i],
        proj.paperCornersDisplayPx[i],
        0.01,
        `${surface.name} corner ${i}`
      );
    }
  }
});

// 3. Strict aspect ratio preservation
test('3. Preserves original image aspect ratio across portrait/landscape mismatches', () => {
  const cases = [
    { name: 'landscape img on portrait A4', imgW: 1600, imgH: 900, surface: a4Portrait },
    { name: 'portrait img on landscape A4', imgW: 900, imgH: 1600, surface: a4Landscape },
    { name: 'square img on landscape A4', imgW: 1000, imgH: 1000, surface: a4Landscape },
    { name: 'tall portrait on A5 portrait', imgW: 600, imgH: 1800, surface: a5Portrait },
  ];

  for (const c of cases) {
    const fit = computeBaseFittedImageSizeMm(c.imgW, c.imgH, c.surface.widthMm, c.surface.heightMm);
    assert.ok(fit !== null, `${c.name}: fit null`);
    const origAspect = c.imgW / c.imgH;
    const fittedAspect = fit.widthMm / fit.heightMm;
    assertClose(fittedAspect, origAspect, 1e-6, `${c.name}: aspect ratio preserved`);
    assert.ok(fit.widthMm <= c.surface.widthMm + 1e-6, `${c.name}: width fits inside paper`);
    assert.ok(fit.heightMm <= c.surface.heightMm + 1e-6, `${c.name}: height fits inside paper`);
  }
});

// 4. Scale, paper-relative position, and rotation preserve geometry without distortion
test('4. Applies proportional scale, paper-relative position, and rotation without distortion', () => {
  const transform = {
    ...DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
    scale: 0.6,
    offsetXFrac: 0.15,
    offsetYFrac: -0.1,
    rotationDeg: 35,
  };
  const imgW = 1200;
  const imgH = 800;
  const result = computeReferenceCornersMm({
    imageWidthPx: imgW,
    imageHeightPx: imgH,
    drawingSurface: a4Landscape,
    transform,
  });
  assert.ok(result !== null);

  const [tl, tr, br, bl] = result.paperMm;
  const topLen = Math.hypot(tr.xMm - tl.xMm, tr.yMm - tl.yMm);
  const rightLen = Math.hypot(br.xMm - tr.xMm, br.yMm - tr.yMm);
  const bottomLen = Math.hypot(bl.xMm - br.xMm, bl.yMm - br.yMm);
  const leftLen = Math.hypot(tl.xMm - bl.xMm, tl.yMm - bl.yMm);

  assertClose(topLen, bottomLen, 1e-6, 'Opposite horizontal sides equal');
  assertClose(leftLen, rightLen, 1e-6, 'Opposite vertical sides equal');
  assertClose(topLen / leftLen, imgW / imgH, 1e-6, 'Aspect ratio preserved under scale + rotation');

  // Verify exact rotation angle
  const angleDeg = (Math.atan2(tr.yMm - tl.yMm, tr.xMm - tl.xMm) * 180) / Math.PI;
  assertClose(angleDeg, 35, 1e-5, 'Rotation angle matches 35° CW');

  // Verify center matches paper-relative offset
  const cx = (tl.xMm + tr.xMm + br.xMm + bl.xMm) / 4;
  const cy = (tl.yMm + tr.yMm + br.yMm + bl.yMm) / 4;
  assertClose(cx, a4Landscape.widthMm * (0.5 + 0.15), 1e-5, 'Center X offset');
  assertClose(cy, a4Landscape.heightMm * (0.5 - 0.1), 1e-5, 'Center Y offset');

  // Verify right angle (dot product = 0)
  const dot = (tr.xMm - tl.xMm) * (bl.xMm - tl.xMm) + (tr.yMm - tl.yMm) * (bl.yMm - tl.yMm);
  assertClose(dot, 0, 1e-5, 'Transformed image remains strictly rectangular in mm');
});

// 5. Reset placement keeps opacity & visibility
test('5. Reset restores default scale, position, and rotation while keeping opacity', () => {
  const modified = {
    opacity: 0.72,
    scale: 1.85,
    offsetXFrac: 0.28,
    offsetYFrac: -0.32,
    rotationDeg: 90,
    visible: false,
    showPlacementGuide: false,
  };
  const reset = resetReferencePlacement(modified);
  assert.equal(reset.scale, 1);
  assert.equal(reset.offsetXFrac, 0);
  assert.equal(reset.offsetYFrac, 0);
  assert.equal(reset.rotationDeg, 0);
  assert.equal(reset.opacity, 0.72);
  assert.equal(reset.visible, false);
  assert.equal(reset.showPlacementGuide, false);
});

// 6. Clipping polygon matches calibrated paper boundary & flags overflow
test('6. Produces exact paper clip-path polygon and detects image overflow when zoomed/shifted', () => {
  const alignment = buildValidAlignment(boardA3, a4Portrait, perspectiveH);
  const proj = computeReferenceOverlayProjection({
    alignment,
    drawingSurface: a4Portrait,
    imageWidthPx: 1000,
    imageHeightPx: 1400,
    hasImage: true,
    transform: {
      ...DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
      scale: 1.5,
      offsetXFrac: 0.2,
    },
    containerW: 1080,
    containerH: 1920,
    fitMode: 'contain',
  });

  assert.equal(proj.shouldRenderImage, true);
  assert.equal(proj.exceedsPaperBounds, true);
  assert.ok(proj.cssClipPolygon && proj.paperCornersDisplayPx);

  const parsedPoly = parseCssPolygon(proj.cssClipPolygon);
  assert.equal(parsedPoly.length, 4);
  for (let i = 0; i < 4; i++) {
    assertPtClose(parsedPoly[i], proj.paperCornersDisplayPx[i], 0.02, `Clip polygon vertex ${i}`);
  }
});

// 7. Tracking safety gate suppresses overlay across every unsafe state
test('7. Hides reference overlay on invalid, acquiring, holding, lost, or board-moved states', () => {
  const baseValid = buildValidAlignment(boardA3, a4Portrait, perspectiveH);
  const acquiring = buildValidAlignment(boardA3, a4Portrait, perspectiveH, {
    stable: false,
    stabilityState: 'acquiring',
  });

  const unsafeStates: Array<{
    name: string;
    alignment: BoardAlignmentDiagnostics | null;
    validationStatus?: 'invalidated-board-moved' | 'active';
  }> = [
    { name: 'null alignment', alignment: null },
    { name: 'acquiring lock', alignment: acquiring },
    { name: 'holding dropout', alignment: { ...baseValid, status: 'holding', valid: false, isStableLock: false } },
    { name: 'tracking lost', alignment: { ...baseValid, status: 'tracking-lost', valid: false, isStableLock: false } },
    { name: 'ambiguous orientation', alignment: { ...baseValid, status: 'ambiguous', valid: false, isStableLock: false } },
    { name: 'correspondence invalid', alignment: { ...baseValid, status: 'correspondence-invalid', valid: false, isStableLock: false } },
    { name: 'homography invalid', alignment: { ...baseValid, status: 'homography-invalid', valid: false, isStableLock: false } },
    { name: 'board moved invalidated', alignment: baseValid, validationStatus: 'invalidated-board-moved' },
  ];

  for (const s of unsafeStates) {
    const proj = computeReferenceOverlayProjection({
      alignment: s.alignment,
      drawingSurface: a4Portrait,
      imageWidthPx: 800,
      imageHeightPx: 1000,
      hasImage: true,
      transform: DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
      containerW: 800,
      containerH: 600,
      validationSession: s.validationStatus ? { status: s.validationStatus } : null,
    });
    assert.equal(proj.shouldRenderImage, false, `${s.name} must NOT render image`);
    assert.equal(proj.shouldRenderGuide, false, `${s.name} must NOT render guide`);
    assert.equal(proj.cssMatrix3d, null, `${s.name} must clear matrix3d`);
  }

  // Hidden by user keeps trackingState === 'aligned' while suppressing rendering
  const hiddenProj = computeReferenceOverlayProjection({
    alignment: baseValid,
    drawingSurface: a4Portrait,
    imageWidthPx: 800,
    imageHeightPx: 1000,
    hasImage: true,
    transform: { ...DEFAULT_REFERENCE_OVERLAY_TRANSFORM, visible: false },
    containerW: 800,
    containerH: 600,
  });
  assert.equal(hiddenProj.trackingState, 'aligned');
  assert.equal(hiddenProj.shouldRenderImage, false);
  assert.equal(hiddenProj.suppressionReason, 'hidden-by-user');

  // Verify direct gate helper reports aligned when validation session is simply active
  const activeGate = evaluateReferenceOverlayTrackingState(baseValid, { status: 'active' });
  assert.equal(activeGate.trackingState, 'aligned');
});

// 8. Dynamic update when homography changes
test('8. Updates projected image overlay immediately when live homography changes', () => {
  const alignA = buildValidAlignment(boardA3, a4Portrait, perspectiveH);
  const alignB = buildValidAlignment(boardA3, a4Portrait, shiftedH);

  const projA = computeReferenceOverlayProjection({
    alignment: alignA,
    drawingSurface: a4Portrait,
    imageWidthPx: 2100,
    imageHeightPx: 2970,
    hasImage: true,
    transform: DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
    containerW: 1280,
    containerH: 720,
  });
  const projB = computeReferenceOverlayProjection({
    alignment: alignB,
    drawingSurface: a4Portrait,
    imageWidthPx: 2100,
    imageHeightPx: 2970,
    hasImage: true,
    transform: DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
    containerW: 1280,
    containerH: 720,
  });

  assert.notEqual(projA.cssMatrix3d, projB.cssMatrix3d);
  assert.notEqual(projA.cssClipPolygon, projB.cssClipPolygon);
  assert.ok(projB.imageCornersDisplayPx && projB.paperCornersDisplayPx);
  for (let i = 0; i < 4; i++) {
    assertPtClose(
      projB.imageCornersDisplayPx[i],
      projB.paperCornersDisplayPx[i],
      0.01,
      `Shifted homography corner ${i} stays locked to paper`
    );
  }
});

// 9. Exact CSS matrix3d projective verification (normal & mirrored)
test('9. CSS matrix3d matches homography + display mapping accurately (normal & mirrored)', () => {
  const displayCases = [
    { name: 'normal perspective', H: perspectiveH, mirrored: false },
    { name: 'mirrored perspective', H: mirroredH, mirrored: true },
  ];

  for (const dc of displayCases) {
    const alignment = buildValidAlignment(boardA3, customOffCenter, dc.H, {
      mirrored: dc.mirrored,
      frameWidth: 1280,
      frameHeight: 720,
    });
    const containerW = 900;
    const containerH = 700; // letterboxed vertically for 16:9
    const imgW = 1500;
    const imgH = 1000;
    const transform = {
      ...DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
      scale: 0.85,
      offsetXFrac: -0.08,
      offsetYFrac: 0.12,
      rotationDeg: -18,
    };

    const proj = computeReferenceOverlayProjection({
      alignment,
      drawingSurface: customOffCenter,
      imageWidthPx: imgW,
      imageHeightPx: imgH,
      hasImage: true,
      transform,
      containerW,
      containerH,
      fitMode: 'contain',
    });

    assert.equal(proj.shouldRenderImage, true, dc.name);
    assert.ok(proj.cssMatrix3d && proj.imageCornersBoardMm);

    const displayRect = computeVideoDisplayRect(containerW, containerH, 1280, 720, 'contain');
    const srcPts = [
      { x: 0, y: 0 },
      { x: imgW, y: 0 },
      { x: imgW, y: imgH },
      { x: 0, y: imgH },
      { x: imgW / 2, y: imgH / 2 },
    ];

    for (let i = 0; i < srcPts.length; i++) {
      const viaMatrix3d = applyCssMatrix3d(proj.cssMatrix3d, srcPts[i].x, srcPts[i].y);
      const refMm = computeReferenceCornersMm({
        imageWidthPx: imgW,
        imageHeightPx: imgH,
        drawingSurface: customOffCenter,
        transform,
      })!;
      const boardPt = transformPoint(refMm.matrix, srcPts[i])!;
      const camPx = transformPoint(dc.H, boardPt)!;
      const expectedCss = mapImagePointToDisplay(camPx, displayRect);
      assertPtClose(viaMatrix3d, expectedCss, 0.01, `${dc.name} point ${i}`);
    }
  }
});

// 10. File-format validation & invalid image loading failure handling
test('10. Validates PNG/JPG/JPEG file formats and suppresses broken/zero-size images', () => {
  assert.equal(isSupportedReferenceImageFile({ name: 'portrait.png', type: 'image/png' }), true);
  assert.equal(isSupportedReferenceImageFile({ name: 'sketch.jpg', type: 'image/jpeg' }), true);
  assert.equal(isSupportedReferenceImageFile({ name: 'sketch.JPEG', type: '' }), true);
  assert.equal(isSupportedReferenceImageFile({ name: 'drawing.png', type: '' }), true);

  assert.equal(isSupportedReferenceImageFile({ name: 'anim.gif', type: 'image/gif' }), false);
  assert.equal(isSupportedReferenceImageFile({ name: 'vector.svg', type: 'image/svg+xml' }), false);
  assert.equal(isSupportedReferenceImageFile({ name: 'photo.webp', type: 'image/webp' }), false);
  assert.equal(isSupportedReferenceImageFile({ name: 'doc.pdf', type: 'application/pdf' }), false);
  assert.equal(isSupportedReferenceImageFile({ name: 'notes.txt', type: '' }), false);

  const alignment = buildValidAlignment(boardA3, a4Portrait, perspectiveH);
  const brokenImgProj = computeReferenceOverlayProjection({
    alignment,
    drawingSurface: a4Portrait,
    imageWidthPx: 0,
    imageHeightPx: 0,
    hasImage: true,
    transform: DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
    containerW: 800,
    containerH: 600,
  });
  assert.equal(brokenImgProj.shouldRenderImage, false);
  assert.equal(brokenImgProj.suppressionReason, 'image-invalid');

  const missingImgProj = computeReferenceOverlayProjection({
    alignment,
    drawingSurface: a4Portrait,
    imageWidthPx: 0,
    imageHeightPx: 0,
    hasImage: false,
    transform: DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
    containerW: 800,
    containerH: 600,
  });
  assert.equal(missingImgProj.shouldRenderImage, false);
  assert.equal(missingImgProj.suppressionReason, 'no-image');
});

console.log(`\nTotal Stage 3 reference tracing tests passed: ${passed}`);
