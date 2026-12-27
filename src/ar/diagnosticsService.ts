/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Stage 2A.2 AR Detection Diagnostics Recorder & Report Builder.
 *
 * Collects actual measured detection frames from the existing Stage 2A/2A.1
 * pipeline without restarting the camera, creating a second detector, storing
 * image/video data, or triggering React re-renders per frame.
 */

import {
  BoardDetectionResult,
  DetectionPassSelection,
  Point2DPx,
} from './cameraTypes';
import {
  DIAGNOSTIC_CORNER_ORDER,
  DIAGNOSTIC_SCHEMA_VERSION,
  DiagnosticAnnotation,
  DiagnosticApplicationMetadata,
  DiagnosticBoardCenterMovement,
  DiagnosticBoardReport,
  DiagnosticCameraInitError,
  DiagnosticCameraMetadataInput,
  DiagnosticCameraReport,
  DiagnosticCornerStdDev,
  DiagnosticErrorEntry,
  DiagnosticFrameRecord,
  DiagnosticLatencyStats,
  DiagnosticLiveSummary,
  DiagnosticMarkerStats,
  DiagnosticRecordedMarker,
  DiagnosticRecordingConfig,
  DiagnosticRecordingState,
  DiagnosticReport,
  DiagnosticStopReason,
  DiagnosticSummaryStats,
  DiagnosticTestLabel,
} from './diagnosticsTypes';
import { ArRegistrationBoard, MarkerCornerId } from './types';

export const DEFAULT_DIAGNOSTIC_RECORDING_CONFIG: Readonly<DiagnosticRecordingConfig> = {
  maxFrames: 1800, // ~3 min at 10 FPS or ~90 s at 20 FPS
  maxDurationMs: 5 * 60 * 1000, // 5 minutes
  uiUpdateIntervalMs: 250,
};

const APP_NAME = 'Paint Breakdown Studio';
const APP_STAGE = 'Stage 2A.2 (Fixed Overhead Camera & ArUco Detection Diagnostics)';
const DEFAULT_APP_VERSION = '0.0.0';

// ---------------------------------------------------------------------------
// Utility Helpers
// ---------------------------------------------------------------------------

function roundTo(value: number, decimals: number = 3): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

function dist2D(a: Point2DPx, b: Point2DPx): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Compute linear-interpolated percentile `p` in [0, 100] from a sorted numeric array.
 */
export function computePercentile(sortedValues: readonly number[], p: number): number | null {
  if (sortedValues.length === 0) return null;
  if (sortedValues.length === 1) return sortedValues[0];
  const clampedP = Math.max(0, Math.min(100, p));
  const rank = (clampedP / 100) * (sortedValues.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  if (low === high) return sortedValues[low];
  const weight = rank - low;
  return sortedValues[low] * (1 - weight) + sortedValues[high] * weight;
}

/**
 * Non-reversible deterministic short hash so exported diagnostic reports never expose
 * raw browser camera deviceIds.
 */
export function anonymizeDeviceId(deviceId: string | null | undefined): string | null {
  if (!deviceId || !deviceId.trim()) return null;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  const input = deviceId.trim();
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const part2 = (h2 >>> 0).toString(16).padStart(4, '0').slice(0, 4);
  return `cam-${part1}${part2}`;
}

export function generateDiagnosticSessionId(now: Date = new Date()): string {
  const stamp = now.toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const rand = Math.random().toString(36).slice(2, 8);
  return `diag-${stamp}-${rand}`;
}

/**
 * Filename format: `ar-board-diagnostic-YYYY-MM-DD-HH-mm-ss.{json|csv}`
 */
export function buildDiagnosticFilename(
  date: Date = new Date(),
  extension: 'json' | 'csv' = 'json'
): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const yyyy = date.getFullYear();
  const mm = pad(date.getMonth() + 1);
  const dd = pad(date.getDate());
  const hh = pad(date.getHours());
  const min = pad(date.getMinutes());
  const ss = pad(date.getSeconds());
  return `ar-board-diagnostic-${yyyy}-${mm}-${dd}-${hh}-${min}-${ss}.${extension}`;
}

function getDefaultApplicationMetadata(): DiagnosticApplicationMetadata {
  const metaEnv = (
    typeof import.meta !== 'undefined'
      ? (import.meta as unknown as { env?: Record<string, unknown> }).env
      : undefined
  );

  const envCommit =
    metaEnv && typeof metaEnv.VITE_GIT_COMMIT === 'string' && metaEnv.VITE_GIT_COMMIT.trim()
      ? metaEnv.VITE_GIT_COMMIT.trim()
      : null;

  const envVersion =
    metaEnv && typeof metaEnv.VITE_APP_VERSION === 'string' && metaEnv.VITE_APP_VERSION.trim()
      ? metaEnv.VITE_APP_VERSION.trim()
      : DEFAULT_APP_VERSION;

  const userAgent =
    typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string'
      ? navigator.userAgent
      : null;

  return {
    name: APP_NAME,
    version: envVersion,
    gitCommit: envCommit,
    gitCommitNote: envCommit
      ? 'Provided via VITE_GIT_COMMIT build environment variable.'
      : 'Git commit SHA is unavailable in this build environment.',
    userAgent,
    stage: APP_STAGE,
  };
}

function cloneCorners(
  corners: readonly [Point2DPx, Point2DPx, Point2DPx, Point2DPx]
): [Point2DPx, Point2DPx, Point2DPx, Point2DPx] {
  return [
    { x: roundTo(corners[0].x, 3), y: roundTo(corners[0].y, 3) },
    { x: roundTo(corners[1].x, 3), y: roundTo(corners[1].y, 3) },
    { x: roundTo(corners[2].x, 3), y: roundTo(corners[2].y, 3) },
    { x: roundTo(corners[3].x, 3), y: roundTo(corners[3].y, 3) },
  ];
}

function resolveSelectedPass(result: BoardDetectionResult): DetectionPassSelection | null {
  if (
    result.selectedPass === 'normal' ||
    result.selectedPass === 'mirrored' ||
    result.selectedPass === 'conflict' ||
    result.selectedPass === 'none'
  ) {
    return result.selectedPass;
  }
  if (result.passConflict) return 'conflict';
  const allMarkers = [...result.detectedMarkers, ...result.unknownMarkers];
  if (allMarkers.length === 0) return 'none';
  if (allMarkers.every((m) => m.mirrored)) return 'mirrored';
  if (allMarkers.every((m) => !m.mirrored)) return 'normal';
  return 'conflict';
}

