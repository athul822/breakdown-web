/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Stage 2B.1 Numerically Stable Homography, Correspondence Validation,
 * Paper Boundary Projection, and Video Display Mapping Service.
 *
 * Mathematical approach:
 *   - Hartley isotropic point normalization (centroid to origin, mean radius = sqrt(2)).
 *   - Normalized Direct Linear Transform (DLT) supporting both exact 4-point solves
 *     and overdetermined N-point (e.g., 16 marker corners) least-squares solves.
 *   - Exact symmetric cyclic Jacobi eigensolver on A^T A (9x9 PSD) to extract the
 *     right singular vector for the smallest singular value (zero external CV deps).
 *   - Analytic 3x3 adjugate inverse with scale-aware singularity guard.
 *   - Cheirality (horizon-crossing) check, quad convexity check, Jacobian handedness
 *     verification, and marker-rotation consistency checks.
 *   - Independent out-of-sample validation via Leave-One-Marker-Out (fit 12 corners
 *     on 3 markers, evaluate on the 4 held-out corners of the 4th marker) plus
 *     center-fit-to-corners validation.
 *
 * Scope boundary: geometric mapping & paper boundary preview ONLY.
 */

import { BoardDetectionResult, MatchedBoardMarker, Point2DPx } from './cameraTypes';
import {
  BoardAlignmentDiagnostics,
  BoardAlignmentStatus,
  BoardCornerCorrespondence,
  HomographyPoint2D,
  HomographySolveResult,
  LeaveOneMarkerOutValidation,
  Matrix3x3,
  PaperCornerProjection,
  PaperSurfaceSource,
  ReprojectionErrorStats,
  VideoDisplayRect,
  VideoFitMode,
} from './homographyTypes';
import {
  ArRegistrationBoard,
  DrawingSurfaceGeometry,
  MarkerCornerId,
  Point2DMm,
} from './types';

const CORNER_ORDER: readonly MarkerCornerId[] = ['TL', 'TR', 'BR', 'BL'];
const CORNER_LABELS: Readonly<Record<MarkerCornerId, string>> = {
  TL: 'Paper Top-Left',
  TR: 'Paper Top-Right',
  BR: 'Paper Bottom-Right',
  BL: 'Paper Bottom-Left',
};

/**
 * Stage 2A.1 reorders mirrored detections via `[1, 0, 3, 2]` so corners stay
 * clockwise in native camera-image space. Therefore, for a mirrored marker,
 * physical corner `c` corresponds to detected corner `MIRROR_CORNER_MAP[c]`.
 */
export const MIRROR_CORNER_MAP: readonly [1, 0, 3, 2] = [1, 0, 3, 2];

const MIN_CONDITION_RATIO = 1e-11;
const MIN_NORM_AREA_FRACTION = 0.002;
const MAX_MARKER_ANGLE_MISMATCH_DEG = 65;

// ---------------------------------------------------------------------------
// Basic Linear Algebra Helpers
// ---------------------------------------------------------------------------

function isFinitePoint(pt: HomographyPoint2D): boolean {
  return (
    pt != null &&
    typeof pt.x === 'number' &&
    typeof pt.y === 'number' &&
    Number.isFinite(pt.x) &&
    Number.isFinite(pt.y)
  );
}

