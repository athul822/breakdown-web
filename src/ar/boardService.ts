/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  DEFAULT_MARKER_OUTER_SIZE_MM,
  REGISTRATION_SHEET_VERSION,
  computeBoardGapMm,
  computeBoardGeometry,
  computeBoardQuietZoneMm,
  computeSurfacePlacementOnBoard,
  resolveLayoutMode,
  roundMm,
} from './geometry';
import {
  DEFAULT_ARUCO_DICTIONARY,
  allocateUniqueMarkerIds,
  generateUniqueBoardId,
} from './markerService';
import {
  ArProjectCalibration,
  ArRegistrationBoard,
  ArRegistrationConfig,
  ArucoDictionaryId,
  PaperOrientation,
  PaperSizePresetId,
  RegistrationLayoutMode,
  Size2DMm,
} from './types';
import { validateBoard, validateProjectCalibration } from './validation';

export interface CreateBoardOptions {
  /** User-facing name for this reusable physical board. */
  name: string;
  /** Optional explicit boardId (normally omitted so a unique ID is generated). */
  boardId?: string;
  dictionary?: ArucoDictionaryId;
  /** Reference paper size used to size and cut the physical frame. */
  paperPresetId?: PaperSizePresetId;
  orientation?: PaperOrientation;
  customSizeMm?: Size2DMm;
  markerOuterSizeMm?: number;
  quietZoneMm?: number;
  markerOffsetFromSurfaceMm?: number;
  requestedLayoutMode?: RegistrationLayoutMode;
  createdAt?: string;
}

export interface CreateCalibrationOptions {
  paperPresetId: PaperSizePresetId;
  orientation: PaperOrientation;
  customSizeMm?: Size2DMm;
  updatedAt?: string;
}

/**
 * Collect all marker IDs already assigned in the given dictionary across the
 * user's reusable boards (and optionally legacy Stage 1 project registrations),
 * preventing marker-ID collisions between physical boards belonging to the same user.
 */
export function collectUsedMarkerIds(
  dictionaryId: ArucoDictionaryId,
  existingBoards: readonly ArRegistrationBoard[],
  legacyRegistrations: readonly ArRegistrationConfig[] = []
): Set<number> {
  const used = new Set<number>();

  for (const board of existingBoards) {
    if (board.dictionary === dictionaryId) {
      for (const m of board.markers) {
        used.add(m.id);
      }
    }
  }

  for (const legacy of legacyRegistrations) {
    if (legacy.dictionary === dictionaryId) {
      for (const m of legacy.markers) {
        used.add(m.id);
      }
    }
  }

  return used;
}

/**
 * Create a new reusable physical `ArRegistrationBoard` independent of any project ID.
 * Allocates 4 unique, valid marker IDs avoiding collisions with existing boards.
 */
export function createRegistrationBoard(
  options: CreateBoardOptions,
  existingBoards: readonly ArRegistrationBoard[] = [],
  legacyRegistrations: readonly ArRegistrationConfig[] = []
): ArRegistrationBoard {
  const trimmedName = options.name.trim();
  if (!trimmedName) {
    throw new Error('A name is required for the registration board.');
  }

  const dictionary = options.dictionary ?? DEFAULT_ARUCO_DICTIONARY;
  const presetId = options.paperPresetId ?? 'A4';
  const orientation = options.orientation ?? 'portrait';
  const markerOuterSizeMm = roundMm(
    options.markerOuterSizeMm ?? DEFAULT_MARKER_OUTER_SIZE_MM
  );
  const quietZoneMm = roundMm(
    options.quietZoneMm ?? computeBoardQuietZoneMm(markerOuterSizeMm)
  );
  const markerOffsetFromSurfaceMm = computeBoardGapMm(
    quietZoneMm,
    options.markerOffsetFromSurfaceMm
  );

  const usedIds = collectUsedMarkerIds(dictionary, existingBoards, legacyRegistrations);
  const allocatedIds = allocateUniqueMarkerIds(dictionary, usedIds, 4) as [
    number,
    number,
    number,
    number,
  ];

  const existingBoardIds = [
    ...existingBoards.map((b) => b.boardId),
    ...legacyRegistrations.map((r) => r.boardId),
  ];
  const boardId = options.boardId?.trim() || generateUniqueBoardId(existingBoardIds);

  const geometry = computeBoardGeometry({
    presetId,
    orientation,
    customSizeMm: options.customSizeMm,
    markerIds: allocatedIds,
    markerOuterSizeMm,
    quietZoneMm,
    markerOffsetFromSurfaceMm,
  });

  const layoutMode = resolveLayoutMode(
    geometry.boardBoundsMm,
    options.requestedLayoutMode
  );

  const now = options.createdAt ?? new Date().toISOString();

  const board: ArRegistrationBoard = {
    schemaVersion: 2,
    boardId,
    name: trimmedName,
    dictionary,
    layoutMode,
    sheetVersion: REGISTRATION_SHEET_VERSION,
    markerOuterSizeMm,
    quietZoneMm,
    markerOffsetFromSurfaceMm,
    coordinateSystem: {
      unit: 'mm',
      origin: 'board-top-left-outer-quiet-zone',
      xAxis: 'right',
      yAxis: 'down',
      description:
        'Origin (0, 0) is the outer top-left corner of the physical registration frame enclosing the TL marker quiet zone. +X extends right, +Y extends down in exact millimetres.',
    },
    boardBoundsMm: geometry.boardBoundsMm,
    referenceSurfaceMm: geometry.drawingSurface,
    verificationDistancesMm: geometry.verificationDistancesMm,
    markers: geometry.markers,
    createdAt: now,
    updatedAt: now,
  };

  const validation = validateBoard(board);
  if (!validation.valid) {
    throw new Error(
      `Invalid registration board: ${validation.errors.map((e) => e.message).join(' ')}`
    );
  }

  return board;
}