function computeRotationInvariantMarkerDims(
  corners: readonly [Point2DPx, Point2DPx, Point2DPx, Point2DPx]
): { widthPx: number; heightPx: number } {
  const top = dist2D(corners[0], corners[1]);
  const right = dist2D(corners[1], corners[2]);
  const bottom = dist2D(corners[2], corners[3]);
  const left = dist2D(corners[3], corners[0]);
  return {
    widthPx: (top + bottom) / 2,
    heightPx: (left + right) / 2,
  };
}

// ---------------------------------------------------------------------------
// Pure Statistics Computation
// ---------------------------------------------------------------------------

export function computeLatencyStats(frames: readonly DiagnosticFrameRecord[]): DiagnosticLatencyStats {
  const values = frames
    .map((f) => f.processingMs)
    .filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);

  if (values.length === 0) {
    return {
      count: 0,
      minMs: null,
      avgMs: null,
      medianMs: null,
      p95Ms: null,
      maxMs: null,
    };
  }

  const sum = values.reduce((acc, v) => acc + v, 0);
  const median = computePercentile(values, 50);
  const p95 = computePercentile(values, 95);

  return {
    count: values.length,
    minMs: roundTo(values[0], 3),
    avgMs: roundTo(sum / values.length, 3),
    medianMs: median != null ? roundTo(median, 3) : null,
    p95Ms: p95 != null ? roundTo(p95, 3) : null,
    maxMs: roundTo(values[values.length - 1], 3),
  };
}

export function computeMarkerStatistics(
  board: ArRegistrationBoard,
  frames: readonly DiagnosticFrameRecord[]
): {
  markerStatistics: DiagnosticMarkerStats[];
  averageCornerJitterPx: number | null;
  maxCornerJitterPx: number | null;
} {
  const totalFrames = frames.length;
  const orderedExpected = DIAGNOSTIC_CORNER_ORDER.map(
    (corner) => board.markers.find((m) => m.corner === corner)!
  );

  let allDisplacementsSum = 0;
  let allDisplacementsCount = 0;
  let globalMaxDisplacement: number | null = null;

  const markerStatistics: DiagnosticMarkerStats[] = orderedExpected.map((expected) => {
    let detectionCount = 0;
    let currentStreak = 0;
    let longestStreak = 0;
    let sumCx = 0;
    let sumCy = 0;
    let sumW = 0;
    let sumH = 0;
    let minW = Infinity;
    let maxW = -Infinity;
    let minH = Infinity;
    let maxH = -Infinity;

    const cornerSamples: Array<Point2DPx[]> = [[], [], [], []];
    let prevSeq: number | null = null;
    let prevCorners: [Point2DPx, Point2DPx, Point2DPx, Point2DPx] | null = null;
    let dispSum = 0;
    let dispCount = 0;
    let maxDisp = -Infinity;
    let nonConsecutiveGaps = 0;
    let hasBeenSeenOnce = false;

    for (const frame of frames) {
      // Find matched expected marker for this ID (preferring exact corner match if duplicates existed)
      const candidates = frame.markers.filter((m) => m.id === expected.id && m.isExpected);
      const marker =
        candidates.find((m) => m.corner === expected.corner) ?? candidates[0] ?? null;

      if (!marker) {
        currentStreak = 0;
        continue;
      }

      detectionCount++;
      currentStreak++;
      if (currentStreak > longestStreak) longestStreak = currentStreak;

      sumCx += marker.center.x;
      sumCy += marker.center.y;

      const dims = computeRotationInvariantMarkerDims(marker.corners);
      sumW += dims.widthPx;
      sumH += dims.heightPx;
      if (dims.widthPx < minW) minW = dims.widthPx;
      if (dims.widthPx > maxW) maxW = dims.widthPx;
      if (dims.heightPx < minH) minH = dims.heightPx;
      if (dims.heightPx > maxH) maxH = dims.heightPx;

      for (let c = 0; c < 4; c++) {
        cornerSamples[c].push(marker.corners[c]);
      }

      if (prevSeq !== null && prevCorners !== null) {
        if (frame.frameSeq === prevSeq + 1) {
          for (let c = 0; c < 4; c++) {
            const d = dist2D(marker.corners[c], prevCorners[c]);
            dispSum += d;
            dispCount++;
            allDisplacementsSum += d;
            allDisplacementsCount++;
            if (d > maxDisp) maxDisp = d;
            if (globalMaxDisplacement === null || d > globalMaxDisplacement) {
              globalMaxDisplacement = d;
            }
          }
        } else {
          // Marker disappeared and later reappeared: do NOT calculate a displacement jump across the gap
          nonConsecutiveGaps++;
        }
      } else if (hasBeenSeenOnce) {
        nonConsecutiveGaps++;
      }

      hasBeenSeenOnce = true;
      prevSeq = frame.frameSeq;
      prevCorners = marker.corners;
    }

    const missingFrames = totalFrames - detectionCount;
    const detectionPercentage =
      totalFrames > 0 ? roundTo((detectionCount / totalFrames) * 100, 2) : null;

    let cornerPositionStdDevPx: number | null = null;
    let cornerStdDevDetail: DiagnosticCornerStdDev[] | null = null;

    if (detectionCount > 0) {
      let radialSum = 0;
      cornerStdDevDetail = [];
      for (let c = 0; c < 4; c++) {
        const pts = cornerSamples[c];
        const meanX = pts.reduce((acc, p) => acc + p.x, 0) / pts.length;
        const meanY = pts.reduce((acc, p) => acc + p.y, 0) / pts.length;
        const varX = pts.reduce((acc, p) => acc + (p.x - meanX) * (p.x - meanX), 0) / pts.length;
        const varY = pts.reduce((acc, p) => acc + (p.y - meanY) * (p.y - meanY), 0) / pts.length;
        const stdDevXPx = Math.sqrt(varX);
        const stdDevYPx = Math.sqrt(varY);
        const radialStdDevPx = Math.sqrt(varX + varY);
        radialSum += radialStdDevPx;
        cornerStdDevDetail.push({
          cornerIndex: c as 0 | 1 | 2 | 3,
          cornerName: DIAGNOSTIC_CORNER_ORDER[c],
          stdDevXPx: roundTo(stdDevXPx, 3),
          stdDevYPx: roundTo(stdDevYPx, 3),
          radialStdDevPx: roundTo(radialStdDevPx, 3),
        });
      }
      cornerPositionStdDevPx = roundTo(radialSum / 4, 3);
    }

    return {
      id: expected.id,
      corner: expected.corner,
      label: expected.label,
      detectionCount,
      totalFrames,
      detectionPercentage,
      endingConsecutiveStreak: currentStreak,
      longestConsecutiveStreak: longestStreak,
      missingFrames,
      avgCenterPx:
        detectionCount > 0
          ? {
              x: roundTo(sumCx / detectionCount, 3),
              y: roundTo(sumCy / detectionCount, 3),
            }
          : null,
      avgWidthPx: detectionCount > 0 ? roundTo(sumW / detectionCount, 3) : null,
      avgHeightPx: detectionCount > 0 ? roundTo(sumH / detectionCount, 3) : null,
      minWidthPx: detectionCount > 0 ? roundTo(minW, 3) : null,
      maxWidthPx: detectionCount > 0 ? roundTo(maxW, 3) : null,
      minHeightPx: detectionCount > 0 ? roundTo(minH, 3) : null,
      maxHeightPx: detectionCount > 0 ? roundTo(maxH, 3) : null,
      avgCornerDisplacementPx: dispCount > 0 ? roundTo(dispSum / dispCount, 3) : null,
      cornerPositionStdDevPx,
      cornerStdDevDetail,
      maxCornerDisplacementPx: dispCount > 0 ? roundTo(maxDisp, 3) : null,
      consecutivePairCount: dispCount / 4,
      nonConsecutiveGaps,
      measurementNotes:
        'Computed strictly from frames where this marker was detected. Width/height use rotation-invariant mean opposite-edge lengths. Consecutive corner displacement compares frameSeq t with t-1 only; disappear/reappear gaps reset streaks and are excluded from displacement calculations.',
    };
  });

  return {
    markerStatistics,
    averageCornerJitterPx:
      allDisplacementsCount > 0
        ? roundTo(allDisplacementsSum / allDisplacementsCount, 3)
        : null,
    maxCornerJitterPx:
      globalMaxDisplacement !== null ? roundTo(globalMaxDisplacement, 3) : null,
  };
}