function dist2D(a: HomographyPoint2D, b: HomographyPoint2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function cross2D(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

function signedPolygonArea(pts: readonly HomographyPoint2D[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

function mulMat3(a: Matrix3x3, b: Matrix3x3): Matrix3x3 {
  return [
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
}

function mat3FrobeniusNorm(m: Matrix3x3): number {
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += m[i] * m[i];
  return Math.sqrt(sum);
}

function det3(m: Matrix3x3): number {
  return (
    m[0] * (m[4] * m[8] - m[5] * m[7]) -
    m[1] * (m[3] * m[8] - m[5] * m[6]) +
    m[2] * (m[3] * m[7] - m[4] * m[6])
  );
}

/**
 * Invert a 3x3 projective homography analytically using the adjugate matrix.
 * Returns `null` if singular, ill-conditioned, or containing non-finite values.
 */
export function invertHomography(h: Matrix3x3): Matrix3x3 | null {
  if (!h || h.length !== 9 || !h.every((v) => Number.isFinite(v))) return null;

  const norm = mat3FrobeniusNorm(h);
  if (!Number.isFinite(norm) || norm < 1e-15) return null;

  const determinant = det3(h);
  // Scale-relative singularity check (determinant scales as norm^3)
  if (!Number.isFinite(determinant) || Math.abs(determinant) <= 1e-12 * norm * norm * norm) {
    return null;
  }

  const invDet = 1 / determinant;
  const inv: Matrix3x3 = [
    (h[4] * h[8] - h[5] * h[7]) * invDet,
    (h[2] * h[7] - h[1] * h[8]) * invDet,
    (h[1] * h[5] - h[2] * h[4]) * invDet,

    (h[5] * h[6] - h[3] * h[8]) * invDet,
    (h[0] * h[8] - h[2] * h[6]) * invDet,
    (h[2] * h[3] - h[0] * h[5]) * invDet,

    (h[3] * h[7] - h[4] * h[6]) * invDet,
    (h[1] * h[6] - h[0] * h[7]) * invDet,
    (h[0] * h[4] - h[1] * h[3]) * invDet,
  ];

  // Re-normalize inverse so inv[8] = 1 when safely bounded
  const normalizedInv = normalizeHomographyScale(inv);
  if (!normalizedInv.every((v) => Number.isFinite(v))) return null;
  return normalizedInv;
}

function normalizeHomographyScale(h: Matrix3x3): Matrix3x3 {
  if (Math.abs(h[8]) > 1e-10) {
    const s = 1 / h[8];
    return [
      h[0] * s, h[1] * s, h[2] * s,
      h[3] * s, h[4] * s, h[5] * s,
      h[6] * s, h[7] * s, 1,
    ];
  }
  const f = mat3FrobeniusNorm(h);
  if (f <= 1e-15) return h;
  const s = 1 / f;
  return [
    h[0] * s, h[1] * s, h[2] * s,
    h[3] * s, h[4] * s, h[5] * s,
    h[6] * s, h[7] * s, h[8] * s,
  ];
}

/**
 * Transform a single 2D point through homography `H`.
 * Returns `null` if the point lands on/near the vanishing line (w ≈ 0) or produces non-finite values.
 */
export function transformPoint(
  h: Matrix3x3,
  pt: HomographyPoint2D
): HomographyPoint2D | null {
  if (!isFinitePoint(pt)) return null;
  const x = h[0] * pt.x + h[1] * pt.y + h[2];
  const y = h[3] * pt.x + h[4] * pt.y + h[5];
  const w = h[6] * pt.x + h[7] * pt.y + h[8];
  const wScale = Math.max(Math.abs(h[6] * pt.x), Math.abs(h[7] * pt.y), Math.abs(h[8]), 1);
  if (!Number.isFinite(w) || Math.abs(w) <= 1e-12 * wScale) return null;
  const u = x / w;
  const v = y / w;
  if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
  return { x: u, y: v };
}

/**
 * Transform an array of 2D points through homography `H`.
 * Returns `null` if any transformed point fails validity.
 */
export function transformPoints(
  h: Matrix3x3,
  pts: readonly HomographyPoint2D[]
): HomographyPoint2D[] | null {
  const out: HomographyPoint2D[] = [];
  for (const pt of pts) {
    const t = transformPoint(h, pt);
    if (!t) return null;
    out.push(t);
  }
  return out;
}

/**
 * Sign of the local 2D Jacobian determinant of homography `H` at point `(x, y)`:
 *   - Positive: orientation-preserving (normal unmirrored view)
 *   - Negative: orientation-reversing (horizontally mirrored view)
 */
export function homographyJacobianSign(h: Matrix3x3, pt: HomographyPoint2D): number {
  const w = h[6] * pt.x + h[7] * pt.y + h[8];
  if (!Number.isFinite(w) || Math.abs(w) < 1e-12) return 0;
  // Sign(det(J)) equals sign(det(H) / w^3) = sign(det(H) * w)
  const d = det3(h);
  if (!Number.isFinite(d) || Math.abs(d) < 1e-15) return 0;
  return d * w > 0 ? 1 : -1;
}

// ---------------------------------------------------------------------------
// Hartley Point Normalization & Geometric Degeneracy Validation
// ---------------------------------------------------------------------------

interface NormalizationResult {
  points: HomographyPoint2D[];
  T: Matrix3x3;
  Tinv: Matrix3x3;
}

function normalizePoints2D(pts: readonly HomographyPoint2D[]): NormalizationResult | null {
  const n = pts.length;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += pts[i].x;
    sumY += pts[i].y;
  }
  const cx = sumX / n;
  const cy = sumY / n;

  let meanDist = 0;
  for (let i = 0; i < n; i++) {
    meanDist += Math.hypot(pts[i].x - cx, pts[i].y - cy);
  }
  meanDist /= n;

  if (!Number.isFinite(meanDist) || meanDist <= 1e-9) {
    return null;
  }

  const s = Math.SQRT2 / meanDist;
  const invS = meanDist / Math.SQRT2;
  const T: Matrix3x3 = [
    s, 0, -s * cx,
    0, s, -s * cy,
    0, 0, 1,
  ];
  const Tinv: Matrix3x3 = [
    invS, 0, cx,
    0, invS, cy,
    0, 0, 1,
  ];

  const normalized = pts.map((p) => ({
    x: (p.x - cx) * s,
    y: (p.y - cy) * s,
  }));

  if (!normalized.every(isFinitePoint) || !T.every(Number.isFinite) || !Tinv.every(Number.isFinite)) {
    return null;
  }

  return { points: normalized, T, Tinv };
}

function hasDuplicatePoints(pts: readonly HomographyPoint2D[]): boolean {
  let maxSpan = 0;
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      const d = dist2D(pts[i], pts[j]);
      if (d > maxSpan) maxSpan = d;
    }
  }
  if (maxSpan <= 1e-9) return true;
  const minDist = maxSpan * 1e-6;
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      if (dist2D(pts[i], pts[j]) <= minDist) return true;
    }
  }
  return false;
}

/**
 * Verify that normalized points span a non-degenerate 2D region (not collinear
 * or collapsed into a thin sliver). Works for both 4-point quads and N >= 4 sets.
 */
function hasNonDegenerate2DSpan(normPts: readonly HomographyPoint2D[]): boolean {
  // 1. Check 2x2 covariance eigenvalues (detects overall collinearity for any N)
  const n = normPts.length;
  let cxx = 0;
  let cyy = 0;
  let cxy = 0;
  for (let i = 0; i < n; i++) {
    const p = normPts[i];
    cxx += p.x * p.x;
    cyy += p.y * p.y;
    cxy += p.x * p.y;
  }
  cxx /= n;
  cyy /= n;
  cxy /= n;

  const trace = cxx + cyy;
  const det = cxx * cyy - cxy * cxy;
  if (!Number.isFinite(det) || trace <= 1e-9) return false;
  const disc = Math.max(0, (trace * trace) / 4 - det);
  const lambdaMin = trace / 2 - Math.sqrt(disc);
  const lambdaMax = trace / 2 + Math.sqrt(disc);
  if (lambdaMax <= 1e-9 || lambdaMin / lambdaMax < MIN_NORM_AREA_FRACTION) {
    return false;
  }

  // 2. For exact 4-point solves, no three points may be nearly collinear
  if (n === 4) {
    const triples: Array<[number, number, number]> = [
      [0, 1, 2],
      [0, 1, 3],
      [0, 2, 3],
      [1, 2, 3],
    ];
    for (const [i, j, k] of triples) {
      const a = normPts[i];
      const b = normPts[j];
      const c = normPts[k];
      const e1x = b.x - a.x;
      const e1y = b.y - a.y;
      const e2x = c.x - a.x;
      const e2y = c.y - a.y;
      const lenProd = Math.hypot(e1x, e1y) * Math.hypot(e2x, e2y);
      if (lenProd <= 1e-9) return false;
      const sinTheta = Math.abs(cross2D(e1x, e1y, e2x, e2y)) / lenProd;
      if (sinTheta < 1e-3) return false;
    }
  }

  return true;
}

// ---------------------------------------------------------------------------
// Exact Symmetric 9x9 Cyclic Jacobi Eigensolver (for DLT A^T A)
// ---------------------------------------------------------------------------

