/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * TypeScript contracts for Stage 3 Advanced AR Reference Image Tracing.
 *
 * Strictly scoped to projecting a user-loaded reference image onto the live
 * overhead camera preview using the existing Stage 2B.1 homography and
 * calibrated physical drawing-surface geometry.
 */

import { Point2DPx } from './cameraTypes';
import { Matrix3x3 } from './homographyTypes';
import { Point2DMm, Size2DMm } from './types';

/** Paper-relative placement and display parameters for the tracing overlay. */
export interface ReferenceOverlayTransform {
  /** Overlay opacity from 0 (fully transparent) to 1 (fully opaque). Default: 0.5. */
  opacity: number;
  /** Uniform proportional scale factor relative to default paper fit. Default: 1.0. */
  scale: number;
  /** Horizontal offset as a fraction of physical paper width (-0.5..0.5 typical). Default: 0. */
  offsetXFrac: number;
  /** Vertical offset as a fraction of physical paper height (-0.5..0.5 typical). Default: 0. */
  offsetYFrac: number;
  /** Clockwise rotation angle in degrees around the reference image center. Default: 0. */
  rotationDeg: number;
  /** User show/hide toggle without stopping camera tracking. Default: true. */
  visible: boolean;
  /** Show subtle paper boundary & image placement guide while configuring. Default: true. */
  showPlacementGuide: boolean;
}

/** Source image metadata tracked while a tracing session is active. */
export interface ReferenceImageAsset {
  /** Data URL, remote URL, or session blob URL used for rendering. */
  src: string;
  /** Human-readable display name (filename or project name). */
  name: string;
  /** Source origin so blob URLs can be revoked safely without touching project assets. */
  origin: 'project' | 'upload';
  /** Original pixel width (0 until decoded). */
  naturalWidth: number;
  /** Original pixel height (0 until decoded). */
  naturalHeight: number;
}

export type ReferenceOverlayTrackingState =
  | 'aligned'
  | 'acquiring'
  | 'occluded'
  | 'recovering'
  | 'holding'
  | 'tracking-lost'
  | 'ambiguous'
  | 'correspondence-invalid'
  | 'homography-invalid'
  | 'invalidated-board-moved';

export type ReferenceOverlaySuppressionReason =
  | 'no-image'
  | 'image-invalid'
  | 'hidden-by-user'
  | 'tracking-acquiring'
  | 'tracking-holding'
  | 'tracking-lost'
  | 'tracking-ambiguous'
  | 'correspondence-invalid'
  | 'homography-invalid'
  | 'board-moved-invalidated'
  | 'invalid-surface'
  | 'invalid-container'
  | 'projective-inversion';

/** Exact 4-corner tuple ordered strictly clockwise: [TL, TR, BR, BL]. */
export type QuadMm = [Point2DMm, Point2DMm, Point2DMm, Point2DMm];
export type QuadPx = [Point2DPx, Point2DPx, Point2DPx, Point2DPx];

export interface ReferenceOverlayProjection {
  /** True ONLY when tracking is validly locked, user visibility is on, and transform is finite/safe. */
  shouldRenderImage: boolean;
  /** True when the placement guide (paper quad + optional image frame) can be rendered safely. */
  shouldRenderGuide: boolean;
  /** True when the rendered overlay uses the last trusted transform during temporary occlusion. */
  isHeldProjection?: boolean;
  /** Current semantic tracking state governing overlay trust. */
  trackingState: ReferenceOverlayTrackingState;
  /** Explicit reason when `shouldRenderImage` is false (null when rendered). */
  suppressionReason: ReferenceOverlaySuppressionReason | null;
  /** Natural image fitted size inside the paper (mm) at scale = 1 (aspect ratio preserved). */
  baseFittedSizeMm: Size2DMm | null;
  /** Scaled image size in physical mm (aspect ratio preserved). */
  scaledSizeMm: Size2DMm | null;
  /** Reference image corners [TL, TR, BR, BL] in paper-relative millimetres. */
  imageCornersPaperMm: QuadMm | null;
  /** Reference image corners [TL, TR, BR, BL] in physical board millimetres. */
  imageCornersBoardMm: QuadMm | null;
  /** Reference image corners [TL, TR, BR, BL] in native camera-image pixels. */
  imageCornersImagePx: QuadPx | null;
  /** Reference image corners [TL, TR, BR, BL] in container CSS display pixels. */
  imageCornersDisplayPx: QuadPx | null;
  /** Calibrated physical paper corners [TL, TR, BR, BL] in container CSS display pixels. */
  paperCornersDisplayPx: QuadPx | null;
  /** Composite 3x3 projective homography: reference image px -> container CSS display px. */
  imageToDisplayMatrix: Matrix3x3 | null;
  /** Hardware-ready CSS `matrix3d(...)` value corresponding to `imageToDisplayMatrix`. */
  cssMatrix3d: string | null;
  /** CSS `clip-path: polygon(...)` matching the exact calibrated paper boundary. */
  cssClipPolygon: string | null;
  /** True when at least one reference image corner lies outside the calibrated paper rectangle. */
  exceedsPaperBounds: boolean;
  /** Physical center offset in millimetres (paper-relative). */
  offsetMm: { xMm: number; yMm: number };
}
