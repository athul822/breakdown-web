/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure TypeScript geometry, tracking-safety gate, and projective transform
 * composition service for Stage 3 Advanced AR Reference Image Tracing.
 *
 * Reuses the existing Stage 2B.1 homography (`boardToImage`), calibrated
 * paper geometry (`getPaperCornersMm`), and video display mapping
 * (`computeVideoDisplayRect`, `mapImagePointToDisplay`).
 * Does NOT modify or duplicate the homography solver or calibration math.
 */

import { AlignmentValidationSession } from './alignmentValidationTypes';
import {
  computeVideoDisplayRect,
  getPaperCornersMm,
  mapImagePointToDisplay,
  transformPoint,
} from './homographyService';
import {
  BoardAlignmentDiagnostics,
  Matrix3x3,
  VideoDisplayRect,
  VideoFitMode,
} from './homographyTypes';
import {
  QuadMm,
  QuadPx,
  ReferenceOverlayProjection,
  ReferenceOverlaySuppressionReason,
  ReferenceOverlayTrackingState,
  ReferenceOverlayTransform,
} from './referenceOverlayTypes';
import { DrawingSurfaceGeometry, Point2DMm, Size2DMm } from './types';

export const REFERENCE_OVERLAY_LIMITS = {
  minOpacity: 0,
  maxOpacity: 1,
  minScale: 0.1,
  maxScale: 2.5,
  minOffsetFrac: -0.75,
  maxOffsetFrac: 0.75,
  minRotationDeg: -180,
  maxRotationDeg: 180,
} as const;

export const DEFAULT_REFERENCE_OVERLAY_TRANSFORM: Readonly<ReferenceOverlayTransform> = {
  opacity: 0.5,
  scale: 1.0,
  offsetXFrac: 0,
  offsetYFrac: 0,
  rotationDeg: 0,
  visible: true,
  showPlacementGuide: true,
};

export const SUPPORTED_REFERENCE_MIME_TYPES: readonly string[] = [
  'image/png',
  'image/jpeg',
];

const SUPPORTED_EXTENSIONS = /\.(png|jpe?g)$/i;