function jacobiEigenSymmetric9x9(matrixInput: Float64Array): {
  eigenvalues: number[];
  eigenvectors: Float64Array; // column-major: column k at [row * 9 + k]
} {
  const N = 9;
  const a = new Float64Array(matrixInput);
  const v = new Float64Array(N * N);
  for (let i = 0; i < N; i++) {
    v[i * N + i] = 1;
  }

  const maxSweeps = 120;
  for (let sweep = 0; sweep < maxSweeps; sweep++) {
    let maxOffDiag = 0;
    for (let p = 0; p < N - 1; p++) {
      for (let q = p + 1; q < N; q++) {
        const val = Math.abs(a[p * N + q]);
        if (val > maxOffDiag) maxOffDiag = val;
      }
    }
    if (maxOffDiag < 1e-15) break;

    for (let p = 0; p < N - 1; p++) {
      for (let q = p + 1; q < N; q++) {
        const apq = a[p * N + q];
        if (Math.abs(apq) < 1e-16) continue;

        const app = a[p * N + p];
        const aqq = a[q * N + q];
        const tau = (aqq - app) / (2 * apq);
        const t =
          tau >= 0
            ? 1 / (tau + Math.sqrt(1 + tau * tau))
            : -1 / (-tau + Math.sqrt(1 + tau * tau));
        const c = 1 / Math.sqrt(1 + t * t);
        const s = t * c;

        // Rotate matrix a
        a[p * N + p] = app - t * apq;
        a[q * N + q] = aqq + t * apq;
        a[p * N + q] = 0;
        a[q * N + p] = 0;

        for (let r = 0; r < N; r++) {
          if (r === p || r === q) continue;
          const arp = a[r * N + p];
          const arq = a[r * N + q];
          const nextRp = c * arp - s * arq;
          const nextRq = s * arp + c * arq;
          a[r * N + p] = nextRp;
          a[p * N + r] = nextRp;
          a[r * N + q] = nextRq;
          a[q * N + r] = nextRq;
        }

        // Accumulate eigenvectors
        for (let r = 0; r < N; r++) {
          const vrp = v[r * N + p];
          const vrq = v[r * N + q];
          v[r * N + p] = c * vrp - s * vrq;
          v[r * N + q] = s * vrp + c * vrq;
        }
      }
    }
  }

  const eigenvalues: number[] = [];
  for (let i = 0; i < N; i++) {
    eigenvalues.push(Math.max(0, a[i * N + i]));
  }
  return { eigenvalues, eigenvectors: v };
}

function evaluatePointErrors(
  h: Matrix3x3,
  srcPoints: readonly HomographyPoint2D[],
  dstPoints: readonly HomographyPoint2D[],
  description: string,
  isTrivialZeroFit: boolean
): ReprojectionErrorStats | null {
  const perPointErrorsPx: number[] = [];
  let sumSq = 0;
  let maxErrorPx = 0;

  for (let i = 0; i < srcPoints.length; i++) {
    const proj = transformPoint(h, srcPoints[i]);
    if (!proj) return null;
    const err = dist2D(proj, dstPoints[i]);
    if (!Number.isFinite(err)) return null;
    perPointErrorsPx.push(err);
    sumSq += err * err;
    if (err > maxErrorPx) maxErrorPx = err;
  }

  return {
    rmsePx: Math.sqrt(sumSq / srcPoints.length),
    maxErrorPx,
    perPointErrorsPx,
    isTrivialZeroFit,
    description,
  };
}

/**
 * Compute a numerically stable 3x3 projective homography `H` mapping `srcPoints -> dstPoints`
 * using Hartley-normalized DLT and symmetric Jacobi eigendecomposition of `A^T A`.
 *
 * Accepts 4 exact point pairs OR N > 4 overdetermined point pairs.
 */
