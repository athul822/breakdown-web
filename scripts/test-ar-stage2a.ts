/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Stage 2A / 2A.1 Automated Verification Suite:
 *   - CameraService lifecycle, errors, disconnection, race cleanup, zero track leaks
 *   - Real js-aruco2 AR.Detector synthetic 4-marker board images (both dictionaries)
 *   - Rotation (0°, 90°, 180°, 270°) & horizontally mirrored overhead camera feeds
 *   - Exact mirrored marker corner ordering [1, 0, 3, 2] & visual rotation verification
 *   - Best-pass selection (normal vs mirrored) without false duplicate conflicts
 *   - Contradictory equal-strength pass ambiguity reporting
 *   - Saved board matching by marker ID (never detection order)
 *   - Unknown marker rejection & missing marker reporting
 *   - Orientation ambiguity detection (crossed/collinear/duplicate/winding mismatch)
 *   - Detection stability hysteresis & configurable thresholds
 *   - Switching registration boards & detection loop cleanup
 *   - Actual public/vendor/js-aruco2/arucoWorker.js execution in an isolated Node VM
 *     (init, dictionary registration, normal/mirrored detect, error/crash/dispose cleanup)
 *
 * NOTE: Synthetic images verify software logic, js-aruco2 compatibility, and the
 * actual worker script. They do NOT prove physical overhead camera, lighting,
 * lens, or printed-paper performance.
 *
 * Run with: npx tsx scripts/test-ar-stage2a.ts
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import {
  ArBoardDetectionController,
  BoardDetectionStabilityTracker,
  CameraService,
  DEFAULT_MAX_HAMMING_BY_DICTIONARY,
  analyzeBoardOrientation,
  createJsArucoInlineBackend,
  createRegistrationBoard,
  createWorkerDetectorBackend,
  extractMarkerRotation,
  generateMarkerMatrix,
  matchBoardMarkers,
  mirrorRgbaHorizontally,
  selectBestDetectionPass,
  transformMirroredMarkerCorners,
} from '../src/ar';
import type { MediaDevicesLike } from '../src/ar/cameraService';
import type {
  FrameDetectorBackend,
  Point2DPx,
  RawDetectedMarker,
} from '../src/ar/cameraTypes';
import type { WorkerLike } from '../src/ar/markerDetectionService';
import type { ArRegistrationBoard } from '../src/ar/types';

const require = createRequire(import.meta.url);
const { AR } = require('../node_modules/js-aruco2/src/aruco.js');

const WORKER_DIR = path.resolve(process.cwd(), 'public/vendor/js-aruco2');
const WORKER_SCRIPT_PATH = path.join(WORKER_DIR, 'arucoWorker.js');

// ---------------------------------------------------------------------------
// Real Worker Harness (executes public/vendor/js-aruco2/arucoWorker.js verbatim)
// ---------------------------------------------------------------------------

function createRealWorkerHarness(options?: {
  workerScriptOverride?: string;
  onPostMessage?: (msg: unknown) => void;
}): {
  worker: WorkerLike;
  terminated: () => boolean;
  emitError: (message: string) => void;
  emitMessage: (data: unknown) => void;
} {
  let isTerminated = false;
  const messageListeners = new Set<(event: MessageEvent) => void>();
  const errorListeners = new Set<(event: ErrorEvent) => void>();

  const emitMessage = (data: unknown) => {
    if (isTerminated) return;
    const ev = { data } as MessageEvent;
    for (const cb of Array.from(messageListeners)) cb(ev);
  };

  const emitError = (message: string) => {
    if (isTerminated) return;
    const ev = { message } as ErrorEvent;
    for (const cb of Array.from(errorListeners)) cb(ev);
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
  const workerSrc =
    options?.workerScriptOverride ?? fs.readFileSync(WORKER_SCRIPT_PATH, 'utf8');
  // Defer execution until listeners are attached when worker triggers fatal error immediately
  let booted = false;
  const boot = () => {
    if (booted || isTerminated) return;
    booted = true;
    try {
      vm.runInContext(workerSrc, ctx, { filename: WORKER_SCRIPT_PATH });
    } catch (err) {
      queueMicrotask(() =>
        emitError(err instanceof Error ? err.message : String(err))
      );
    }
  };

  const worker: WorkerLike = {
    postMessage(message: unknown) {
      if (isTerminated) return;
      boot();
      options?.onPostMessage?.(message);
      const onmessage = sandbox.onmessage as
        | ((event: { data: unknown }) => void)
        | null;
      if (typeof onmessage === 'function') {
        queueMicrotask(() => {
          if (isTerminated) return;
          onmessage({ data: message });
        });
      }
    },
    terminate() {
      isTerminated = true;
      messageListeners.clear();
      errorListeners.clear();
    },
    addEventListener(type, listener) {
      if (type === 'message') {
        messageListeners.add(listener as (event: MessageEvent) => void);
      } else if (type === 'error') {
        errorListeners.add(listener as (event: ErrorEvent) => void);
      }
    },
  };

  return {
    worker,
    terminated: () => isTerminated,
    emitError,
    emitMessage,
  };
}

// ---------------------------------------------------------------------------
// Minimal Mock MediaStream / Track / MediaDevices for CameraService tests
// ---------------------------------------------------------------------------

interface MockTrack {
  id: string;
  label: string;
  readyState: 'live' | 'ended';
  stopCount: number;
  deviceId: string;
  width: number;
  height: number;
  stop: () => void;
  getSettings: () => MediaTrackSettings;
  addEventListener: (type: string, cb: () => void) => void;
  removeEventListener: (type: string, cb: () => void) => void;
  triggerEnded: () => void;
}

function createMockTrack(opts: {
  id: string;
  deviceId: string;
  label: string;
  width?: number;
  height?: number;
}): MockTrack {
  const listeners = new Map<string, Set<() => void>>();
  const track: MockTrack = {
    id: opts.id,
    deviceId: opts.deviceId,
    label: opts.label,
    readyState: 'live',
    stopCount: 0,
    width: opts.width ?? 1280,
    height: opts.height ?? 720,
    stop() {
      track.stopCount++;
      track.readyState = 'ended';
    },
    getSettings() {
      return {
        deviceId: track.deviceId,
        width: track.width,
        height: track.height,
      };
    },
    addEventListener(type, cb) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(cb);
    },
    removeEventListener(type, cb) {
      listeners.get(type)?.delete(cb);
    },
    triggerEnded() {
      track.readyState = 'ended';
      for (const cb of listeners.get('ended') ?? []) {
        cb();
      }
    },
  };
  return track;
}

function createMockStream(track: MockTrack): MediaStream {
  return {
    getTracks: () => [track as unknown as MediaStreamTrack],
    getVideoTracks: () => [track as unknown as MediaStreamTrack],
  } as unknown as MediaStream;
}