export function computeBoardCenterMovement(
  frames: readonly DiagnosticFrameRecord[]
): DiagnosticBoardCenterMovement | null {
  const centers: Array<{ seq: number; pt: Point2DPx }> = [];

  for (const frame of frames) {
    if (!frame.allExpectedDetected || frame.orientationAmbiguous) continue;
    const expectedMarkers = frame.markers.filter((m) => m.isExpected);
    if (expectedMarkers.length !== 4) continue;

    // Average the four distinct expected marker centers
    const distinctCorners = new Set(expectedMarkers.map((m) => m.corner));
    if (distinctCorners.size !== 4) continue;

    const cx = expectedMarkers.reduce((acc, m) => acc + m.center.x, 0) / 4;
    const cy = expectedMarkers.reduce((acc, m) => acc + m.center.y, 0) / 4;
    centers.push({ seq: frame.frameSeq, pt: { x: cx, y: cy } });
  }

  if (centers.length < 2) return null;

  const meanX = centers.reduce((acc, c) => acc + c.pt.x, 0) / centers.length;
  const meanY = centers.reduce((acc, c) => acc + c.pt.y, 0) / centers.length;
  const meanCenter = { x: meanX, y: meanY };

  let dispSum = 0;
  let dispSqSum = 0;
  let maxDisp = 0;
  let pathLength = 0;

  for (let i = 0; i < centers.length; i++) {
    const d = dist2D(centers[i].pt, meanCenter);
    dispSum += d;
    dispSqSum += d * d;
    if (d > maxDisp) maxDisp = d;
    if (i > 0 && centers[i].seq === centers[i - 1].seq + 1) {
      pathLength += dist2D(centers[i].pt, centers[i - 1].pt);
    }
  }

  const avgDisp = dispSum / centers.length;
  const stdDev = Math.sqrt(dispSqSum / centers.length);

  return {
    sampleCount: centers.length,
    meanCenterPx: { x: roundTo(meanX, 3), y: roundTo(meanY, 3) },
    avgDisplacementFromMeanPx: roundTo(avgDisp, 3),
    maxDisplacementFromMeanPx: roundTo(maxDisp, 3),
    stdDevPx: roundTo(stdDev, 3),
    pathLengthPx: roundTo(pathLength, 3),
    note: 'Computed from valid non-ambiguous 4-marker frames only. Reflects board motion plus detection noise; meaningful for stability only while the physical board is stationary.',
  };
}

function buildHumanReadableSummary(report: Omit<DiagnosticReport, 'humanReadableSummary'>): string {
  const s = report.summary;
  const b = report.board;
  const durSec = roundTo(report.session.durationMs / 1000, 1);

  if (s.totalFrames === 0) {
    return `AR Diagnostic Report (${report.schemaVersion}) for board "${b.name}" (${b.boardId}, ${b.dictionary}). No detection frames were recorded (duration ${durSec}s).`;
  }

  const parts: string[] = [
    `AR Diagnostic Report (schema v${report.schemaVersion}) for board "${b.name}" (${b.boardId}, ${b.dictionary}).`,
    `Recorded ${s.totalFrames} frames over ${durSec}s: ${s.completeBoardFrames} complete (${s.completeDetectionPercentage}%), ${s.partialDetectionFrames} partial (${s.partialDetectionPercentage}%), ${s.noDetectionFrames} none (${s.noDetectionPercentage}%), ${s.ambiguousFrames} ambiguous.`,
    `Longest complete-board streak: ${s.longestCompleteBoardStreak} frames.`,
  ];

  if (s.processingLatency.avgMs !== null && s.processingLatency.p95Ms !== null) {
    parts.push(
      `Detection latency: avg ${s.processingLatency.avgMs} ms, median ${s.processingLatency.medianMs} ms, p95 ${s.processingLatency.p95Ms} ms, max ${s.processingLatency.maxMs} ms.`
    );
  }

  if (s.averageCornerJitterPx !== null && s.maxCornerJitterPx !== null) {
    parts.push(
      `Consecutive corner jitter: avg ${s.averageCornerJitterPx} px, max ${s.maxCornerJitterPx} px.`
    );
  }

  if (report.camera.mirroredStateObserved) {
    parts.push(`Observed camera orientation: ${report.camera.mirroredStateObserved}.`);
  }

  if (report.annotations.length > 0) {
    parts.push(`Annotations captured: ${report.annotations.length}.`);
  }

  if (report.warnings.length > 0) {
    parts.push(`Warnings: ${report.warnings.length}.`);
  }

  return parts.join(' ');
}