export function computeHomography(
  srcPoints: readonly HomographyPoint2D[],
  dstPoints: readonly HomographyPoint2D[],
  options?: { minConditionRatio?: number; fitDescription?: string }
): HomographySolveResult {
  if (!Array.isArray(srcPoints) || !Array.isArray(dstPoints)) {
    return {
      ok: false,
      errorCode: 'INSUFFICIENT_POINTS',
      message: 'Source and destination point arrays are required.',
    };
  }
  if (srcPoints.length !== dstPoints.length) {
    return {
      ok: false,
      errorCode: 'POINT_COUNT_MISMATCH',
      message: `Point count mismatch: ${srcPoints.length} source points vs ${dstPoints.length} destination points.`,
    };
  }
  if (srcPoints.length < 4) {
    return {
      ok: false,
      errorCode: 'INSUFFICIENT_POINTS',
      message: `At least 4 non-collinear correspondences are required (received ${srcPoints.length}).`,
    };
  }
  if (!srcPoints.every(isFinitePoint) || !dstPoints.every(isFinitePoint)) {
    return {
      ok: false,
      errorCode: 'NON_FINITE_INPUT',
      message: 'Input coordinates contain non-finite values (NaN or Infinity).',
    };
  }
  if (hasDuplicatePoints(srcPoints) || hasDuplicatePoints(dstPoints)) {
    return {
      ok: false,
      errorCode: 'DUPLICATE_POINTS',
      message: 'Input points contain duplicate or coincident coordinates.',
    };
  }

  const normSrc = normalizePoints2D(srcPoints);
  const normDst = normalizePoints2D(dstPoints);
  if (!normSrc || !normDst) {
    return {
      ok: false,
      errorCode: 'DEGENERATE_GEOMETRY',
      message: 'Input points have zero spatial spread and cannot define a plane.',
    };
  }

  if (!hasNonDegenerate2DSpan(normSrc.points) || !hasNonDegenerate2DSpan(normDst.points)) {
    return {
      ok: false,
      errorCode: 'DEGENERATE_GEOMETRY',
      message: 'Input points are collinear or nearly degenerate in 2D.',
    };
  }

  // Accumulate symmetric 9x9 normal matrix A^T A directly without allocating 2N x 9 matrix
  const ata = new Float64Array(81);
  const n = srcPoints.length;
  for (let i = 0; i < n; i++) {
    const x = normSrc.points[i].x;
    const y = normSrc.points[i].y;
    const u = normDst.points[i].x;
    const v = normDst.points[i].y;

    // Row 1: [-x, -y, -1, 0, 0, 0, u*x, u*y, u]
    const r1 = [-x, -y, -1, 0, 0, 0, u * x, u * y, u];
    // Row 2: [0, 0, 0, -x, -y, -1, v*x, v*y, v]
    const r2 = [0, 0, 0, -x, -y, -1, v * x, v * y, v];

    for (let row = 0; row < 9; row++) {
      for (let col = row; col < 9; col++) {
        ata[row * 9 + col] += r1[row] * r1[col] + r2[row] * r2[col];
      }
    }
  }
  // Mirror upper triangle to lower triangle
  for (let row = 0; row < 9; row++) {
    for (let col = 0; col < row; col++) {
      ata[row * 9 + col] = ata[col * 9 + row];
    }
  }

  const { eigenvalues, eigenvectors } = jacobiEigenSymmetric9x9(ata);
  const indices = [0, 1, 2, 3, 4, 5, 6, 7, 8].sort(
    (a, b) => eigenvalues[a] - eigenvalues[b]
  );

  const minEig = eigenvalues[indices[0]];
  const secondMinEig = eigenvalues[indices[1]];
  const maxEig = eigenvalues[indices[8]];

  const minConditionRatio = options?.minConditionRatio ?? MIN_CONDITION_RATIO;
  if (!Number.isFinite(maxEig) || maxEig <= 1e-15) {
    return {
      ok: false,
      errorCode: 'ILL_CONDITIONED',
      message: 'Normalized DLT matrix has zero energy (degenerate configuration).',
    };
  }
  const conditionRatio = secondMinEig / maxEig;
  if (!Number.isFinite(conditionRatio) || conditionRatio < minConditionRatio) {
    return {
      ok: false,
      errorCode: 'ILL_CONDITIONED',
      message: `Homography configuration is numerically ill-conditioned (rank ratio ${conditionRatio.toExponential(
        2
      )}).`,
    };
  }

  const minCol = indices[0];
  const hNormRaw: Matrix3x3 = [
    eigenvectors[0 * 9 + minCol],
    eigenvectors[1 * 9 + minCol],
    eigenvectors[2 * 9 + minCol],
    eigenvectors[3 * 9 + minCol],
    eigenvectors[4 * 9 + minCol],
    eigenvectors[5 * 9 + minCol],
    eigenvectors[6 * 9 + minCol],
    eigenvectors[7 * 9 + minCol],
    eigenvectors[8 * 9 + minCol],
  ];

  // Invert in Hartley-normalized space so large coordinate offsets never cause
  // false singularity rejection from Frobenius-norm inflation of translation terms.
  const hNormInv = invertHomography(hNormRaw);
  if (!hNormInv) {
    return {
      ok: false,
      errorCode: 'SINGULAR_MATRIX',
      message: 'Computed homography matrix is singular and cannot be inverted.',
    };
  }

  // Denormalize: H = T_dst^-1 * H_norm * T_src
  const hUnnorm = mulMat3(normDst.Tinv, mulMat3(hNormRaw, normSrc.T));
  if (!hUnnorm.every((val) => Number.isFinite(val))) {
    return {
      ok: false,
      errorCode: 'NON_FINITE_RESULT',
      message: 'Computed homography matrix contains non-finite values.',
    };
  }

  const matrix = normalizeHomographyScale(hUnnorm);
  if (!matrix.every((val) => Number.isFinite(val))) {
    return {
      ok: false,
      errorCode: 'NON_FINITE_RESULT',
      message: 'Normalized homography matrix contains non-finite values.',
    };
  }

  // Cheirality check: all source points must share the same projective denominator sign
  let wSign = 0;
  for (let i = 0; i < n; i++) {
    const p = srcPoints[i];
    const w = matrix[6] * p.x + matrix[7] * p.y + matrix[8];
    const wScale = Math.max(
      Math.abs(matrix[6] * p.x),
      Math.abs(matrix[7] * p.y),
      Math.abs(matrix[8]),
      1
    );
    if (!Number.isFinite(w) || Math.abs(w) <= 1e-10 * wScale) {
      return {
        ok: false,
        errorCode: 'PROJECTIVE_INVERSION',
        message: 'One or more reference points project onto the camera vanishing line.',
      };
    }
    const s = w > 0 ? 1 : -1;
    if (wSign === 0) wSign = s;
    else if (wSign !== s) {
      return {
        ok: false,
        errorCode: 'PROJECTIVE_INVERSION',
        message:
          'Homography wraps across the vanishing line (inconsistent projective depth sign).',
      };
    }
  }

  const invUnnorm = mulMat3(normSrc.Tinv, mulMat3(hNormInv, normDst.T));
  const inverse = normalizeHomographyScale(invUnnorm);
  if (!inverse.every((val) => Number.isFinite(val))) {
    return {
      ok: false,
      errorCode: 'NON_FINITE_RESULT',
      message: 'Computed inverse homography matrix contains non-finite values.',
    };
  }

  const isTrivialZeroFit = n === 4;
  const fitError = evaluatePointErrors(
    matrix,
    srcPoints,
    dstPoints,
    options?.fitDescription ??
      (isTrivialZeroFit
        ? 'In-sample residual of an exact 4-point homography (near zero by algebraic construction — NOT an independent accuracy measure).'
        : `In-sample least-squares fitting residual across ${n} point correspondences (${
            2 * n - 8
          } redundant degrees of freedom).`),
    isTrivialZeroFit
  );

  if (!fitError) {
    return {
      ok: false,
      errorCode: 'NON_FINITE_RESULT',
      message: 'Failed to evaluate reprojection residuals on the computed homography.',
    };
  }

  return {
    ok: true,
    matrix,
    inverse,
    pointCount: n,
    conditionRatio,
    normalizedMinSingularValue: Math.sqrt(Math.max(0, minEig)),
    fitError,
  };
}

// ---------------------------------------------------------------------------
// Physical Paper Boundary Geometry
// ---------------------------------------------------------------------------

/**
 * Return the four physical corners of the drawing paper in board millimetres,
 * ordered strictly clockwise: `[TL, TR, BR, BL]`.
 *
 * Uses the exact `DrawingSurfaceGeometry` model (never hardcodes A4 or any preset).
 */
export function getPaperCornersMm(
  drawingSurface: DrawingSurfaceGeometry
): [Point2DMm, Point2DMm, Point2DMm, Point2DMm] | null {
  const { positionMm, widthMm, heightMm } = drawingSurface;
  if (
    !positionMm ||
    !Number.isFinite(positionMm.xMm) ||
    !Number.isFinite(positionMm.yMm) ||
    !Number.isFinite(widthMm) ||
    !Number.isFinite(heightMm) ||
    widthMm <= 0 ||
    heightMm <= 0
  ) {
    return null;
  }

  const x0 = positionMm.xMm;
  const y0 = positionMm.yMm;
  const x1 = x0 + widthMm;
  const y1 = y0 + heightMm;

  return [
    { xMm: x0, yMm: y0 }, // TL
    { xMm: x1, yMm: y0 }, // TR
    { xMm: x1, yMm: y1 }, // BR
    { xMm: x0, yMm: y1 }, // BL
  ];
}

// ---------------------------------------------------------------------------
// Board Marker Correspondence Validation
// ---------------------------------------------------------------------------

function angleDiffDeg(aDeg: number, bDeg: number): number {
  let diff = ((aDeg - bDeg) % 360 + 540) % 360 - 180;
  return Math.abs(diff);
}

