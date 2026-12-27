/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  DEFAULT_MARKER_GAP_FROM_SURFACE_MM,
  DEFAULT_MARKER_OUTER_SIZE_MM,
  DEFAULT_MARKER_QUIET_ZONE_MM,
  REGISTRATION_SHEET_VERSION,
  computeBoardBounds,
  computeBoardGeometry,
  resolveLayoutMode,
  resolvePaperDimensions,
  roundMm,
} from './geometry';
import {
  DEFAULT_ARUCO_DICTIONARY,
  deriveBoardId,
  deriveProjectMarkerIds,
} from './markerService';
import {
  ArRegistrationConfig,
  ArucoDictionaryId,
  PaperOrientation,
  PaperSizePresetId,
  RegistrationLayoutMode,
  Size2DMm,
} from './types';
import { validateRegistrationConfig } from './validation';

export interface CreateRegistrationOptions {
  projectId: string;
  dictionary?: ArucoDictionaryId;
  paperPresetId?: PaperSizePresetId;
  orientation?: PaperOrientation;
  customSizeMm?: Size2DMm;
  markerOuterSizeMm?: number;
  quietZoneMm?: number;
  markerOffsetFromSurfaceMm?: number;
  requestedLayoutMode?: RegistrationLayoutMode;
  /** Optional explicit creation timestamp (defaults to current ISO time). */
  createdAt?: string;
}

export interface UpdateRegistrationGeometryOptions {
  paperPresetId?: PaperSizePresetId;
  orientation?: PaperOrientation;
  customSizeMm?: Size2DMm;
  markerOuterSizeMm?: number;
  quietZoneMm?: number;
  markerOffsetFromSurfaceMm?: number;
  requestedLayoutMode?: RegistrationLayoutMode;
  updatedAt?: string;
}

/**
 * Create a brand-new, validated, deterministic ArRegistrationConfig for a project.
 * The same `projectId` + `dictionary` always generates the exact same four unique
 * marker IDs and board ID.
 */
export function createRegistrationConfig(
  options: CreateRegistrationOptions
): ArRegistrationConfig {
  const dictionary = options.dictionary ?? DEFAULT_ARUCO_DICTIONARY;
  const presetId = options.paperPresetId ?? 'A4';
  const orientation = options.orientation ?? 'portrait';
  const markerOuterSizeMm = roundMm(
    options.markerOuterSizeMm ?? DEFAULT_MARKER_OUTER_SIZE_MM
  );
  const quietZoneMm = roundMm(
    options.quietZoneMm ??
      Math.max(DEFAULT_MARKER_QUIET_ZONE_MM, Math.ceil(markerOuterSizeMm * 0.18))
  );
  const markerOffsetFromSurfaceMm = roundMm(
    Math.max(
      options.markerOffsetFromSurfaceMm ?? DEFAULT_MARKER_GAP_FROM_SURFACE_MM,
      quietZoneMm
    )
  );

  const ids = deriveProjectMarkerIds(options.projectId, dictionary, 4) as [
    number,
    number,
    number,
    number,
  ];
  const boardId = deriveBoardId(options.projectId, dictionary, ids);

  const geometry = computeBoardGeometry({
    presetId,
    orientation,
    customSizeMm: options.customSizeMm,
    markerIds: ids,
    markerOuterSizeMm,
    quietZoneMm,
    markerOffsetFromSurfaceMm,
  });

  const layoutMode = resolveLayoutMode(
    geometry.boardBoundsMm,
    options.requestedLayoutMode
  );

  const now = options.createdAt ?? new Date().toISOString();

  const config: ArRegistrationConfig = {
    schemaVersion: 1,
    sheetVersion: REGISTRATION_SHEET_VERSION,
    projectId: options.projectId,
    boardId,
    dictionary,
    layoutMode,
    markerOuterSizeMm,
    quietZoneMm,
    markerOffsetFromSurfaceMm,
    coordinateSystem: {
      unit: 'mm',
      origin: 'board-top-left-outer-quiet-zone',
      xAxis: 'right',
      yAxis: 'down',
      description:
        'Origin (0, 0) is the outer top-left corner of the registration frame enclosing the TL marker quiet zone. +X extends right, +Y extends down in exact millimetres.',
    },
    boardBoundsMm: geometry.boardBoundsMm,
    verificationDistancesMm: geometry.verificationDistancesMm,
    drawingSurface: geometry.drawingSurface,
    markers: geometry.markers,
    createdAt: now,
    updatedAt: now,
    calibration: null,
    lastHomography: null,
    artworkPlacement: null,
  };

  const validation = validateRegistrationConfig(config);
  if (!validation.valid) {
    throw new Error(
      `Invalid registration configuration: ${validation.errors.map((e) => e.message).join(' ')}`
    );
  }

  return config;
}

