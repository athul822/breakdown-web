/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Stage 2A.2 Automated Verification Suite:
 *   Tests AR Detection Diagnostics & Export using deterministic synthetic data
 *   plus end-to-end integration with the actual public/vendor/js-aruco2/arucoWorker.js
 *   (executed in an isolated Node VM).
 *
 * Run with: npx tsx scripts/test-ar-stage2a2.ts
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
  ArDetectionDiagnosticsRecorder,
  BoardDetectionStabilityTracker,
  CameraService,
  DIAGNOSTIC_SCHEMA_VERSION,
  DEFAULT_MAX_HAMMING_BY_DICTIONARY,
  anonymizeDeviceId,
  buildDiagnosticFilename,
  computePercentile,
  createRegistrationBoard,
  createWorkerDetectorBackend,
  exportDiagnosticReportCsv,
  generateMarkerMatrix,
  matchBoardMarkers,
  mirrorRgbaHorizontally,
} from '../src/ar';
import type { MediaDevicesLike } from '../src/ar/cameraService';
import type {
  BoardDetectionResult,
  Point2DPx,
  RawDetectedMarker,
} from '../src/ar/cameraTypes';
import type { WorkerLike } from '../src/ar/markerDetectionService';
import type { ArRegistrationBoard } from '../src/ar/types';

const WORKER_DIR = path.resolve(process.cwd(), 'public/vendor/js-aruco2');
const WORKER_SCRIPT_PATH = path.join(WORKER_DIR, 'arucoWorker.js');

// ---------------------------------------------------------------------------
// Test Helpers
// ---------------------------------------------------------------------------

function makeCornerQuad(cx: number, cy: number, width: number = 40, height: number = 40): [Point2DPx, Point2DPx, Point2DPx, Point2DPx] {
  const hw = width / 2;
  const hh = height / 2;
  return [
    { x: cx - hw, y: cy - hh }, // TL
    { x: cx + hw, y: cy - hh }, // TR
    { x: cx + hw, y: cy + hh }, // BR
    { x: cx - hw, y: cy + hh }, // BL
  ];
}

function makeRaw(
  id: number,
  cx: number,
  cy: number,
  opts?: { width?: number; height?: number; mirrored?: boolean; corners?: [Point2DPx, Point2DPx, Point2DPx, Point2DPx] }
): RawDetectedMarker {
  return {
    id,
    corners: opts?.corners ?? makeCornerQuad(cx, cy, opts?.width ?? 40, opts?.height ?? 40),
    hammingDistance: 0,
    mirrored: opts?.mirrored ?? false,
  };
}

function makeFullRawBoard(
  board: ArRegistrationBoard,
  dx: number = 0,
  dy: number = 0,
  opts?: { mirrored?: boolean; width?: number; height?: number }
): RawDetectedMarker[] {
  const [tl, tr, br, bl] = board.markers;
  const mirrored = opts?.mirrored ?? false;
  if (mirrored) {
    // CCW quad in image space agrees with mirrored markers
    return [
      makeRaw(tl.id, 500 + dx, 100 + dy, opts),
      makeRaw(tr.id, 100 + dx, 100 + dy, opts),
      makeRaw(br.id, 100 + dx, 500 + dy, opts),
      makeRaw(bl.id, 500 + dx, 500 + dy, opts),
    ];
  }
  return [
    makeRaw(tl.id, 100 + dx, 100 + dy, opts),
    makeRaw(tr.id, 500 + dx, 100 + dy, opts),
    makeRaw(br.id, 500 + dx, 500 + dy, opts),
    makeRaw(bl.id, 100 + dx, 500 + dy, opts),
  ];
}

function createClock(startMs: number = 1000, startIso: string = '2026-12-27T10:00:00.000Z') {
  let mono = startMs;
  const baseWall = new Date(startIso).getTime();
  return {
    nowMs: () => mono,
    nowDate: () => new Date(baseWall + (mono - startMs)),
    advance: (ms: number) => {
      mono += ms;
    },
  };
}