/**
 * Validate marker identities, semantic corner slots, orientation consistency,
 * and build the 16 exact physical-to-image corner correspondences.
 */
export function buildBoardCorrespondences(
  board: ArRegistrationBoard,
  detection: BoardDetectionResult
):
  | {
      ok: true;
      correspondences: BoardCornerCorrespondence[];
      centerPairs: { src: HomographyPoint2D[]; dst: HomographyPoint2D[] };
      mirrored: boolean;
      matchedByCorner: Record<MarkerCornerId, MatchedBoardMarker>;
    }
  | {
      ok: false;
      errorCode: 'BOARD_INCOMPLETE' | 'ORIENTATION_AMBIGUOUS' | 'CORRESPONDENCE_INVALID' | 'MARKER_ROTATION_MISMATCH';
      message: string;
    } {
  if (detection.boardId !== board.boardId) {
    return {
      ok: false,
      errorCode: 'CORRESPONDENCE_INVALID',
      message: `Detection belongs to board "${detection.boardId}" rather than "${board.boardId}".`,
    };
  }

  if (detection.orientation.orientationStatus === 'ambiguous' || detection.passConflict) {
    return {
      ok: false,
      errorCode: 'ORIENTATION_AMBIGUOUS',
      message:
        detection.orientation.ambiguityReason ||
        detection.passConflict ||
        'Board orientation is ambiguous.',
    };
  }

  if (detection.detectedMarkers.length !== 4 || detection.missingMarkers.length > 0) {
    return {
      ok: false,
      errorCode: 'BOARD_INCOMPLETE',
      message: `Expected all 4 registration markers (currently ${detection.detectedMarkers.length}/4 detected).`,
    };
  }

  const matchedMap = new Map<MarkerCornerId, MatchedBoardMarker>();
  for (const m of detection.detectedMarkers) {
    if (matchedMap.has(m.corner)) {
      return {
        ok: false,
        errorCode: 'CORRESPONDENCE_INVALID',
        message: `Duplicate marker detection for board corner ${m.corner}.`,
      };
    }
    matchedMap.set(m.corner, m);
  }

  const matchedByCorner = {} as Record<MarkerCornerId, MatchedBoardMarker>;
  for (const corner of CORNER_ORDER) {
    const expected = board.markers.find((bm) => bm.corner === corner);
    const detected = matchedMap.get(corner);
    if (!expected || !detected) {
      return {
        ok: false,
        errorCode: 'BOARD_INCOMPLETE',
        message: `Missing registration marker for corner ${corner}.`,
      };
    }
    if (detected.id !== expected.id) {
      return {
        ok: false,
        errorCode: 'CORRESPONDENCE_INVALID',
        message: `Corner ${corner} matched marker ID #${detected.id}, expected #${expected.id}.`,
      };
    }
    matchedByCorner[corner] = detected;
  }

  const mirroredCount = CORNER_ORDER.filter((c) => matchedByCorner[c].mirrored).length;
  if (mirroredCount > 0 && mirroredCount < 4) {
    return {
      ok: false,
      errorCode: 'ORIENTATION_AMBIGUOUS',
      message: 'Mixed mirrored and unmirrored markers cannot form a valid correspondence.',
    };
  }
  const mirrored = mirroredCount === 4;

  // Verify every marker's individual corners wind strictly CW in native camera image space
  for (const corner of CORNER_ORDER) {
    const m = matchedByCorner[corner];
    if (!m.corners.every(isFinitePoint)) {
      return {
        ok: false,
        errorCode: 'CORRESPONDENCE_INVALID',
        message: `Marker ${corner} (#${m.id}) contains non-finite corner coordinates.`,
      };
    }
    const area = signedPolygonArea(m.corners);
    if (area <= 1) {
      return {
        ok: false,
        errorCode: 'CORRESPONDENCE_INVALID',
        message: `Marker ${corner} (#${m.id}) corners are degenerate or improperly wound (area=${area.toFixed(
          1
        )} px²).`,
      };
    }
  }

  // Verify each marker's local TL->TR orientation agrees with the board's top edge direction
  // (catches a marker accidentally taped rotated 90°/180° relative to the board blueprint)
  const tlC = matchedByCorner.TL.center;
  const trC = matchedByCorner.TR.center;
  const boardTopEdgeAngleDeg =
    (Math.atan2(trC.y - tlC.y, trC.x - tlC.x) * 180) / Math.PI;
  // For a mirrored board, physical TL->TR runs right-to-left in the camera image,
  // whereas each reordered marker's local corners[0]->corners[1] still points left-to-right.
  const expectedMarkerTopEdgeDeg = mirrored
    ? boardTopEdgeAngleDeg + 180
    : boardTopEdgeAngleDeg;

  for (const corner of CORNER_ORDER) {
    const m = matchedByCorner[corner];
    const diff = angleDiffDeg(m.rotationDeg, expectedMarkerTopEdgeDeg);
    if (diff > MAX_MARKER_ANGLE_MISMATCH_DEG) {
      return {
        ok: false,
        errorCode: 'MARKER_ROTATION_MISMATCH',
        message: `Marker ${corner} (#${m.id}) rotation (${Math.round(
          m.rotationDeg
        )}°) disagrees with board orientation by ${Math.round(
          diff
        )}°. Confirm the corner tab is oriented upright relative to the board.`,
      };
    }
  }

  // Build all 16 physical-to-image corner correspondences & 4 center correspondences
  const correspondences: BoardCornerCorrespondence[] = [];
  const centerSrc: HomographyPoint2D[] = [];
  const centerDst: HomographyPoint2D[] = [];

  for (const corner of CORNER_ORDER) {
    const physical = board.markers.find((bm) => bm.corner === corner)!;
    const detected = matchedByCorner[corner];

    centerSrc.push({ x: physical.centerMm.xMm, y: physical.centerMm.yMm });
    centerDst.push({ x: detected.center.x, y: detected.center.y });

    for (let physIdx = 0; physIdx < 4; physIdx++) {
      const pIdx = physIdx as 0 | 1 | 2 | 3;
      const imgIdx = (mirrored ? MIRROR_CORNER_MAP[pIdx] : pIdx) as 0 | 1 | 2 | 3;
      correspondences.push({
        corner,
        markerId: physical.id,
        physicalCornerIndex: pIdx,
        imageCornerIndex: imgIdx,
        boardMm: physical.cornersMm[pIdx],
        imagePx: detected.corners[imgIdx],
        mirrored,
      });
    }
  }

  return {
    ok: true,
    correspondences,
    centerPairs: { src: centerSrc, dst: centerDst },
    mirrored,
    matchedByCorner,
  };
}

