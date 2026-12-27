/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  DrawingSurfaceGeometry,
  MarkerCornerId,
  PaperOrientation,
  PaperSizePreset,
  PaperSizePresetId,
  Point2DMm,
  RegistrationLayoutMode,
  RegistrationMarker,
  Size2DMm,
} from './types';

/** Exact ISO 216 A4 sheet dimensions in millimetres (portrait). */
export const A4_SHEET_MM: Readonly<Size2DMm> = {
  widthMm: 210,
  heightMm: 297,
};

/** Safe printer margin reserved around every edge of an A4 page in mm. */
export const A4_PRINT_MARGIN_MM = 10;

/**
 * Usable 1:1 drawing area on Page 1 for an `integrated-frame` A4 sheet,
 * after reserving top header (title + 100% scale warning) and bottom footer
 * (verification ruler + metadata).
 */
export const A4_INTEGRATED_USABLE_AREA_MM: Readonly<{
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm: number;
}> = {
  xMm: A4_PRINT_MARGIN_MM,
  yMm: 29,
  widthMm: A4_SHEET_MM.widthMm - A4_PRINT_MARGIN_MM * 2, // 190 mm
  heightMm: 235, // y: 29..264 mm (leaves 12 mm above verification ruler at y=276)
};

export const REGISTRATION_SHEET_VERSION = '1.0';
export const DEFAULT_MARKER_OUTER_SIZE_MM = 32;
export const DEFAULT_MARKER_QUIET_ZONE_MM = 6;
export const DEFAULT_MARKER_GAP_FROM_SURFACE_MM = 8;

/**
 * Standard drawing paper presets with exact physical dimensions in millimetres
 * (stored in portrait orientation; swapped automatically when landscape is selected).
 */
export const PAPER_SIZE_PRESETS: readonly PaperSizePreset[] = [
  {
    id: 'A6',
    name: 'A6',
    widthMm: 105,
    heightMm: 148,
    description: 'Fits on a single 1:1 A4 integrated registration frame.',
  },
  {
    id: 'A5',
    name: 'A5',
    widthMm: 148,
    heightMm: 210,
    description: 'Exceeds single A4 frame; uses 1:1 detachable corner tabs.',
  },
  {
    id: 'A4',
    name: 'A4',
    widthMm: 210,
    heightMm: 297,
    description: 'Full A4 drawing paper; requires 1:1 detachable corner tabs.',
  },
  {
    id: 'LETTER',
    name: 'US Letter',
    widthMm: 215.9,
    heightMm: 279.4,
    description: 'Standard North American letter; requires detachable corner tabs.',
  },
  {
    id: 'A3',
    name: 'A3',
    widthMm: 297,
    heightMm: 420,
    description: 'Large drawing sheet; requires detachable corner tabs.',
  },
];

export const CORNER_METADATA: ReadonlyArray<{
  corner: MarkerCornerId;
  label: string;
}> = [
  { corner: 'TL', label: 'Top-Left' },
  { corner: 'TR', label: 'Top-Right' },
  { corner: 'BR', label: 'Bottom-Right' },
  { corner: 'BL', label: 'Bottom-Left' },
];

