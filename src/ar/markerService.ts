/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { ARUCO_DICTIONARIES } from './dictionaryData';
import {
  ArucoDictionaryId,
  ArucoDictionarySpec,
  MarkerMatrixData,
} from './types';

export const DEFAULT_ARUCO_DICTIONARY: ArucoDictionaryId = 'ARUCO_MIP_36h12';

/**
 * Independent ArUco marker provider interface so the underlying dictionary/generation
 * engine can be swapped without changing UI, PDF generation, or project storage.
 */
export interface ArucoMarkerProvider {
  listDictionaries(): ArucoDictionarySpec[];
  getDictionarySpec(dictionaryId: ArucoDictionaryId): ArucoDictionarySpec;
  getMarkerMatrix(dictionaryId: ArucoDictionaryId, markerId: number): MarkerMatrixData;
  generateMarkerSvg(
    dictionaryId: ArucoDictionaryId,
    markerId: number,
    options?: {
      quietZoneModules?: number;
      sizePx?: number;
      className?: string;
    }
  ): string;
}

/**
 * Decode a dictionary hex string into an exact fixed-length binary string
 * ('1' = white module, '0' = black module).
 */
function hexCodeToBinaryString(hexCode: string, nBits: number): string {
  const binary = BigInt(`0x${hexCode}`).toString(2);
  if (binary.length > nBits) {
    throw new Error(
      `ArUco code 0x${hexCode} exceeds dictionary bit length (${nBits}).`
    );
  }
  return binary.padStart(nBits, '0');
}

/**
 * Build the complete square marker matrix including the mandatory 1-module
 * solid black outer border.
 */
function buildMarkerMatrix(
  dictionaryId: ArucoDictionaryId,
  markerId: number
): MarkerMatrixData {
  const dict = ARUCO_DICTIONARIES[dictionaryId];
  if (!dict) {
    throw new Error(`Unsupported ArUco dictionary: ${dictionaryId}`);
  }
  if (!Number.isInteger(markerId) || markerId < 0 || markerId >= dict.spec.markerCount) {
    throw new Error(
      `Marker ID ${markerId} is out of range for ${dictionaryId} (expected integer 0–${
        dict.spec.markerCount - 1
      }).`
    );
  }

  const { dataBitsSize, totalGridSize, nBits } = dict.spec;
  const bits = hexCodeToBinaryString(dict.hexCodes[markerId], nBits);

  const matrix: boolean[][] = [];
  for (let row = 0; row < totalGridSize; row++) {
    const rowCells: boolean[] = [];
    for (let col = 0; col < totalGridSize; col++) {
      const isOuterBorder =
        row === 0 ||
        row === totalGridSize - 1 ||
        col === 0 ||
        col === totalGridSize - 1;
      if (isOuterBorder) {
        // Solid black 1-module border required by all ArUco detectors
        rowCells.push(true);
      } else {
        const bitIndex = (row - 1) * dataBitsSize + (col - 1);
        // js-aruco2 & OpenCV encoding: '1' = white (false), '0' = black (true)
        rowCells.push(bits[bitIndex] === '0');
      }
    }
    matrix.push(rowCells);
  }

  return {
    dictionary: dictionaryId,
    id: markerId,
    dataBitsSize,
    totalGridSize,
    quietZoneModules: 1,
    matrix,
  };
}

/**
 * Render a genuine ArUco marker as a crisp, square vector SVG with a pure-white
 * quiet zone and pure-black modules. Never distorts or stretches aspect ratio.
 */