function isFinitePositive(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

function isFiniteNumber(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n);
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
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

/**
 * Validate whether a user-selected file is a supported PNG, JPG, or JPEG image.
 * Checks MIME type when provided and falls back to file extension.
 */
export function isSupportedReferenceImageFile(file: {
  name?: string | null;
  type?: string | null;
}): boolean {
  const mime = (file.type ?? '').trim().toLowerCase();
  if (mime.length > 0) {
    // Reject explicitly unsupported MIME types (e.g. svg, gif, webp, pdf)
    if (SUPPORTED_REFERENCE_MIME_TYPES.includes(mime)) return true;
    if (mime === 'image/jpg') return true;
    return false;
  }
  const name = (file.name ?? '').trim();
  return SUPPORTED_EXTENSIONS.test(name);
}

/** Clamp user-adjustable overlay transform values to safe finite ranges. */
export function clampReferenceTransform(
  transform: Partial<ReferenceOverlayTransform>
): ReferenceOverlayTransform {
  return {
    opacity: clamp(
      transform.opacity ?? DEFAULT_REFERENCE_OVERLAY_TRANSFORM.opacity,
      REFERENCE_OVERLAY_LIMITS.minOpacity,
      REFERENCE_OVERLAY_LIMITS.maxOpacity
    ),
    scale: clamp(
      transform.scale ?? DEFAULT_REFERENCE_OVERLAY_TRANSFORM.scale,
      REFERENCE_OVERLAY_LIMITS.minScale,
      REFERENCE_OVERLAY_LIMITS.maxScale
    ),
    offsetXFrac: clamp(
      transform.offsetXFrac ?? DEFAULT_REFERENCE_OVERLAY_TRANSFORM.offsetXFrac,
      REFERENCE_OVERLAY_LIMITS.minOffsetFrac,
      REFERENCE_OVERLAY_LIMITS.maxOffsetFrac
    ),
    offsetYFrac: clamp(
      transform.offsetYFrac ?? DEFAULT_REFERENCE_OVERLAY_TRANSFORM.offsetYFrac,
      REFERENCE_OVERLAY_LIMITS.minOffsetFrac,
      REFERENCE_OVERLAY_LIMITS.maxOffsetFrac
    ),
    rotationDeg: clamp(
      transform.rotationDeg ?? DEFAULT_REFERENCE_OVERLAY_TRANSFORM.rotationDeg,
      REFERENCE_OVERLAY_LIMITS.minRotationDeg,
      REFERENCE_OVERLAY_LIMITS.maxRotationDeg
    ),
    visible: transform.visible ?? DEFAULT_REFERENCE_OVERLAY_TRANSFORM.visible,
    showPlacementGuide:
      transform.showPlacementGuide ??
      DEFAULT_REFERENCE_OVERLAY_TRANSFORM.showPlacementGuide,
  };
}

/**
 * Restore default placement, scale, and rotation while preserving the user's
 * current opacity, visibility, and placement guide preference.
 */
export function resetReferencePlacement(
  current: ReferenceOverlayTransform
): ReferenceOverlayTransform {
  return {
    ...current,
    scale: DEFAULT_REFERENCE_OVERLAY_TRANSFORM.scale,
    offsetXFrac: DEFAULT_REFERENCE_OVERLAY_TRANSFORM.offsetXFrac,
    offsetYFrac: DEFAULT_REFERENCE_OVERLAY_TRANSFORM.offsetYFrac,
    rotationDeg: DEFAULT_REFERENCE_OVERLAY_TRANSFORM.rotationDeg,
  };
}

/**
 * Compute the largest aspect-ratio-preserving ("contain") rectangle for a
 * reference image inside the physical drawing paper dimensions (mm).
 * Works identically for portrait and landscape paper/image combinations.
 */
export function computeBaseFittedImageSizeMm(
  imageWidthPx: number,
  imageHeightPx: number,
  paperWidthMm: number,
  paperHeightMm: number
): Size2DMm | null {
  if (
    !isFinitePositive(imageWidthPx) ||
    !isFinitePositive(imageHeightPx) ||
    !isFinitePositive(paperWidthMm) ||
    !isFinitePositive(paperHeightMm)
  ) {
    return null;
  }

  const imageAspect = imageWidthPx / imageHeightPx;
  const paperAspect = paperWidthMm / paperHeightMm;

  if (imageAspect >= paperAspect) {
    return {
      widthMm: paperWidthMm,
      heightMm: paperWidthMm / imageAspect,
    };
  }
  return {
    widthMm: paperHeightMm * imageAspect,
    heightMm: paperHeightMm,
  };
}

/**
 * Build the exact 3x3 affine matrix mapping reference image pixel coordinates
 * `(u, v)` in `[0, imageWidthPx] × [0, imageHeightPx]` to physical board
 * millimetres `(xMm, yMm)`, preserving image aspect ratio in isotropic mm.
 */
export function composeReferenceImageToBoardMatrix(params: {
  imageWidthPx: number;
  imageHeightPx: number;
  drawingSurface: DrawingSurfaceGeometry;
  transform: ReferenceOverlayTransform;
}): {
  matrix: Matrix3x3;
  baseFittedSizeMm: Size2DMm;
  scaledSizeMm: Size2DMm;
  offsetMm: { xMm: number; yMm: number };
} | null {
  const { imageWidthPx, imageHeightPx, drawingSurface, transform } = params;
  const baseFitted = computeBaseFittedImageSizeMm(
    imageWidthPx,
    imageHeightPx,
    drawingSurface.widthMm,
    drawingSurface.heightMm
  );
  if (
    !baseFitted ||
    !drawingSurface.positionMm ||
    !isFiniteNumber(drawingSurface.positionMm.xMm) ||
    !isFiniteNumber(drawingSurface.positionMm.yMm)
  ) {
    return null;
  }

  const safe = clampReferenceTransform(transform);
  // Uniform mm-per-image-pixel scale preserves aspect ratio with zero distortion
  const mmPerPx = (baseFitted.widthMm / imageWidthPx) * safe.scale;
  const scaledSizeMm: Size2DMm = {
    widthMm: baseFitted.widthMm * safe.scale,
    heightMm: baseFitted.heightMm * safe.scale,
  };

  const rad = (safe.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const offsetMm = {
    xMm: safe.offsetXFrac * drawingSurface.widthMm,
    yMm: safe.offsetYFrac * drawingSurface.heightMm,
  };

  // Image center maps to paper center + paper-relative offset (shifted to board mm)
  const centerBoardX =
    drawingSurface.positionMm.xMm + drawingSurface.widthMm / 2 + offsetMm.xMm;
  const centerBoardY =
    drawingSurface.positionMm.yMm + drawingSurface.heightMm / 2 + offsetMm.yMm;

  const halfW = imageWidthPx / 2;
  const halfH = imageHeightPx / 2;

  // Affine columns for (u - halfW, v - halfH) scaled by mmPerPx, rotated by rad, translated to centerBoard
  const a00 = cos * mmPerPx;
  const a01 = -sin * mmPerPx;
  const a10 = sin * mmPerPx;
  const a11 = cos * mmPerPx;

  const tx = centerBoardX - (a00 * halfW + a01 * halfH);
  const ty = centerBoardY - (a10 * halfW + a11 * halfH);

  const matrix: Matrix3x3 = [a00, a01, tx, a10, a11, ty, 0, 0, 1];
  if (!matrix.every(Number.isFinite)) return null;

  return {
    matrix,
    baseFittedSizeMm: baseFitted,
    scaledSizeMm,
    offsetMm,
  };
}

/**
 * Compute the 4 transformed reference image corners [TL, TR, BR, BL] in both
 * paper-relative mm and physical board mm.
 */
export function computeReferenceCornersMm(params: {
  imageWidthPx: number;
  imageHeightPx: number;
  drawingSurface: DrawingSurfaceGeometry;
  transform: ReferenceOverlayTransform;
}): {
  paperMm: QuadMm;
  boardMm: QuadMm;
  matrix: Matrix3x3;
  baseFittedSizeMm: Size2DMm;
  scaledSizeMm: Size2DMm;
  offsetMm: { xMm: number; yMm: number };
  exceedsPaperBounds: boolean;
} | null {
  const composed = composeReferenceImageToBoardMatrix(params);
  if (!composed) return null;

  const { imageWidthPx, imageHeightPx, drawingSurface } = params;
  const imgCorners = [
    { x: 0, y: 0 },
    { x: imageWidthPx, y: 0 },
    { x: imageWidthPx, y: imageHeightPx },
    { x: 0, y: imageHeightPx },
  ];

  const boardPts: Point2DMm[] = [];
  const paperPts: Point2DMm[] = [];
  let exceedsPaperBounds = false;
  const eps = 1e-4;

  for (const c of imgCorners) {
    const bp = transformPoint(composed.matrix, c);
    if (!bp) return null;
    const px = bp.x - drawingSurface.positionMm.xMm;
    const py = bp.y - drawingSurface.positionMm.yMm;
    boardPts.push({ xMm: bp.x, yMm: bp.y });
    paperPts.push({ xMm: px, yMm: py });

    if (
      px < -eps ||
      px > drawingSurface.widthMm + eps ||
      py < -eps ||
      py > drawingSurface.heightMm + eps
    ) {
      exceedsPaperBounds = true;
    }
  }

  return {
    paperMm: paperPts as QuadMm,
    boardMm: boardPts as QuadMm,
    matrix: composed.matrix,
    baseFittedSizeMm: composed.baseFittedSizeMm,
    scaledSizeMm: composed.scaledSizeMm,
    offsetMm: composed.offsetMm,
    exceedsPaperBounds,
  };
}

/**
 * Exact 3x3 affine matrix converting native camera-image pixels to container
 * CSS display pixels, directly matching `mapImagePointToDisplay()`.
 */
export function composeImageToDisplayMatrix(displayRect: VideoDisplayRect): Matrix3x3 {
  return [
    displayRect.scaleX,
    0,
    displayRect.offsetX,
    0,
    displayRect.scaleY,
    displayRect.offsetY,
    0,
    0,
    1,
  ];
}

/**
 * Normalize a 3x3 projective homography so that all four source image corners
 * evaluate to a strictly positive projective denominator `w > 0`.
 * Returns `null` if any corner crosses or touches the vanishing line.
 */
export function normalizeHomographyForCss(
  h: Matrix3x3,
  imageWidthPx: number,
  imageHeightPx: number
): Matrix3x3 | null {
  if (!h.every(Number.isFinite)) return null;

  const corners = [
    { x: 0, y: 0 },
    { x: imageWidthPx, y: 0 },
    { x: imageWidthPx, y: imageHeightPx },
    { x: 0, y: imageHeightPx },
  ];

  let sign = 0;
  for (const c of corners) {
    const w = h[6] * c.x + h[7] * c.y + h[8];
    const wScale = Math.max(
      Math.abs(h[6] * c.x),
      Math.abs(h[7] * c.y),
      Math.abs(h[8]),
      1
    );
    if (!Number.isFinite(w) || Math.abs(w) <= 1e-10 * wScale) {
      return null;
    }
    const s = w > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) {
      return null;
    }
  }

  // Ensure positive w at every corner so CSS matrix3d never clips or flips behind the eye plane.
  const flipped: Matrix3x3 =
    sign < 0
      ? [-h[0], -h[1], -h[2], -h[3], -h[4], -h[5], -h[6], -h[7], -h[8]]
      : h;

  const scaleRef =
    Math.abs(flipped[8]) > 1e-10
      ? Math.abs(flipped[8])
      : Math.max(...flipped.map(Math.abs), 1);

  const normalized: Matrix3x3 = [
    flipped[0] / scaleRef,
    flipped[1] / scaleRef,
    flipped[2] / scaleRef,
    flipped[3] / scaleRef,
    flipped[4] / scaleRef,
    flipped[5] / scaleRef,
    flipped[6] / scaleRef,
    flipped[7] / scaleRef,
    flipped[8] / scaleRef,
  ];

  return normalized.every(Number.isFinite) ? normalized : null;
}

/**
 * Format a normalized 3x3 projective homography as a column-major CSS `matrix3d(...)`
 * transform mapping 2D element coordinates `(u, v, 0, 1)` to display coordinates `(x, y)`.
 */
export function toCssMatrix3dString(h: Matrix3x3): string {
  const fmt = (n: number) => (Math.abs(n) < 1e-12 ? '0' : n.toPrecision(10));
  return (
    `matrix3d(` +
    `${fmt(h[0])}, ${fmt(h[3])}, 0, ${fmt(h[6])}, ` +
    `${fmt(h[1])}, ${fmt(h[4])}, 0, ${fmt(h[7])}, ` +
    `0, 0, 1, 0, ` +
    `${fmt(h[2])}, ${fmt(h[5])}, 0, ${fmt(h[8])}` +
    `)`
  );
}

/**
 * Format the 4 projected paper corners in CSS display px as a CSS `clip-path: polygon(...)`.
 */
export function formatCssClipPolygon(paperCornersDisplayPx: QuadPx): string {
  const pts = paperCornersDisplayPx.map(
    (p) => `${p.x.toFixed(2)}px ${p.y.toFixed(2)}px`
  );
  return `polygon(${pts.join(', ')})`;
}

/**
 * Strictly evaluate whether the existing tracking and validation subsystems
 * permit presenting the reference overlay as aligned.
 * Never bypasses board movement invalidation or tracking-loss safeguards.
 */
export function evaluateReferenceOverlayTrackingState(
  alignment: BoardAlignmentDiagnostics | null,
  validationSession?: Pick<AlignmentValidationSession, 'status'> | null
): {
  trackingState: ReferenceOverlayTrackingState;
  suppressionReason: ReferenceOverlaySuppressionReason | null;
} {
  if (validationSession?.status === 'invalidated-board-moved') {
    return {
      trackingState: 'invalidated-board-moved',
      suppressionReason: 'board-moved-invalidated',
    };
  }

  if (!alignment) {
    return {
      trackingState: 'tracking-lost',
      suppressionReason: 'tracking-lost',
    };
  }

  switch (alignment.status) {
    case 'valid':
      if (!alignment.valid || !alignment.isStableLock || !alignment.boardToImage || !alignment.paperCornersImagePx) {
        return {
          trackingState: 'homography-invalid',
          suppressionReason: 'homography-invalid',
        };
      }
      return {
        trackingState: 'aligned',
        suppressionReason: null,
      };
    case 'acquiring':
      return {
        trackingState: 'acquiring',
        suppressionReason: 'tracking-acquiring',
      };
    case 'holding':
      return {
        trackingState: 'holding',
        suppressionReason: 'tracking-holding',
      };
    case 'ambiguous':
      return {
        trackingState: 'ambiguous',
        suppressionReason: 'tracking-ambiguous',
      };
    case 'correspondence-invalid':
      return {
        trackingState: 'correspondence-invalid',
        suppressionReason: 'correspondence-invalid',
      };
    case 'homography-invalid':
      return {
        trackingState: 'homography-invalid',
        suppressionReason: 'homography-invalid',
      };
    case 'tracking-lost':
    default:
      return {
        trackingState: 'tracking-lost',
        suppressionReason: 'tracking-lost',
      };
  }
}

/**
 * Compute the complete perspective-aligned reference overlay projection from
 * the existing live homography, calibrated paper geometry, video display box,
 * and paper-relative user transform.
 */
export function computeReferenceOverlayProjection(params: {
  alignment: BoardAlignmentDiagnostics | null;
  drawingSurface: DrawingSurfaceGeometry;
  imageWidthPx: number;
  imageHeightPx: number;
  hasImage: boolean;
  transform: ReferenceOverlayTransform;
  containerW: number;
  containerH: number;
  fitMode?: VideoFitMode;
  validationSession?: Pick<AlignmentValidationSession, 'status'> | null;
  /**
   * Optional Stage 3.2B.1 held projection explicitly authorized by the AR Trace
   * continuity state machine during brief temporary marker occlusion.
   * Default (omitted/null) keeps strict live-4-marker-only suppression unchanged.
   */
  heldProjection?: {
    state: 'occluded' | 'holding' | 'recovering';
    alignment: BoardAlignmentDiagnostics;
  } | null;
}): ReferenceOverlayProjection {
  const {
    alignment,
    drawingSurface,
    imageWidthPx,
    imageHeightPx,
    hasImage,
    transform,
    containerW,
    containerH,
    fitMode = 'contain',
    validationSession = null,
    heldProjection = null,
  } = params;

  const safeTransform = clampReferenceTransform(transform);
  const offsetMm = {
    xMm: isFinitePositive(drawingSurface.widthMm)
      ? safeTransform.offsetXFrac * drawingSurface.widthMm
      : 0,
    yMm: isFinitePositive(drawingSurface.heightMm)
      ? safeTransform.offsetYFrac * drawingSurface.heightMm
      : 0,
  };

  const baseEmpty = (
    trackingState: ReferenceOverlayTrackingState,
    suppressionReason: ReferenceOverlaySuppressionReason
  ): ReferenceOverlayProjection => ({
    shouldRenderImage: false,
    shouldRenderGuide: false,
    trackingState,
    suppressionReason,
    baseFittedSizeMm: null,
    scaledSizeMm: null,
    imageCornersPaperMm: null,
    imageCornersBoardMm: null,
    imageCornersImagePx: null,
    imageCornersDisplayPx: null,
    paperCornersDisplayPx: null,
    imageToDisplayMatrix: null,
    cssMatrix3d: null,
    cssClipPolygon: null,
    exceedsPaperBounds: false,
    offsetMm,
  });

  // 1. Tracking & safety gate (always checked first so invalid states never render)
  const rawGate = evaluateReferenceOverlayTrackingState(alignment, validationSession);
  const canUseHeldProjection =
    rawGate.trackingState !== 'invalidated-board-moved' &&
    rawGate.trackingState !== 'aligned' &&
    rawGate.trackingState !== 'ambiguous' &&
    heldProjection != null &&
    heldProjection.alignment.valid &&
    heldProjection.alignment.isStableLock &&
    heldProjection.alignment.boardToImage != null &&
    heldProjection.alignment.paperCornersImagePx != null;

  const isHeldProjection = canUseHeldProjection;
  const activeAlignment = canUseHeldProjection ? heldProjection!.alignment : alignment;
  const activeTrackingState: ReferenceOverlayTrackingState = canUseHeldProjection
    ? heldProjection!.state
    : rawGate.trackingState;

  if (
    (!canUseHeldProjection && rawGate.trackingState !== 'aligned') ||
    !activeAlignment ||
    !activeAlignment.boardToImage ||
    !activeAlignment.paperCornersImagePx
  ) {
    return baseEmpty(rawGate.trackingState, rawGate.suppressionReason ?? 'tracking-lost');
  }

  // 2. Validate physical paper & display container dimensions
  if (!getPaperCornersMm(drawingSurface)) {
    return baseEmpty(activeTrackingState, 'invalid-surface');
  }
  if (
    !isFinitePositive(containerW) ||
    !isFinitePositive(containerH) ||
    !isFinitePositive(activeAlignment.frameWidth) ||
    !isFinitePositive(activeAlignment.frameHeight)
  ) {
    return baseEmpty(activeTrackingState, 'invalid-container');
  }

  const displayRect = computeVideoDisplayRect(
    containerW,
    containerH,
    activeAlignment.frameWidth,
    activeAlignment.frameHeight,
    fitMode
  );

  // Project calibrated paper boundary corners [TL, TR, BR, BL] into CSS display px
  const paperCornersDisplayPx = activeAlignment.paperCornersImagePx.map((c) =>
    mapImagePointToDisplay(c.imagePx, displayRect)
  ) as QuadPx;
  const cssClipPolygon = formatCssClipPolygon(paperCornersDisplayPx);

  // 3. Validate image asset readiness
  if (!hasImage) {
    return {
      ...baseEmpty(activeTrackingState, 'no-image'),
      paperCornersDisplayPx,
      cssClipPolygon,
    };
  }
  if (!isFinitePositive(imageWidthPx) || !isFinitePositive(imageHeightPx)) {
    return {
      ...baseEmpty(activeTrackingState, 'image-invalid'),
      paperCornersDisplayPx,
      cssClipPolygon,
    };
  }

  // 4. Compute paper-relative & board-space reference corners (strictly aspect-preserving)
  const refCorners = computeReferenceCornersMm({
    imageWidthPx,
    imageHeightPx,
    drawingSurface,
    transform: safeTransform,
  });
  if (!refCorners) {
    return {
      ...baseEmpty(activeTrackingState, 'invalid-surface'),
      paperCornersDisplayPx,
      cssClipPolygon,
    };
  }

  // 5. Compose exact projective homography: ref image px -> board mm -> cam image px -> CSS display px
  const mCamToCss = composeImageToDisplayMatrix(displayRect);
  const rawComposite = mulMat3(
    mCamToCss,
    mulMat3(activeAlignment.boardToImage, refCorners.matrix)
  );
  const imageToDisplayMatrix = normalizeHomographyForCss(
    rawComposite,
    imageWidthPx,
    imageHeightPx
  );
  if (!imageToDisplayMatrix) {
    return {
      ...baseEmpty(activeTrackingState, 'projective-inversion'),
      baseFittedSizeMm: refCorners.baseFittedSizeMm,
      scaledSizeMm: refCorners.scaledSizeMm,
      imageCornersPaperMm: refCorners.paperMm,
      imageCornersBoardMm: refCorners.boardMm,
      paperCornersDisplayPx,
      cssClipPolygon,
      exceedsPaperBounds: refCorners.exceedsPaperBounds,
    };
  }

  // 6. Also compute projected image corners in native camera px and CSS display px
  const imgCornersPxSrc = [
    { x: 0, y: 0 },
    { x: imageWidthPx, y: 0 },
    { x: imageWidthPx, y: imageHeightPx },
    { x: 0, y: imageHeightPx },
  ];
  const imageCornersImagePxRaw = refCorners.boardMm.map((pt) =>
    transformPoint(activeAlignment.boardToImage!, { x: pt.xMm, y: pt.yMm })
  );
  if (imageCornersImagePxRaw.some((p) => p === null)) {
    return {
      ...baseEmpty(activeTrackingState, 'projective-inversion'),
      baseFittedSizeMm: refCorners.baseFittedSizeMm,
      scaledSizeMm: refCorners.scaledSizeMm,
      imageCornersPaperMm: refCorners.paperMm,
      imageCornersBoardMm: refCorners.boardMm,
      paperCornersDisplayPx,
      cssClipPolygon,
      exceedsPaperBounds: refCorners.exceedsPaperBounds,
    };
  }
  const imageCornersImagePx = imageCornersImagePxRaw as QuadPx;
  const imageCornersDisplayPx = imgCornersPxSrc.map((pt) => {
    const mapped = transformPoint(imageToDisplayMatrix, pt);
    return mapped ?? { x: 0, y: 0 };
  }) as QuadPx;

  const shouldRenderImage = safeTransform.visible;
  const shouldRenderGuide = safeTransform.showPlacementGuide && safeTransform.visible;

  return {
    shouldRenderImage,
    shouldRenderGuide,
    isHeldProjection,
    trackingState: activeTrackingState,
    suppressionReason: shouldRenderImage ? null : 'hidden-by-user',
    baseFittedSizeMm: refCorners.baseFittedSizeMm,
    scaledSizeMm: refCorners.scaledSizeMm,
    imageCornersPaperMm: refCorners.paperMm,
    imageCornersBoardMm: refCorners.boardMm,
    imageCornersImagePx,
    imageCornersDisplayPx,
    paperCornersDisplayPx,
    imageToDisplayMatrix,
    cssMatrix3d: toCssMatrix3dString(imageToDisplayMatrix),
    cssClipPolygon,
    exceedsPaperBounds: refCorners.exceedsPaperBounds,
    offsetMm: refCorners.offsetMm,
  };
}

/**
 * Compute the perspective-aligned reference overlay projection EXCLUSIVELY
 * from an immutable `LockedAlignmentSnapshot`.
 *
 * By contract, this function takes NO live alignment, NO marker count, NO
 * validation session, and NO monitoring status. Temporary marker occlusion,
 * complete marker loss, movement warnings, and tracking interruptions can
 * NEVER hide, invalidate, or alter the locked projection.
 */
export function computeLockedReferenceOverlayProjection(params: {
  lockedSnapshot: {
    readonly drawingSurface: DrawingSurfaceGeometry;
    readonly boardToImage: Matrix3x3;
    readonly frameWidth: number;
    readonly frameHeight: number;
    readonly paperCornersImagePx: readonly [
      { readonly imagePx: { readonly x: number; readonly y: number } },
      { readonly imagePx: { readonly x: number; readonly y: number } },
      { readonly imagePx: { readonly x: number; readonly y: number } },
      { readonly imagePx: { readonly x: number; readonly y: number } }
    ];
    readonly referenceTransform: ReferenceOverlayTransform;
  };
  imageWidthPx: number;
  imageHeightPx: number;
  hasImage: boolean;
  /** Optional user-controlled transform override (opacity/visibility/placement tweaks). */
  transform?: ReferenceOverlayTransform;
  containerW: number;
  containerH: number;
  fitMode?: VideoFitMode;
}): ReferenceOverlayProjection {
  const {
    lockedSnapshot,
    imageWidthPx,
    imageHeightPx,
    hasImage,
    containerW,
    containerH,
    fitMode = 'contain',
  } = params;
  const drawingSurface = lockedSnapshot.drawingSurface;
  const safeTransform = clampReferenceTransform(
    params.transform ?? lockedSnapshot.referenceTransform
  );
  const offsetMm = {
    xMm: isFinitePositive(drawingSurface.widthMm)
      ? safeTransform.offsetXFrac * drawingSurface.widthMm
      : 0,
    yMm: isFinitePositive(drawingSurface.heightMm)
      ? safeTransform.offsetYFrac * drawingSurface.heightMm
      : 0,
  };

  const baseEmpty = (
    suppressionReason: ReferenceOverlaySuppressionReason
  ): ReferenceOverlayProjection => ({
    shouldRenderImage: false,
    shouldRenderGuide: false,
    isHeldProjection: true,
    trackingState: 'aligned',
    suppressionReason,
    baseFittedSizeMm: null,
    scaledSizeMm: null,
    imageCornersPaperMm: null,
    imageCornersBoardMm: null,
    imageCornersImagePx: null,
    imageCornersDisplayPx: null,
    paperCornersDisplayPx: null,
    imageToDisplayMatrix: null,
    cssMatrix3d: null,
    cssClipPolygon: null,
    exceedsPaperBounds: false,
    offsetMm,
  });

  if (!getPaperCornersMm(drawingSurface)) {
    return baseEmpty('invalid-surface');
  }
  if (
    !isFinitePositive(containerW) ||
    !isFinitePositive(containerH) ||
    !isFinitePositive(lockedSnapshot.frameWidth) ||
    !isFinitePositive(lockedSnapshot.frameHeight)
  ) {
    return baseEmpty('invalid-container');
  }

  const displayRect = computeVideoDisplayRect(
    containerW,
    containerH,
    lockedSnapshot.frameWidth,
    lockedSnapshot.frameHeight,
    fitMode
  );

  const paperCornersDisplayPx = lockedSnapshot.paperCornersImagePx.map((c) =>
    mapImagePointToDisplay({ x: c.imagePx.x, y: c.imagePx.y }, displayRect)
  ) as QuadPx;
  const cssClipPolygon = formatCssClipPolygon(paperCornersDisplayPx);

  if (!hasImage) {
    return {
      ...baseEmpty('no-image'),
      paperCornersDisplayPx,
      cssClipPolygon,
    };
  }
  if (!isFinitePositive(imageWidthPx) || !isFinitePositive(imageHeightPx)) {
    return {
      ...baseEmpty('image-invalid'),
      paperCornersDisplayPx,
      cssClipPolygon,
    };
  }

  const refCorners = computeReferenceCornersMm({
    imageWidthPx,
    imageHeightPx,
    drawingSurface,
    transform: safeTransform,
  });
  if (!refCorners) {
    return {
      ...baseEmpty('invalid-surface'),
      paperCornersDisplayPx,
      cssClipPolygon,
    };
  }

  const mCamToCss = composeImageToDisplayMatrix(displayRect);
  const rawComposite = mulMat3(
    mCamToCss,
    mulMat3(lockedSnapshot.boardToImage, refCorners.matrix)
  );
  const imageToDisplayMatrix = normalizeHomographyForCss(
    rawComposite,
    imageWidthPx,
    imageHeightPx
  );
  if (!imageToDisplayMatrix) {
    return {
      ...baseEmpty('projective-inversion'),
      baseFittedSizeMm: refCorners.baseFittedSizeMm,
      scaledSizeMm: refCorners.scaledSizeMm,
      imageCornersPaperMm: refCorners.paperMm,
      imageCornersBoardMm: refCorners.boardMm,
      paperCornersDisplayPx,
      cssClipPolygon,
      exceedsPaperBounds: refCorners.exceedsPaperBounds,
    };
  }

  const imgCornersPxSrc = [
    { x: 0, y: 0 },
    { x: imageWidthPx, y: 0 },
    { x: imageWidthPx, y: imageHeightPx },
    { x: 0, y: imageHeightPx },
  ];
  const imageCornersImagePxRaw = refCorners.boardMm.map((pt) =>
    transformPoint(lockedSnapshot.boardToImage, { x: pt.xMm, y: pt.yMm })
  );
  if (imageCornersImagePxRaw.some((p) => p === null)) {
    return {
      ...baseEmpty('projective-inversion'),
      baseFittedSizeMm: refCorners.baseFittedSizeMm,
      scaledSizeMm: refCorners.scaledSizeMm,
      imageCornersPaperMm: refCorners.paperMm,
      imageCornersBoardMm: refCorners.boardMm,
      paperCornersDisplayPx,
      cssClipPolygon,
      exceedsPaperBounds: refCorners.exceedsPaperBounds,
    };
  }
  const imageCornersImagePx = imageCornersImagePxRaw as QuadPx;
  const imageCornersDisplayPx = imgCornersPxSrc.map((pt) => {
    const mapped = transformPoint(imageToDisplayMatrix, pt);
    return mapped ?? { x: 0, y: 0 };
  }) as QuadPx;

  const shouldRenderImage = safeTransform.visible;
  const shouldRenderGuide = safeTransform.showPlacementGuide && safeTransform.visible;

  return {
    shouldRenderImage,
    shouldRenderGuide,
    isHeldProjection: true,
    trackingState: 'aligned',
    suppressionReason: shouldRenderImage ? null : 'hidden-by-user',
    baseFittedSizeMm: refCorners.baseFittedSizeMm,
    scaledSizeMm: refCorners.scaledSizeMm,
    imageCornersPaperMm: refCorners.paperMm,
    imageCornersBoardMm: refCorners.boardMm,
    imageCornersImagePx,
    imageCornersDisplayPx,
    paperCornersDisplayPx,
    imageToDisplayMatrix,
    cssMatrix3d: toCssMatrix3dString(imageToDisplayMatrix),
    cssClipPolygon,
    exceedsPaperBounds: refCorners.exceedsPaperBounds,
    offsetMm: refCorners.offsetMm,
  };
}
