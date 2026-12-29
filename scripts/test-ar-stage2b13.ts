/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Automated tests for Stage 2B.1.3 — Investigate & Verify Physical Alignment Coordinate Path.
 *
 * Covers synthetic test cases with known expected coordinates:
 *   1. Actual rendered crosshair prediction vs observed pointer coordinates
 *   2. Canvas CSS dimensions vs backing-store dimensions (exact & fractional mismatch)
 *   3. DPR scaling (1, 2, 2.625, 3) with clamped overlayDrawDpr = min(dpr, 2)
 *   4. object-fit: contain conversion & pointer position relative to displayed video image
 *   5. Non-zero canvas bounding-rect offsets & offsetX/offsetY vs clientX/clientY delta detection
 *   6. Fractional CSS dimensions (720×1280 in 411.4×420.6 rounded to 411×421) quantifying rounding delta
 *   7. Pointer-to-image mapping and round-trip consistency
 *   8. Out-of-image pointer rejection (letterbox, pillarbox, outside canvas)
 *   9. Overlay rendering vs diagnostic prediction consistency & summary deltas on synthetic +1.96 CSS px shift
 *
 * NOTE: Synthetic geometry tests verify coordinate math and diagnostic capture ONLY.
 * They do NOT prove physical alignment accuracy on a real printed calibration sheet.
 */

import assert from 'node:assert/strict';
import {
  BoardDetectionResult,
  Matrix3x3,
  Point2DPx,
  RenderedCrosshairSnapshot,
  buildAlignmentValidationReport,
  buildCoordinateMappingDiagnostic,
  computeBoardAlignment,
  computeHomography,
  computeRenderedCanvasCssPoint,
  computeVideoDisplayRect,
  createAlignmentValidationSession,
  createRegistrationBoard,
  mapClientPointToImagePx,
  mapImagePointToDisplay,
  recordValidationTap,
  transformPoint,
} from '../src/ar';

let passed = 0;