function buildMarkerSvg(
  dictionaryId: ArucoDictionaryId,
  markerId: number,
  options?: {
    quietZoneModules?: number;
    sizePx?: number;
    className?: string;
  }
): string {
  const data = buildMarkerMatrix(dictionaryId, markerId);
  const quiet = Math.max(0, options?.quietZoneModules ?? data.quietZoneModules);
  const viewSize = data.totalGridSize + quiet * 2;
  const sizeAttr =
    options?.sizePx != null
      ? ` width="${options.sizePx}" height="${options.sizePx}"`
      : '';
  const classAttr = options?.className ? ` class="${options.className}"` : '';

  const rects: string[] = [
    `<rect x="0" y="0" width="${viewSize}" height="${viewSize}" fill="#ffffff"/>`,
  ];

  for (let row = 0; row < data.totalGridSize; row++) {
    for (let col = 0; col < data.totalGridSize; col++) {
      if (data.matrix[row][col]) {
        rects.push(
          `<rect x="${col + quiet}" y="${row + quiet}" width="1" height="1" fill="#000000"/>`
        );
      }
    }
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewSize} ${viewSize}"` +
    `${sizeAttr}${classAttr} preserveAspectRatio="xMidYMid meet" shape-rendering="crispEdges" role="img" aria-label="ArUco marker ${markerId} (${dictionaryId})">` +
    rects.join('') +
    `</svg>`
  );
}

/**
 * Default browser- and Node-compatible provider backed by verified dictionary
 * tables extracted from `js-aruco2` (MIT) and OpenCV (BSD-3-Clause).
 */
export const defaultMarkerProvider: ArucoMarkerProvider = {
  listDictionaries(): ArucoDictionarySpec[] {
    return Object.values(ARUCO_DICTIONARIES).map((d) => ({ ...d.spec }));
  },
  getDictionarySpec(dictionaryId: ArucoDictionaryId): ArucoDictionarySpec {
    const dict = ARUCO_DICTIONARIES[dictionaryId];
    if (!dict) {
      throw new Error(`Unsupported ArUco dictionary: ${dictionaryId}`);
    }
    return { ...dict.spec };
  },
  getMarkerMatrix(dictionaryId: ArucoDictionaryId, markerId: number): MarkerMatrixData {
    return buildMarkerMatrix(dictionaryId, markerId);
  },
  generateMarkerSvg(dictionaryId, markerId, options) {
    return buildMarkerSvg(dictionaryId, markerId, options);
  },
};

// Convenience exports delegating to the active marker provider
export function listSupportedDictionaries(): ArucoDictionarySpec[] {
  return defaultMarkerProvider.listDictionaries();
}

export function getDictionarySpec(dictionaryId: ArucoDictionaryId): ArucoDictionarySpec {
  return defaultMarkerProvider.getDictionarySpec(dictionaryId);
}

export function generateMarkerMatrix(
  dictionaryId: ArucoDictionaryId,
  markerId: number
): MarkerMatrixData {
  return defaultMarkerProvider.getMarkerMatrix(dictionaryId, markerId);
}

export function generateMarkerSvg(
  dictionaryId: ArucoDictionaryId,
  markerId: number,
  options?: { quietZoneModules?: number; sizePx?: number; className?: string }
): string {
  return defaultMarkerProvider.generateMarkerSvg(dictionaryId, markerId, options);
}

/**
 * FNV-1a 32-bit deterministic string hash.
 * Ensures the same project ID always yields the exact same seed across all
 * sessions, reloads, and devices.
 */