// ---------------------------------------------------------------------------
// Independent Reprojection Validation (Leave-One-Marker-Out)
// ---------------------------------------------------------------------------

export function computeLeaveOneMarkerOutValidation(
  correspondences: readonly BoardCornerCorrespondence[]
): LeaveOneMarkerOutValidation | null {
  let totalSqErr = 0;
  let totalPoints = 0;
  let maxErrorPx = 0;
  let validFoldCount = 0;
  const perMarkerRmsePx: Partial<Record<MarkerCornerId, number>> = {};
  const perMarkerMaxPx: Partial<Record<MarkerCornerId, number>> = {};

  for (const heldOutCorner of CORNER_ORDER) {
    const train = correspondences.filter((c) => c.corner !== heldOutCorner);
    const test = correspondences.filter((c) => c.corner === heldOutCorner);
    if (train.length < 4 || test.length === 0) continue;

    const foldFit = computeHomography(
      train.map((c) => ({ x: c.boardMm.xMm, y: c.boardMm.yMm })),
      train.map((c) => c.imagePx)
    );
    if (!foldFit.ok) continue;

    let foldSq = 0;
    let foldMax = 0;
    let foldOk = true;
    for (const sample of test) {
      const proj = transformPoint(foldFit.matrix, {
        x: sample.boardMm.xMm,
        y: sample.boardMm.yMm,
      });
      if (!proj) {
        foldOk = false;
        break;
      }
      const err = dist2D(proj, sample.imagePx);
      if (!Number.isFinite(err)) {
        foldOk = false;
        break;
      }
      foldSq += err * err;
      if (err > foldMax) foldMax = err;
    }

    if (!foldOk) continue;

    validFoldCount++;
    totalSqErr += foldSq;
    totalPoints += test.length;
    if (foldMax > maxErrorPx) maxErrorPx = foldMax;
    perMarkerRmsePx[heldOutCorner] = Math.sqrt(foldSq / test.length);
    perMarkerMaxPx[heldOutCorner] = foldMax;
  }

  if (validFoldCount === 0 || totalPoints === 0) return null;

  return {
    rmsePx: Math.sqrt(totalSqErr / totalPoints),
    maxErrorPx,
    perMarkerRmsePx,
    perMarkerMaxPx,
    validFoldCount,
    totalFolds: CORNER_ORDER.length,
    description:
      'Independent out-of-sample cross-validation: each fold fits a homography using only 3 markers (12 corners) and measures reprojection error on the 4 completely held-out corners of the 4th marker.',
  };
}

// ---------------------------------------------------------------------------
// Complete Board Alignment & Paper Boundary Projection
// ---------------------------------------------------------------------------

function makeInvalidAlignment(params: {
  status: BoardAlignmentStatus;
  paperSurface: DrawingSurfaceGeometry;
  paperSurfaceSource: PaperSurfaceSource;
  frameWidth: number;
  frameHeight: number;
  errorCode: BoardAlignmentDiagnostics['errorCode'];
  errorMessage: string;
  correspondenceValid?: boolean;
  correspondenceCount?: number;
  mirrored?: boolean | null;
  boardRotationDeg?: number | null;
  computedAt: string;
}): BoardAlignmentDiagnostics {
  return {
    status: params.status,
    valid: false,
    isStableLock: false,
    correspondenceValid: params.correspondenceValid ?? false,
    correspondenceCount: params.correspondenceCount ?? 0,
    boardToImage: null,
    imageToBoard: null,
    conditionRatio: null,
    fitError: null,
    leaveOneMarkerOut: null,
    centerFitToCornersError: null,
    paperSurface: params.paperSurface,
    paperSurfaceSource: params.paperSurfaceSource,
    paperCornersImagePx: null,
    paperQuadWinding: 'none',
    mirrored: params.mirrored ?? null,
    boardRotationDeg: params.boardRotationDeg ?? null,
    frameWidth: params.frameWidth,
    frameHeight: params.frameHeight,
    errorCode: params.errorCode,
    errorMessage: params.errorMessage,
    computedAt: params.computedAt,
    updateState: 'cleared',
    coordinateConvention: {
      physicalSpace: 'board-mm-origin-tl-outer-quiet-zone',
      imageSpace: 'native-camera-image-pixels',
      cornerOrder: ['TL', 'TR', 'BR', 'BL'],
      mirroredCornerMap: [1, 0, 3, 2],
    },
  };
}

function isQuadStrictlyConvexWithWinding(
  pts: readonly [Point2DPx, Point2DPx, Point2DPx, Point2DPx]
): 'cw' | 'ccw' | 'degenerate' {
  const area = signedPolygonArea(pts);
  if (!Number.isFinite(area) || Math.abs(area) < 10) return 'degenerate';

  const signs: number[] = [];
  for (let i = 0; i < 4; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    const c = pts[(i + 2) % 4];
    const cr = cross2D(b.x - a.x, b.y - a.y, c.x - b.x, c.y - b.y);
    if (!Number.isFinite(cr) || Math.abs(cr) < 1e-3) return 'degenerate';
    signs.push(cr > 0 ? 1 : -1);
  }
  if (signs.every((s) => s > 0)) return 'cw';
  if (signs.every((s) => s < 0)) return 'ccw';
  return 'degenerate';
}

/**
 * Lightweight signature for skipping redundant homography recomputations when
 * detected marker corners, board identity, paper surface, and stability state
 * have not changed.
 */
export function buildAlignmentCacheSignature(
  board: ArRegistrationBoard,
  drawingSurface: DrawingSurfaceGeometry,
  detection: BoardDetectionResult
): string {
  const q = (n: number) => Math.round(n * 4) / 4; // 0.25 px quantization
  const markerPart = detection.detectedMarkers
    .map(
      (m) =>
        `${m.corner}:${m.id}:${m.mirrored ? 1 : 0}:` +
        m.corners.map((c) => `${q(c.x)},${q(c.y)}`).join(',')
    )
    .join(';');
  return [
    board.boardId,
    drawingSurface.positionMm.xMm,
    drawingSurface.positionMm.yMm,
    drawingSurface.widthMm,
    drawingSurface.heightMm,
    detection.frameWidth,
    detection.frameHeight,
    detection.detectionStatus,
    detection.frameStatus,
    detection.stability.stabilityState,
    detection.orientation.orientationStatus,
    markerPart,
  ].join('|');
}

/**
 * Compute board-to-image homography, independent cross-validation errors, and
 * projected physical paper boundary from the current detection result.
 */