/** Round to 2 decimal places (0.01 mm precision) to prevent floating-point noise. */
export function roundMm(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Resolve oriented physical drawing surface dimensions (widthMm, heightMm).
 */
export function resolvePaperDimensions(
  presetId: PaperSizePresetId,
  orientation: PaperOrientation,
  customSizeMm?: Size2DMm
): { widthMm: number; heightMm: number; name: string } {
  let baseW: number;
  let baseH: number;
  let name: string;

  if (presetId === 'CUSTOM') {
    baseW = customSizeMm?.widthMm ?? 210;
    baseH = customSizeMm?.heightMm ?? 297;
    name = `Custom (${roundMm(baseW)} × ${roundMm(baseH)} mm)`;
    return {
      widthMm: roundMm(baseW),
      heightMm: roundMm(baseH),
      name,
    };
  }

  const preset = PAPER_SIZE_PRESETS.find((p) => p.id === presetId);
  if (!preset) {
    throw new Error(`Unknown paper size preset: ${presetId}`);
  }

  const isLandscape = orientation === 'landscape';
  const shortSide = Math.min(preset.widthMm, preset.heightMm);
  const longSide = Math.max(preset.widthMm, preset.heightMm);
  baseW = isLandscape ? longSide : shortSide;
  baseH = isLandscape ? shortSide : longSide;
  name = `${preset.name} ${isLandscape ? 'Landscape' : 'Portrait'}`;

  return {
    widthMm: roundMm(baseW),
    heightMm: roundMm(baseH),
    name,
  };
}

/**
 * Compute outer board bounds and check whether the entire board (all 4 markers
 * + quiet zones + drawing surface) fits 1:1 on a single printable A4 sheet.
 */
export function computeBoardBounds(
  surfaceWidthMm: number,
  surfaceHeightMm: number,
  markerOuterSizeMm: number,
  quietZoneMm: number,
  markerOffsetFromSurfaceMm: number
): Size2DMm {
  const sideMargin = quietZoneMm + markerOuterSizeMm + markerOffsetFromSurfaceMm;
  return {
    widthMm: roundMm(surfaceWidthMm + 2 * sideMargin),
    heightMm: roundMm(surfaceHeightMm + 2 * sideMargin),
  };
}

/**
 * Determine whether a registration board fits at true 1:1 physical scale
 * inside the usable area of a single A4 portrait page (never scaling markers down).
 */
export function canFitIntegratedOnA4(boardBoundsMm: Size2DMm): boolean {
  return (
    boardBoundsMm.widthMm <= A4_INTEGRATED_USABLE_AREA_MM.widthMm + 1e-6 &&
    boardBoundsMm.heightMm <= A4_INTEGRATED_USABLE_AREA_MM.heightMm + 1e-6
  );
}

/**
 * Choose the safest layout mode for the physical dimensions.
 * Never silently scales markers down to fit A4.
 */
export function resolveLayoutMode(
  boardBoundsMm: Size2DMm,
  requestedMode?: RegistrationLayoutMode
): RegistrationLayoutMode {
  const fitsSingleA4 = canFitIntegratedOnA4(boardBoundsMm);
  if (requestedMode === 'detachable-tabs') {
    return 'detachable-tabs';
  }
  if (requestedMode === 'integrated-frame' && fitsSingleA4) {
    return 'integrated-frame';
  }
  return fitsSingleA4 ? 'integrated-frame' : 'detachable-tabs';
}

/**
 * Build exact physical coordinates for the drawing surface and all four ArUco
 * registration markers relative to the board origin (0, 0).
 *
 * Board Origin (0, 0) = outer top-left corner of the registration frame
 * (top-left outer edge of the TL marker's quiet zone).
 *
 * Guarantees:
 *   - All 4 markers sit strictly outside the drawing surface rectangle.
 *   - Equal outer square dimensions across all 4 markers.
 *   - All coordinates are in exact millimetres (non-negative).
 */
export function computeBoardGeometry(params: {
  presetId: PaperSizePresetId;
  orientation: PaperOrientation;
  customSizeMm?: Size2DMm;
  markerIds: readonly [number, number, number, number];
  markerOuterSizeMm: number;
  quietZoneMm: number;
  markerOffsetFromSurfaceMm: number;
}): {
  drawingSurface: DrawingSurfaceGeometry;
  boardBoundsMm: Size2DMm;
  markers: [RegistrationMarker, RegistrationMarker, RegistrationMarker, RegistrationMarker];
  verificationDistancesMm: {
    horizontalCenterSpanMm: number;
    verticalCenterSpanMm: number;
    diagonalCenterSpanMm: number;
  };
} {
  const {
    presetId,
    orientation,
    customSizeMm,
    markerIds,
    markerOuterSizeMm,
    quietZoneMm,
    markerOffsetFromSurfaceMm,
  } = params;

  const paper = resolvePaperDimensions(presetId, orientation, customSizeMm);
  const sideMargin = quietZoneMm + markerOuterSizeMm + markerOffsetFromSurfaceMm;
  const boardBoundsMm = computeBoardBounds(
    paper.widthMm,
    paper.heightMm,
    markerOuterSizeMm,
    quietZoneMm,
    markerOffsetFromSurfaceMm
  );

  const drawingSurface: DrawingSurfaceGeometry = {
    presetId,
    name: paper.name,
    orientation,
    widthMm: paper.widthMm,
    heightMm: paper.heightMm,
    positionMm: {
      xMm: roundMm(sideMargin),
      yMm: roundMm(sideMargin),
    },
  };

  const rightMarkerX = roundMm(sideMargin + paper.widthMm + markerOffsetFromSurfaceMm);
  const bottomMarkerY = roundMm(sideMargin + paper.heightMm + markerOffsetFromSurfaceMm);
  const leftMarkerX = roundMm(quietZoneMm);
  const topMarkerY = roundMm(quietZoneMm);

  const topLeftCoords: [Point2DMm, Point2DMm, Point2DMm, Point2DMm] = [
    { xMm: leftMarkerX, yMm: topMarkerY },
    { xMm: rightMarkerX, yMm: topMarkerY },
    { xMm: rightMarkerX, yMm: bottomMarkerY },
    { xMm: leftMarkerX, yMm: bottomMarkerY },
  ];

  const totalFootprintMm = roundMm(markerOuterSizeMm + 2 * quietZoneMm);

  const buildMarker = (idx: 0 | 1 | 2 | 3): RegistrationMarker => {
    const tl = topLeftCoords[idx];
    const meta = CORNER_METADATA[idx];
    const m = markerOuterSizeMm;
    return {
      id: markerIds[idx],
      corner: meta.corner,
      label: meta.label,
      topLeftMm: { xMm: tl.xMm, yMm: tl.yMm },
      centerMm: { xMm: roundMm(tl.xMm + m / 2), yMm: roundMm(tl.yMm + m / 2) },
      outerSizeMm: roundMm(m),
      quietZoneMm: roundMm(quietZoneMm),
      totalFootprintMm,
      cornersMm: [
        { xMm: tl.xMm, yMm: tl.yMm },
        { xMm: roundMm(tl.xMm + m), yMm: tl.yMm },
        { xMm: roundMm(tl.xMm + m), yMm: roundMm(tl.yMm + m) },
        { xMm: tl.xMm, yMm: roundMm(tl.yMm + m) },
      ],
    };
  };

  const markers: [
    RegistrationMarker,
    RegistrationMarker,
    RegistrationMarker,
    RegistrationMarker,
  ] = [buildMarker(0), buildMarker(1), buildMarker(2), buildMarker(3)];

  const horizontalCenterSpanMm = roundMm(
    markers[1].centerMm.xMm - markers[0].centerMm.xMm
  );
  const verticalCenterSpanMm = roundMm(
    markers[3].centerMm.yMm - markers[0].centerMm.yMm
  );
  const diagonalCenterSpanMm = roundMm(
    Math.hypot(horizontalCenterSpanMm, verticalCenterSpanMm)
  );

  return {
    drawingSurface,
    boardBoundsMm,
    markers,
    verificationDistancesMm: {
      horizontalCenterSpanMm,
      verticalCenterSpanMm,
      diagonalCenterSpanMm,
    },
  };
}