export function hashStringFNV1a(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Mulberry32 deterministic 32-bit PRNG.
 */
function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Allocate `count` unique, valid ArUco marker IDs for a new reusable physical board
 * in the given dictionary, strictly avoiding any IDs already present in `usedIds`.
 *
 * Allocation is independent of project IDs and assigns unused IDs deterministically
 * from the dictionary pool in ascending order (minimizing accidental cross-board
 * collisions for the same user).
 */
export function allocateUniqueMarkerIds(
  dictionaryId: ArucoDictionaryId,
  usedIds: Iterable<number>,
  count: number = 4
): number[] {
  const spec = getDictionarySpec(dictionaryId);
  if (count < 1 || count > spec.markerCount) {
    throw new Error(
      `Cannot allocate ${count} unique marker IDs from ${dictionaryId} (max ${spec.markerCount}).`
    );
  }

  const taken = new Set<number>();
  for (const id of usedIds) {
    if (Number.isInteger(id) && id >= 0 && id < spec.markerCount) {
      taken.add(id);
    }
  }

  const allocated: number[] = [];
  for (let candidate = 0; candidate < spec.markerCount && allocated.length < count; candidate++) {
    if (!taken.has(candidate)) {
      allocated.push(candidate);
      taken.add(candidate);
    }
  }

  if (allocated.length < count) {
    throw new Error(
      `Not enough unused marker IDs remain in ${dictionaryId}. Requested ${count}, found ${allocated.length} available out of ${spec.markerCount}.`
    );
  }

  return allocated;
}

/**
 * Generate a collision-free human-readable board identifier independent of any project ID.
 */
export function generateUniqueBoardId(existingBoardIds: Iterable<string> = []): string {
  const existing = new Set(existingBoardIds);

  const randomHex4 = () => {
    if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
      const buf = new Uint16Array(1);
      globalThis.crypto.getRandomValues(buf);
      return buf[0].toString(16).toUpperCase().padStart(4, '0');
    }
    return Math.floor(Math.random() * 0x10000)
      .toString(16)
      .toUpperCase()
      .padStart(4, '0');
  };

  for (let attempt = 0; attempt < 64; attempt++) {
    const candidate = `PB-AR-${randomHex4()}-${randomHex4()}`;
    if (!existing.has(candidate)) {
      return candidate;
    }
  }

  // Guaranteed fallback using timestamp entropy
  const tsHex = (Date.now() & 0xffffffff).toString(16).toUpperCase().padStart(8, '0');
  return `PB-AR-${tsHex.slice(0, 4)}-${tsHex.slice(4, 8)}`;
}

/**
 * Legacy Stage 1 helper: deterministically derive `count` unique, valid ArUco
 * marker IDs from a project ID. Retained ONLY for backward compatibility tests;
 * new physical boards must use `allocateUniqueMarkerIds` instead.
 *
 * @deprecated Use `allocateUniqueMarkerIds` for reusable physical registration boards.
 */
export function deriveProjectMarkerIds(
  projectId: string,
  dictionaryId: ArucoDictionaryId,
  count: number = 4
): number[] {
  const trimmedId = projectId.trim();
  if (!trimmedId) {
    throw new Error('Project ID is required to derive deterministic marker IDs.');
  }

  const spec = getDictionarySpec(dictionaryId);
  if (count < 1 || count > spec.markerCount) {
    throw new Error(
      `Cannot derive ${count} unique marker IDs from ${dictionaryId} (max ${spec.markerCount}).`
    );
  }

  const seed = hashStringFNV1a(`paint-breakdown:ar-v1:${dictionaryId}:${trimmedId}`);
  const rng = createMulberry32(seed);

  const selected: number[] = [];
  const used = new Set<number>();

  while (selected.length < count) {
    const candidate = Math.floor(rng() * spec.markerCount);
    if (!used.has(candidate)) {
      used.add(candidate);
      selected.push(candidate);
    }
  }

  return selected;
}

/**
 * Legacy Stage 1 helper: derive a registration board ID from a project ID.
 * Retained ONLY for backward compatibility; new boards must use `generateUniqueBoardId`.
 *
 * @deprecated Use `generateUniqueBoardId` for reusable physical registration boards.
 */
export function deriveBoardId(
  projectId: string,
  dictionaryId: ArucoDictionaryId,
  markerIds: readonly number[]
): string {
  const h1 = hashStringFNV1a(`board:${projectId}:${dictionaryId}`);
  const h2 = hashStringFNV1a(`markers:${markerIds.join('-')}`);
  const seg1 = (h1 & 0xffff).toString(16).toUpperCase().padStart(4, '0');
  const seg2 = (h2 & 0xffff).toString(16).toUpperCase().padStart(4, '0');
  return `PB-AR-${seg1}-${seg2}`;
}