export function computeBoardAlignment(params: {
  board: ArRegistrationBoard;
  drawingSurface: DrawingSurfaceGeometry;
  paperSurfaceSource?: PaperSurfaceSource;
  detection: BoardDetectionResult | null;
  /** Respect Stage 2A stability lock/holding state (default true). */
  requireLiveFourMarkers?: boolean;
}): BoardAlignmentDiagnostics {
  const {
    board,
    drawingSurface,
    paperSurfaceSource = 'board-reference',
    detection,
    requireLiveFourMarkers = true,
  } = params;

  const computedAt = detection?.detectedAt ?? new Date().toISOString();
  const paperCornersMm = getPaperCornersMm(drawingSurface);
  if (!paperCornersMm) {
    return makeInvalidAlignment({
      status: 'homography-invalid',
      paperSurface: drawingSurface,
      paperSurfaceSource,
      frameWidth: detection?.frameWidth ?? 0,
      frameHeight: detection?.frameHeight ?? 0,
      errorCode: 'INVALID_SURFACE',
      errorMessage: 'Project drawing paper dimensions or position are invalid.',
      computedAt,
    });
  }

  if (!detection) {
    return makeInvalidAlignment({
      status: 'tracking-lost',
      paperSurface: drawingSurface,
      paperSurfaceSource,
      frameWidth: 0,
      frameHeight: 0,
      errorCode: 'BOARD_INCOMPLETE',
      errorMessage: 'Waiting for registration board detection.',
      computedAt,
    });
  }

  // Do not show a stale/misleading paper boundary while holding through a brief dropout
  if (
    requireLiveFourMarkers &&
    detection.stability.stabilityState === 'holding' &&
    detection.frameStatus !== 'four-detected'
  ) {
    return makeInvalidAlignment({
      status: 'holding',
      paperSurface: drawingSurface,
      paperSurfaceSource,
      frameWidth: detection.frameWidth,
      frameHeight: detection.frameHeight,
      errorCode: 'BOARD_INCOMPLETE',
      errorMessage:
        'A corner marker momentarily disappeared. Live paper boundary paused until all four markers return.',
      mirrored: detection.orientation.isMirrored,
      boardRotationDeg: detection.orientation.boardRotationDeg,
      computedAt,
    });
  }

  if (detection.orientation.orientationStatus === 'ambiguous' || detection.passConflict) {
    return makeInvalidAlignment({
      status: 'ambiguous',
      paperSurface: drawingSurface,
      paperSurfaceSource,
      frameWidth: detection.frameWidth,
      frameHeight: detection.frameHeight,
      errorCode: 'ORIENTATION_AMBIGUOUS',
      errorMessage:
        detection.orientation.ambiguityReason ||
        detection.passConflict ||
        'Board orientation is ambiguous; paper boundary suppressed.',
      mirrored: detection.orientation.isMirrored,
      boardRotationDeg: detection.orientation.boardRotationDeg,
      computedAt,
    });
  }

  if (detection.detectedMarkers.length < 4 || detection.missingMarkers.length > 0) {
    return makeInvalidAlignment({
      status: 'tracking-lost',
      paperSurface: drawingSurface,
      paperSurfaceSource,
      frameWidth: detection.frameWidth,
      frameHeight: detection.frameHeight,
      errorCode: 'BOARD_INCOMPLETE',
      errorMessage: `Tracking incomplete (${detection.detectedMarkers.length}/4 markers visible).`,
      correspondenceCount: detection.detectedMarkers.length * 4,
      computedAt,
    });
  }

  // 1. Validate correspondences (all 4 saved marker IDs, orientations, corner windings)
  const corrResult = buildBoardCorrespondences(board, detection);
  if (!corrResult.ok) {
    return makeInvalidAlignment({
      status:
        corrResult.errorCode === 'ORIENTATION_AMBIGUOUS'
          ? 'ambiguous'
          : corrResult.errorCode === 'BOARD_INCOMPLETE'
          ? 'tracking-lost'
          : 'correspondence-invalid',
      paperSurface: drawingSurface,
      paperSurfaceSource,
      frameWidth: detection.frameWidth,
      frameHeight: detection.frameHeight,
      errorCode: corrResult.errorCode,
      errorMessage: corrResult.message,
      computedAt,
    });
  }

  const { correspondences, centerPairs, mirrored } = corrResult;
  const src16 = correspondences.map((c) => ({ x: c.boardMm.xMm, y: c.boardMm.yMm }));
  const dst16 = correspondences.map((c) => c.imagePx);

  // 2. Solve overdetermined 16-corner homography (32 equations, 8 DOF)
  const solve = computeHomography(src16, dst16, {
    fitDescription:
      'In-sample least-squares residual across all 16 detected marker corners (24 redundant degrees of freedom).',
  });
  if (!solve.ok) {
    return makeInvalidAlignment({
      status: 'homography-invalid',
      paperSurface: drawingSurface,
      paperSurfaceSource,
      frameWidth: detection.frameWidth,
      frameHeight: detection.frameHeight,
      errorCode: solve.errorCode,
      errorMessage: solve.message,
      correspondenceValid: true,
      correspondenceCount: correspondences.length,
      mirrored,
      boardRotationDeg: detection.orientation.boardRotationDeg,
      computedAt,
    });
  }

  // 3. Check Jacobian handedness agrees with mirrored state at board center
  const boardCenterMm = {
    x: drawingSurface.positionMm.xMm + drawingSurface.widthMm / 2,
    y: drawingSurface.positionMm.yMm + drawingSurface.heightMm / 2,
  };
  const jacSign = homographyJacobianSign(solve.matrix, boardCenterMm);
  if ((mirrored && jacSign >= 0) || (!mirrored && jacSign <= 0)) {
    return makeInvalidAlignment({
      status: 'homography-invalid',
      paperSurface: drawingSurface,
      paperSurfaceSource,
      frameWidth: detection.frameWidth,
      frameHeight: detection.frameHeight,
      errorCode: 'MIRROR_HANDEDNESS_MISMATCH',
      errorMessage: `Homography Jacobian handedness (${jacSign > 0 ? 'CW' : 'CCW'}) contradicts detected mirror state (${mirrored ? 'mirrored' : 'normal'}).`,
      correspondenceValid: false,
      correspondenceCount: correspondences.length,
      mirrored,
      boardRotationDeg: detection.orientation.boardRotationDeg,
      computedAt,
    });
  }

  // 4. Project physical paper corners [TL, TR, BR, BL] into native camera-image px
  const paperImagePtsRaw = transformPoints(
    solve.matrix,
    paperCornersMm.map((c) => ({ x: c.xMm, y: c.yMm }))
  );
  if (!paperImagePtsRaw || paperImagePtsRaw.length !== 4) {
    return makeInvalidAlignment({
      status: 'homography-invalid',
      paperSurface: drawingSurface,
      paperSurfaceSource,
      frameWidth: detection.frameWidth,
      frameHeight: detection.frameHeight,
      errorCode: 'PROJECTIVE_INVERSION',
      errorMessage: 'One or more paper corners failed projective transformation.',
      correspondenceValid: true,
      correspondenceCount: correspondences.length,
      mirrored,
      boardRotationDeg: detection.orientation.boardRotationDeg,
      computedAt,
    });
  }

  const paperTuple = paperImagePtsRaw as [Point2DPx, Point2DPx, Point2DPx, Point2DPx];
  const paperQuadWinding = isQuadStrictlyConvexWithWinding(paperTuple);
  const expectedWinding = mirrored ? 'ccw' : 'cw';
  if (paperQuadWinding !== expectedWinding) {
    return makeInvalidAlignment({
      status: 'homography-invalid',
      paperSurface: drawingSurface,
      paperSurfaceSource,
      frameWidth: detection.frameWidth,
      frameHeight: detection.frameHeight,
      errorCode: 'DEGENERATE_GEOMETRY',
      errorMessage: `Projected paper boundary is ${paperQuadWinding} (expected strictly convex ${expectedWinding}).`,
      correspondenceValid: true,
      correspondenceCount: correspondences.length,
      mirrored,
      boardRotationDeg: detection.orientation.boardRotationDeg,
      computedAt,
    });
  }

  // 5. Independent validation metrics (never relying solely on a trivial 4-point fit)
  const leaveOneMarkerOut = computeLeaveOneMarkerOutValidation(correspondences);

  let centerFitToCornersError: ReprojectionErrorStats | null = null;
  const centerSolve = computeHomography(centerPairs.src, centerPairs.dst);
  if (centerSolve.ok) {
    centerFitToCornersError = evaluatePointErrors(
      centerSolve.matrix,
      src16,
      dst16,
      'Independent check: 4-point homography fitted to marker centers only, evaluated across all 16 marker corners.',
      false
    );
  }

  const paperCornersImagePx = CORNER_ORDER.map((corner, idx) => ({
    corner,
    label: CORNER_LABELS[corner],
    boardMm: paperCornersMm[idx],
    imagePx: paperTuple[idx],
  })) as [
    PaperCornerProjection,
    PaperCornerProjection,
    PaperCornerProjection,
    PaperCornerProjection,
  ];

  const isStableLock = detection.stability.isStable && detection.frameStatus === 'four-detected';
  const status: BoardAlignmentStatus = isStableLock ? 'valid' : 'acquiring';

  return {
    status,
    valid: true,
    isStableLock,
    correspondenceValid: true,
    correspondenceCount: correspondences.length,
    boardToImage: solve.matrix,
    imageToBoard: solve.inverse,
    conditionRatio: solve.conditionRatio,
    fitError: solve.fitError,
    leaveOneMarkerOut,
    centerFitToCornersError,
    paperSurface: drawingSurface,
    paperSurfaceSource,
    paperCornersImagePx,
    paperQuadWinding,
    mirrored,
    boardRotationDeg: detection.orientation.boardRotationDeg,
    frameWidth: detection.frameWidth,
    frameHeight: detection.frameHeight,
    errorCode: null,
    errorMessage: null,
    computedAt,
    updateState: 'updated',
    coordinateConvention: {
      physicalSpace: 'board-mm-origin-tl-outer-quiet-zone',
      imageSpace: 'native-camera-image-pixels',
      cornerOrder: ['TL', 'TR', 'BR', 'BL'],
      mirroredCornerMap: [1, 0, 3, 2],
    },
  };
}