function test(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

function assertClose(actual: number, expected: number, tol: number, label: string): void {
  const diff = Math.abs(actual - expected);
  assert.ok(
    diff <= tol,
    `${label}: expected ${expected}, got ${actual} (diff ${diff} > ${tol})`
  );
}

function makePortrait720x1280Alignment() {
  const board = createRegistrationBoard(
    {
      boardId: 'BRD-2B13-A4',
      name: 'Stage 2B.1.3 A4',
      dictionary: 'ARUCO_4X4_250',
      paperPresetId: 'A4',
      orientation: 'portrait',
      markerOuterSizeMm: 32,
      layoutMode: 'detachable-tabs',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    []
  );
  const surface = board.referenceSurfaceMm;
  const bw = board.boardBoundsMm.widthMm;
  const bh = board.boardBoundsMm.heightMm;
  const solve = computeHomography(
    [
      { x: 0, y: 0 },
      { x: bw, y: 0 },
      { x: bw, y: bh },
      { x: 0, y: bh },
    ],
    [
      { x: 90, y: 180 },
      { x: 630, y: 190 },
      { x: 645, y: 1090 },
      { x: 75, y: 1080 },
    ]
  );
  assert.equal(solve.ok, true);
  if (!solve.ok) throw new Error(solve.message);
  const H: Matrix3x3 = solve.matrix;

  const detectedMarkers = board.markers.map((m) => {
    const corners = m.cornersMm.map((c) => transformPoint(H, { x: c.xMm, y: c.yMm })!) as [
      Point2DPx,
      Point2DPx,
      Point2DPx,
      Point2DPx,
    ];
    const center = transformPoint(H, { x: m.centerMm.xMm, y: m.centerMm.yMm })!;
    const rot =
      ((Math.atan2(corners[1].y - corners[0].y, corners[1].x - corners[0].x) * 180) / Math.PI +
        360) %
      360;
    return {
      corner: m.corner,
      label: m.label,
      id: m.id,
      expectedId: m.id,
      corners,
      center,
      rotationDeg: rot,
      rotationQuarterTurns: (Math.round(rot / 90) % 4) as 0 | 1 | 2 | 3,
      mirrored: false,
      hammingDistance: 0,
    };
  });

  const detection: BoardDetectionResult = {
    boardId: board.boardId,
    dictionary: board.dictionary,
    frameStatus: 'four-detected',
    detectionStatus: 'board-recognised',
    detectedMarkers,
    missingMarkers: [],
    unknownMarkers: [],
    orientation: {
      orientationStatus: 'normal',
      boardRotationDeg: 0,
      isMirrored: false,
      ambiguityReason: null,
    },
    stability: {
      stabilityState: 'stable',
      isStable: true,
      consecutiveValidFrames: 5,
      consecutiveInvalidFrames: 0,
      requiredConsecutiveFrames: 5,
      lockProgress: 1,
      stabilityRatio: 1,
    },
    frameWidth: 720,
    frameHeight: 1280,
    processingFrameWidth: 720,
    processingFrameHeight: 1280,
    processingMs: 12,
    timestamp: Date.now(),
    lastDetectedAt: '2026-01-01T00:00:00.000Z',
    error: null,
    selectedPass: 'normal',
    passConflict: false,
  };

  const alignment = computeBoardAlignment({
    board,
    drawingSurface: surface,
    paperSurfaceSource: 'project-calibration',
    detection,
    requireLiveFourMarkers: true,
  });
  const markerCentersPx = {
    TL: detectedMarkers[0].center,
    TR: detectedMarkers[1].center,
    BR: detectedMarkers[2].center,
    BL: detectedMarkers[3].center,
  };
  return { board, surface, H, alignment, markerCentersPx };
}

test('1 & 2. computeRenderedCanvasCssPoint handles exact and fractional backing-store mismatches', () => {
  // Exact match: canvas CSS 400×500, DPR 2, backing 800×1000
  const exact = computeRenderedCanvasCssPoint(
    { x: 200, y: 250 },
    2,
    { width: 400, height: 500 },
    { width: 800, height: 1000 }
  );
  assertClose(exact.x, 200, 1e-9, 'exact X');
  assertClose(exact.y, 250, 1e-9, 'exact Y');

  // Fractional CSS 411.4×420.6 rounded to 411×421 with DPR 2 => backing 822×842
  const stretched = computeRenderedCanvasCssPoint(
    { x: 205.5, y: 210.5 },
    2,
    { width: 411.4, height: 420.6 },
    { width: 822, height: 842 }
  );
  assertClose(stretched.x, (205.5 * 2 * 411.4) / 822, 1e-9, 'stretched X');
  assertClose(stretched.y, (210.5 * 2 * 420.6) / 842, 1e-9, 'stretched Y');
  // Shift is only ~0.2 CSS px — strictly sub-pixel!
  assert.ok(Math.abs(stretched.x - 205.5) < 0.3);
  assert.ok(Math.abs(stretched.y - 210.5) < 0.3);
});

test('3. DPR scaling (1, 2, 2.625, 3) clamps overlayDrawDpr to 2 without corrupting DOM mapping', () => {
  const rect = { left: 12, top: 56, width: 390, height: 420 };
  const frameW = 720;
  const frameH = 1280;
  const clientX = rect.left + 195;
  const clientY = rect.top + 210;

  const baseMap = mapClientPointToImagePx(clientX, clientY, rect, frameW, frameH, 'contain');
  assert.equal(baseMap.ok, true);
  if (!baseMap.ok) return;

  for (const dpr of [1, 2, 2.625, 3]) {
    const overlayDrawDpr = Math.min(dpr, 2);
    const backing = {
      width: Math.round(Math.round(rect.width) * overlayDrawDpr),
      height: Math.round(Math.round(rect.height) * overlayDrawDpr),
    };
    const diag = buildCoordinateMappingDiagnostic({
      clientX,
      clientY,
      canvasRect: rect,
      mappingFrameSize: { width: frameW, height: frameH },
      overlayDrawCssSize: { width: 390, height: 420 },
      canvasBackingSize: backing,
      devicePixelRatio: dpr,
      overlayDrawDpr,
      fitMode: 'contain',
      mappedResult: baseMap,
    });
    assert.equal(diag.devicePixelRatio, dpr);
    assert.equal(diag.overlayDrawDpr, Math.min(dpr, 2));
    assertClose(diag.mappedImagePx!.x, 360, 1e-6, `DPR=${dpr} imageX`);
    assertClose(diag.mappedImagePx!.y, 640, 1e-6, `DPR=${dpr} imageY`);
  }
});

test('4 & 5. Computes video-local CSS coords, non-zero offsets, and offsetX/Y vs clientX/Y discrepancy', () => {
  // Portrait 720×1280 inside wider 400×400 container => renderW = 225, offsetX = 87.5
  const rect = { left: 25, top: 64, width: 400, height: 400 };
  const clientX = rect.left + 187.5; // localCanvasX = 187.5, localVideoX = 100
  const clientY = rect.top + 200;    // localCanvasY = 200, localVideoY = 200

  const mapped = mapClientPointToImagePx(clientX, clientY, rect, 720, 1280, 'contain');
  assert.equal(mapped.ok, true);

  const diag = buildCoordinateMappingDiagnostic({
    clientX,
    clientY,
    canvasRect: rect,
    mappingFrameSize: { width: 720, height: 1280 },
    pointerEvent: {
      pointerType: 'mouse',
      clientX,
      clientY,
      pageX: clientX,
      pageY: clientY,
      screenX: clientX,
      screenY: clientY,
      // Simulate a 2 px divergence between offsetX and clientX - rect.left
      offsetX: 189.5,
      offsetY: 200,
    },
    visualViewport: {
      width: 450,
      height: 800,
      offsetLeft: 0,
      offsetTop: 0,
      pageLeft: 0,
      pageTop: 0,
      scale: 1,
    },
    mappedResult: mapped,
  });

  assertClose(diag.localCanvasCssPx.x, 187.5, 1e-9, 'localCanvasCssPx.x');
  assertClose(diag.localCanvasCssPx.y, 200, 1e-9, 'localCanvasCssPx.y');
  assertClose(diag.localVideoImageCssPx!.x, 100, 1e-6, 'localVideoImageCssPx.x');
  assertClose(diag.localVideoImageCssPx!.y, 200, 1e-6, 'localVideoImageCssPx.y');
  assertClose(diag.offsetVsClientLocalDelta!.x, 2, 1e-9, 'offsetVsClientLocalDelta.x');
  assertClose(diag.offsetVsClientLocalDelta!.y, 0, 1e-9, 'offsetVsClientLocalDelta.y');
});

test('6 & 7. Fractional CSS dimensions (411.4×420.6) introduce < 0.5 CSS px vs unrounded mapping', () => {
  const rect = { left: 0, top: 56, width: 411.4, height: 420.6 };
  const drawCss = { width: Math.round(rect.width), height: Math.round(rect.height) }; // 411×421
  const frameW = 720;
  const frameH = 1280;

  const displayUnrounded = computeVideoDisplayRect(rect.width, rect.height, frameW, frameH, 'contain');
  const displayRounded = computeVideoDisplayRect(drawCss.width, drawCss.height, frameW, frameH, 'contain');

  for (const imgPt of [
    { x: 100, y: 200 },
    { x: 360, y: 640 },
    { x: 620, y: 1080 },
  ]) {
    const pUnrounded = mapImagePointToDisplay(imgPt, displayUnrounded);
    const pRounded = mapImagePointToDisplay(imgPt, displayRounded);
    const pRendered = computeRenderedCanvasCssPoint(
      pRounded,
      2,
      { width: rect.width, height: rect.height },
      { width: drawCss.width * 2, height: drawCss.height * 2 }
    );
    assert.ok(Math.abs(pRounded.x - pUnrounded.x) < 0.5, 'rounded X diff < 0.5 CSS px');
    assert.ok(Math.abs(pRendered.x - pUnrounded.x) < 0.5, 'rendered X diff < 0.5 CSS px');
    assert.ok(Math.abs(pRounded.y - pUnrounded.y) < 0.5, 'rounded Y diff < 0.5 CSS px');

    // Exact round-trip via clientX/clientY back to native image px
    const roundtrip = mapClientPointToImagePx(
      rect.left + pUnrounded.x,
      rect.top + pUnrounded.y,
      rect,
      frameW,
      frameH,
      'contain'
    );
    assert.equal(roundtrip.ok, true);
    if (roundtrip.ok) {
      assertClose(roundtrip.imagePx.x, imgPt.x, 1e-6, 'roundtrip X');
      assertClose(roundtrip.imagePx.y, imgPt.y, 1e-6, 'roundtrip Y');
    }
  }
});

test('8. Rejects out-of-image taps (letterbox, pillarbox, and outside canvas)', () => {
  const lb = { left: 10, top: 20, width: 390, height: 420 };
  // 1280×720 in 390×420 => letterbox top & bottom
  assert.equal(mapClientPointToImagePx(200, 30, lb, 1280, 720, 'contain').ok, false);
  assert.equal(mapClientPointToImagePx(200, 430, lb, 1280, 720, 'contain').ok, false);

  // 720×1280 in 390×420 => pillarbox left & right (renderW = 236.25, offsetX = 76.875)
  assert.equal(mapClientPointToImagePx(10 + 40, 220, lb, 720, 1280, 'contain').ok, false);
  assert.equal(mapClientPointToImagePx(10 + 350, 220, lb, 720, 1280, 'contain').ok, false);
  assert.equal(mapClientPointToImagePx(5, 220, lb, 720, 1280, 'contain').ok, false);
});

test('9. Synthetic +1.96 CSS px horizontal offset persists vs BOTH predictedOverlayDrawCssPx and actualRenderedCrosshairCssPx', () => {
  const { board, surface, H, alignment, markerCentersPx } = makePortrait720x1280Alignment();
  const rect = { left: 0, top: 56, width: 411.4, height: 420.6 };
  const drawCss = { width: 411, height: 421 };
  const backing = { width: 822, height: 842 };
  const dpr = 2.625;
  const overlayDrawDpr = 2;

  const displayUnrounded = computeVideoDisplayRect(rect.width, rect.height, 720, 1280, 'contain');
  const displayRounded = computeVideoDisplayRect(drawCss.width, drawCss.height, 720, 1280, 'contain');

  let session = createAlignmentValidationSession(
    {
      boardId: board.boardId,
      drawingSurface: surface,
      paperSurfaceSource: 'project-calibration',
      cameraResolution: { width: 720, height: 1280 },
      devicePixelRatio: dpr,
    },
    true
  );

  for (const t of session.targets) {
    const predImg = transformPoint(H, { x: t.boardMm.xMm, y: t.boardMm.yMm })!;
    const predDisplay = mapImagePointToDisplay(predImg, displayUnrounded);
    const drawContextPt = mapImagePointToDisplay(predImg, displayRounded);
    const renderedPt = computeRenderedCanvasCssPoint(
      drawContextPt,
      overlayDrawDpr,
      { width: rect.width, height: rect.height },
      backing
    );

    const renderedCrosshair: RenderedCrosshairSnapshot = {
      targetId: t.id,
      predictedImagePx: predImg,
      drawContextCssPx: drawContextPt,
      renderedCanvasCssPx: renderedPt,
      overlayDrawCssSize: drawCss,
      canvasCssSize: { width: rect.width, height: rect.height },
      canvasBackingSize: backing,
      overlayDrawDpr,
      frameWidth: 720,
      frameHeight: 1280,
      renderedAt: '2026-01-01T00:00:00.000Z',
    };

    // Inject synthetic +1.96 CSS px horizontal offset, -0.06 CSS px vertical offset
    const clientX = rect.left + predDisplay.x + 1.96;
    const clientY = rect.top + predDisplay.y - 0.06;
    const mapped = mapClientPointToImagePx(clientX, clientY, rect, 720, 1280, 'contain');
    assert.equal(mapped.ok, true);

    const diag = buildCoordinateMappingDiagnostic({
      clientX,
      clientY,
      canvasRect: rect,
      videoRect: rect,
      videoNativeSize: { width: 720, height: 1280 },
      mappingFrameSize: { width: 720, height: 1280 },
      overlayDrawCssSize: drawCss,
      canvasBackingSize: backing,
      devicePixelRatio: dpr,
      overlayDrawDpr,
      fitMode: 'contain',
      videoComputedObjectFit: 'contain',
      pointerEvent: {
        pointerType: 'mouse',
        clientX,
        clientY,
        pageX: clientX,
        pageY: clientY,
        screenX: clientX,
        screenY: clientY,
        offsetX: clientX - rect.left,
        offsetY: clientY - rect.top,
      },
      visualViewport: {
        width: 411.4,
        height: 915,
        offsetLeft: 0,
        offsetTop: 0,
        pageLeft: 0,
        pageTop: 0,
        scale: 1,
      },
      renderedCrosshair,
      mappedResult: mapped,
    });

    const res = recordValidationTap(
      session,
      t.id,
      mapped.ok ? mapped.imagePx : { x: NaN, y: NaN },
      alignment,
      { markerCentersPx, mappingDiagnostic: diag }
    );
    assert.equal(res.ok, true);
    session = res.session;
  }

  const report = buildAlignmentValidationReport(session, '2026-01-01T12:00:00.000Z');
  assert.equal(report.coordinateMappingDiagnostics.diagnosticVersion, '1.0');
  const summary = report.coordinateMappingDiagnostics.summary;
  assert.ok(summary);
  assert.equal(summary!.sampleCount, 9);
  assertClose(summary!.avgDeltaDisplayCssPx!.dx, 1.96, 1e-3, 'avg dx vs display');
  assertClose(summary!.avgDeltaDisplayCssPx!.dy, -0.06, 1e-3, 'avg dy vs display');
  // Even after accounting for rounded CSS draw size and backing-store stretch,
  // the ~1.96 CSS px horizontal offset MUST remain!
  assert.ok(
    Math.abs(summary!.avgDeltaOverlayDrawCssPx!.dx - 1.96) < 0.35,
    'overlay rounding cannot explain +1.96 CSS px shift'
  );
  assert.ok(
    Math.abs(summary!.avgDeltaRenderedCrosshairCssPx!.dx - 1.96) < 0.35,
    'backing-store stretch cannot explain +1.96 CSS px shift'
  );
  assert.ok(
    Math.abs(summary!.avgDeltaOverlayVsDisplayCssPx!.dx) < 0.35,
    'overlay vs display diff stays sub-pixel'
  );
});

console.log(`\nTotal Stage 2B.1.3 passed: ${passed}`);
console.log('Note: Synthetic geometry tests do NOT prove physical alignment accuracy.');