function createMockMediaDevices(config?: {
  devices?: Array<{ deviceId: string; label: string }>;
  onGetUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
}): MediaDevicesLike & {
  tracks: MockTrack[];
  setDevices: (d: Array<{ deviceId: string; label: string }>) => void;
  triggerDeviceChange: () => void;
} {
  let devices = config?.devices ?? [
    { deviceId: 'cam-overhead', label: 'Overhead USB 4K' },
    { deviceId: 'cam-laptop', label: 'Built-in Webcam' },
  ];
  const listeners = new Set<() => void>();
  const tracks: MockTrack[] = [];

  return {
    tracks,
    setDevices(next) {
      devices = next;
    },
    triggerDeviceChange() {
      for (const cb of listeners) cb();
    },
    addEventListener(_type, cb) {
      listeners.add(cb);
    },
    removeEventListener(_type, cb) {
      listeners.delete(cb);
    },
    async enumerateDevices() {
      return devices.map((d) => ({
        deviceId: d.deviceId,
        label: d.label,
        kind: 'videoinput',
        groupId: 'grp-1',
        toJSON: () => ({}),
      })) as unknown as MediaDeviceInfo[];
    },
    async getUserMedia(constraints) {
      if (config?.onGetUserMedia) {
        return config.onGetUserMedia(constraints);
      }
      const video = constraints.video as MediaTrackConstraints | undefined;
      const requestedId =
        video && typeof video.deviceId === 'object' && 'exact' in video.deviceId
          ? String(video.deviceId.exact)
          : devices[0]?.deviceId ?? 'cam-default';
      const found = devices.find((d) => d.deviceId === requestedId);
      if (!found) {
        const err = new Error('Requested device not found');
        err.name = 'NotFoundError';
        throw err;
      }
      const track = createMockTrack({
        id: `track-${tracks.length + 1}`,
        deviceId: found.deviceId,
        label: found.label,
      });
      tracks.push(track);
      return createMockStream(track);
    },
  };
}