// ---------------------------------------------------------------------------
// Video Scaling & Display-Coordinate Mapping (object-contain / object-cover)
// ---------------------------------------------------------------------------

/**
 * Compute exact mapping between native camera image pixels and rendered CSS
 * container pixels, supporting both `contain` (letterbox/pillarbox) and
 * `cover` (aspect-fill cropping).
 */
export function computeVideoDisplayRect(
  containerW: number,
  containerH: number,
  imageW: number,
  imageH: number,
  fitMode: VideoFitMode = 'contain'
): VideoDisplayRect {
  if (containerW <= 0 || containerH <= 0 || imageW <= 0 || imageH <= 0) {
    return {
      fitMode,
      containerW,
      containerH,
      imageW,
      imageH,
      renderW: Math.max(0, containerW),
      renderH: Math.max(0, containerH),
      offsetX: 0,
      offsetY: 0,
      scaleX: 1,
      scaleY: 1,
      cropX: 0,
      cropY: 0,
    };
  }

  const containerAspect = containerW / containerH;
  const imageAspect = imageW / imageH;

  let renderW: number;
  let renderH: number;
  if (fitMode === 'contain') {
    if (imageAspect > containerAspect) {
      renderW = containerW;
      renderH = containerW / imageAspect;
    } else {
      renderH = containerH;
      renderW = containerH * imageAspect;
    }
  } else {
    // 'cover' — fills entire container, cropping overflow equally on opposite sides
    if (imageAspect > containerAspect) {
      renderH = containerH;
      renderW = containerH * imageAspect;
    } else {
      renderW = containerW;
      renderH = containerW / imageAspect;
    }
  }

  const offsetX = (containerW - renderW) / 2;
  const offsetY = (containerH - renderH) / 2;
  const scaleX = renderW / imageW;
  const scaleY = renderH / imageH;
  const cropX = fitMode === 'cover' ? Math.max(0, -offsetX / scaleX) : 0;
  const cropY = fitMode === 'cover' ? Math.max(0, -offsetY / scaleY) : 0;

  return {
    fitMode,
    containerW,
    containerH,
    imageW,
    imageH,
    renderW,
    renderH,
    offsetX,
    offsetY,
    scaleX,
    scaleY,
    cropX,
    cropY,
  };
}

export function mapImagePointToDisplay(pt: Point2DPx, rect: VideoDisplayRect): Point2DPx {
  return {
    x: rect.offsetX + pt.x * rect.scaleX,
    y: rect.offsetY + pt.y * rect.scaleY,
  };
}

export function mapDisplayPointToImage(pt: Point2DPx, rect: VideoDisplayRect): Point2DPx {
  return {
    x: rect.scaleX > 0 ? (pt.x - rect.offsetX) / rect.scaleX : 0,
    y: rect.scaleY > 0 ? (pt.y - rect.offsetY) / rect.scaleY : 0,
  };
}