export interface ComputeDiagnosticReportInput {
  sessionId: string;
  recordingState: DiagnosticRecordingState;
  stopReason: DiagnosticStopReason;
  startedAt: string | null;
  endedAt: string | null;
  durationMs: number;
  limitConfig: { maxFrames: number; maxDurationMs: number };
  limitReached: boolean;
  board: ArRegistrationBoard;
  cameraInput: DiagnosticCameraMetadataInput;
  cameraInitErrors: readonly DiagnosticCameraInitError[];
  frames: readonly DiagnosticFrameRecord[];
  annotations: readonly DiagnosticAnnotation[];
  warnings: readonly string[];
  errors: readonly DiagnosticErrorEntry[];
  application?: DiagnosticApplicationMetadata;
}

export function computeDiagnosticReport(input: ComputeDiagnosticReportInput): DiagnosticReport {
  const {
    sessionId,
    recordingState,
    stopReason,
    startedAt,
    endedAt,
    durationMs,
    limitConfig,
    limitReached,
    board,
    cameraInput,
    cameraInitErrors,
    frames,
    annotations,
    warnings,
    errors,
    application,
  } = input;

  const totalFrames = frames.length;
  let completeBoardFrames = 0;
  let partialDetectionFrames = 0;
  let noDetectionFrames = 0;
  let ambiguousFrames = 0;
  let errorFrames = 0;
  let framesWithUnexpectedMarkers = 0;
  let currentCompleteStreak = 0;
  let longestCompleteBoardStreak = 0;

  const passSelectionCounts = {
    normal: 0,
    mirrored: 0,
    conflict: 0,
    none: 0,
    unknown: 0,
  };

  let sawNormalComplete = false;
  let sawMirroredComplete = false;

  for (const frame of frames) {
    if (frame.error) errorFrames++;
    if (frame.unexpectedMarkerIds.length > 0) framesWithUnexpectedMarkers++;
    if (frame.orientationAmbiguous) ambiguousFrames++;

    if (frame.allExpectedDetected && !frame.orientationAmbiguous) {
      completeBoardFrames++;
      currentCompleteStreak++;
      if (currentCompleteStreak > longestCompleteBoardStreak) {
        longestCompleteBoardStreak = currentCompleteStreak;
      }
      if (frame.boardOrientation === 'mirrored') sawMirroredComplete = true;
      if (frame.boardOrientation === 'normal') sawNormalComplete = true;
    } else {
      currentCompleteStreak = 0;
      if (frame.expectedMarkerCount > 0) {
        partialDetectionFrames++;
      } else {
        noDetectionFrames++;
      }
    }

    if (frame.selectedPass === 'normal') passSelectionCounts.normal++;
    else if (frame.selectedPass === 'mirrored') passSelectionCounts.mirrored++;
    else if (frame.selectedPass === 'conflict') passSelectionCounts.conflict++;
    else if (frame.selectedPass === 'none') passSelectionCounts.none++;
    else passSelectionCounts.unknown++;
  }

  const processingLatency = computeLatencyStats(frames);
  const { markerStatistics, averageCornerJitterPx, maxCornerJitterPx } =
    computeMarkerStatistics(board, frames);
  const boardCenterMovement = computeBoardCenterMovement(frames);

  const measuredDetectionCallbackRateHz =
    totalFrames > 0 && durationMs > 0
      ? roundTo(totalFrames / (durationMs / 1000), 2)
      : null;

  const mirroredStateObserved: 'normal' | 'mirrored' | 'mixed' | null =
    sawNormalComplete && sawMirroredComplete
      ? 'mixed'
      : sawMirroredComplete
      ? 'mirrored'
      : sawNormalComplete
      ? 'normal'
      : cameraInput.mirroredStateObserved === true
      ? 'mirrored'
      : cameraInput.mirroredStateObserved === false
      ? 'normal'
      : null;

  const firstSizedFrame = frames.find((f) => f.frameWidth > 0 && f.frameHeight > 0) ?? null;
  const videoWidth =
    typeof cameraInput.videoWidth === 'number' && cameraInput.videoWidth > 0
      ? cameraInput.videoWidth
      : firstSizedFrame?.frameWidth ?? null;
  const videoHeight =
    typeof cameraInput.videoHeight === 'number' && cameraInput.videoHeight > 0
      ? cameraInput.videoHeight
      : firstSizedFrame?.frameHeight ?? null;
  const processingWidth =
    typeof cameraInput.processingWidth === 'number' && cameraInput.processingWidth > 0
      ? cameraInput.processingWidth
      : firstSizedFrame?.processingWidth ?? null;
  const processingHeight =
    typeof cameraInput.processingHeight === 'number' && cameraInput.processingHeight > 0
      ? cameraInput.processingHeight
      : firstSizedFrame?.processingHeight ?? null;
  const scaleX =
    videoWidth && processingWidth ? roundTo(videoWidth / processingWidth, 6) : null;
  const scaleY =
    videoHeight && processingHeight ? roundTo(videoHeight / processingHeight, 6) : null;
  const reportedFrameRate =
    typeof cameraInput.reportedFrameRate === 'number' &&
    Number.isFinite(cameraInput.reportedFrameRate) &&
    cameraInput.reportedFrameRate > 0
      ? cameraInput.reportedFrameRate
      : null;
  const facingMode =
    typeof cameraInput.facingMode === 'string' && cameraInput.facingMode.trim()
      ? cameraInput.facingMode.trim()
      : null;
  const label =
    typeof cameraInput.label === 'string' && cameraInput.label.trim()
      ? cameraInput.label.trim()
      : null;

  const unavailableFields: string[] = [];
  if (label === null) unavailableFields.push('camera.label');
  if (videoWidth === null || videoHeight === null) unavailableFields.push('camera.videoResolution');
  if (processingWidth === null || processingHeight === null) {
    unavailableFields.push('camera.processingResolution');
  }
  if (reportedFrameRate === null) unavailableFields.push('camera.reportedFrameRate');
  if (facingMode === null) unavailableFields.push('camera.facingMode');
  if (mirroredStateObserved === null) unavailableFields.push('camera.mirroredStateObserved');

  const cameraReport: DiagnosticCameraReport = {
    label,
    deviceIdAvailable: Boolean(cameraInput.deviceId && cameraInput.deviceId.trim()),
    deviceIdAnonymized: anonymizeDeviceId(cameraInput.deviceId),
    videoWidth,
    videoHeight,
    processingWidth,
    processingHeight,
    scaleX,
    scaleY,
    reportedFrameRate,
    reportedFrameRateNote:
      'Value reported by MediaStreamTrack.getSettings().frameRate when exposed by the browser/driver; NOT a measured capture FPS.',
    facingMode,
    mirroredStateObserved,
    targetDetectionFps:
      typeof cameraInput.targetDetectionFps === 'number' && cameraInput.targetDetectionFps > 0
        ? cameraInput.targetDetectionFps
        : null,
    maxDetectionWidth:
      typeof cameraInput.maxDetectionWidth === 'number' && cameraInput.maxDetectionWidth > 0
        ? cameraInput.maxDetectionWidth
        : null,
    enableMirrorFallback:
      typeof cameraInput.enableMirrorFallback === 'boolean'
        ? cameraInput.enableMirrorFallback
        : null,
    initializationErrors: [...cameraInitErrors],
    unavailableFields,
  };

  const boardReport: DiagnosticBoardReport = {
    boardId: board.boardId,
    name: board.name,
    dictionary: board.dictionary,
    boardSchemaVersion: board.schemaVersion,
    layoutVersion: board.sheetVersion,
    layoutMode: board.layoutMode,
    markerOuterSizeMm: board.markerOuterSizeMm,
    quietZoneMm: board.quietZoneMm,
    expectedMarkers: DIAGNOSTIC_CORNER_ORDER.map((corner) => {
      const m = board.markers.find((bm) => bm.corner === corner)!;
      return { id: m.id, corner: m.corner, label: m.label };
    }),
    coordinateConvention: {
      space: 'native-camera-image-pixels',
      origin: 'top-left',
      xAxis: 'right',
      yAxis: 'down',
      cornerOrder: ['TL', 'TR', 'BR', 'BL'],
      note: 'Corners preserve the Stage 2A.1 native camera-image order [TL, TR, BR, BL] scaled back from detector working resolution to original video pixel coordinates. Mirrored detections have already been reflected and reordered [1, 0, 3, 2] by the detector before recording. Not CSS preview coordinates.',
    },
  };

  const summary: DiagnosticSummaryStats = {
    totalFrames,
    completeBoardFrames,
    partialDetectionFrames,
    noDetectionFrames,
    ambiguousFrames,
    errorFrames,
    framesWithUnexpectedMarkers,
    completeDetectionPercentage:
      totalFrames > 0 ? roundTo((completeBoardFrames / totalFrames) * 100, 2) : null,
    partialDetectionPercentage:
      totalFrames > 0 ? roundTo((partialDetectionFrames / totalFrames) * 100, 2) : null,
    noDetectionPercentage:
      totalFrames > 0 ? roundTo((noDetectionFrames / totalFrames) * 100, 2) : null,
    processingLatency,
    measuredDetectionCallbackRateHz,
    detectionRateNote:
      'Detection callbacks recorded per second of elapsed recording time. Reflects detection loop throughput and latency, NOT camera hardware capture FPS.',
    longestCompleteBoardStreak,
    averageCornerJitterPx,
    maxCornerJitterPx,
    boardCenterMovement,
    passSelectionCounts,
  };

  const effectiveWarnings = [...warnings];
  if (totalFrames === 0) {
    effectiveWarnings.push('No detection frames were recorded in this session.');
  }
  if (totalFrames > 0 && passSelectionCounts.unknown > 0) {
    effectiveWarnings.push(
      `${passSelectionCounts.unknown} frame(s) did not report an explicit selectedPass from the detector backend.`
    );
  }
  if (totalFrames > 0 && unavailableFields.includes('camera.reportedFrameRate')) {
    effectiveWarnings.push(
      'Camera track frameRate was not exposed by the browser/camera driver and is recorded as null.'
    );
  }

  const baseReport: Omit<DiagnosticReport, 'humanReadableSummary'> = {
    schemaVersion: DIAGNOSTIC_SCHEMA_VERSION,
    session: {
      sessionId,
      recordingState,
      stopReason,
      startedAt,
      endedAt,
      durationMs: roundTo(Math.max(0, durationMs), 1),
      totalFramesRecorded: totalFrames,
      limitConfig: { ...limitConfig },
      limitReached,
    },
    application: application ?? getDefaultApplicationMetadata(),
    board: boardReport,
    camera: cameraReport,
    summary,
    markerStatistics,
    annotations: [...annotations],
    frames: [...frames],
    warnings: effectiveWarnings,
    errors: [...errors],
  };

  return {
    humanReadableSummary: buildHumanReadableSummary(baseReport),
    ...baseReport,
  };
}