/**
 * Create a project-specific `ArProjectCalibration` referencing an existing reusable
 * physical board, centering the chosen drawing paper inside the board's clear interior.
 *
 * Throws if the chosen paper does not fit strictly inside the board's four markers
 * and quiet zones — never silently scales markers or paper.
 */
export function createProjectCalibration(
  board: ArRegistrationBoard,
  options: CreateCalibrationOptions
): ArProjectCalibration {
  const fit = computeSurfacePlacementOnBoard(
    board,
    options.paperPresetId,
    options.orientation,
    options.customSizeMm
  );

  const calibration: ArProjectCalibration = {
    boardId: board.boardId,
    drawingSurface: fit.drawingSurface,
    artworkPlacement: null,
    calibration: null,
    lastHomography: null,
    updatedAt: options.updatedAt ?? new Date().toISOString(),
  };

  const validation = validateProjectCalibration(board, calibration);
  if (!validation.valid) {
    throw new Error(
      `Invalid project calibration: ${validation.errors.map((e) => e.message).join(' ')}`
    );
  }

  return calibration;
}

/**
 * Safely migrate a Stage 1 legacy project-specific `ArRegistrationConfig` into a
 * reusable `ArRegistrationBoard` plus a matching `ArProjectCalibration`.
 *
 * Strictly preserves the original `boardId`, `dictionary`, `layoutMode`, marker IDs,
 * marker coordinates, dimensions, and `createdAt` so already-printed physical sheets
 * remain 100% valid.
 */
export function migrateLegacyRegistrationToBoardAndCalibration(
  legacy: ArRegistrationConfig,
  boardName?: string
): { board: ArRegistrationBoard; calibration: ArProjectCalibration } {
  const now = new Date().toISOString();
  const safeName =
    boardName?.trim() ||
    `Migrated Board (${legacy.drawingSurface.name}) — ${legacy.boardId.slice(-4)}`;

  const board: ArRegistrationBoard = {
    schemaVersion: 2,
    boardId: legacy.boardId,
    name: safeName,
    dictionary: legacy.dictionary,
    layoutMode: legacy.layoutMode,
    sheetVersion: legacy.sheetVersion,
    markerOuterSizeMm: legacy.markerOuterSizeMm,
    quietZoneMm: legacy.quietZoneMm,
    markerOffsetFromSurfaceMm: legacy.markerOffsetFromSurfaceMm,
    coordinateSystem: { ...legacy.coordinateSystem },
    boardBoundsMm: { ...legacy.boardBoundsMm },
    referenceSurfaceMm: {
      ...legacy.drawingSurface,
      positionMm: { ...legacy.drawingSurface.positionMm },
    },
    verificationDistancesMm: { ...legacy.verificationDistancesMm },
    markers: legacy.markers.map((m) => ({
      ...m,
      centerMm: { ...m.centerMm },
      topLeftMm: { ...m.topLeftMm },
      cornersMm: m.cornersMm.map((c) => ({ ...c })) as [
        { xMm: number; yMm: number },
        { xMm: number; yMm: number },
        { xMm: number; yMm: number },
        { xMm: number; yMm: number },
      ],
    })) as [
      ArRegistrationBoard['markers'][0],
      ArRegistrationBoard['markers'][1],
      ArRegistrationBoard['markers'][2],
      ArRegistrationBoard['markers'][3],
    ],
    createdAt: legacy.createdAt,
    updatedAt: now,
    legacySourceProjectId: legacy.projectId,
  };

  const calibration: ArProjectCalibration = {
    boardId: legacy.boardId,
    drawingSurface: {
      ...legacy.drawingSurface,
      positionMm: { ...legacy.drawingSurface.positionMm },
    },
    artworkPlacement: legacy.artworkPlacement ?? null,
    calibration: legacy.calibration ?? null,
    lastHomography: legacy.lastHomography ?? null,
    updatedAt: legacy.updatedAt || now,
  };

  return { board, calibration };
}
