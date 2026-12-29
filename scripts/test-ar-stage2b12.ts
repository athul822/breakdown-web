/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Automated tests for Stage 2B.1.2 — Alignment Coordinate Mapping Diagnostics.
 *
 * Covers deterministic synthetic geometry scenarios for `mapClientPointToImagePx()`,
 * `computeVideoDisplayRect()`, `mapImagePointToDisplay()`, and diagnostic record
 * generation/export:
 *   1. Matching video and canvas dimensions (1:1 exact)
 *   2. Portrait camera frame inside a portrait container
 *   3. Landscape camera frame inside a portrait container
 *   4. Letterboxing at the top and bottom (wide frame in taller container)
 *   5. Letterboxing at the left and right (pillarboxed tall frame in wider container)
 *   6. Non-zero canvas `left` and `top` offsets
 *   7. Different CSS dimensions vs canvas backing-store dimensions
 *   8. Device pixel ratios 1, 2, and 2.625 — verifies DPR is NOT applied to DOM clientX/clientY
 *   9. Pointer positions near all four corners of the active video frame
 *  10. Pointer positions outside the video display area & rejection in letterbox bars
 *  11. Round-trip mapping: native image px -> display CSS px -> client px -> native image px
 *  12. Diagnostic snapshot & JSON export structure (preserves existing fields, records all 9 targets,
 *      captures video-vs-canvas rect delta, rejected taps, and overlayDrawCssSize rounding diff)
 *
 * NOTE: Synthetic geometry tests verify coordinate mapping math and diagnostic capture.
 * They do NOT prove physical printed-sheet alignment accuracy.
 */