function stampMarker(
  canvas: { width: number; height: number; data: Uint8ClampedArray },
  matrix: boolean[][],
  originX: number,
  originY: number,
  cellPx: number
): void {
  const n = matrix.length;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!matrix[r][c]) continue;
      for (let y = originY + r * cellPx; y < originY + (r + 1) * cellPx; y++) {
        for (let x = originX + c * cellPx; x < originX + (c + 1) * cellPx; x++) {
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

function createRealWorkerHarness(): WorkerLike {
  let isTerminated = false;
  const messageListeners = new Set<(event: MessageEvent) => void>();
  const errorListeners = new Set<(event: ErrorEvent) => void>();

  const emitMessage = (data: unknown) => {
    if (isTerminated) return;
    const ev = { data } as MessageEvent;
    for (const cb of Array.from(messageListeners)) cb(ev);
  };

  const sandbox: Record<string, unknown> = {
    Uint8ClampedArray,
    ArrayBuffer,
    Array,
    Object,
    Math,
    Date,
    String,
    Number,
    Boolean,
    RegExp,
    JSON,
    Error,
    performance,
    console,
    parseInt,
    isNaN,
    Infinity,
    NaN,
    onmessage: null,
    postMessage: (data: unknown) => {
      if (isTerminated) return;
      queueMicrotask(() => emitMessage(data));
    },
    importScripts: (...scriptUrls: string[]) => {
      for (const scriptUrl of scriptUrls) {
        const cleanName = path.basename(scriptUrl);
        const absPath = path.join(WORKER_DIR, cleanName);
        const src = fs.readFileSync(absPath, 'utf8');
        vm.runInContext(src, ctx, { filename: absPath });
      }
    },
  };
  sandbox.self = sandbox;
  const ctx = vm.createContext(sandbox);
  const workerSrc = fs.readFileSync(WORKER_SCRIPT_PATH, 'utf8');
  let booted = false;

  return {
    postMessage(message: unknown) {
      if (isTerminated) return;
      if (!booted) {
        booted = true;
        vm.runInContext(workerSrc, ctx, { filename: WORKER_SCRIPT_PATH });
      }
      const onmessage = sandbox.onmessage as ((event: { data: unknown }) => void) | null;
      if (typeof onmessage === 'function') {
        queueMicrotask(() => {
          if (!isTerminated) onmessage({ data: message });
        });
      }
    },
    terminate() {
      isTerminated = true;
      messageListeners.clear();
      errorListeners.clear();
    },
    addEventListener(type, listener) {
      if (type === 'message') messageListeners.add(listener as (event: MessageEvent) => void);
      if (type === 'error') errorListeners.add(listener as (event: ErrorEvent) => void);
    },
  };
}

function renderBoardImage(board: ArRegistrationBoard, mirrored: boolean = false) {
  const cellPx = 10;
  const gridModules = generateMarkerMatrix(board.dictionary, board.markers[0].id).totalGridSize;
  const markerPx = gridModules * cellPx;
  const width = 560;
  const height = 560;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const slots = [
    { x: 60, y: 60 },
    { x: width - 60 - markerPx, y: 60 },
    { x: width - 60 - markerPx, y: height - 60 - markerPx },
    { x: 60, y: height - 60 - markerPx },
  ];
  for (let i = 0; i < 4; i++) {
    const mat = generateMarkerMatrix(board.dictionary, board.markers[i].id).matrix;
    stampMarker({ width, height, data }, mat, slots[i].x, slots[i].y, cellPx);
  }
  return {
    width,
    height,
    data: mirrored ? mirrorRgbaHorizontally(data, width, height) : data,
  };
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
  const board = createRegistrationBoard({
    name: 'Diag Test Board',
    boardId: 'PB-AR-DIAG-001',
    dictionary: 'ARUCO_MIP_36h12',
    paperPresetId: 'A4',
  });
  const [tl, tr, br, bl] = board.markers;

  const makeMatch = (
    rawMarkers: RawDetectedMarker[],
    opts?: {
      processingMs?: number;
      usedMirrorPass?: boolean;
      selectedPass?: BoardDetectionResult['selectedPass'];
      passConflict?: string | null;
      timestampIso?: string;
      error?: string;
      tracker?: BoardDetectionStabilityTracker;
      frameWidth?: number;
      frameHeight?: number;
      processingFrameWidth?: number;
      processingFrameHeight?: number;
      detectionScaleX?: number;
      detectionScaleY?: number;
    }
  ): BoardDetectionResult =>
    matchBoardMarkers({
      board,
      rawMarkers,
      frameWidth: opts?.frameWidth ?? 1280,
      frameHeight: opts?.frameHeight ?? 720,
      processingFrameWidth: opts?.processingFrameWidth ?? 960,
      processingFrameHeight: opts?.processingFrameHeight ?? 540,
      detectionScaleX: opts?.detectionScaleX ?? 1280 / 960,
      detectionScaleY: opts?.detectionScaleY ?? 720 / 540,
      processingMs: opts?.processingMs ?? 12,
      usedMirrorPass: opts?.usedMirrorPass ?? false,
      selectedPass: opts?.selectedPass ?? (rawMarkers.length > 0 ? 'normal' : 'none'),
      passConflict: opts?.passConflict ?? null,
      timestampIso: opts?.timestampIso ?? '2026-12-27T10:00:00.000Z',
      error: opts?.error,
      stabilityTracker: opts?.tracker ?? new BoardDetectionStabilityTracker({ requiredConsecutiveFrames: 2 }),
    });

  // 1 & 2. Starting, stopping, resetting
  test('1-2. Start, stop, and reset recording lifecycle', () => {
    const clock = createClock();
    const rec = new ArDetectionDiagnosticsRecorder({ board, nowMs: clock.nowMs, nowDate: clock.nowDate });
    assert.equal(rec.getState(), 'idle');

    // Frame while idle is ignored
    assert.equal(rec.recordFrame(makeMatch(makeFullRawBoard(board))), false);
    assert.equal(rec.getLiveSummary().totalFrames, 0);

    rec.start();
    assert.equal(rec.getState(), 'recording');
    assert.equal(rec.recordFrame(makeMatch(makeFullRawBoard(board))), true);
    clock.advance(250);
    rec.stop();
    assert.equal(rec.getState(), 'stopped');
    assert.equal(rec.recordFrame(makeMatch(makeFullRawBoard(board))), false);
    const report = rec.buildReport();
    assert.equal(report.session.stopReason, 'manual');
    assert.equal(report.session.durationMs, 250);
    assert.equal(report.frames.length, 1);

    rec.reset();
    assert.equal(rec.getState(), 'idle');
    assert.equal(rec.getLiveSummary().totalFrames, 0);
    assert.equal(rec.buildReport().frames.length, 0);
  });

  // 3, 4, 5, 6. Complete, partial, missing, unexpected markers
  test('3-6. Records complete, partial, missing, and unexpected markers accurately', () => {
    const clock = createClock();
    const rec = new ArDetectionDiagnosticsRecorder({ board, nowMs: clock.nowMs, nowDate: clock.nowDate });
    const tracker = new BoardDetectionStabilityTracker({ requiredConsecutiveFrames: 2 });
    rec.start();

    // Frame 1: Complete 4/4
    rec.recordFrame(makeMatch(makeFullRawBoard(board), { tracker, timestampIso: clock.nowDate().toISOString() }));
    clock.advance(100);

    // Frame 2: Partial 3/4 (BR missing) + unexpected marker #99
    rec.recordFrame(
      makeMatch(
        [
          makeRaw(tl.id, 100, 100),
          makeRaw(tr.id, 500, 100),
          makeRaw(bl.id, 100, 500),
          makeRaw(99, 300, 300),
        ],
        { tracker, timestampIso: clock.nowDate().toISOString() }
      )
    );
    clock.advance(100);

    // Frame 3: No expected markers (only unexpected #77)
    rec.recordFrame(makeMatch([makeRaw(77, 200, 200)], { tracker, timestampIso: clock.nowDate().toISOString() }));
    clock.advance(100);

    // Frame 4: Empty
    rec.recordFrame(makeMatch([], { tracker, timestampIso: clock.nowDate().toISOString() }));
    rec.stop();

    const r = rec.buildReport();
    assert.equal(r.summary.totalFrames, 4);
    assert.equal(r.summary.completeBoardFrames, 1);
    assert.equal(r.summary.partialDetectionFrames, 1);
    assert.equal(r.summary.noDetectionFrames, 2);
    assert.equal(r.summary.framesWithUnexpectedMarkers, 2);
    assert.equal(r.summary.completeDetectionPercentage, 25);
    assert.equal(r.summary.partialDetectionPercentage, 25);
    assert.equal(r.summary.noDetectionPercentage, 50);

    assert.deepEqual(r.frames[1].missingExpectedMarkerIds, [br.id]);
    assert.deepEqual(r.frames[1].unexpectedMarkerIds, [99]);
    assert.deepEqual(r.frames[2].unexpectedMarkerIds, [77]);
    assert.equal(r.frames[2].expectedMarkerCount, 0);
  });

  // 7. Exact marker corner coordinate preservation
  test('7. Preserves native camera-image [TL, TR, BR, BL] corner coordinates without reordering', () => {
    const rec = new ArDetectionDiagnosticsRecorder({ board });
    rec.start();
    const customCorners: [Point2DPx, Point2DPx, Point2DPx, Point2DPx] = [
      { x: 101.25, y: 202.5 },
      { x: 141.75, y: 203.125 },
      { x: 140.5, y: 244.0 },
      { x: 100.0, y: 243.25 },
    ];
    rec.recordFrame(
      makeMatch(
        [
          makeRaw(tl.id, 120, 220, { corners: customCorners }),
          makeRaw(tr.id, 500, 100),
          makeRaw(br.id, 500, 500),
          makeRaw(bl.id, 100, 500),
        ],
        { frameWidth: 1920, frameHeight: 1080, processingFrameWidth: 960, processingFrameHeight: 540, detectionScaleX: 2, detectionScaleY: 2 }
      )
    );
    rec.stop();

    const r = rec.buildReport();
    assert.equal(r.board.coordinateConvention.cornerOrder.join(','), 'TL,TR,BR,BL');
    assert.equal(r.board.coordinateConvention.space, 'native-camera-image-pixels');
    assert.equal(r.frames[0].scaleX, 2);
    assert.equal(r.frames[0].scaleY, 2);
    const tlMarker = r.frames[0].markers.find((m) => m.id === tl.id)!;
    assert.deepEqual(tlMarker.corners, customCorners);
  });

  // 8 & 9. Normal/mirrored pass selection and orientation ambiguity
  test('8-9. Records selectedPass, mirrored orientation, passConflict, and ambiguous frames', () => {
    const rec = new ArDetectionDiagnosticsRecorder({ board });
    rec.start();

    rec.recordFrame(makeMatch(makeFullRawBoard(board), { selectedPass: 'normal', usedMirrorPass: false }));
    rec.recordFrame(makeMatch(makeFullRawBoard(board, 0, 0, { mirrored: true }), { selectedPass: 'mirrored', usedMirrorPass: true }));
    rec.recordFrame(
      makeMatch(
        [
          makeRaw(tl.id, 100, 100, { mirrored: false }),
          makeRaw(tr.id, 500, 100, { mirrored: false }),
          makeRaw(br.id, 500, 500, { mirrored: true }),
          makeRaw(bl.id, 100, 500, { mirrored: true }),
        ],
        {
          selectedPass: 'conflict',
          usedMirrorPass: true,
          passConflict: 'Equal counts (2 vs 2)',
        }
      )
    );
    rec.stop();

    const r = rec.buildReport();
    assert.equal(r.frames[0].selectedPass, 'normal');
    assert.equal(r.frames[1].selectedPass, 'mirrored');
    assert.equal(r.frames[1].boardOrientation, 'mirrored');
    assert.equal(r.frames[2].selectedPass, 'conflict');
    assert.equal(r.frames[2].orientationAmbiguous, true);
    assert.equal(r.frames[2].passConflict, 'Equal counts (2 vs 2)');
    assert.equal(r.summary.ambiguousFrames, 1);
    assert.equal(r.summary.passSelectionCounts.normal, 1);
    assert.equal(r.summary.passSelectionCounts.mirrored, 1);
    assert.equal(r.summary.passSelectionCounts.conflict, 1);
    assert.equal(r.camera.mirroredStateObserved, 'mixed');
  });

  // 10. Processing latency statistics
  test('10. Computes min, avg, median, p95, and max processing latency accurately', () => {
    const rec = new ArDetectionDiagnosticsRecorder({ board });
    rec.start();
    const samples = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    for (const ms of samples) {
      rec.recordFrame(makeMatch(makeFullRawBoard(board), { processingMs: ms }));
    }
    rec.stop();

    const lat = rec.buildReport().summary.processingLatency;
    assert.equal(lat.count, 10);
    assert.equal(lat.minMs, 10);
    assert.equal(lat.avgMs, 55);
    assert.equal(lat.medianMs, 55);
    assert.equal(lat.p95Ms, computePercentile(samples, 95));
    assert.equal(lat.maxMs, 100);
  });

  // 11, 12, 13. Marker detection %, corner jitter, non-consecutive gap handling, streaks
  test('11-13. Computes marker detection %, jitter (excluding disappear gaps), streaks, and board center movement', () => {
    const rec = new ArDetectionDiagnosticsRecorder({ board });
    rec.start();

    // Frames 1..2: TL at (100,100) then shifted +3px X -> disp = 3px on every corner
    rec.recordFrame(makeMatch(makeFullRawBoard(board, 0, 0)));
    rec.recordFrame(makeMatch(makeFullRawBoard(board, 3, 0)));
    // Frame 3: TL disappears (gap!)
    rec.recordFrame(
      makeMatch([
        makeRaw(tr.id, 500, 100),
        makeRaw(br.id, 500, 500),
        makeRaw(bl.id, 100, 500),
      ])
    );
    // Frame 4: TL reappears jumped +100px -> MUST NOT count as consecutive displacement!
    rec.recordFrame(makeMatch(makeFullRawBoard(board, 100, 0)));
    // Frame 5: TL shifts +5px X from frame 4 -> disp = 5px on every corner
    rec.recordFrame(makeMatch(makeFullRawBoard(board, 105, 0)));
    rec.stop();

    const r = rec.buildReport();
    const tlStats = r.markerStatistics.find((m) => m.id === tl.id)!;
    assert.equal(tlStats.detectionCount, 4);
    assert.equal(tlStats.missingFrames, 1);
    assert.equal(tlStats.detectionPercentage, 80);
    assert.equal(tlStats.longestConsecutiveStreak, 2);
    assert.equal(tlStats.endingConsecutiveStreak, 2);
    assert.equal(tlStats.consecutivePairCount, 2); // (1->2) and (4->5) only!
    assert.equal(tlStats.nonConsecutiveGaps, 1); // (2->4) excluded!
    assert.equal(tlStats.avgCornerDisplacementPx, 4); // avg(3, 5) = 4
    assert.equal(tlStats.maxCornerDisplacementPx, 5);
    assert.equal(tlStats.avgWidthPx, 40);
    assert.equal(tlStats.avgHeightPx, 40);
    assert.equal(r.summary.longestCompleteBoardStreak, 2);
    assert.ok(r.summary.boardCenterMovement !== null);
    assert.equal(r.summary.boardCenterMovement!.sampleCount, 4);
  });

  // 14. Test annotations
  test('14. Captures multiple calibration test annotations with marker snapshot', () => {
    const clock = createClock();
    const rec = new ArDetectionDiagnosticsRecorder({ board, nowMs: clock.nowMs, nowDate: clock.nowDate });
    rec.start();
    const res = makeMatch(makeFullRawBoard(board));
    rec.recordFrame(res);
    clock.advance(500);
    const a1 = rec.addAnnotation('Normal overhead position', 'Baseline desk height', res);
    clock.advance(500);
    const a2 = rec.addAnnotation('Low lighting', null, res);
    rec.stop();

    const r = rec.buildReport();
    assert.equal(r.annotations.length, 2);
    assert.equal(a1.label, 'Normal overhead position');
    assert.equal(a1.note, 'Baseline desk height');
    assert.equal(a1.elapsedMs, 500);
    assert.equal(a1.detectedMarkerIds.length, 4);
    assert.equal(a2.note, null);
    assert.equal(a2.boardOrientation, 'normal');
  });

  // 15. JSON export structure, CSV export, filename, deviceId privacy
  test('15. Exports complete self-contained JSON report, CSV, filename, and hides raw deviceId', () => {
    const rec = new ArDetectionDiagnosticsRecorder({ board });
    rec.updateCameraMetadata({
      label: 'Overhead USB 4K',
      deviceId: 'SECRET-RAW-DEVICE-ID-123456',
      videoWidth: 1280,
      videoHeight: 720,
      processingWidth: 960,
      processingHeight: 540,
      reportedFrameRate: 30,
      facingMode: 'environment',
    });
    rec.start();
    rec.recordFrame(makeMatch(makeFullRawBoard(board)));
    rec.stop();

    const r = rec.buildReport();
    const serialized = JSON.stringify(r);
    assert.ok(!serialized.includes('SECRET-RAW-DEVICE-ID-123456'), 'Raw deviceId MUST NOT be exported!');
    assert.equal(r.camera.deviceIdAvailable, true);
    assert.equal(r.camera.deviceIdAnonymized, anonymizeDeviceId('SECRET-RAW-DEVICE-ID-123456'));
    assert.equal(r.schemaVersion, DIAGNOSTIC_SCHEMA_VERSION);
    assert.ok(r.humanReadableSummary.length > 20);
    assert.ok(r.session && r.application && r.board && r.camera && r.summary && r.markerStatistics && r.annotations && r.frames && r.warnings && r.errors);
    assert.equal(r.board.boardId, board.boardId);
    assert.equal(r.board.boardSchemaVersion, board.schemaVersion);
    assert.equal(r.board.layoutVersion, board.sheetVersion);

    const filename = buildDiagnosticFilename(new Date(2026, 11, 27, 14, 5, 9), 'json');
    assert.equal(filename, 'ar-board-diagnostic-2026-12-27-14-05-09.json');

    const csv = exportDiagnosticReportCsv(r);
    const lines = csv.trim().split('\n');
    assert.equal(lines.length, 2);
    assert.ok(lines[0].includes('frameSeq'));
  });

  // 16. Empty recording export
  test('16. Handles empty recording export cleanly without NaN or fabricated metrics', () => {
    const rec = new ArDetectionDiagnosticsRecorder({ board });
    const r = rec.buildReport();
    assert.equal(r.summary.totalFrames, 0);
    assert.equal(r.summary.completeDetectionPercentage, null);
    assert.equal(r.summary.processingLatency.avgMs, null);
    assert.equal(r.summary.averageCornerJitterPx, null);
    assert.equal(r.summary.boardCenterMovement, null);
    assert.equal(r.markerStatistics[0].detectionPercentage, null);
    assert.equal(r.markerStatistics[0].avgCenterPx, null);
    assert.ok(r.warnings.some((w) => w.includes('No detection frames')));
    // Ensure valid JSON with no NaN
    assert.doesNotThrow(() => JSON.parse(JSON.stringify(r)));
  });

  // 17. Maximum recording limit handling
  test('17. Enforces maxFrames and maxDurationMs limits safely without discarding earlier frames', () => {
    // A. maxFrames limit
    const recFrames = new ArDetectionDiagnosticsRecorder({
      board,
      config: { maxFrames: 3, maxDurationMs: 60000 },
    });
    recFrames.start();
    assert.equal(recFrames.recordFrame(makeMatch(makeFullRawBoard(board))), true);
    assert.equal(recFrames.recordFrame(makeMatch(makeFullRawBoard(board))), true);
    assert.equal(recFrames.recordFrame(makeMatch(makeFullRawBoard(board))), true);
    // Auto-stopped cleanly at frame 3
    assert.equal(recFrames.getState(), 'stopped');
    assert.equal(recFrames.recordFrame(makeMatch(makeFullRawBoard(board))), false);
    const rFrames = recFrames.buildReport();
    assert.equal(rFrames.frames.length, 3);
    assert.equal(rFrames.session.limitReached, true);
    assert.equal(rFrames.session.stopReason, 'max-frames');
    assert.ok(rFrames.warnings.some((w) => w.includes('Maximum frame limit')));

    // B. maxDurationMs limit
    const clock = createClock();
    const recTime = new ArDetectionDiagnosticsRecorder({
      board,
      config: { maxFrames: 100, maxDurationMs: 1000 },
      nowMs: clock.nowMs,
      nowDate: clock.nowDate,
    });
    recTime.start();
    assert.equal(recTime.recordFrame(makeMatch(makeFullRawBoard(board))), true);
    clock.advance(1200);
    assert.equal(recTime.recordFrame(makeMatch(makeFullRawBoard(board))), false);
    assert.equal(recTime.getState(), 'stopped');
    const rTime = recTime.buildReport();
    assert.equal(rTime.frames.length, 1);
    assert.equal(rTime.session.limitReached, true);
    assert.equal(rTime.session.stopReason, 'max-duration');
    assert.ok(rTime.warnings.some((w) => w.includes('Maximum recording duration')));
  });

  // 18. Missing/invalid optional camera metadata & CameraService.getTrackMetadata
  await testAsync('18. Distinguishes unavailable camera metadata as null (not 0) and reads CameraService.getTrackMetadata()', async () => {
    const rec = new ArDetectionDiagnosticsRecorder({ board });
    rec.updateCameraMetadata({
      label: '',
      videoWidth: 0,
      videoHeight: null,
      reportedFrameRate: undefined,
      facingMode: '   ',
    });
    const r = rec.buildReport();
    assert.equal(r.camera.label, null);
    assert.equal(r.camera.videoWidth, null);
    assert.equal(r.camera.videoHeight, null);
    assert.equal(r.camera.reportedFrameRate, null);
    assert.equal(r.camera.facingMode, null);
    assert.ok(r.camera.unavailableFields.includes('camera.reportedFrameRate'));
    assert.ok(r.camera.unavailableFields.includes('camera.facingMode'));

    const mockDevices: MediaDevicesLike = {
      async enumerateDevices() {
        return [
          { deviceId: 'dev-1', label: 'Overhead Cam', kind: 'videoinput', groupId: 'g', toJSON: () => ({}) },
        ] as unknown as MediaDeviceInfo[];
      },
      async getUserMedia() {
        const track = {
          id: 't-1',
          label: 'Overhead Cam',
          readyState: 'live',
          stop() {},
          addEventListener() {},
          removeEventListener() {},
          getSettings: () => ({
            deviceId: 'dev-1',
            width: 1280,
            height: 720,
            frameRate: 30,
            facingMode: 'environment',
          }),
        };
        return {
          getTracks: () => [track],
          getVideoTracks: () => [track],
        } as unknown as MediaStream;
      },
    };
    const cam = new CameraService({ mediaDevices: mockDevices });
    await cam.start();
    const meta = cam.getTrackMetadata();
    assert.equal(meta.label, 'Overhead Cam');
    assert.equal(meta.width, 1280);
    assert.equal(meta.height, 720);
    assert.equal(meta.reportedFrameRate, 30);
    assert.equal(meta.facingMode, 'environment');
    cam.dispose();
  });

  // 19. End-to-end integration with real public/vendor/js-aruco2/arucoWorker.js
  await testAsync('Integration: Real arucoWorker.js -> matchBoardMarkers -> ArDetectionDiagnosticsRecorder (normal & mirrored)', async () => {
    const workerBackend = createWorkerDetectorBackend({
      workerFactory: () => createRealWorkerHarness(),
    });
    const rec = new ArDetectionDiagnosticsRecorder({ board });
    const tracker = new BoardDetectionStabilityTracker({ requiredConsecutiveFrames: 1 });
    rec.start();

    const normalImg = renderBoardImage(board, false);
    const outNormal = await workerBackend.detectFrame({
      width: normalImg.width,
      height: normalImg.height,
      data: normalImg.data,
      dictionaryId: board.dictionary,
      maxHammingDistance: DEFAULT_MAX_HAMMING_BY_DICTIONARY[board.dictionary],
      expectedIds: board.markers.map((m) => m.id),
      enableMirrorFallback: true,
    });
    assert.equal(outNormal.selectedPass, 'normal');
    rec.recordFrame(
      matchBoardMarkers({
        board,
        rawMarkers: outNormal.markers,
        frameWidth: normalImg.width,
        frameHeight: normalImg.height,
        processingFrameWidth: normalImg.width,
        processingFrameHeight: normalImg.height,
        detectionScaleX: 1,
        detectionScaleY: 1,
        processingMs: outNormal.processingMs,
        usedMirrorPass: outNormal.usedMirrorPass,
        selectedPass: outNormal.selectedPass,
        passConflict: outNormal.passConflict,
        stabilityTracker: tracker,
      })
    );

    const mirImg = renderBoardImage(board, true);
    const outMir = await workerBackend.detectFrame({
      width: mirImg.width,
      height: mirImg.height,
      data: mirImg.data,
      dictionaryId: board.dictionary,
      maxHammingDistance: DEFAULT_MAX_HAMMING_BY_DICTIONARY[board.dictionary],
      expectedIds: board.markers.map((m) => m.id),
      enableMirrorFallback: true,
    });
    assert.equal(outMir.selectedPass, 'mirrored');
    rec.recordFrame(
      matchBoardMarkers({
        board,
        rawMarkers: outMir.markers,
        frameWidth: mirImg.width,
        frameHeight: mirImg.height,
        processingFrameWidth: mirImg.width,
        processingFrameHeight: mirImg.height,
        detectionScaleX: 1,
        detectionScaleY: 1,
        processingMs: outMir.processingMs,
        usedMirrorPass: outMir.usedMirrorPass,
        selectedPass: outMir.selectedPass,
        passConflict: outMir.passConflict,
        stabilityTracker: tracker,
      })
    );
    rec.stop();
    workerBackend.dispose();

    const r = rec.buildReport();
    assert.equal(r.summary.totalFrames, 2);
    assert.equal(r.summary.completeBoardFrames, 2);
    assert.equal(r.summary.passSelectionCounts.normal, 1);
    assert.equal(r.summary.passSelectionCounts.mirrored, 1);
    assert.equal(r.camera.mirroredStateObserved, 'mixed');
    assert.equal(r.frames[0].boardOrientation, 'normal');
    assert.equal(r.frames[1].boardOrientation, 'mirrored');
  });

  console.log(`\nTotal Stage 2A.2 passed: ${syncPassed + asyncPassed} (${syncPassed} sync, ${asyncPassed} async)`);
  console.log('Note: Automated tests use deterministic synthetic frames + real arucoWorker.js in Node VM.');
  console.log('They do NOT substitute for physical overhead camera calibration recordings.');
}

void runTests();