// ---------------------------------------------------------------------------
// Recorder Class (stores frames strictly in memory outside React state)
// ---------------------------------------------------------------------------

export interface DiagnosticRecorderOptions {
  board: ArRegistrationBoard;
  config?: Partial<DiagnosticRecordingConfig>;
  /** Override monotonic clock (ms) for deterministic tests. */
  nowMs?: () => number;
  /** Override wall-clock ISO generator for deterministic tests. */
  nowDate?: () => Date;
  application?: DiagnosticApplicationMetadata;
}

export class ArDetectionDiagnosticsRecorder {
  private board: ArRegistrationBoard;
  private readonly config: DiagnosticRecordingConfig;
  private readonly nowMs: () => number;
  private readonly nowDate: () => Date;
  private readonly application?: DiagnosticApplicationMetadata;

  private sessionId: string;
  private recordingState: DiagnosticRecordingState = 'idle';
  private stopReason: DiagnosticStopReason = null;
  private startedAtIso: string | null = null;
  private endedAtIso: string | null = null;
  private startMonoMs: number | null = null;
  private endMonoMs: number | null = null;
  private limitReached = false;

  private frames: DiagnosticFrameRecord[] = [];
  private annotations: DiagnosticAnnotation[] = [];
  private warnings: string[] = [];
  private errors: DiagnosticErrorEntry[] = [];
  private cameraInitErrors: DiagnosticCameraInitError[] = [];
  private cameraMetadata: DiagnosticCameraMetadataInput = {};

