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
  resolveLayoutMode,
  roundMm,
} from './geometry';
import {
  DEFAULT_ARUCO_DICTIONARY,
  allocateUniqueMarkerIds,
  generateUniqueBoardId,
  getDictionarySpec,
} from './markerService';
import {
  ArRegistrationBoard,
  ArRegistrationConfig,
  ArucoDictionaryId,
  PaperOrientation,
  PaperSizePresetId,
  RegistrationLayoutMode,
  Size2DMm,
} from './types';
import { validateBoard } from './validation';

/**
 * Per-user, per-dictionary monotonic reservation ledger stored in Firestore at
 * `users/{userId}/arMeta/{dictionaryId}` and locally in `localStorage` under
 * `paint_breakdown_ar_meta`.
 *
 * Marker IDs remain recorded here even after a board is deleted so deleting and
 * recreating a board never accidentally inherits a previously printed sheet's IDs.
 */
export interface ArDictionaryLedger {
  dictionary: ArucoDictionaryId;
  usedMarkerIds: number[];
  usedBoardIds: string[];
  updatedAt: string;
}

export interface AtomicBoardRequest {
  name: string;
  boardId?: string;
  dictionary?: ArucoDictionaryId;
  paperPresetId?: PaperSizePresetId;
  orientation?: PaperOrientation;
  customSizeMm?: Size2DMm;
  markerOuterSizeMm?: number;
  quietZoneMm?: number;
  markerOffsetFromSurfaceMm?: number;
  requestedLayoutMode?: RegistrationLayoutMode;
  createdAt?: string;
}

export interface BoardReferenceInfo {
  projectId: string;
  projectName: string;
  source: 'calibration' | 'legacy';
}

/**
 * Pure helper: normalize and deduplicate integer marker IDs valid for a dictionary.
 */
export function normalizeUsedMarkerIds(
  dictionaryId: ArucoDictionaryId,
  ids: Iterable<number>
): number[] {
  const spec = getDictionarySpec(dictionaryId);
  const set = new Set<number>();
  for (const id of ids) {
    if (Number.isInteger(id) && id >= 0 && id < spec.markerCount) {
      set.add(id);
    }
  }
  return Array.from(set).sort((a, b) => a - b);
}

/**
 * Pure helper: normalize and deduplicate non-empty board ID strings.
 */
export function normalizeUsedBoardIds(ids: Iterable<string>): string[] {
  const set = new Set<string>();
  for (const id of ids) {
    if (typeof id === 'string') {
      const trimmed = id.trim();
      if (trimmed) set.add(trimmed);
    }
  }
  return Array.from(set).sort();
}

/**
 * Build a validated `ArRegistrationBoard` from explicitly reserved marker IDs and
 * a reserved board ID. Used by both atomic Firestore transactions and serialized
 * localStorage allocation.
 */
