/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Stage 2A Automated Verification Suite:
 *   - CameraService lifecycle, errors, disconnection, race cleanup, zero track leaks
 *   - Real js-aruco2 AR.Detector synthetic 4-marker board images (both dictionaries)
 *   - Rotation (0°, 90°, 180°, 270°) & horizontally mirrored overhead camera feeds
 *   - Saved board matching by marker ID (never detection order)
 *   - Unknown marker rejection & missing marker reporting
 *   - Orientation ambiguity detection (crossed/collinear/duplicate/winding mismatch)
 *   - Detection stability hysteresis & configurable thresholds
 *   - Switching registration boards & detection loop cleanup
 *
 * NOTE: Synthetic images verify software logic and js-aruco2 compatibility.
 * They do NOT prove actual physical overhead camera/lighting/lens performance.
 *
 * Run with: npx tsx scripts/test-ar-stage2a.ts
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  ArBoardDetectionController,
  BoardDetectionStabilityTracker,
  CameraService,
  DEFAULT_MAX_HAMMING_BY_DICTIONARY,
  analyzeBoardOrientation,
  createJsArucoInlineBackend,
  createRegistrationBoard,
  extractMarkerRotation,
  generateMarkerMatrix,
  matchBoardMarkers,
  mirrorRgbaHorizontally,
} from '../src/ar';
import type { MediaDevicesLike } from '../src/ar/cameraService';
import type {
  FrameDetectorBackend,
  Point2DPx,
  RawDetectedMarker,
} from '../src/ar/cameraTypes';
import type { ArRegistrationBoard } from '../src/ar/types';