  private nextFrameSeq = 1;
  private completeCount = 0;
  private partialCount = 0;
  private noDetectionCount = 0;
  private ambiguousCount = 0;
  private errorCount = 0;

  private latestDetectedIds: number[] = [];
  private latestMissingIds: number[] = [];
  private latestUnexpectedIds: number[] = [];
  private latestOrientation: BoardDetectionResult['orientation']['orientationStatus'] | null = null;
  private latestBoardRotationDeg: number | null = null;
  private latestProcessingMs: number | null = null;
  private latestStabilityState: BoardDetectionResult['stability']['stabilityState'] | null = null;
  private latestDetectionStatus: BoardDetectionResult['detectionStatus'] | null = null;
  private latestSelectedPass: DetectionPassSelection | null = null;

  constructor(options: DiagnosticRecorderOptions) {
    this.board = options.board;
    this.config = {
      maxFrames: Math.max(
        1,
        Math.round(options.config?.maxFrames ?? DEFAULT_DIAGNOSTIC_RECORDING_CONFIG.maxFrames)
      ),
      maxDurationMs: Math.max(
        1,
        options.config?.maxDurationMs ?? DEFAULT_DIAGNOSTIC_RECORDING_CONFIG.maxDurationMs
      ),
      uiUpdateIntervalMs: Math.max(
        50,
        options.config?.uiUpdateIntervalMs ?? DEFAULT_DIAGNOSTIC_RECORDING_CONFIG.uiUpdateIntervalMs
      ),
    };
    this.nowMs =
      options.nowMs ??
      (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    this.nowDate = options.nowDate ?? (() => new Date());
    this.application = options.application;
    this.sessionId = generateDiagnosticSessionId(this.nowDate());
  }

  public getConfig(): DiagnosticRecordingConfig {
    return { ...this.config };
  }

  public getState(): DiagnosticRecordingState {
    return this.recordingState;
  }

  public setBoard(board: ArRegistrationBoard): void {
    const changed =
      this.board.boardId !== board.boardId || this.board.dictionary !== board.dictionary;
    if (changed && this.recordingState === 'recording') {
      this.warnings.push(
        `Recording stopped automatically because the active registration board switched from ${this.board.boardId} to ${board.boardId}.`
      );
      this.stopInternal('board-changed');
    }
    this.board = board;
  }

  public updateCameraMetadata(partial: Partial<DiagnosticCameraMetadataInput>): void {
    this.cameraMetadata = {
      ...this.cameraMetadata,
      ...partial,
    };
  }

  public recordCameraError(err: { code: string; message: string; rawName?: string }): void {
    const timestamp = this.nowDate().toISOString();
    this.cameraInitErrors.push({
      timestamp,
      code: err.code,
      message: err.message,
      ...(err.rawName ? { rawName: err.rawName } : {}),
    });
    this.errors.push({
      timestamp,
      source: 'camera',
      frameSeq: null,
      code: err.code,
      message: err.message,
    });
  }

  public start(): void {
    if (this.recordingState === 'recording') return;
    // Starting after a completed session resets into a fresh session cleanly
    if (this.recordingState === 'stopped') {
      this.reset();
    }
    const wall = this.nowDate();
    this.sessionId = generateDiagnosticSessionId(wall);
    this.startedAtIso = wall.toISOString();
    this.endedAtIso = null;
    this.startMonoMs = this.nowMs();
    this.endMonoMs = null;
    this.stopReason = null;
    this.limitReached = false;
    this.recordingState = 'recording';
  }

  public stop(): void {
    if (this.recordingState !== 'recording') return;
    this.stopInternal('manual');
  }

  private stopInternal(reason: Exclude<DiagnosticStopReason, null>): void {
    this.recordingState = 'stopped';
    this.stopReason = reason;
    this.endedAtIso = this.nowDate().toISOString();
    this.endMonoMs = this.nowMs();
  }

  public reset(): void {
    this.sessionId = generateDiagnosticSessionId(this.nowDate());
    this.recordingState = 'idle';
    this.stopReason = null;
    this.startedAtIso = null;
    this.endedAtIso = null;
    this.startMonoMs = null;
    this.endMonoMs = null;
    this.limitReached = false;

    this.frames = [];
    this.annotations = [];
    this.warnings = [];
    this.errors = [];
    this.nextFrameSeq = 1;
    this.completeCount = 0;
    this.partialCount = 0;
    this.noDetectionCount = 0;
    this.ambiguousCount = 0;
    this.errorCount = 0;

    this.latestDetectedIds = [];
    this.latestMissingIds = [];
    this.latestUnexpectedIds = [];
    this.latestOrientation = null;
    this.latestBoardRotationDeg = null;
    this.latestProcessingMs = null;
    this.latestStabilityState = null;
    this.latestDetectionStatus = null;
    this.latestSelectedPass = null;
  }

  /**
   * Capture a single detection result from the existing detection loop.
   * No-op when not recording. O(1) per frame; never triggers React re-renders.
   */
  public recordFrame(result: BoardDetectionResult): boolean {
    if (this.recordingState !== 'recording' || this.startMonoMs === null) {
      return false;
    }

    const nowMono = this.nowMs();
    const elapsedMs = Math.max(0, nowMono - this.startMonoMs);

    // Enforce max duration limit safely without discarding earlier measurements
    if (elapsedMs > this.config.maxDurationMs) {
      this.limitReached = true;
      this.warnings.push(
        `Maximum recording duration limit reached (${roundTo(
          this.config.maxDurationMs / 1000,
          1
        )}s). Recording stopped safely; all ${this.frames.length} earlier frames were preserved.`
      );
      this.stopInternal('max-duration');
      return false;
    }

    // Enforce max frame count limit safely without discarding earlier measurements
    if (this.frames.length >= this.config.maxFrames) {
      this.limitReached = true;
      this.warnings.push(
        `Maximum frame limit reached (${this.config.maxFrames} frames). Recording stopped safely; all earlier frames were preserved.`
      );
      this.stopInternal('max-frames');
      return false;
    }

    // Reject frames from a mismatched board ID instead of corrupting board statistics
    if (result.boardId !== this.board.boardId) {
      this.warnings.push(
        `Skipped frame for board ${result.boardId} while recording board ${this.board.boardId}.`
      );
      return false;
    }

    const frameSeq = this.nextFrameSeq++;
    const expectedIds = this.board.markers.map((m) => m.id);
    const detectedMarkerIds = result.detectedMarkers.map((m) => m.id);
    const missingExpectedMarkerIds = result.missingMarkers.map((m) => m.id);
    const unexpectedMarkerIds = result.unknownMarkers.map((m) => m.id);
    const expectedMarkerCount = detectedMarkerIds.length;
    const allExpectedDetected = expectedMarkerCount === expectedIds.length && missingExpectedMarkerIds.length === 0;
    const orientationAmbiguous = result.orientation.orientationStatus === 'ambiguous';
    const selectedPass = resolveSelectedPass(result);

    const recordedMarkers: DiagnosticRecordedMarker[] = [
      ...result.detectedMarkers.map((m) => ({
        id: m.id,
        isExpected: true,
        corner: m.corner as MarkerCornerId,
        corners: cloneCorners(m.corners),
        center: { x: roundTo(m.center.x, 3), y: roundTo(m.center.y, 3) },
        rotationDeg: roundTo(m.rotationDeg, 3),
        rotationQuarterTurns: m.rotationQuarterTurns,
        hammingDistance: m.hammingDistance,
        mirrored: m.mirrored,
      })),
      ...result.unknownMarkers.map((u) => ({
        id: u.id,
        isExpected: false,
        corner: null,
        corners: cloneCorners(u.corners),
        center: { x: roundTo(u.center.x, 3), y: roundTo(u.center.y, 3) },
        rotationDeg: roundTo(u.rotationDeg, 3),
        rotationQuarterTurns: u.rotationQuarterTurns,
        hammingDistance: u.hammingDistance,
        mirrored: u.mirrored,
      })),
    ];

    const processingWidth =
      typeof result.processingFrameWidth === 'number' && result.processingFrameWidth > 0
        ? result.processingFrameWidth
        : this.cameraMetadata.processingWidth ?? null;
    const processingHeight =
      typeof result.processingFrameHeight === 'number' && result.processingFrameHeight > 0
        ? result.processingFrameHeight
        : this.cameraMetadata.processingHeight ?? null;
    const scaleX =
      typeof result.detectionScaleX === 'number' && result.detectionScaleX > 0
        ? roundTo(result.detectionScaleX, 6)
        : result.frameWidth > 0 && processingWidth
        ? roundTo(result.frameWidth / processingWidth, 6)
        : null;
    const scaleY =
      typeof result.detectionScaleY === 'number' && result.detectionScaleY > 0
        ? roundTo(result.detectionScaleY, 6)
        : result.frameHeight > 0 && processingHeight
        ? roundTo(result.frameHeight / processingHeight, 6)
        : null;

    const record: DiagnosticFrameRecord = {
      frameSeq,
      timestamp: result.detectedAt || this.nowDate().toISOString(),
      elapsedMs: roundTo(elapsedMs, 2),
      processingMs: roundTo(Math.max(0, result.processingMs), 3),
      frameWidth: result.frameWidth,
      frameHeight: result.frameHeight,
      processingWidth,
      processingHeight,
      scaleX,
      scaleY,
      detectedMarkerIds,
      expectedMarkerIds: expectedIds,
      missingExpectedMarkerIds,
      unexpectedMarkerIds,
      expectedMarkerCount,
      allExpectedDetected,
      boardOrientation: result.orientation.orientationStatus,
      boardRotationDeg:
        result.orientation.boardRotationDeg != null
          ? roundTo(result.orientation.boardRotationDeg, 3)
          : null,
      quadWinding: result.orientation.quadWinding,
      orientationAmbiguous,
      ambiguityReason: result.orientation.ambiguityReason,
      selectedPass,
      usedMirrorPass: result.usedMirrorPass,
      passConflict: result.passConflict ?? null,
      detectionStatus: result.detectionStatus,
      frameStatus: result.frameStatus,
      stabilityState: result.stability.stabilityState,
      error: result.error ?? null,
      markers: recordedMarkers,
    };

    this.frames.push(record);

    if (record.error) {
      this.errorCount++;
      this.errors.push({
        timestamp: record.timestamp,
        source: 'detector',
        frameSeq: record.frameSeq,
        message: record.error,
      });
    }
    if (orientationAmbiguous) this.ambiguousCount++;
    if (allExpectedDetected && !orientationAmbiguous) {
      this.completeCount++;
    } else if (expectedMarkerCount > 0) {
      this.partialCount++;
    } else {
      this.noDetectionCount++;
    }

    // Update latest live snapshot scalars (zero React state changes)
    this.latestDetectedIds = detectedMarkerIds;
    this.latestMissingIds = missingExpectedMarkerIds;
    this.latestUnexpectedIds = unexpectedMarkerIds;
    this.latestOrientation = record.boardOrientation;
    this.latestBoardRotationDeg = record.boardRotationDeg;
    this.latestProcessingMs = record.processingMs;
    this.latestStabilityState = record.stabilityState;
    this.latestDetectionStatus = record.detectionStatus;
    this.latestSelectedPass = selectedPass;

    // Auto-stop right after filling the final allowed slot so user immediately sees limit state
    if (this.frames.length >= this.config.maxFrames) {
      this.limitReached = true;
      this.warnings.push(
        `Maximum frame limit reached (${this.config.maxFrames} frames). Recording stopped safely; all ${this.frames.length} frames were preserved.`
      );
      this.stopInternal('max-frames');
    }

    return true;
  }

  public addAnnotation(
    label: DiagnosticTestLabel,
    note?: string | null,
    currentResult?: BoardDetectionResult | null
  ): DiagnosticAnnotation {
    const wall = this.nowDate();
    const elapsedMs =
      this.startMonoMs !== null
        ? Math.max(0, (this.endMonoMs ?? this.nowMs()) - this.startMonoMs)
        : 0;

    const detectedMarkerIds = currentResult
      ? currentResult.detectedMarkers.map((m) => m.id)
      : [...this.latestDetectedIds];
    const missingExpectedMarkerIds = currentResult
      ? currentResult.missingMarkers.map((m) => m.id)
      : [...this.latestMissingIds];
    const boardOrientation = currentResult
      ? currentResult.orientation.orientationStatus
      : this.latestOrientation;
    const boardRotationDeg = currentResult
      ? currentResult.orientation.boardRotationDeg != null
        ? roundTo(currentResult.orientation.boardRotationDeg, 3)
        : null
      : this.latestBoardRotationDeg;
    const detectionStatus = currentResult
      ? currentResult.detectionStatus
      : this.latestDetectionStatus;

    const entry: DiagnosticAnnotation = {
      id: `ann-${this.annotations.length + 1}-${wall.getTime()}`,
      timestamp: wall.toISOString(),
      elapsedMs: roundTo(elapsedMs, 1),
      label,
      note: note && note.trim() ? note.trim() : null,
      detectedMarkerIds,
      missingExpectedMarkerIds,
      boardOrientation,
      boardRotationDeg,
      detectionStatus,
    };

    this.annotations.push(entry);
    return entry;
  }

  public getLiveSummary(): DiagnosticLiveSummary {
    const elapsedMs =
      this.startMonoMs !== null
        ? Math.max(0, (this.endMonoMs ?? this.nowMs()) - this.startMonoMs)
        : 0;

    return {
      recordingState: this.recordingState,
      stopReason: this.stopReason,
      elapsedMs,
      limitReached: this.limitReached,
      maxFrames: this.config.maxFrames,
      maxDurationMs: this.config.maxDurationMs,
      totalFrames: this.frames.length,
      completeFrames: this.completeCount,
      partialFrames: this.partialCount,
      noDetectionFrames: this.noDetectionCount,
      ambiguousFrames: this.ambiguousCount,
      errorFrames: this.errorCount,
      currentDetectedIds: [...this.latestDetectedIds],
      currentMissingIds: [...this.latestMissingIds],
      currentUnexpectedIds: [...this.latestUnexpectedIds],
      currentOrientation: this.latestOrientation,
      currentBoardRotationDeg: this.latestBoardRotationDeg,
      currentProcessingMs: this.latestProcessingMs,
      currentStabilityState: this.latestStabilityState,
      currentDetectionStatus: this.latestDetectionStatus,
      currentSelectedPass: this.latestSelectedPass,
      annotationCount: this.annotations.length,
      lastWarning: this.warnings.length > 0 ? this.warnings[this.warnings.length - 1] : null,
    };
  }

  public getAnnotations(): DiagnosticAnnotation[] {
    return [...this.annotations];
  }

  public buildReport(cameraOverride?: Partial<DiagnosticCameraMetadataInput>): DiagnosticReport {
    const durationMs =
      this.startMonoMs !== null
        ? Math.max(0, (this.endMonoMs ?? this.nowMs()) - this.startMonoMs)
        : 0;

    return computeDiagnosticReport({
      sessionId: this.sessionId,
      recordingState: this.recordingState,
      stopReason: this.stopReason,
      startedAt: this.startedAtIso,
      endedAt: this.endedAtIso,
      durationMs,
      limitConfig: {
        maxFrames: this.config.maxFrames,
        maxDurationMs: this.config.maxDurationMs,
      },
      limitReached: this.limitReached,
      board: this.board,
      cameraInput: {
        ...this.cameraMetadata,
        ...cameraOverride,
      },
      cameraInitErrors: this.cameraInitErrors,
      frames: this.frames,
      annotations: this.annotations,
      warnings: this.warnings,
      errors: this.errors,
      application: this.application,
    });
  }
}

// ---------------------------------------------------------------------------
// Export Helpers (JSON primary, CSV optional)
// ---------------------------------------------------------------------------

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportDiagnosticReportCsv(report: DiagnosticReport): string {
  const headers = [
    'frameSeq',
    'timestamp',
    'elapsedMs',
    'processingMs',
    'frameWidth',
    'frameHeight',
    'processingWidth',
    'processingHeight',
    'expectedMarkerCount',
    'allExpectedDetected',
    'detectedMarkerIds',
    'missingExpectedMarkerIds',
    'unexpectedMarkerIds',
    'boardOrientation',
    'boardRotationDeg',
    'quadWinding',
    'orientationAmbiguous',
    'selectedPass',
    'usedMirrorPass',
    'passConflict',
    'detectionStatus',
    'stabilityState',
    'error',
  ];

  const lines = [headers.join(',')];
  for (const f of report.frames) {
    lines.push(
      [
        f.frameSeq,
        f.timestamp,
        f.elapsedMs,
        f.processingMs,
        f.frameWidth,
        f.frameHeight,
        f.processingWidth ?? '',
        f.processingHeight ?? '',
        f.expectedMarkerCount,
        f.allExpectedDetected,
        f.detectedMarkerIds.join(';'),
        f.missingExpectedMarkerIds.join(';'),
        f.unexpectedMarkerIds.join(';'),
        f.boardOrientation,
        f.boardRotationDeg ?? '',
        f.quadWinding,
        f.orientationAmbiguous,
        f.selectedPass ?? '',
        f.usedMirrorPass,
        f.passConflict ?? '',
        f.detectionStatus,
        f.stabilityState,
        f.error ?? '',
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }
  return lines.join('\n');
}

function triggerBrowserDownload(content: string, filename: string, mimeType: string): void {
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') {
    return;
  }
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadDiagnosticReportJson(
  report: DiagnosticReport,
  date: Date = new Date()
): { filename: string; bytes: number } {
  const filename = buildDiagnosticFilename(date, 'json');
  const json = JSON.stringify(report, null, 2);
  triggerBrowserDownload(json, filename, 'application/json;charset=utf-8');
  return { filename, bytes: json.length };
}

export function downloadDiagnosticReportCsv(
  report: DiagnosticReport,
  date: Date = new Date()
): { filename: string; bytes: number } {
  const filename = buildDiagnosticFilename(date, 'csv');
  const csv = exportDiagnosticReportCsv(report);
  triggerBrowserDownload(csv, filename, 'text/csv;charset=utf-8');
  return { filename, bytes: csv.length };
}