export function buildRegistrationBoardFromReservation(
  request: AtomicBoardRequest,
  reservedBoardId: string,
  reservedMarkerIds: readonly [number, number, number, number]
): ArRegistrationBoard {
  const trimmedName = request.name.trim();
  if (!trimmedName) {
    throw new Error('A name is required for the registration board.');
  }

  const dictionary = request.dictionary ?? DEFAULT_ARUCO_DICTIONARY;
  const presetId = request.paperPresetId ?? 'A4';
  const orientation = request.orientation ?? 'portrait';
  const markerOuterSizeMm = roundMm(
    request.markerOuterSizeMm ?? DEFAULT_MARKER_OUTER_SIZE_MM
  );
  const quietZoneMm = roundMm(
    request.quietZoneMm ?? computeBoardQuietZoneMm(markerOuterSizeMm)
  );
  const markerOffsetFromSurfaceMm = computeBoardGapMm(
    quietZoneMm,
    request.markerOffsetFromSurfaceMm
  );

  const geometry = computeBoardGeometry({
    presetId,
    orientation,
    customSizeMm: request.customSizeMm,
    markerIds: reservedMarkerIds,
    markerOuterSizeMm,
    quietZoneMm,
    markerOffsetFromSurfaceMm,
  });

  const layoutMode = resolveLayoutMode(
    geometry.boardBoundsMm,
    request.requestedLayoutMode
  );

  const now = request.createdAt ?? new Date().toISOString();

  const board: ArRegistrationBoard = {
    schemaVersion: 2,
    boardId: reservedBoardId,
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
 * Pure reservation step executed inside an atomic transaction (Firestore
 * `runTransaction` or serialized local lock).
 *
 * Merges the persisted monotonic ledger with any pre-existing boards and legacy
 * registrations discovered before the transaction, allocates 4 unused marker IDs,
 * chooses a unique board ID, builds & validates the board, and returns both the
 * new board and the updated ledger to commit atomically.
 */
export function reserveNextBoardAndLedger(params: {
  request: AtomicBoardRequest;
  currentLedger: ArDictionaryLedger | null;
  seedUsedMarkerIds?: Iterable<number>;
  seedUsedBoardIds?: Iterable<string>;
}): { board: ArRegistrationBoard; nextLedger: ArDictionaryLedger } {
  const { request, currentLedger, seedUsedMarkerIds = [], seedUsedBoardIds = [] } = params;
  const dictionary = request.dictionary ?? DEFAULT_ARUCO_DICTIONARY;
  const now = request.createdAt ?? new Date().toISOString();

  const combinedUsedMarkers = normalizeUsedMarkerIds(dictionary, [
    ...(currentLedger?.usedMarkerIds ?? []),
    ...seedUsedMarkerIds,
  ]);
  const combinedUsedBoards = normalizeUsedBoardIds([
    ...(currentLedger?.usedBoardIds ?? []),
    ...seedUsedBoardIds,
  ]);

  const requestedBoardId = request.boardId?.trim();
  if (requestedBoardId && combinedUsedBoards.includes(requestedBoardId)) {
    throw new Error(
      `Board ID "${requestedBoardId}" is already in use. Choose a unique board ID.`
    );
  }

  const allocatedIds = allocateUniqueMarkerIds(
    dictionary,
    combinedUsedMarkers,
    4
  ) as [number, number, number, number];

  const boardId = requestedBoardId || generateUniqueBoardId(combinedUsedBoards);
  const board = buildRegistrationBoardFromReservation(
    { ...request, dictionary, createdAt: now },
    boardId,
    allocatedIds
  );

  const nextLedger: ArDictionaryLedger = {
    dictionary,
    usedMarkerIds: normalizeUsedMarkerIds(dictionary, [
      ...combinedUsedMarkers,
      ...allocatedIds,
    ]),
    usedBoardIds: normalizeUsedBoardIds([...combinedUsedBoards, boardId]),
    updatedAt: now,
  };

  return { board, nextLedger };
}

/**
 * Extract all marker IDs and board IDs from a set of existing boards and legacy
 * registrations for a given dictionary.
 */
export function extractSeedIdsForDictionary(
  dictionary: ArucoDictionaryId,
  boards: readonly ArRegistrationBoard[],
  legacyRegistrations: readonly ArRegistrationConfig[] = []
): { usedMarkerIds: number[]; usedBoardIds: string[] } {
  const markerIds: number[] = [];
  const boardIds: string[] = [];

  for (const b of boards) {
    if (b.boardId) boardIds.push(b.boardId);
    if (b.dictionary === dictionary && Array.isArray(b.markers)) {
      for (const m of b.markers) {
        if (m && typeof m.id === 'number') markerIds.push(m.id);
      }
    }
  }

  for (const r of legacyRegistrations) {
    if (r.boardId) boardIds.push(r.boardId);
    if (r.dictionary === dictionary && Array.isArray(r.markers)) {
      for (const m of r.markers) {
        if (m && typeof m.id === 'number') markerIds.push(m.id);
      }
    }
  }

  return {
    usedMarkerIds: normalizeUsedMarkerIds(dictionary, markerIds),
    usedBoardIds: normalizeUsedBoardIds(boardIds),
  };
}

/**
 * Find every project whose calibration or legacy registration depends on `boardId`.
 * Used to block unsafe deletion of a board that is still referenced.
 */
export function findProjectsReferencingBoard(
  boardId: string,
  projects: ReadonlyArray<{
    id: string;
    name: string;
    arCalibration?: { boardId?: string } | null;
    arRegistration?: { boardId?: string } | null;
  }>
): BoardReferenceInfo[] {
  const refs: BoardReferenceInfo[] = [];
  for (const p of projects) {
    if (p.arCalibration?.boardId === boardId) {
      refs.push({
        projectId: p.id,
        projectName: p.name || p.id,
        source: 'calibration',
      });
    } else if (p.arRegistration?.boardId === boardId) {
      refs.push({
        projectId: p.id,
        projectName: p.name || p.id,
        source: 'legacy',
      });
    }
  }
  return refs;
}

/**
 * Runtime integrity guard for deserialized boards loaded from localStorage or Firestore.
 * Prevents malformed or corrupted records from crashing the UI.
 */
export function isValidArBoardRecord(value: unknown): value is ArRegistrationBoard {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<ArRegistrationBoard>;
  if (candidate.schemaVersion !== 2) return false;
  if (typeof candidate.boardId !== 'string' || !candidate.boardId.trim()) return false;
  if (typeof candidate.name !== 'string' || !candidate.name.trim()) return false;
  if (candidate.dictionary !== 'ARUCO_MIP_36h12' && candidate.dictionary !== 'ARUCO_4X4_250') {
    return false;
  }
  if (!Array.isArray(candidate.markers) || candidate.markers.length !== 4) return false;
  if (!candidate.boardBoundsMm || !candidate.referenceSurfaceMm) return false;
  try {
    return validateBoard(candidate as ArRegistrationBoard).valid;
  } catch {
    return false;
  }
}

/**
 * Serialized local-only allocation using Web Locks API when available (serializes
 * concurrent browser tabs sharing the same origin's localStorage).
 */
export async function withLocalAllocationLock<T>(fn: () => Promise<T> | T): Promise<T> {
  const nav =
    typeof globalThis !== 'undefined'
      ? (globalThis as { navigator?: { locks?: { request: <R>(name: string, cb: () => Promise<R>) => Promise<R> } } }).navigator
      : undefined;

  if (nav?.locks?.request) {
    return nav.locks.request('paint-breakdown-ar-board-alloc', async () => fn());
  }
  return fn();
}

export const LOCAL_AR_BOARDS_KEY = 'paint_breakdown_ar_boards';
export const LOCAL_AR_META_KEY = 'paint_breakdown_ar_meta';

/**
 * Safely parse localStorage AR boards, skipping any corrupted records.
 */
export function readLocalArBoards(storage: Pick<Storage, 'getItem'>): ArRegistrationBoard[] {
  try {
    const raw = storage.getItem(LOCAL_AR_BOARDS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidArBoardRecord);
  } catch {
    return [];
  }
}

/**
 * Safely read the per-dictionary monotonic reservation ledger from localStorage.
 */
export function readLocalArMeta(
  storage: Pick<Storage, 'getItem'>
): Partial<Record<ArucoDictionaryId, ArDictionaryLedger>> {
  try {
    const raw = storage.getItem(LOCAL_AR_META_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as Partial<Record<ArucoDictionaryId, ArDictionaryLedger>>;
  } catch {
    return {};
  }
}

/**
 * Atomically (under Web Lock when supported) allocate marker IDs and persist a
 * new reusable board plus its updated reservation ledger into localStorage.
 *
 * Throws if storage fails — never reports success unless persisted.
 */
export async function createLocalArBoardAtomic(
  request: AtomicBoardRequest,
  legacyRegistrations: readonly ArRegistrationConfig[] = [],
  storage: Storage = localStorage
): Promise<ArRegistrationBoard> {
  return withLocalAllocationLock(() => {
    const dictionary = request.dictionary ?? DEFAULT_ARUCO_DICTIONARY;
    const currentBoards = readLocalArBoards(storage);
    const metaMap = readLocalArMeta(storage);
    const currentLedger = metaMap[dictionary] ?? null;

    const seed = extractSeedIdsForDictionary(
      dictionary,
      currentBoards,
      legacyRegistrations
    );

    const { board, nextLedger } = reserveNextBoardAndLedger({
      request,
      currentLedger,
      seedUsedMarkerIds: seed.usedMarkerIds,
      seedUsedBoardIds: seed.usedBoardIds,
    });

    const nextBoards = [...currentBoards, board];
    const nextMetaMap = { ...metaMap, [dictionary]: nextLedger };

    // Persist ledger first, then board list. Roll back ledger on board write failure.
    const prevMetaRaw = storage.getItem(LOCAL_AR_META_KEY);
    storage.setItem(LOCAL_AR_META_KEY, JSON.stringify(nextMetaMap));
    try {
      storage.setItem(LOCAL_AR_BOARDS_KEY, JSON.stringify(nextBoards));
    } catch (err) {
      try {
        if (prevMetaRaw === null) {
          storage.removeItem(LOCAL_AR_META_KEY);
        } else {
          storage.setItem(LOCAL_AR_META_KEY, prevMetaRaw);
        }
      } catch {
        // Ignore secondary rollback error
      }
      throw new Error(
        `Could not save the new AR board locally: ${err instanceof Error ? err.message : 'Storage write failed.'}`
      );
    }

    return board;
  });
}

/**
 * Safely delete a reusable board from localStorage after verifying no projects
 * reference it. Intentionally keeps its marker IDs in the reservation ledger so
 * recreating a board never reuses an old physical sheet's IDs.
 */
export async function deleteLocalArBoardSafe(
  boardId: string,
  projects: ReadonlyArray<{
    id: string;
    name: string;
    arCalibration?: { boardId?: string } | null;
    arRegistration?: { boardId?: string } | null;
  }>,
  storage: Storage = localStorage
): Promise<void> {
  return withLocalAllocationLock(() => {
    const refs = findProjectsReferencingBoard(boardId, projects);
    if (refs.length > 0) {
      const names = refs.map((r) => `"${r.projectName}"`).join(', ');
      throw new Error(
        `Cannot delete board ${boardId} because it is still referenced by ${refs.length} project${
          refs.length === 1 ? '' : 's'
        }: ${names}. Reassign those projects to another board first.`
      );
    }

    const currentBoards = readLocalArBoards(storage);
    const target = currentBoards.find((b) => b.boardId === boardId);
    if (!target) {
      throw new Error(`Board ${boardId} was not found.`);
    }

    // Ensure deleted board's marker IDs and boardId stay reserved in the ledger
    const metaMap = readLocalArMeta(storage);
    const existingLedger = metaMap[target.dictionary] ?? null;
    const nextLedger: ArDictionaryLedger = {
      dictionary: target.dictionary,
      usedMarkerIds: normalizeUsedMarkerIds(target.dictionary, [
        ...(existingLedger?.usedMarkerIds ?? []),
        ...target.markers.map((m) => m.id),
      ]),
      usedBoardIds: normalizeUsedBoardIds([
        ...(existingLedger?.usedBoardIds ?? []),
        target.boardId,
      ]),
      updatedAt: new Date().toISOString(),
    };

    const nextBoards = currentBoards.filter((b) => b.boardId !== boardId);
    storage.setItem(
      LOCAL_AR_META_KEY,
      JSON.stringify({ ...metaMap, [target.dictionary]: nextLedger })
    );
    storage.setItem(LOCAL_AR_BOARDS_KEY, JSON.stringify(nextBoards));
  });
}

/**
 * Record a migrated legacy Stage 1 board in the local ledger + board list under
 * the local lock without overwriting any existing valid board with different markers.
 */
export async function saveMigratedLocalArBoardAtomic(
  board: ArRegistrationBoard,
  storage: Storage = localStorage
): Promise<ArRegistrationBoard> {
  return withLocalAllocationLock(() => {
    if (!isValidArBoardRecord(board)) {
      throw new Error('Cannot import legacy board: registration data failed validation.');
    }

    const currentBoards = readLocalArBoards(storage);
    const existing = currentBoards.find((b) => b.boardId === board.boardId);
    if (existing) {
      // Do not overwrite an existing valid board
      return existing;
    }

    const metaMap = readLocalArMeta(storage);
    const existingLedger = metaMap[board.dictionary] ?? null;
    const nextLedger: ArDictionaryLedger = {
      dictionary: board.dictionary,
      usedMarkerIds: normalizeUsedMarkerIds(board.dictionary, [
        ...(existingLedger?.usedMarkerIds ?? []),
        ...board.markers.map((m) => m.id),
      ]),
      usedBoardIds: normalizeUsedBoardIds([
        ...(existingLedger?.usedBoardIds ?? []),
        board.boardId,
      ]),
      updatedAt: new Date().toISOString(),
    };

    storage.setItem(
      LOCAL_AR_META_KEY,
      JSON.stringify({ ...metaMap, [board.dictionary]: nextLedger })
    );
    storage.setItem(LOCAL_AR_BOARDS_KEY, JSON.stringify([...currentBoards, board]));
    return board;
  });
}