/**
 * Check whether an existing registration configuration is structurally valid
 * and usable without regenerating.
 */
export function hasValidRegistration(
  existing: ArRegistrationConfig | null | undefined
): existing is ArRegistrationConfig {
  if (!existing || existing.schemaVersion !== 1) return false;
  if (!Array.isArray(existing.markers) || existing.markers.length !== 4) return false;
  return validateRegistrationConfig(existing).valid;
}

/**
 * Return the project's existing registration configuration verbatim if present
 * and valid — NEVER regenerating markers simply because a project was reopened.
 * Only creates a new configuration when none exists yet.
 */
export function ensureProjectRegistration(
  projectId: string,
  existing: ArRegistrationConfig | null | undefined,
  options?: Omit<CreateRegistrationOptions, 'projectId'>
): { config: ArRegistrationConfig; created: boolean } {
  if (hasValidRegistration(existing)) {
    return { config: existing, created: false };
  }
  const config = createRegistrationConfig({
    ...options,
    projectId,
  });
  return { config, created: true };
}

/**
 * Update physical sheet/paper geometry (e.g., switching from A4 to A3 or A6)
 * while strictly preserving the project's existing `boardId`, `dictionary`,
 * `createdAt`, and all four unique marker IDs.
 */
export function updateRegistrationGeometry(
  existing: ArRegistrationConfig,
  updates: UpdateRegistrationGeometryOptions
): ArRegistrationConfig {
  const presetId = updates.paperPresetId ?? existing.drawingSurface.presetId;
  const orientation = updates.orientation ?? existing.drawingSurface.orientation;
  const customSizeMm =
    presetId === 'CUSTOM'
      ? updates.customSizeMm ?? {
          widthMm: existing.drawingSurface.widthMm,
          heightMm: existing.drawingSurface.heightMm,
        }
      : undefined;

  const markerOuterSizeMm = roundMm(
    updates.markerOuterSizeMm ?? existing.markerOuterSizeMm
  );
  const quietZoneMm = roundMm(
    updates.quietZoneMm ??
      Math.max(DEFAULT_MARKER_QUIET_ZONE_MM, Math.ceil(markerOuterSizeMm * 0.18))
  );
  const markerOffsetFromSurfaceMm = roundMm(
    Math.max(
      updates.markerOffsetFromSurfaceMm ?? existing.markerOffsetFromSurfaceMm,
      quietZoneMm
    )
  );

  const markerIds = existing.markers.map((m) => m.id) as [
    number,
    number,
    number,
    number,
  ];

  const paperPreview = resolvePaperDimensions(presetId, orientation, customSizeMm);
  const nextBounds = computeBoardBounds(
    paperPreview.widthMm,
    paperPreview.heightMm,
    markerOuterSizeMm,
    quietZoneMm,
    markerOffsetFromSurfaceMm
  );
  const layoutMode = resolveLayoutMode(
    nextBounds,
    updates.requestedLayoutMode ?? existing.layoutMode
  );

  const geometry = computeBoardGeometry({
    presetId,
    orientation,
    customSizeMm,
    markerIds,
    markerOuterSizeMm,
    quietZoneMm,
    markerOffsetFromSurfaceMm,
  });

  const nextConfig: ArRegistrationConfig = {
    ...existing,
    layoutMode,
    markerOuterSizeMm,
    quietZoneMm,
    markerOffsetFromSurfaceMm,
    boardBoundsMm: geometry.boardBoundsMm,
    verificationDistancesMm: geometry.verificationDistancesMm,
    drawingSurface: geometry.drawingSurface,
    markers: geometry.markers,
    updatedAt: updates.updatedAt ?? new Date().toISOString(),
  };

  const validation = validateRegistrationConfig(nextConfig);
  if (!validation.valid) {
    throw new Error(
      `Invalid updated registration configuration: ${validation.errors
        .map((e) => e.message)
        .join(' ')}`
    );
  }

  return nextConfig;
}