// ---------------------------------------------------------------------------
// Synthetic 4-Marker Board Image Renderer (for real js-aruco2 tests)
// ---------------------------------------------------------------------------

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
      const y0 = originY + dr * cellPx;
      const x0 = originX + dc * cellPx;
      for (let y = y0; y < y0 + cellPx; y++) {
        for (let x = x0; x < x0 + cellPx; x++) {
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

function renderFullBoardImage(
  board: ArRegistrationBoard,
  options?: {
    boardRotationSteps?: 0 | 1 | 2 | 3;
    mirrorHorizontally?: boolean;
    includeCorners?: Array<'TL' | 'TR' | 'BR' | 'BL'>;
    extraMarkerId?: number;
    cellPx?: number;
  }
): {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  expectedMarkerBounds: Record<string, { minX: number; minY: number; maxX: number; maxY: number }>;
} {
  const cellPx = options?.cellPx ?? 10;
  const rot = options?.boardRotationSteps ?? 0;
  const include = new Set(options?.includeCorners ?? ['TL', 'TR', 'BR', 'BL']);
  const dict = board.dictionary;
  const gridModules = generateMarkerMatrix(dict, board.markers[0].id).totalGridSize;
  const markerPx = gridModules * cellPx;

  const width = 560;
  const height = 560;
  const data = new Uint8ClampedArray(width * height * 4);
  data.fill(255); // Clean white background & quiet zones

  // Base corner slots (TL, TR, BR, BL) in unrotated board view
  const baseSlots: Array<{ x: number; y: number }> = [
    { x: 60, y: 60 },
    { x: width - 60 - markerPx, y: 60 },
    { x: width - 60 - markerPx, y: height - 60 - markerPx },
    { x: 60, y: height - 60 - markerPx },
  ];

  const expectedMarkerBounds: Record<
    string,
    { minX: number; minY: number; maxX: number; maxY: number }
  > = {};

  const cornerNames: Array<'TL' | 'TR' | 'BR' | 'BL'> = ['TL', 'TR', 'BR', 'BL'];
  for (let i = 0; i < 4; i++) {
    const corner = cornerNames[i];
    if (!include.has(corner)) continue;
    const marker = board.markers.find((m) => m.corner === corner)!;
    const mat = generateMarkerMatrix(dict, marker.id).matrix;
    const slot = baseSlots[(i + rot) % 4];
    stampMarker({ width, height, data }, mat, slot.x, slot.y, cellPx, rot);

    const rawMinX = slot.x;
    const rawMaxX = slot.x + markerPx - 1;
    const minY = slot.y;
    const maxY = slot.y + markerPx - 1;
    if (options?.mirrorHorizontally) {
      expectedMarkerBounds[corner] = {
        minX: width - 1 - rawMaxX,
        minY,
        maxX: width - 1 - rawMinX,
        maxY,
      };
    } else {
      expectedMarkerBounds[corner] = { minX: rawMinX, minY, maxX: rawMaxX, maxY };
    }
  }

  if (options?.extraMarkerId != null) {
    const mat = generateMarkerMatrix(dict, options.extraMarkerId).matrix;
    stampMarker(
      { width, height, data },
      mat,
      Math.round((width - markerPx) / 2),
      Math.round((height - markerPx) / 2),
      cellPx,
      0
    );
  }

  if (options?.mirrorHorizontally) {
    return {
      width,
      height,
      data: mirrorRgbaHorizontally(data, width, height),
      expectedMarkerBounds,
    };
  }
  return { width, height, data, expectedMarkerBounds };
}

/**
 * Assert that a marker's four corners trace strictly CLOCKWISE in native
 * camera-image space and match the exact expected visual corner coordinates
 * for the given rotation (0°, 90°, 180°, 270°).
 */
function assertMarkerCornersAndRotation(
  corners: readonly [Point2DPx, Point2DPx, Point2DPx, Point2DPx],
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
  expectedQuarterTurns: 0 | 1 | 2 | 3,
  label: string,
  tolerancePx: number = 3
): void {
  // 1. Strictly clockwise winding in image space (+X right, +Y down)
  let signedArea = 0;
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    signedArea += a.x * b.y - b.x * a.y;
  }
  assert.ok(signedArea > 0, `${label}: marker corners must wind clockwise in image space (area=${signedArea})`);

  // 2. Exact visual corners [TL_img, TR_img, BR_img, BL_img] rotated CW by expectedQuarterTurns
  const visualBox: Point2DPx[] = [
    { x: bounds.minX, y: bounds.minY },
    { x: bounds.maxX, y: bounds.minY },
    { x: bounds.maxX, y: bounds.maxY },
    { x: bounds.minX, y: bounds.maxY },
  ];
  const expectedCorners = [0, 1, 2, 3].map(
    (i) => visualBox[(i + expectedQuarterTurns) % 4]
  );

  for (let i = 0; i < 4; i++) {
    const dx = Math.abs(corners[i].x - expectedCorners[i].x);
    const dy = Math.abs(corners[i].y - expectedCorners[i].y);
    assert.ok(
      dx <= tolerancePx && dy <= tolerancePx,
      `${label}: corner[${i}] mismatch actual=(${corners[i].x},${corners[i].y}) expected=(${expectedCorners[i].x},${expectedCorners[i].y})`
    );
  }
}

function makeSyntheticMarker(
  id: number,
  cx: number,
  cy: number,
  opts?: { size?: number; mirrored?: boolean; rotSteps?: 0 | 1 | 2 | 3 }
): RawDetectedMarker {
  const half = (opts?.size ?? 40) / 2;
  const base: Point2DPx[] = [
    { x: cx - half, y: cy - half },
    { x: cx + half, y: cy - half },
    { x: cx + half, y: cy + half },
    { x: cx - half, y: cy + half },
  ];
  const s = opts?.rotSteps ?? 0;
  const corners = [
    base[s % 4],
    base[(s + 1) % 4],
    base[(s + 2) % 4],
    base[(s + 3) % 4],
  ] as [Point2DPx, Point2DPx, Point2DPx, Point2DPx];

  return {
    id,
    corners,
    hammingDistance: 0,
    mirrored: opts?.mirrored ?? false,
  };
}

// ---------------------------------------------------------------------------
// Test Runner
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
  // -------------------------------------------------------------------------
  // 1. CameraService Lifecycle & Cleanup
  // -------------------------------------------------------------------------

  await testAsync('CameraService starts stream, enumerates devices, updates resolution, and stops cleanly on dispose', async () => {
    const mock = createMockMediaDevices();
    const service = new CameraService({ mediaDevices: mock });
    const statuses: string[] = [];
    service.subscribe((s) => statuses.push(s.status));

    const stream = await service.start();
    assert.ok(stream);
    assert.equal(service.getState().status, 'active');
    assert.equal(service.getState().devices.length, 2);
    assert.equal(service.getState().activeDeviceId, 'cam-overhead');

    service.updateResolution(1920, 1080);
    assert.deepEqual(service.getState().resolution, { width: 1920, height: 1080 });

    service.dispose();
    assert.equal(mock.tracks.length, 1);
    assert.equal(mock.tracks[0].stopCount, 1);
    assert.equal(mock.tracks[0].readyState, 'ended');
    assert.ok(statuses.includes('waiting-for-permission'));
    assert.ok(statuses.includes('active'));
  });

  await testAsync('CameraService switches cameras without leaking previous media tracks', async () => {
    const mock = createMockMediaDevices();
    const service = new CameraService({ mediaDevices: mock });

    await service.start({ deviceId: 'cam-overhead' });
    assert.equal(mock.tracks.length, 1);
    assert.equal(mock.tracks[0].readyState, 'live');

    await service.switchCamera('cam-laptop');
    assert.equal(mock.tracks.length, 2);
    assert.equal(mock.tracks[0].stopCount, 1, 'Previous camera track was leaked!');
    assert.equal(mock.tracks[0].readyState, 'ended');
    assert.equal(mock.tracks[1].readyState, 'live');
    assert.equal(service.getState().activeDeviceId, 'cam-laptop');

    service.stop();
    assert.equal(mock.tracks[1].stopCount, 1);
    assert.equal(mock.tracks[1].readyState, 'ended');
    assert.equal(service.getState().status, 'idle');
    service.dispose();
  });

  await testAsync('CameraService immediately stops orphaned stream if stop() or dispose() runs during pending getUserMedia', async () => {
    let resolveLate!: (s: MediaStream) => void;
    const lateTrack = createMockTrack({
      id: 'late-1',
      deviceId: 'cam-overhead',
      label: 'Overhead',
    });
    const mock = createMockMediaDevices({
      onGetUserMedia: () =>
        new Promise<MediaStream>((resolve) => {
          resolveLate = resolve;
        }),
    });
    const service = new CameraService({ mediaDevices: mock });
    const startPromise = service.start();
    assert.equal(service.getState().status, 'waiting-for-permission');

    service.dispose();
    resolveLate(createMockStream(lateTrack));
    const result = await startPromise;

    assert.equal(result, null);
    assert.equal(lateTrack.stopCount, 1, 'Orphaned pending camera stream was NOT stopped!');
    assert.equal(lateTrack.readyState, 'ended');
  });

  await testAsync('CameraService handles permission denial, unavailable camera, device in use, and disconnection', async () => {
    const unsupported = new CameraService({ mediaDevices: null });
    assert.equal(await unsupported.start(), null);
    assert.equal(unsupported.getState().status, 'unavailable');
    assert.equal(unsupported.getState().error?.code, 'NOT_SUPPORTED');
    unsupported.dispose();

    const denied = new CameraService({
      mediaDevices: createMockMediaDevices({
        onGetUserMedia: async () => {
          const err = new Error('Permission denied');
          err.name = 'NotAllowedError';
          throw err;
        },
      }),
    });
    assert.equal(await denied.start(), null);
    assert.equal(denied.getState().status, 'permission-denied');
    assert.equal(denied.getState().error?.code, 'PERMISSION_DENIED');
    denied.dispose();

    const missing = new CameraService({
      mediaDevices: createMockMediaDevices({ devices: [] }),
    });
    assert.equal(await missing.start(), null);
    assert.equal(missing.getState().status, 'unavailable');
    assert.equal(missing.getState().error?.code, 'DEVICE_NOT_FOUND');
    missing.dispose();

    const busy = new CameraService({
      mediaDevices: createMockMediaDevices({
        onGetUserMedia: async () => {
          const err = new Error('In use');
          err.name = 'NotReadableError';
          throw err;
        },
      }),
    });
    assert.equal(await busy.start(), null);
    assert.equal(busy.getState().status, 'error');
    assert.equal(busy.getState().error?.code, 'DEVICE_IN_USE');
    busy.dispose();

    const discMock = createMockMediaDevices();
    const discSvc = new CameraService({ mediaDevices: discMock });
    await discSvc.start();
    assert.equal(discSvc.getState().status, 'active');
    discMock.tracks[0].triggerEnded();
    assert.equal(discSvc.getState().status, 'disconnected');
    assert.equal(discSvc.getState().error?.code, 'DISCONNECTED');
    discSvc.dispose();
  });

  await testAsync('CameraService retries without ideal resolution on OverconstrainedError for fixed-resolution USB cameras', async () => {
    let calls = 0;
    const track = createMockTrack({
      id: 'fixed-cam',
      deviceId: 'cam-overhead',
      label: 'Fixed Overhead Cam',
      width: 800,
      height: 600,
    });
    const mock = createMockMediaDevices({
      onGetUserMedia: async (constraints) => {
        calls++;
        const video = constraints.video as MediaTrackConstraints;
        if (calls === 1 && video.width) {
          const err = new Error('Unsupported resolution');
          err.name = 'OverconstrainedError';
          throw err;
        }
        return createMockStream(track);
      },
    });
    const svc = new CameraService({ mediaDevices: mock });
    const stream = await svc.start({ deviceId: 'cam-overhead' });
    assert.ok(stream);
    assert.equal(calls, 2);
    assert.equal(svc.getState().status, 'active');
    assert.deepEqual(svc.getState().resolution, { width: 800, height: 600 });
    svc.dispose();
  });

  // -------------------------------------------------------------------------
  // 2. Stage 2A.1 Mirrored Corner Permutation & Pass Selection Unit Tests
  // -------------------------------------------------------------------------

  test('transformMirroredMarkerCorners reflects X and reorders [1, 0, 3, 2] to native [TL, TR, BR, BL]', () => {
    const rawFromMirroredDetector: Point2DPx[] = [
      { x: 10, y: 20 }, // flipped TL (= physical TL -> image TR after reflect)
      { x: 50, y: 20 }, // flipped TR (= physical TR -> image TL after reflect)
      { x: 50, y: 60 }, // flipped BR (= physical BR -> image BL after reflect)
      { x: 10, y: 60 }, // flipped BL (= physical BL -> image BR after reflect)
    ];
    const width = 100;
    const transformed = transformMirroredMarkerCorners(rawFromMirroredDetector, width);
    assert.deepEqual(transformed, [
      { x: 49, y: 20 }, // image TL
      { x: 89, y: 20 }, // image TR
      { x: 89, y: 60 }, // image BR
      { x: 49, y: 60 }, // image BL
    ]);
    assert.equal(extractMarkerRotation(transformed).rotationQuarterTurns, 0);
  });

  test('selectBestDetectionPass prefers pass with more expected IDs, avoids duplicates, and flags equal-strength contradictions', () => {
    const expected = new Set([0, 1, 2, 3]);

    // 1 expected in normal vs 4 expected in mirrored -> mirrored wins cleanly
    const n1 = [makeSyntheticMarker(0, 100, 100, { mirrored: false })];
    const m4 = [
      makeSyntheticMarker(0, 400, 100, { mirrored: true }),
      makeSyntheticMarker(1, 100, 100, { mirrored: true }),
      makeSyntheticMarker(2, 100, 400, { mirrored: true }),
      makeSyntheticMarker(3, 400, 400, { mirrored: true }),
    ];
    const winMirror = selectBestDetectionPass(n1, m4, expected);
    assert.equal(winMirror.passConflict, null);
    assert.equal(winMirror.markers.length, 4);
    assert.ok(winMirror.markers.every((m) => m.mirrored));

    // 3 expected in normal vs 1 expected in mirrored -> normal wins cleanly
    const n3 = [
      makeSyntheticMarker(0, 100, 100, { mirrored: false }),
      makeSyntheticMarker(1, 400, 100, { mirrored: false }),
      makeSyntheticMarker(2, 400, 400, { mirrored: false }),
    ];
    const m1 = [makeSyntheticMarker(3, 100, 400, { mirrored: true })];
    const winNormal = selectBestDetectionPass(n3, m1, expected);
    assert.equal(winNormal.passConflict, null);
    assert.equal(winNormal.markers.length, 3);
    assert.ok(winNormal.markers.every((m) => !m.mirrored));

    // 0 expected in both with unknown markers -> do not duplicate unknowns
    const uNormal = [makeSyntheticMarker(99, 100, 100, { mirrored: false })];
    const uMirror = [makeSyntheticMarker(99, 400, 100, { mirrored: true })];
    const zeroMatch = selectBestDetectionPass(uNormal, uMirror, expected);
    assert.equal(zeroMatch.passConflict, null);
    assert.equal(zeroMatch.markers.length, 1);

    // Equal non-zero expected counts -> genuinely contradictory, report ambiguity
    const n2 = [
      makeSyntheticMarker(0, 100, 100, { mirrored: false }),
      makeSyntheticMarker(1, 400, 100, { mirrored: false }),
    ];
    const m2 = [
      makeSyntheticMarker(2, 100, 400, { mirrored: true }),
      makeSyntheticMarker(3, 400, 400, { mirrored: true }),
    ];
    const tie = selectBestDetectionPass(n2, m2, expected);
    assert.ok(tie.passConflict);
    assert.equal(tie.markers.length, 4);

    // Same ID matched in both normal and mirrored with equal count (1 vs 1)
    const tieSame = selectBestDetectionPass(n1, m1, expected);
    assert.ok(tieSame.passConflict);
  });

  // -------------------------------------------------------------------------
  // 3. Real js-aruco2 Synthetic Board Recognition (Inline & Actual Web Worker)
  // -------------------------------------------------------------------------

  const inlineBackend = createJsArucoInlineBackend(AR);
  const workerBackend = createWorkerDetectorBackend({
    workerFactory: () => createRealWorkerHarness().worker,
  });

  const mipBoard = createRegistrationBoard({
    name: 'Studio MIP Board',
    boardId: 'PB-AR-S2A-MIP1',
    dictionary: 'ARUCO_MIP_36h12',
    paperPresetId: 'A4',
  });
  const d4Board = createRegistrationBoard({
    name: 'Studio 4x4 Board',
    boardId: 'PB-AR-S2A-4X41',
    dictionary: 'ARUCO_4X4_250',
    paperPresetId: 'A4',
  });

  const backends: Array<{ label: string; backend: FrameDetectorBackend }> = [
    { label: 'InlineBackend', backend: inlineBackend },
    { label: 'RealArucoWorker', backend: workerBackend },
  ];

  for (const { label, backend } of backends) {
    for (const board of [mipBoard, d4Board]) {
      await testAsync(
        `[${label}] ${board.dictionary}: normal & mirrored boards across 0°/90°/180°/270° have exact [TL,TR,BR,BL] corners & rotation`,
        async () => {
          for (const rot of [0, 1, 2, 3] as const) {
            // --- Normal feed ---
            const img = renderFullBoardImage(board, { boardRotationSteps: rot });
            const raw = await backend.detectFrame({
              width: img.width,
              height: img.height,
              data: img.data,
              dictionaryId: board.dictionary,
              maxHammingDistance: DEFAULT_MAX_HAMMING_BY_DICTIONARY[board.dictionary],
              expectedIds: board.markers.map((m) => m.id),
              enableMirrorFallback: true,
            });
            assert.equal(raw.error, undefined);
            assert.equal(raw.passConflict ?? null, null);
            assert.equal(raw.markers.length, 4, `${label} ${board.dictionary} normal rot=${rot * 90}°`);
            assert.equal(raw.usedMirrorPass, false);

            const normalResult = matchBoardMarkers({
              board,
              rawMarkers: raw.markers,
              frameWidth: img.width,
              frameHeight: img.height,
              processingMs: raw.processingMs,
              usedMirrorPass: raw.usedMirrorPass,
              passConflict: raw.passConflict,
              stabilityTracker: new BoardDetectionStabilityTracker({ requiredConsecutiveFrames: 1 }),
            });
            assert.equal(normalResult.detectionStatus, 'board-recognised');
            assert.equal(normalResult.orientation.orientationStatus, 'normal');
            assert.equal(normalResult.orientation.isMirrored, false);
            assert.equal(normalResult.orientation.quadWinding, 'cw');

            for (const m of normalResult.detectedMarkers) {
              const expected = board.markers.find((bm) => bm.corner === m.corner)!;
              assert.equal(m.id, expected.id);
              assert.equal(m.rotationQuarterTurns, rot);
              assertMarkerCornersAndRotation(
                m.corners,
                img.expectedMarkerBounds[m.corner],
                rot,
                `${label} ${board.dictionary} normal ${m.corner} rot=${rot * 90}°`
              );
            }

            // --- Horizontally mirrored feed ---
            const mirImg = renderFullBoardImage(board, {
              boardRotationSteps: rot,
              mirrorHorizontally: true,
            });
            const rawMir = await backend.detectFrame({
              width: mirImg.width,
              height: mirImg.height,
              data: mirImg.data,
              dictionaryId: board.dictionary,
              maxHammingDistance: DEFAULT_MAX_HAMMING_BY_DICTIONARY[board.dictionary],
              expectedIds: board.markers.map((m) => m.id),
              enableMirrorFallback: true,
            });
            assert.equal(rawMir.error, undefined);
            assert.equal(rawMir.passConflict ?? null, null);
            assert.equal(rawMir.usedMirrorPass, true);
            assert.equal(rawMir.markers.length, 4, `${label} ${board.dictionary} mirrored rot=${rot * 90}°`);

            const mirResult = matchBoardMarkers({
              board,
              rawMarkers: rawMir.markers,
              frameWidth: mirImg.width,
              frameHeight: mirImg.height,
              processingMs: rawMir.processingMs,
              usedMirrorPass: rawMir.usedMirrorPass,
              passConflict: rawMir.passConflict,
              stabilityTracker: new BoardDetectionStabilityTracker({ requiredConsecutiveFrames: 1 }),
            });
            assert.equal(mirResult.detectionStatus, 'board-recognised');
            assert.equal(mirResult.orientation.orientationStatus, 'mirrored');
            assert.equal(mirResult.orientation.isMirrored, true);
            assert.equal(mirResult.orientation.quadWinding, 'ccw');

            // After horizontal mirror, visual rotation in native camera pixels is (4 - rot) % 4
            const expectedMirRot = ((4 - rot) % 4) as 0 | 1 | 2 | 3;
            for (const m of mirResult.detectedMarkers) {
              assert.equal(m.mirrored, true);
              assert.equal(
                m.rotationQuarterTurns,
                expectedMirRot,
                `${label} ${board.dictionary} mirrored ${m.corner} rot=${rot * 90}° expected visual ${expectedMirRot * 90}° got ${m.rotationDeg.toFixed(1)}°`
              );
              assertMarkerCornersAndRotation(
                m.corners,
                mirImg.expectedMarkerBounds[m.corner],
                expectedMirRot,
                `${label} ${board.dictionary} mirrored ${m.corner} rot=${rot * 90}°`
              );
            }
          }
        }
      );
    }

    await testAsync(
      `[${label}] 1 expected marker in normal pass + 4 in mirrored pass selects mirrored pass cleanly (no duplicate conflict)`,
      async () => {
        const board = mipBoard;
        const cellPx = 10;
        const gridModules = generateMarkerMatrix(board.dictionary, board.markers[0].id).totalGridSize;
        const markerPx = gridModules * cellPx;
        const width = 620;
        const height = 620;
        const data = new Uint8ClampedArray(width * height * 4);
        data.fill(255);

        // Stamp all 4 markers horizontally mirrored at the outer corners
        const mirroredImg = renderFullBoardImage(board, { mirrorHorizontally: true, cellPx });
        for (let y = 0; y < mirroredImg.height; y++) {
          for (let x = 0; x < mirroredImg.width; x++) {
            const srcIdx = (y * mirroredImg.width + x) * 4;
            const dstIdx = ((y + 30) * width + (x + 30)) * 4;
            data[dstIdx] = mirroredImg.data[srcIdx];
            data[dstIdx + 1] = mirroredImg.data[srcIdx + 1];
            data[dstIdx + 2] = mirroredImg.data[srcIdx + 2];
            data[dstIdx + 3] = 255;
          }
        }

        // Also stamp 1 stray unmirrored copy of TL marker right in the center
        const tlMat = generateMarkerMatrix(board.dictionary, board.markers[0].id).matrix;
        stampMarker(
          { width, height, data },
          tlMat,
          Math.round((width - markerPx) / 2),
          Math.round((height - markerPx) / 2),
          cellPx,
          0
        );

        const raw = await backend.detectFrame({
          width,
          height,
          data,
          dictionaryId: board.dictionary,
          maxHammingDistance: DEFAULT_MAX_HAMMING_BY_DICTIONARY[board.dictionary],
          expectedIds: board.markers.map((m) => m.id),
          enableMirrorFallback: true,
        });

        assert.equal(raw.usedMirrorPass, true);
        assert.equal(raw.passConflict ?? null, null);
        // Must pick ONLY the 4-marker mirrored pass (not merge the stray center normal marker!)
        assert.equal(raw.markers.length, 4);
        assert.ok(raw.markers.every((m) => m.mirrored));

        const res = matchBoardMarkers({
          board,
          rawMarkers: raw.markers,
          frameWidth: width,
          frameHeight: height,
          processingMs: raw.processingMs,
          usedMirrorPass: raw.usedMirrorPass,
          passConflict: raw.passConflict,
          stabilityTracker: new BoardDetectionStabilityTracker({ requiredConsecutiveFrames: 1 }),
        });
        assert.equal(res.detectionStatus, 'board-recognised');
        assert.equal(res.orientation.orientationStatus, 'mirrored');
        assert.equal(res.orientation.isMirrored, true);
      }
    );

    await testAsync(
      `[${label}] 2 expected markers normal + 2 different expected markers mirrored reports ambiguity instead of guessing`,
      async () => {
        const board = mipBoard;
        const cellPx = 10;
        const gridModules = generateMarkerMatrix(board.dictionary, board.markers[0].id).totalGridSize;
        const markerPx = gridModules * cellPx;
        const width = 560;
        const height = 560;
        const data = new Uint8ClampedArray(width * height * 4);
        data.fill(255);

        const [tl, tr, br, bl] = board.markers;
        // Normal TL, TR at top
        stampMarker({ width, height, data }, generateMarkerMatrix(board.dictionary, tl.id).matrix, 60, 60, cellPx, 0);
        stampMarker({ width, height, data }, generateMarkerMatrix(board.dictionary, tr.id).matrix, width - 60 - markerPx, 60, cellPx, 0);

        // Mirrored BR, BL at bottom
        const stampMirrored = (id: number, x: number, y: number) => {
          const mat = generateMarkerMatrix(board.dictionary, id).matrix;
          const flipped = mat.map((row) => [...row].reverse());
          stampMarker({ width, height, data }, flipped, x, y, cellPx, 0);
        };
        stampMirrored(br.id, 60, height - 60 - markerPx);
        stampMirrored(bl.id, width - 60 - markerPx, height - 60 - markerPx);

        const raw = await backend.detectFrame({
          width,
          height,
          data,
          dictionaryId: board.dictionary,
          maxHammingDistance: DEFAULT_MAX_HAMMING_BY_DICTIONARY[board.dictionary],
          expectedIds: board.markers.map((m) => m.id),
          enableMirrorFallback: true,
        });

        assert.equal(raw.usedMirrorPass, true);
        assert.ok(raw.passConflict, `${label}: expected passConflict on 2 normal vs 2 mirrored`);

        const res = matchBoardMarkers({
          board,
          rawMarkers: raw.markers,
          frameWidth: width,
          frameHeight: height,
          processingMs: raw.processingMs,
          usedMirrorPass: raw.usedMirrorPass,
          passConflict: raw.passConflict,
          stabilityTracker: new BoardDetectionStabilityTracker({ requiredConsecutiveFrames: 1 }),
        });
        assert.equal(res.detectionStatus, 'board-orientation-ambiguous');
        assert.equal(res.orientation.orientationStatus, 'ambiguous');
      }
    );
  }

  // -------------------------------------------------------------------------
  // 4. Actual Web Worker Lifecycle, Error & Pending-Promise Settlement Tests
  // -------------------------------------------------------------------------

  await testAsync('RealArucoWorker handles init fatal error, runtime crash, and dispose with zero hanging promises', async () => {
    // A. Worker fails to load js-aruco2 (fatal message during init)
    const fatalHarness = createRealWorkerHarness({
      workerScriptOverride: `
        self.postMessage({ type: 'fatal', error: 'Simulated script load failure' });
      `,
    });
    const fatalBackend = createWorkerDetectorBackend({
      workerFactory: () => fatalHarness.worker,
    });
    const fatalImg = renderFullBoardImage(mipBoard);
    const fatalRes = await fatalBackend.detectFrame({
      width: fatalImg.width,
      height: fatalImg.height,
      data: fatalImg.data,
      dictionaryId: 'ARUCO_MIP_36h12',
      maxHammingDistance: 5,
      expectedIds: mipBoard.markers.map((m) => m.id),
      enableMirrorFallback: true,
    });
    assert.ok(fatalRes.error?.includes('Simulated script load failure'));
    assert.equal(fatalRes.markers.length, 0);
    assert.equal(fatalHarness.terminated(), true);
    fatalBackend.dispose();

    // B. Worker crashes mid-session while a detect request is in flight
    let crashRef!: (msg: string) => void;
    const crashBackend = createWorkerDetectorBackend({
      workerFactory: () => {
        const h = createRealWorkerHarness({
          onPostMessage: (msg) => {
            const m = msg as { type?: string };
            if (m.type === 'detect') {
              queueMicrotask(() => crashRef('Simulated worker crash'));
            }
          },
        });
        crashRef = h.emitError;
        return h.worker;
      },
    });
    const crashRes = await crashBackend.detectFrame({
      width: 64,
      height: 64,
      data: new Uint8ClampedArray(64 * 64 * 4).fill(255),
      dictionaryId: 'ARUCO_MIP_36h12',
      maxHammingDistance: 5,
      expectedIds: mipBoard.markers.map((m) => m.id),
      enableMirrorFallback: false,
    });
    assert.ok(crashRes.error?.includes('Simulated worker crash'));
    assert.equal(crashRes.markers.length, 0);
    crashBackend.dispose();

    // C. Backend disposed while a detect request is in flight -> resolves immediately, never hangs
    let disposeTerminated = () => false;
    const disposeBackend = createWorkerDetectorBackend({
      workerFactory: () => {
        const h = createRealWorkerHarness();
        disposeTerminated = h.terminated;
        return h.worker;
      },
    });
    // Warm up init first so the next call enters pending map
    await disposeBackend.detectFrame({
      width: 64,
      height: 64,
      data: new Uint8ClampedArray(64 * 64 * 4).fill(255),
      dictionaryId: 'ARUCO_MIP_36h12',
      maxHammingDistance: 5,
      expectedIds: mipBoard.markers.map((m) => m.id),
      enableMirrorFallback: false,
    });
    const inFlightPromise = disposeBackend.detectFrame({
      width: 64,
      height: 64,
      data: new Uint8ClampedArray(64 * 64 * 4).fill(255),
      dictionaryId: 'ARUCO_MIP_36h12',
      maxHammingDistance: 5,
      expectedIds: mipBoard.markers.map((m) => m.id),
      enableMirrorFallback: false,
    });
    disposeBackend.dispose();
    const afterDispose = await inFlightPromise;
    assert.equal(afterDispose.markers.length, 0);
    assert.equal(disposeTerminated(), true);

    // D. Post-dispose detectFrame returns immediately without hanging
    const postDispose = await disposeBackend.detectFrame({
      width: 64,
      height: 64,
      data: new Uint8ClampedArray(64 * 64 * 4).fill(255),
      dictionaryId: 'ARUCO_MIP_36h12',
      maxHammingDistance: 5,
      expectedIds: mipBoard.markers.map((m) => m.id),
      enableMirrorFallback: false,
    });
    assert.equal(postDispose.markers.length, 0);
  });

  // -------------------------------------------------------------------------
  // 5. Partial / Wrong Board / Order Independence / Ambiguity / Stability
  // -------------------------------------------------------------------------

  await testAsync('Real js-aruco2 reports three-of-four and unknown markers accurately on partial/mixed boards', async () => {
    const img = renderFullBoardImage(mipBoard, {
      includeCorners: ['TL', 'TR', 'BL'],
      extraMarkerId: 99,
    });
    const raw = await inlineBackend.detectFrame({
      width: img.width,
      height: img.height,
      data: img.data,
      dictionaryId: mipBoard.dictionary,
      maxHammingDistance: DEFAULT_MAX_HAMMING_BY_DICTIONARY[mipBoard.dictionary],
      expectedIds: mipBoard.markers.map((m) => m.id),
      enableMirrorFallback: false,
    });

    const tracker = new BoardDetectionStabilityTracker({ requiredConsecutiveFrames: 3 });
    const res = matchBoardMarkers({
      board: mipBoard,
      rawMarkers: raw.markers,
      frameWidth: img.width,
      frameHeight: img.height,
      processingMs: raw.processingMs,
      usedMirrorPass: false,
      stabilityTracker: tracker,
    });

    assert.equal(res.detectionStatus, 'three-of-four');
    assert.equal(res.detectedMarkers.length, 3);
    assert.equal(res.missingMarkers.length, 1);
    assert.equal(res.missingMarkers[0].corner, 'BR');
    assert.equal(res.missingMarkers[0].id, mipBoard.markers[2].id);
    assert.equal(res.unknownMarkers.length, 1);
    assert.equal(res.unknownMarkers[0].id, 99);
  });

  await testAsync('Four valid markers from a DIFFERENT board are strictly rejected as board-not-recognised', async () => {
    const wrongBoard = createRegistrationBoard(
      {
        name: 'Other Board',
        boardId: 'PB-AR-OTHER-9999',
        dictionary: 'ARUCO_MIP_36h12',
        paperPresetId: 'A4',
      },
      [mipBoard]
    );
    const img = renderFullBoardImage(wrongBoard);
    const raw = await inlineBackend.detectFrame({
      width: img.width,
      height: img.height,
      data: img.data,
      dictionaryId: mipBoard.dictionary,
      maxHammingDistance: DEFAULT_MAX_HAMMING_BY_DICTIONARY[mipBoard.dictionary],
      expectedIds: mipBoard.markers.map((m) => m.id),
      enableMirrorFallback: false,
    });
    assert.equal(raw.markers.length, 4);

    const tracker = new BoardDetectionStabilityTracker({ requiredConsecutiveFrames: 1 });
    const res = matchBoardMarkers({
      board: mipBoard,
      rawMarkers: raw.markers,
      frameWidth: img.width,
      frameHeight: img.height,
      processingMs: raw.processingMs,
      usedMirrorPass: false,
      stabilityTracker: tracker,
    });

    assert.equal(res.detectionStatus, 'board-not-recognised');
    assert.equal(res.detectedMarkers.length, 0);
    assert.equal(res.missingMarkers.length, 4);
    assert.equal(res.unknownMarkers.length, 4);
  });

  test('Board corner matching uses saved marker IDs, never detection array order', () => {
    const [tl, tr, br, bl] = mipBoard.markers;
    const shuffled: RawDetectedMarker[] = [
      makeSyntheticMarker(br.id, 400, 400),
      makeSyntheticMarker(tl.id, 100, 100),
      makeSyntheticMarker(bl.id, 100, 400),
      makeSyntheticMarker(tr.id, 400, 100),
    ];

    const tracker = new BoardDetectionStabilityTracker({ requiredConsecutiveFrames: 1 });
    const res = matchBoardMarkers({
      board: mipBoard,
      rawMarkers: shuffled,
      frameWidth: 600,
      frameHeight: 600,
      processingMs: 1,
      usedMirrorPass: false,
      stabilityTracker: tracker,
    });

    assert.equal(res.detectionStatus, 'board-recognised');
    assert.deepEqual(
      res.detectedMarkers.map((m) => `${m.corner}:${m.id}`),
      [`TL:${tl.id}`, `TR:${tr.id}`, `BR:${br.id}`, `BL:${bl.id}`]
    );
  });

  test('extractMarkerRotation reports exact 0°, 90°, 180°, 270° angles', () => {
    for (const step of [0, 1, 2, 3] as const) {
      const m = makeSyntheticMarker(0, 100, 100, { rotSteps: step });
      const rot = extractMarkerRotation(m.corners);
      assert.equal(rot.rotationQuarterTurns, step);
      assert.ok(Math.abs(rot.rotationDeg - step * 90) < 0.01);
    }
  });

  test('Orientation check flags crossed/bowtie, collinear, duplicate-ID, mixed-mirror, and winding-mismatch layouts as ambiguous', () => {
    const [tl, tr, br, bl] = mipBoard.markers;
    const makeTracker = () => new BoardDetectionStabilityTracker({ requiredConsecutiveFrames: 1 });

    const bowtie = matchBoardMarkers({
      board: mipBoard,
      rawMarkers: [
        makeSyntheticMarker(tl.id, 100, 100),
        makeSyntheticMarker(tr.id, 400, 100),
        makeSyntheticMarker(bl.id, 400, 400),
        makeSyntheticMarker(br.id, 100, 400),
      ],
      frameWidth: 600,
      frameHeight: 600,
      processingMs: 1,
      usedMirrorPass: false,
      stabilityTracker: makeTracker(),
    });
    assert.equal(bowtie.detectionStatus, 'board-orientation-ambiguous');
    assert.equal(bowtie.orientation.orientationStatus, 'ambiguous');

    const collinear = matchBoardMarkers({
      board: mipBoard,
      rawMarkers: [
        makeSyntheticMarker(tl.id, 100, 200),
        makeSyntheticMarker(tr.id, 200, 200),
        makeSyntheticMarker(br.id, 300, 200),
        makeSyntheticMarker(bl.id, 400, 200),
      ],
      frameWidth: 600,
      frameHeight: 600,
      processingMs: 1,
      usedMirrorPass: false,
      stabilityTracker: makeTracker(),
    });
    assert.equal(collinear.detectionStatus, 'board-orientation-ambiguous');

    const dup = matchBoardMarkers({
      board: mipBoard,
      rawMarkers: [
        makeSyntheticMarker(tl.id, 100, 100),
        makeSyntheticMarker(tl.id, 180, 120),
        makeSyntheticMarker(tr.id, 400, 100),
        makeSyntheticMarker(br.id, 400, 400),
        makeSyntheticMarker(bl.id, 100, 400),
      ],
      frameWidth: 600,
      frameHeight: 600,
      processingMs: 1,
      usedMirrorPass: false,
      stabilityTracker: makeTracker(),
    });
    assert.equal(dup.detectionStatus, 'board-orientation-ambiguous');

    const mixed = matchBoardMarkers({
      board: mipBoard,
      rawMarkers: [
        makeSyntheticMarker(tl.id, 100, 100, { mirrored: false }),
        makeSyntheticMarker(tr.id, 400, 100, { mirrored: true }),
        makeSyntheticMarker(br.id, 400, 400, { mirrored: false }),
        makeSyntheticMarker(bl.id, 100, 400, { mirrored: false }),
      ],
      frameWidth: 600,
      frameHeight: 600,
      processingMs: 1,
      usedMirrorPass: true,
      stabilityTracker: makeTracker(),
    });
    assert.equal(mixed.detectionStatus, 'board-orientation-ambiguous');

    const windingMismatch = matchBoardMarkers({
      board: mipBoard,
      rawMarkers: [
        makeSyntheticMarker(tl.id, 400, 100, { mirrored: false }),
        makeSyntheticMarker(tr.id, 100, 100, { mirrored: false }),
        makeSyntheticMarker(br.id, 100, 400, { mirrored: false }),
        makeSyntheticMarker(bl.id, 400, 400, { mirrored: false }),
      ],
      frameWidth: 600,
      frameHeight: 600,
      processingMs: 1,
      usedMirrorPass: false,
      stabilityTracker: makeTracker(),
    });
    assert.equal(windingMismatch.detectionStatus, 'board-orientation-ambiguous');

    assert.equal(
      analyzeBoardOrientation({ matchedByCorner: {}, hasDuplicateConflict: false }).orientationStatus,
      'incomplete'
    );
  });

  test('Stability tracker requires consecutive frames, holds through brief flicker, and drops on sustained disappearance', () => {
    const tracker = new BoardDetectionStabilityTracker({
      requiredConsecutiveFrames: 4,
      maxMissedFramesBeforeLost: 3,
      windowSize: 6,
    });

    let out = tracker.update('four-detected', '2026-12-27T02:00:00Z');
    assert.equal(out.effectiveStatus, 'four-detected');
    assert.equal(out.snapshot.isStable, false);
    assert.equal(out.snapshot.stabilityState, 'acquiring');

    out = tracker.update('three-of-four', '2026-12-27T02:00:01Z');
    assert.equal(out.effectiveStatus, 'three-of-four');
    assert.equal(out.snapshot.consecutiveValidFrames, 0);

    for (let i = 0; i < 3; i++) {
      out = tracker.update('four-detected', `2026-12-27T02:00:0${i + 2}Z`);
      assert.equal(out.effectiveStatus, 'four-detected');
      assert.equal(out.snapshot.isStable, false);
    }
    out = tracker.update('four-detected', '2026-12-27T02:00:05Z');
    assert.equal(out.effectiveStatus, 'board-recognised');
    assert.equal(out.snapshot.isStable, true);
    assert.equal(out.snapshot.stabilityState, 'stable');

    out = tracker.update('three-of-four', '2026-12-27T02:00:06Z');
    assert.equal(out.effectiveStatus, 'board-recognised');
    assert.equal(out.snapshot.stabilityState, 'holding');
    out = tracker.update('three-of-four', '2026-12-27T02:00:07Z');
    assert.equal(out.effectiveStatus, 'board-recognised');
    assert.equal(out.snapshot.stabilityState, 'holding');

    out = tracker.update('three-of-four', '2026-12-27T02:00:08Z');
    assert.equal(out.effectiveStatus, 'three-of-four');
    assert.equal(out.snapshot.isStable, false);
    assert.equal(out.snapshot.stabilityState, 'lost');

    for (let i = 0; i < 4; i++) {
      tracker.update('four-detected', `2026-12-27T02:00:1${i}Z`);
    }
    out = tracker.update('board-orientation-ambiguous', '2026-12-27T02:00:14Z');
    assert.equal(out.effectiveStatus, 'board-orientation-ambiguous');
    assert.equal(out.snapshot.isStable, false);
  });

  test('Switching between registration boards resets stability and updates expected marker IDs/dictionary', () => {
    const tracker = new BoardDetectionStabilityTracker({ requiredConsecutiveFrames: 2 });
    const [tl, tr, br, bl] = mipBoard.markers;
    const validMipRaw: RawDetectedMarker[] = [
      makeSyntheticMarker(tl.id, 100, 100),
      makeSyntheticMarker(tr.id, 400, 100),
      makeSyntheticMarker(br.id, 400, 400),
      makeSyntheticMarker(bl.id, 100, 400),
    ];

    matchBoardMarkers({
      board: mipBoard,
      rawMarkers: validMipRaw,
      frameWidth: 600,
      frameHeight: 600,
      processingMs: 1,
      usedMirrorPass: false,
      stabilityTracker: tracker,
    });
    const locked = matchBoardMarkers({
      board: mipBoard,
      rawMarkers: validMipRaw,
      frameWidth: 600,
      frameHeight: 600,
      processingMs: 1,
      usedMirrorPass: false,
      stabilityTracker: tracker,
    });
    assert.equal(locked.detectionStatus, 'board-recognised');

    const secondBoard = createRegistrationBoard(
      { name: 'Second MIP Board', dictionary: 'ARUCO_MIP_36h12', paperPresetId: 'A4' },
      [mipBoard]
    );
    tracker.reset();
    const afterSwitch = matchBoardMarkers({
      board: secondBoard,
      rawMarkers: validMipRaw,
      frameWidth: 600,
      frameHeight: 600,
      processingMs: 1,
      usedMirrorPass: false,
      stabilityTracker: tracker,
    });
    assert.equal(afterSwitch.boardId, secondBoard.boardId);
    assert.equal(afterSwitch.detectionStatus, 'board-not-recognised');
    assert.equal(afterSwitch.stability.isStable, false);
  });

  test('ArBoardDetectionController cleans up requestAnimationFrame loop on stop/dispose and supports pause/resume/setBoard', () => {
    let nextId = 1;
    const scheduled = new Map<number, (ts: number) => void>();
    const cancelled: number[] = [];

    const stubBackend: FrameDetectorBackend = {
      detectFrame: () => ({ markers: [], usedMirrorPass: false, passConflict: null, processingMs: 0 }),
      dispose: () => {},
    };

    const controller = new ArBoardDetectionController({
      board: mipBoard,
      backend: stubBackend,
      callbacks: { onResult: () => {} },
      requestFrame: (cb) => {
        const id = nextId++;
        scheduled.set(id, cb);
        return id;
      },
      cancelFrame: (id) => {
        cancelled.push(id);
        scheduled.delete(id);
      },
    });

    const fakeVideo = { readyState: 0, videoWidth: 0, videoHeight: 0 } as HTMLVideoElement;
    controller.start(fakeVideo);
    assert.equal(controller.isRunning(), true);
    assert.equal(scheduled.size, 1);

    controller.pause();
    assert.equal(controller.isPaused(), true);
    controller.resume();
    assert.equal(controller.isPaused(), false);

    controller.setBoard(d4Board);
    controller.updateConfig({
      targetFps: 15,
      stability: { requiredConsecutiveFrames: 6, maxMissedFramesBeforeLost: 4, windowSize: 10 },
    });
    assert.equal(controller.getConfig().targetFps, 15);
    assert.equal(controller.getConfig().stability.requiredConsecutiveFrames, 6);

    controller.stop();
    assert.equal(controller.isRunning(), false);
    assert.equal(scheduled.size, 0, 'Active animation frame was not cancelled on stop()');
    assert.equal(cancelled.length, 1);

    controller.dispose();
    controller.start(fakeVideo);
    assert.equal(controller.isRunning(), false, 'Disposed controller must not restart');
  });

  test('js-aruco2 ARUCO_4X4_250 registration is strictly bounded to 250 IDs (0–249)', () => {
    assert.equal(AR.DICTIONARIES.ARUCO_4X4_250.codeList.length, 250);
    assert.equal(AR.DICTIONARIES.ARUCO_MIP_36h12.codeList.length, 250);
  });

  inlineBackend.dispose();
  workerBackend.dispose();

  console.log(
    `\nTotal Stage 2A.1 passed: ${syncPassed + asyncPassed} (${syncPassed} sync, ${asyncPassed} async)`
  );
  console.log(
    'Categories: CameraService mocks + Inline js-aruco2 tests + Real arucoWorker.js VM execution tests + Unit tests.'
  );
  console.log(
    'Note: Automated tests do NOT prove real physical overhead camera, lighting, glare, or printed-paper performance.'
  );
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