const require = createRequire(import.meta.url);
const { AR } = require('../node_modules/js-aruco2/src/aruco.js');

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
): { width: number; height: number; data: Uint8ClampedArray } {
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

  const cornerNames: Array<'TL' | 'TR' | 'BR' | 'BL'> = ['TL', 'TR', 'BR', 'BL'];
  for (let i = 0; i < 4; i++) {
    const corner = cornerNames[i];
    if (!include.has(corner)) continue;
    const marker = board.markers.find((m) => m.corner === corner)!;
    const mat = generateMarkerMatrix(dict, marker.id).matrix;
    const slot = baseSlots[(i + rot) % 4];
    stampMarker({ width, height, data }, mat, slot.x, slot.y, cellPx, rot);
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
    };
  }
  return { width, height, data };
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

    // User leaves screen before permission dialog finishes
    service.dispose();
    resolveLate(createMockStream(lateTrack));
    const result = await startPromise;

    assert.equal(result, null);
    assert.equal(lateTrack.stopCount, 1, 'Orphaned pending camera stream was NOT stopped!');
    assert.equal(lateTrack.readyState, 'ended');
  });

  await testAsync('CameraService handles permission denial, unavailable camera, device in use, and disconnection', async () => {
    // Unsupported browser / insecure context
    const unsupported = new CameraService({ mediaDevices: null });
    assert.equal(await unsupported.start(), null);
    assert.equal(unsupported.getState().status, 'unavailable');
    assert.equal(unsupported.getState().error?.code, 'NOT_SUPPORTED');
    unsupported.dispose();

    // Permission denied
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

    // Device not found
    const missing = new CameraService({
      mediaDevices: createMockMediaDevices({ devices: [] }),
    });
    assert.equal(await missing.start(), null);
    assert.equal(missing.getState().status, 'unavailable');
    assert.equal(missing.getState().error?.code, 'DEVICE_NOT_FOUND');
    missing.dispose();

    // Device in use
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

    // Disconnection via track ended event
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
  // 2. Real js-aruco2 Synthetic Board Recognition (Both Dictionaries, Rotated, Mirrored)
  // -------------------------------------------------------------------------

  const backend = createJsArucoInlineBackend(AR);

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

  for (const board of [mipBoard, d4Board]) {
    await testAsync(
      `Real js-aruco2 recognises full ${board.dictionary} board across 0°/90°/180°/270° rotations and horizontally mirrored feed`,
      async () => {
        for (const rot of [0, 1, 2, 3] as const) {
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
          assert.equal(raw.markers.length, 4, `${board.dictionary} rot=${rot * 90}° expected 4 markers`);
          assert.equal(raw.usedMirrorPass, false, 'Normal view should skip mirror fallback pass');

          const tracker = new BoardDetectionStabilityTracker({ requiredConsecutiveFrames: 1 });
          const result = matchBoardMarkers({
            board,
            rawMarkers: raw.markers,
            frameWidth: img.width,
            frameHeight: img.height,
            processingMs: raw.processingMs,
            usedMirrorPass: raw.usedMirrorPass,
            stabilityTracker: tracker,
          });

          assert.equal(result.detectionStatus, 'board-recognised');
          assert.equal(result.orientation.orientationStatus, 'normal');
          assert.equal(result.orientation.isMirrored, false);
          assert.equal(result.orientation.quadWinding, 'cw');
          assert.equal(result.missingMarkers.length, 0);
          assert.equal(result.unknownMarkers.length, 0);

          // Corners must always map by saved marker ID -> semantic corner
          for (const m of result.detectedMarkers) {
            const expected = board.markers.find((bm) => bm.corner === m.corner)!;
            assert.equal(m.id, expected.id);
            assert.equal(m.rotationQuarterTurns, rot);
          }
        }

        // Mirrored overhead webcam feed check
        const mirroredImg = renderFullBoardImage(board, { mirrorHorizontally: true });
        const rawMir = await backend.detectFrame({
          width: mirroredImg.width,
          height: mirroredImg.height,
          data: mirroredImg.data,
          dictionaryId: board.dictionary,
          maxHammingDistance: DEFAULT_MAX_HAMMING_BY_DICTIONARY[board.dictionary],
          expectedIds: board.markers.map((m) => m.id),
          enableMirrorFallback: true,
        });
        assert.equal(rawMir.usedMirrorPass, true);
        assert.equal(rawMir.markers.length, 4);

        const tracker = new BoardDetectionStabilityTracker({ requiredConsecutiveFrames: 1 });
        const mirResult = matchBoardMarkers({
          board,
          rawMarkers: rawMir.markers,
          frameWidth: mirroredImg.width,
          frameHeight: mirroredImg.height,
          processingMs: rawMir.processingMs,
          usedMirrorPass: rawMir.usedMirrorPass,
          stabilityTracker: tracker,
        });
        assert.equal(mirResult.detectionStatus, 'board-recognised');
        assert.equal(mirResult.orientation.orientationStatus, 'mirrored');
        assert.equal(mirResult.orientation.isMirrored, true);
        assert.equal(mirResult.orientation.quadWinding, 'ccw');
      }
    );
  }

  await testAsync('Real js-aruco2 reports three-of-four and unknown markers accurately on partial/mixed boards', async () => {
    const img = renderFullBoardImage(mipBoard, {
      includeCorners: ['TL', 'TR', 'BL'],
      extraMarkerId: 99,
    });
    const raw = await backend.detectFrame({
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
    const raw = await backend.detectFrame({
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

  // -------------------------------------------------------------------------
  // 3. Matching Order Independence & Orientation Ambiguity Guards
  // -------------------------------------------------------------------------

  test('Board corner matching uses saved marker IDs, never detection array order', () => {
    const [tl, tr, br, bl] = mipBoard.markers;
    // Deliberately shuffle raw detection order: [BR, TL, BL, TR]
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

    // Crossed bowtie (BR and BL swapped physically)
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

    // Collinear markers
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

    // Duplicate competing ID detection
    const dup = matchBoardMarkers({
      board: mipBoard,
      rawMarkers: [
        makeSyntheticMarker(tl.id, 100, 100),
        makeSyntheticMarker(tl.id, 180, 120), // duplicate TL elsewhere!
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

    // Mixed mirrored + unmirrored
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

    // Unmirrored markers placed in CCW order (contradicts marker handedness)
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

    // Sanity check direct helper on missing corner
    assert.equal(
      analyzeBoardOrientation({ matchedByCorner: {}, hasDuplicateConflict: false }).orientationStatus,
      'incomplete'
    );
  });

  // -------------------------------------------------------------------------
  // 4. Detection Stability Hysteresis Across Frames
  // -------------------------------------------------------------------------

  test('Stability tracker requires consecutive frames, holds through brief flicker, and drops on sustained disappearance', () => {
    const tracker = new BoardDetectionStabilityTracker({
      requiredConsecutiveFrames: 4,
      maxMissedFramesBeforeLost: 3,
      windowSize: 6,
    });

    // Single valid frame must NOT immediately recognise
    let out = tracker.update('four-detected', '2026-12-27T02:00:00Z');
    assert.equal(out.effectiveStatus, 'four-detected');
    assert.equal(out.snapshot.isStable, false);
    assert.equal(out.snapshot.stabilityState, 'acquiring');

    // Intermittent false detection resets counter
    out = tracker.update('three-of-four', '2026-12-27T02:00:01Z');
    assert.equal(out.effectiveStatus, 'three-of-four');
    assert.equal(out.snapshot.consecutiveValidFrames, 0);

    // Reach threshold: 4 consecutive valid frames
    for (let i = 0; i < 3; i++) {
      out = tracker.update('four-detected', `2026-12-27T02:00:0${i + 2}Z`);
      assert.equal(out.effectiveStatus, 'four-detected');
      assert.equal(out.snapshot.isStable, false);
    }
    out = tracker.update('four-detected', '2026-12-27T02:00:05Z');
    assert.equal(out.effectiveStatus, 'board-recognised');
    assert.equal(out.snapshot.isStable, true);
    assert.equal(out.snapshot.stabilityState, 'stable');

    // 2 missed frames stay in hysteresis holding lock (avoids flickering)
    out = tracker.update('three-of-four', '2026-12-27T02:00:06Z');
    assert.equal(out.effectiveStatus, 'board-recognised');
    assert.equal(out.snapshot.stabilityState, 'holding');
    out = tracker.update('three-of-four', '2026-12-27T02:00:07Z');
    assert.equal(out.effectiveStatus, 'board-recognised');
    assert.equal(out.snapshot.stabilityState, 'holding');

    // 3rd consecutive missed frame loses lock cleanly
    out = tracker.update('three-of-four', '2026-12-27T02:00:08Z');
    assert.equal(out.effectiveStatus, 'three-of-four');
    assert.equal(out.snapshot.isStable, false);
    assert.equal(out.snapshot.stabilityState, 'lost');

    // Re-lock and verify ambiguous orientation breaks lock immediately
    for (let i = 0; i < 4; i++) {
      tracker.update('four-detected', `2026-12-27T02:00:1${i}Z`);
    }
    out = tracker.update('board-orientation-ambiguous', '2026-12-27T02:00:14Z');
    assert.equal(out.effectiveStatus, 'board-orientation-ambiguous');
    assert.equal(out.snapshot.isStable, false);
  });

  // -------------------------------------------------------------------------
  // 5. Switching Boards & Detection Loop Cleanup
  // -------------------------------------------------------------------------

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

    // Switch to a different board -> stability must reset and old markers must be rejected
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
      detectFrame: () => ({ markers: [], usedMirrorPass: false, processingMs: 0 }),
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
    controller.updateConfig({ targetFps: 15, stability: { requiredConsecutiveFrames: 6, maxMissedFramesBeforeLost: 4, windowSize: 10 } });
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

  // Ensure ARUCO_4X4_250 dictionary strictly contains 250 codes (not 1000)
  test('js-aruco2 ARUCO_4X4_250 registration is strictly bounded to 250 IDs (0–249)', () => {
    assert.equal(AR.DICTIONARIES.ARUCO_4X4_250.codeList.length, 250);
    assert.equal(AR.DICTIONARIES.ARUCO_MIP_36h12.codeList.length, 250);
  });

  backend.dispose();

  console.log(
    `\nTotal Stage 2A passed: ${syncPassed + asyncPassed} (${syncPassed} sync, ${asyncPassed} async)`
  );
  console.log(
    'Categories: CameraService mock lifecycle tests + Synthetic js-aruco2 image detection tests + Stability/orientation unit tests.'
  );
  console.log(
    'Note: Automated tests do NOT prove real physical overhead camera, lighting, glare, or printed-paper performance.'
  );
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