import assert from 'node:assert/strict';
import {
  BoardDetectionResult,
  Matrix3x3,
  Point2DPx,
  buildAlignmentValidationReport,
  buildCoordinateMappingDiagnostic,
  computeBoardAlignment,
  computeHomography,
  computeVideoDisplayRect,
  createAlignmentValidationSession,
  createRegistrationBoard,
  mapBackingCanvasPointToImagePx,
  mapClientPointToImagePx,
  mapDisplayPointToImage,
  mapImagePointToDisplay,
  recordLatestMappingDiagnostic,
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

function makeBoardA4() {
  return createRegistrationBoard(
    {
      boardId: 'BRD-DIAG-A4',
      name: 'Diag A4',
      dictionary: 'ARUCO_4X4_250',
      paperPresetId: 'A4',
      orientation: 'portrait',
      markerOuterSizeMm: 32,
      layoutMode: 'detachable-tabs',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    []
  );
}

function makeAlignment(frameW = 1080, frameH = 1920) {
  const board = makeBoardA4();
  const surface = board.referenceSurfaceMm;
  const bw = board.boardBoundsMm.widthMm;
  const bh = board.boardBoundsMm.heightMm;
  const dstQuad: [Point2DPx, Point2DPx, Point2DPx, Point2DPx] = [
    { x: 180, y: 260 },
    { x: 900, y: 280 },
    { x: 930, y: 1580 },
    { x: 150, y: 1560 },
  ];
  const solve = computeHomography(
    [
      { x: 0, y: 0 },
      { x: bw, y: 0 },
      { x: bw, y: bh },
      { x: 0, y: bh },
    ],
    dstQuad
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
    frameWidth: frameW,
    frameHeight: frameH,
    processingFrameWidth: frameW,
    processingFrameHeight: frameH,
    processingMs: 10,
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

test('1. Matching video and canvas dimensions map 1:1 with zero letterbox offset', () => {
  const rect = { left: 0, top: 0, width: 1280, height: 720 };
  const display = computeVideoDisplayRect(rect.width, rect.height, 1280, 720, 'contain');
  assertClose(display.offsetX, 0, 1e-9, 'offsetX');
  assertClose(display.offsetY, 0, 1e-9, 'offsetY');
  assertClose(display.scaleX, 1, 1e-9, 'scaleX');
  assertClose(display.scaleY, 1, 1e-9, 'scaleY');

  const res = mapClientPointToImagePx(640.5, 360.25, rect, 1280, 720, 'contain');
  assert.equal(res.ok, true);
  if (res.ok) {
    assertClose(res.imagePx.x, 640.5, 1e-9, 'exact x');
    assertClose(res.imagePx.y, 360.25, 1e-9, 'exact y');
  }
});

test('2. Portrait camera frame inside a portrait container (different aspect ratios)', () => {
  // 1080×1920 (9:16 = 0.5625) inside 360×600 (0.6) => thin pillarbox left & right
  const rect = { left: 0, top: 0, width: 360, height: 600 };
  const display = computeVideoDisplayRect(360, 600, 1080, 1920, 'contain');
  assertClose(display.renderH, 600, 1e-6, 'renderH fills height');
  assertClose(display.renderW, 337.5, 1e-6, 'renderW scaled');
  assertClose(display.offsetX, 11.25, 1e-6, 'left/right pillarbox offset');
  assertClose(display.offsetY, 0, 1e-6, 'top/bottom offset zero');

  const res = mapClientPointToImagePx(180, 300, rect, 1080, 1920, 'contain');
  assert.equal(res.ok, true);
  if (res.ok) {
    assertClose(res.imagePx.x, 540, 1e-6, 'portrait center X');
    assertClose(res.imagePx.y, 960, 1e-6, 'portrait center Y');
  }
});

test('3. Landscape camera frame inside a portrait container (letterbox top & bottom)', () => {
  // 1920×1080 (16:9) inside 390×420 => letterbox bars top & bottom
  const rect = { left: 0, top: 64, width: 390, height: 420 };
  const display = computeVideoDisplayRect(390, 420, 1920, 1080, 'contain');
  const expectedH = 390 / (16 / 9);
  const expectedOffsetY = (420 - expectedH) / 2;
  assertClose(display.renderW, 390, 1e-6, 'renderW');
  assertClose(display.renderH, expectedH, 1e-6, 'renderH');
  assertClose(display.offsetX, 0, 1e-6, 'offsetX');
  assertClose(display.offsetY, expectedOffsetY, 1e-6, 'offsetY');

  // Tap exact video center
  const centerRes = mapClientPointToImagePx(
    rect.left + 195,
    rect.top + 210,
    rect,
    1920,
    1080,
    'contain'
  );
  assert.equal(centerRes.ok, true);
  if (centerRes.ok) {
    assertClose(centerRes.imagePx.x, 960, 1e-6, 'center X');
    assertClose(centerRes.imagePx.y, 540, 1e-6, 'center Y');
  }
});

test('4 & 5. Rejects taps in top/bottom letterboxing and left/right pillarboxing', () => {
  // Top & bottom letterbox (1920×1080 inside 400×400 => offsetY = 87.5)
  const lbRect = { left: 20, top: 40, width: 400, height: 400 };
  for (const localY of [0, 10, 87.0, 313.0, 399]) {
    const res = mapClientPointToImagePx(
      lbRect.left + 200,
      lbRect.top + localY,
      lbRect,
      1920,
      1080,
      'contain'
    );
    assert.equal(res.ok, false, `expected letterbox reject at localY=${localY}`);
    if (!res.ok) assert.equal(res.errorCode, 'OUTSIDE_VIDEO_FRAME');
  }

  // Left & right pillarbox (1080×1920 inside 800×400 => renderW = 225, offsetX = 287.5)
  const pbRect = { left: 10, top: 50, width: 800, height: 400 };
  for (const localX of [0, 150, 287.0, 513.0, 799]) {
    const res = mapClientPointToImagePx(
      pbRect.left + localX,
      pbRect.top + 200,
      pbRect,
      1080,
      1920,
      'contain'
    );
    assert.equal(res.ok, false, `expected pillarbox reject at localX=${localX}`);
    if (!res.ok) assert.equal(res.errorCode, 'OUTSIDE_VIDEO_FRAME');
  }
});

test('6. Non-zero canvas left and top offsets are subtracted accurately', () => {
  const rect = { left: 137.5, top: 83.25, width: 640, height: 360 };
  const res = mapClientPointToImagePx(
    rect.left + 160,
    rect.top + 270,
    rect,
    1280,
    720,
    'contain'
  );
  assert.equal(res.ok, true);
  if (res.ok) {
    assertClose(res.displayCssPx.x, 160, 1e-9, 'localCssX');
    assertClose(res.displayCssPx.y, 270, 1e-9, 'localCssY');
    assertClose(res.imagePx.x, 320, 1e-6, 'imageX');
    assertClose(res.imagePx.y, 540, 1e-6, 'imageY');
  }
});

test('7 & 8. DPR (1, 2, 2.625) and backing-store dimensions do NOT alter DOM clientX/clientY mapping', () => {
  const rect = { left: 24, top: 58, width: 412, height: 390 };
  const imageW = 1920;
  const imageH = 1080;
  const clientX = rect.left + 280.4;
  const clientY = rect.top + 175.8;

  const base = mapClientPointToImagePx(clientX, clientY, rect, imageW, imageH, 'contain');
  assert.equal(base.ok, true);
  if (!base.ok) return;

  for (const dpr of [1, 2, 2.625]) {
    // Backing store differs from CSS size depending on DPR (and overlay caps DPR at 2)
    const overlayDrawDpr = Math.min(dpr, 2);
    const backingSize = {
      width: Math.round(Math.round(rect.width) * overlayDrawDpr),
      height: Math.round(Math.round(rect.height) * overlayDrawDpr),
    };
    const diag = buildCoordinateMappingDiagnostic({
      clientX,
      clientY,
      canvasRect: rect,
      mappingFrameSize: { width: imageW, height: imageH },
      overlayDrawCssSize: { width: Math.round(rect.width), height: Math.round(rect.height) },
      canvasBackingSize: backingSize,
      devicePixelRatio: dpr,
      overlayDrawDpr,
      fitMode: 'contain',
      videoComputedObjectFit: 'contain',
      mappedResult: base,
    });

    assert.equal(diag.mappingStatus, 'ok');
    assert.ok(diag.mappedImagePx);
    // Must stay IDENTICAL regardless of DPR / backing store size!
    assertClose(diag.mappedImagePx!.x, base.imagePx.x, 1e-9, `DPR=${dpr} imageX`);
    assertClose(diag.mappedImagePx!.y, base.imagePx.y, 1e-9, `DPR=${dpr} imageY`);

    // Separately verify backing-store helper DOES divide by DPR properly
    const localCssX = clientX - rect.left;
    const localCssY = clientY - rect.top;
    const fromBacking = mapBackingCanvasPointToImagePx(
      localCssX * dpr,
      localCssY * dpr,
      dpr,
      rect.width,
      rect.height,
      imageW,
      imageH,
      'contain'
    );
    assert.equal(fromBacking.ok, true);
    if (fromBacking.ok) {
      assertClose(fromBacking.imagePx.x, base.imagePx.x, 1e-6, `DPR=${dpr} backing X`);
      assertClose(fromBacking.imagePx.y, base.imagePx.y, 1e-6, `DPR=${dpr} backing Y`);
    }
  }
});

test('9. Pointer positions near all four corners map accurately inside video frame', () => {
  const rect = { left: 40, top: 70, width: 600, height: 600 };
  const imageW = 1920;
  const imageH = 1080;
  const display = computeVideoDisplayRect(rect.width, rect.height, imageW, imageH, 'contain');

  const cornerCases = [
    { name: 'TL', pt: { x: 1, y: 1 } },
    { name: 'TR', pt: { x: imageW - 1, y: 1 } },
    { name: 'BR', pt: { x: imageW - 1, y: imageH - 1 } },
    { name: 'BL', pt: { x: 1, y: imageH - 1 } },
  ];

  for (const c of cornerCases) {
    const disp = mapImagePointToDisplay(c.pt, display);
    const mapped = mapClientPointToImagePx(
      rect.left + disp.x,
      rect.top + disp.y,
      rect,
      imageW,
      imageH,
      'contain'
    );
    assert.equal(mapped.ok, true, `${c.name} should succeed`);
    if (mapped.ok) {
      assertClose(mapped.imagePx.x, c.pt.x, 1e-6, `${c.name} X`);
      assertClose(mapped.imagePx.y, c.pt.y, 1e-6, `${c.name} Y`);
    }
  }
});

test('10. Pointer positions outside canvas/video bounds are rejected cleanly', () => {
  const rect = { left: 50, top: 60, width: 500, height: 300 };
  for (const [cx, cy] of [
    [49, 200],
    [551, 200],
    [250, 59],
    [250, 361],
    [-10, -10],
  ]) {
    const res = mapClientPointToImagePx(cx, cy, rect, 1280, 720, 'contain');
    assert.equal(res.ok, false, `expected outside reject for (${cx}, ${cy})`);
    if (!res.ok) assert.equal(res.errorCode, 'OUTSIDE_VIDEO_FRAME');
  }
});

test('11. Round-trip image -> display -> client -> image holds across mixed geometries', () => {
  const geometries = [
    { rect: { left: 0, top: 0, width: 1280, height: 720 }, img: [1280, 720] },
    { rect: { left: 15, top: 64, width: 390, height: 420 }, img: [1920, 1080] },
    { rect: { left: 0, top: 56, width: 412, height: 480 }, img: [1080, 1920] },
    { rect: { left: 200, top: 80, width: 920.4, height: 615.7 }, img: [1920, 1080] },
  ];
  const samples = [
    { x: 0, y: 0 },
    { x: 100, y: 200 },
    { x: 640, y: 360 },
    { x: 1079, y: 719 },
  ];

  for (const g of geometries) {
    const [imgW, imgH] = g.img;
    const display = computeVideoDisplayRect(g.rect.width, g.rect.height, imgW, imgH, 'contain');
    for (const pt of samples) {
      const d = mapImagePointToDisplay(pt, display);
      const backDisp = mapDisplayPointToImage(d, display);
      assertClose(backDisp.x, pt.x, 1e-6, 'display roundtrip X');
      assertClose(backDisp.y, pt.y, 1e-6, 'display roundtrip Y');

      const backClient = mapClientPointToImagePx(
        g.rect.left + d.x,
        g.rect.top + d.y,
        g.rect,
        imgW,
        imgH,
        'contain'
      );
      assert.equal(backClient.ok, true);
      if (backClient.ok) {
        assertClose(backClient.imagePx.x, pt.x, 1e-6, 'client roundtrip X');
        assertClose(backClient.imagePx.y, pt.y, 1e-6, 'client roundtrip Y');
      }
    }
  }
});

test('12. Diagnostic JSON export preserves existing schema and records all 9 targets + geometry delta + rejected taps', () => {
  const { board, surface, H, alignment, markerCentersPx } = makeAlignment(1080, 1920);
  const canvasRect = { left: 0, top: 56, width: 411.4, height: 420.6 };
  const videoRect = { left: 0, top: 56, width: 411.4, height: 420.6 };
  const display = computeVideoDisplayRect(canvasRect.width, canvasRect.height, 1080, 1920, 'contain');

  let session = createAlignmentValidationSession(
    {
      boardId: board.boardId,
      projectId: 'proj-diag',
      calibrationId: 'cal-diag',
      drawingSurface: surface,
      paperSurfaceSource: 'project-calibration',
      cameraResolution: { width: 1080, height: 1920 },
      devicePixelRatio: 2.625,
    },
    true
  );

  // First record a rejected letterbox tap to confirm diagnostic capture
  const badMapped = mapClientPointToImagePx(
    canvasRect.left + 5,
    canvasRect.top + 210,
    canvasRect,
    1080,
    1920,
    'contain'
  );
  assert.equal(badMapped.ok, false);
  const badDiag = buildCoordinateMappingDiagnostic({
    clientX: canvasRect.left + 5,
    clientY: canvasRect.top + 210,
    canvasRect,
    videoRect,
    videoNativeSize: { width: 1080, height: 1920 },
    mappingFrameSize: { width: 1080, height: 1920 },
    overlayDrawCssSize: { width: 411, height: 421 },
    canvasBackingSize: { width: 822, height: 842 },
    devicePixelRatio: 2.625,
    overlayDrawDpr: 2,
    fitMode: 'contain',
    videoComputedObjectFit: 'contain',
    mappedResult: badMapped,
  });
  session = recordLatestMappingDiagnostic(session, badDiag);
  assert.equal(session.latestMappingDiagnostic?.mappingStatus, 'rejected');
  assert.equal(session.latestMappingDiagnostic?.rejectionReason, 'OUTSIDE_VIDEO_FRAME');

  // Now record all 9 targets with a synthetic +2.5 mm X physical shift
  for (const t of session.targets) {
    const obsImg = transformPoint(H, { x: t.boardMm.xMm + 2.5, y: t.boardMm.yMm })!;
    const obsDisp = mapImagePointToDisplay(obsImg, display);
    const clientX = canvasRect.left + obsDisp.x;
    const clientY = canvasRect.top + obsDisp.y;
    const mapped = mapClientPointToImagePx(clientX, clientY, canvasRect, 1080, 1920, 'contain');
    assert.equal(mapped.ok, true);

    const diag = buildCoordinateMappingDiagnostic({
      clientX,
      clientY,
      canvasRect,
      videoRect,
      videoNativeSize: { width: 1080, height: 1920 },
      mappingFrameSize: { width: 1080, height: 1920 },
      overlayDrawCssSize: { width: 411, height: 421 },
      canvasBackingSize: { width: 822, height: 842 },
      devicePixelRatio: 2.625,
      overlayDrawDpr: 2,
      fitMode: 'contain',
      videoComputedObjectFit: 'contain',
      mappedResult: mapped,
    });
    const tapRes = recordValidationTap(
      session,
      t.id,
      mapped.ok ? mapped.imagePx : { x: NaN, y: NaN },
      alignment,
      { markerCentersPx, mappingDiagnostic: diag }
    );
    assert.equal(tapRes.ok, true);
    session = tapRes.session;
  }

  const report = buildAlignmentValidationReport(session, '2026-01-01T12:00:00.000Z');
  // Existing fields preserved
  assert.equal(report.schemaVersion, '1.0');
  assert.equal(report.reportType, 'ar-physical-alignment-accuracy-validation');
  assert.equal(report.measuredTargetAlignment.completedCount, 9);
  assert.equal(report.camera.imagesOrVideoRecorded, false);
  assertClose(report.measuredTargetAlignment.meanErrorMm ?? -1, 2.5, 1e-2, 'meanErrorMm');

  // New diagnostic section complete
  const cmDiag = report.coordinateMappingDiagnostics;
  assert.equal(cmDiag.diagnosticVersion, '1.0');
  assert.equal(cmDiag.perTarget.length, 9);
  assert.ok(cmDiag.latestTapAttempt);
  assert.equal(cmDiag.latestTapAttempt?.devicePixelRatio, 2.625);
  assert.equal(cmDiag.latestTapAttempt?.overlayDrawDpr, 2);
  assert.equal(cmDiag.latestTapAttempt?.videoComputedObjectFit, 'contain');
  assertClose(cmDiag.latestTapAttempt?.videoVsCanvasRectDelta?.left ?? 99, 0, 1e-9, 'delta.left');
  assertClose(cmDiag.latestTapAttempt?.videoVsCanvasRectDelta?.width ?? 99, 0, 1e-9, 'delta.width');

  for (const pt of cmDiag.perTarget) {
    assert.ok(pt.expectedImagePx);
    assert.ok(pt.predictedDisplayCssPx);
    assert.ok(pt.predictedOverlayDrawCssPx);
    assert.ok(pt.observedDisplayCssPx);
    assert.ok(pt.observedImagePx);
    assert.ok(pt.deltaCssPx);
    assert.ok(pt.deltaImagePx);
    assert.ok(pt.deltaMm);
    assert.ok(pt.tapGeometry);
    assertClose(pt.deltaMm!.dxMm, 2.5, 1e-2, `${pt.targetId} deltaMm.dxMm`);
  }
});

console.log(`\nTotal Stage 2B.1.2 passed: ${passed}`);
console.log('Note: Synthetic geometry tests do NOT prove physical alignment accuracy.');
