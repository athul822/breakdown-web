/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo } from 'react';
import {
  A4_INTEGRATED_USABLE_AREA_MM,
  A4_PRINT_MARGIN_MM,
  A4_SHEET_MM,
  generateMarkerMatrix,
} from '../../ar';
import {
  ArRegistrationBoard,
  ArRegistrationConfig,
  DrawingSurfaceGeometry,
  MarkerCornerId,
  RegistrationMarker,
} from '../../ar/types';

export type PreviewMode = 'board' | 'sheet';

interface RegistrationBoardPreviewProps {
  /** Reusable physical board (Stage 1.1+). */
  board?: ArRegistrationBoard | null;
  /** Optional project-specific drawing paper placed inside the reusable board. */
  calibrationSurface?: DrawingSurfaceGeometry | null;
  /** Whether the calibrated paper exceeds the board's clear interior area. */
  calibrationOverflows?: boolean;
  /** Legacy Stage 1 config fallback (used when previewing unmigrated configs). */
  config?: ArRegistrationConfig | null;
  viewMode: PreviewMode;
}

/**
 * Pure SVG vector renderer for one ArUco marker placed directly in mm coordinates.
 * Uses solid black outer border + white inner cells to mirror the PDF output exactly.
 */
function SvgArucoMarker({
  dictionary,
  markerId,
  xMm,
  yMm,
  outerSizeMm,
  quietZoneMm,
}: {
  dictionary: ArRegistrationConfig['dictionary'];
  markerId: number;
  xMm: number;
  yMm: number;
  outerSizeMm: number;
  quietZoneMm: number;
}) {
  const matrixData = useMemo(
    () => generateMarkerMatrix(dictionary, markerId),
    [dictionary, markerId]
  );

  const cellSize = outerSizeMm / matrixData.totalGridSize;
  const whiteCells: Array<{ x: number; y: number }> = [];

  for (let row = 1; row < matrixData.totalGridSize - 1; row++) {
    for (let col = 1; col < matrixData.totalGridSize - 1; col++) {
      if (!matrixData.matrix[row][col]) {
        whiteCells.push({
          x: xMm + col * cellSize,
          y: yMm + row * cellSize,
        });
      }
    }
  }

  return (
    <g>
      <rect
        x={xMm - quietZoneMm}
        y={yMm - quietZoneMm}
        width={outerSizeMm + quietZoneMm * 2}
        height={outerSizeMm + quietZoneMm * 2}
        fill="#ffffff"
      />
      <rect x={xMm} y={yMm} width={outerSizeMm} height={outerSizeMm} fill="#000000" />
      {whiteCells.map((cell, idx) => (
        <rect
          key={idx}
          x={cell.x}
          y={cell.y}
          width={cellSize}
          height={cellSize}
          fill="#ffffff"
          shapeRendering="crispEdges"
        />
      ))}
    </g>
  );
}

/**
 * Visual preview of either:
 *   1. `board`: Exact physical coordinate layout of the assembled rigid frame (mm).
 *   2. `sheet`: Exact preview of printable A4 Page 1 (integrated frame or detachable tabs).
 */
export default function RegistrationBoardPreview({
  board,
  calibrationSurface,
  calibrationOverflows = false,
  config: legacyConfig,
  viewMode,
}: RegistrationBoardPreviewProps) {
  const active = board
    ? {
        boardId: board.boardId,
        dictionary: board.dictionary,
        sheetVersion: board.sheetVersion,
        layoutMode: board.layoutMode,
        markerOffsetFromSurfaceMm: board.markerOffsetFromSurfaceMm,
        boardBoundsMm: board.boardBoundsMm,
        drawingSurface: board.referenceSurfaceMm,
        markers: board.markers,
      }
    : legacyConfig;

  if (!active) {
    return null;
  }

  const config = active;

  if (viewMode === 'sheet') {
    const pageW = A4_SHEET_MM.widthMm;
    const pageH = A4_SHEET_MM.heightMm;
    const margin = A4_PRINT_MARGIN_MM;
    const contentW = pageW - margin * 2;

    if (config.layoutMode === 'integrated-frame') {
      const area = A4_INTEGRATED_USABLE_AREA_MM;
      const offsetX = area.xMm + (area.widthMm - config.boardBoundsMm.widthMm) / 2;
      const offsetY = area.yMm + (area.heightMm - config.boardBoundsMm.heightMm) / 2;
      const surfX = offsetX + config.drawingSurface.positionMm.xMm;
      const surfY = offsetY + config.drawingSurface.positionMm.yMm;

      return (
        <div className="bg-slate-950 border border-slate-800 rounded-xl p-4 flex items-center justify-center">
          <svg
            viewBox={`0 0 ${pageW} ${pageH}`}
            className="w-full max-w-[340px] h-auto bg-white rounded-sm shadow-lg"
            role="img"
            aria-label={`Printable A4 integrated frame preview for board ${config.boardId}`}
          >
            {/* Header text */}
            <text x={margin} y={13} fill="#000" fontSize={5.4} fontWeight={700} fontFamily="sans-serif">
              PAINT BREAKDOWN — AR REGISTRATION SHEET
            </text>
            <text x={margin} y={17.5} fill="#444" fontSize={3.6} fontFamily="monospace">
              {config.boardId} · {config.dictionary} · v{config.sheetVersion}
            </text>
            <rect x={margin} y={20} width={contentW} height={6.8} fill="#fff" stroke="#000" strokeWidth={0.5} />
            <text x={pageW / 2} y={24.4} fill="#000" fontSize={3.6} fontWeight={700} textAnchor="middle" fontFamily="sans-serif">
              PRINT AT 100% / ACTUAL SIZE — DISABLE FIT TO PAGE
            </text>

            {/* Outer board trim */}
            <rect
              x={offsetX}
              y={offsetY}
              width={config.boardBoundsMm.widthMm}
              height={config.boardBoundsMm.heightMm}
              fill="none"
              stroke="#666"
              strokeWidth={0.4}
              strokeDasharray="2.5 1.8"
            />

            {/* Paper zone */}
            <rect
              x={surfX}
              y={surfY}
              width={config.drawingSurface.widthMm}
              height={config.drawingSurface.heightMm}
              fill="#fafafa"
              stroke="#999"
              strokeWidth={0.35}
              strokeDasharray="2 1.8"
            />
            <text
              x={surfX + config.drawingSurface.widthMm / 2}
              y={surfY + config.drawingSurface.heightMm / 2 - 2}
              fill="#666"
              fontSize={4.2}
              fontWeight={700}
              textAnchor="middle"
              fontFamily="sans-serif"
            >
              PAPER ZONE
            </text>
            <text
              x={surfX + config.drawingSurface.widthMm / 2}
              y={surfY + config.drawingSurface.heightMm / 2 + 3.5}
              fill="#777"
              fontSize={3.4}
              textAnchor="middle"
              fontFamily="monospace"
            >
              {config.drawingSurface.widthMm} × {config.drawingSurface.heightMm} mm
            </text>

            {/* 4 vector markers */}
            {config.markers.map((m) => (
              <g key={m.corner}>
                <SvgArucoMarker
                  dictionary={config.dictionary}
                  markerId={m.id}
                  xMm={offsetX + m.topLeftMm.xMm}
                  yMm={offsetY + m.topLeftMm.yMm}
                  outerSizeMm={m.outerSizeMm}
                  quietZoneMm={m.quietZoneMm}
                />
                <text
                  x={offsetX + m.centerMm.xMm}
                  y={
                    m.corner === 'TL' || m.corner === 'TR'
                      ? offsetY + m.topLeftMm.yMm + m.outerSizeMm + m.quietZoneMm + 3
                      : offsetY + m.topLeftMm.yMm - m.quietZoneMm - 1.5
                  }
                  fill="#000"
                  fontSize={3.1}
                  fontWeight={700}
                  textAnchor="middle"
                  fontFamily="monospace"
                >
                  {m.corner} ID {m.id}
                </text>
              </g>
            ))}

            {/* Verification ruler */}
            <line x1={margin} y1={276} x2={margin + 100} y2={276} stroke="#000" strokeWidth={0.5} />
            {Array.from({ length: 11 }).map((_, idx) => (
              <line
                key={idx}
                x1={margin + idx * 10}
                y1={272.5}
                x2={margin + idx * 10}
                y2={276}
                stroke="#000"
                strokeWidth={0.4}
              />
            ))}
            <text x={margin} y={280.5} fill="#000" fontSize={3} fontFamily="monospace">
              0
            </text>
            <text x={margin + 50} y={280.5} fill="#000" fontSize={3} textAnchor="middle" fontFamily="monospace">
              50 mm
            </text>
            <text x={margin + 100} y={280.5} fill="#000" fontSize={3} textAnchor="middle" fontFamily="monospace">
              100 mm
            </text>
            <text x={margin + 105} y={276} fill="#333" fontSize={3} fontWeight={700} fontFamily="sans-serif">
              Ruler scale check (1:1)
            </text>
          </svg>
        </div>
      );
    }

    // Detachable corner tabs preview (matches pdfGenerator.ts 2x2 A4 layout)
    const gridTop = 41;
    const gridBottom = 250;
    const colGap = 10;
    const rowGap = 10;
    const cellW = (contentW - colGap) / 2;
    const cellH = (gridBottom - gridTop - rowGap) / 2;

    const byCorner: Record<MarkerCornerId, RegistrationMarker> = {
      TL: config.markers[0],
      TR: config.markers[1],
      BR: config.markers[2],
      BL: config.markers[3],
    };

    const slots: Array<{ marker: RegistrationMarker; cx: number; cy: number }> = [
      { marker: byCorner.TL, cx: margin, cy: gridTop },
      { marker: byCorner.TR, cx: margin + cellW + colGap, cy: gridTop },
      { marker: byCorner.BL, cx: margin, cy: gridTop + cellH + rowGap },
      { marker: byCorner.BR, cx: margin + cellW + colGap, cy: gridTop + cellH + rowGap },
    ];

    return (
      <div className="bg-slate-950 border border-slate-800 rounded-xl p-4 flex items-center justify-center">
        <svg
          viewBox={`0 0 ${pageW} ${pageH}`}
          className="w-full max-w-[340px] h-auto bg-white rounded-sm shadow-lg"
          role="img"
          aria-label={`Printable A4 detachable tabs preview for board ${config.boardId}`}
        >
          <text x={margin} y={13} fill="#000" fontSize={5.4} fontWeight={700} fontFamily="sans-serif">
            PAINT BREAKDOWN — DETACHABLE CORNER TABS
          </text>
          <text x={margin} y={17.5} fill="#444" fontSize={3.6} fontFamily="monospace">
            {config.boardId} · {config.dictionary} · v{config.sheetVersion}
          </text>
          <rect x={margin} y={20} width={contentW} height={6.8} fill="#fff" stroke="#000" strokeWidth={0.5} />
          <text x={pageW / 2} y={24.4} fill="#000" fontSize={3.6} fontWeight={700} textAnchor="middle" fontFamily="sans-serif">
            PRINT AT 100% / ACTUAL SIZE — DISABLE FIT TO PAGE
          </text>
          <text x={margin} y={33} fill="#555" fontSize={3.3} fontFamily="sans-serif">
            Frame {config.boardBoundsMm.widthMm} × {config.boardBoundsMm.heightMm} mm exceeds A4 — 4 tabs at true 1:1 scale
          </text>

          {slots.map(({ marker, cx, cy }) => {
            const m = marker.outerSizeMm;
            const q = marker.quietZoneMm;
            const footprint = m + 2 * q;
            const datumPad = Math.min(
              Math.max(config.markerOffsetFromSurfaceMm - q, 0) + 5,
              10
            );
            const tabW = Math.min(footprint + datumPad + 6, cellW);
            const tabH = Math.min(footprint + datumPad + 14, cellH);
            const tx = cx + (cellW - tabW) / 2;
            const ty = cy + (cellH - tabH) / 2;
            const isLeft = marker.corner === 'TL' || marker.corner === 'BL';
            const isTop = marker.corner === 'TL' || marker.corner === 'TR';
            const mRegionLeft = isLeft ? tx + 3 : tx + tabW - 3 - footprint;
            const mRegionTop = isTop ? ty + 10.5 : ty + 10.5 + datumPad;
            const blackX = mRegionLeft + q;
            const blackY = mRegionTop + q;

            return (
              <g key={marker.corner}>
                <rect
                  x={tx}
                  y={ty}
                  width={tabW}
                  height={tabH}
                  fill="#fff"
                  stroke="#555"
                  strokeWidth={0.45}
                  strokeDasharray="2.5 1.8"
                />
                <text x={tx + 3} y={ty + 5.2} fill="#000" fontSize={3.8} fontWeight={700} fontFamily="sans-serif">
                  {marker.corner}
                </text>
                <text
                  x={tx + tabW - 3}
                  y={ty + 5.2}
                  fill="#000"
                  fontSize={3.8}
                  fontWeight={700}
                  textAnchor="end"
                  fontFamily="monospace"
                >
                  ID {marker.id}
                </text>
                <SvgArucoMarker
                  dictionary={config.dictionary}
                  markerId={marker.id}
                  xMm={blackX}
                  yMm={blackY}
                  outerSizeMm={m}
                  quietZoneMm={q}
                />
                <text
                  x={tx + tabW / 2}
                  y={ty + tabH - 2}
                  fill="#555"
                  fontSize={2.7}
                  textAnchor="middle"
                  fontFamily="monospace"
                >
                  ({marker.centerMm.xMm}, {marker.centerMm.yMm}) mm
                </text>
              </g>
            );
          })}

          {/* Verification ruler */}
          <line x1={margin} y1={268} x2={margin + 100} y2={268} stroke="#000" strokeWidth={0.5} />
          {Array.from({ length: 11 }).map((_, idx) => (
            <line
              key={idx}
              x1={margin + idx * 10}
              y1={264.5}
              x2={margin + idx * 10}
              y2={268}
              stroke="#000"
              strokeWidth={0.4}
            />
          ))}
          <text x={margin} y={272.5} fill="#000" fontSize={3} fontFamily="monospace">
            0
          </text>
          <text x={margin + 50} y={272.5} fill="#000" fontSize={3} textAnchor="middle" fontFamily="monospace">
            50 mm
          </text>
          <text x={margin + 100} y={272.5} fill="#000" fontSize={3} textAnchor="middle" fontFamily="monospace">
            100 mm
          </text>
          <text x={margin + 105} y={268} fill="#333" fontSize={3} fontWeight={700} fontFamily="sans-serif">
            Ruler scale check (1:1)
          </text>
        </svg>
      </div>
    );
  }

  // Assembled Rigid Board Coordinate System Preview
  const padMm = Math.max(24, Math.min(config.boardBoundsMm.widthMm, config.boardBoundsMm.heightMm) * 0.14);
  const viewX = -padMm;
  const viewY = -padMm;
  const viewW = config.boardBoundsMm.widthMm + padMm * 2;
  const viewH = config.boardBoundsMm.heightMm + padMm * 2;
  const labelScale = Math.max(config.boardBoundsMm.widthMm, config.boardBoundsMm.heightMm) / 300;
  const fontSize = Math.max(7, Math.min(16, 8.5 * labelScale));
  const strokeW = Math.max(0.7, 1.1 * labelScale);

  const ds = config.drawingSurface;

  return (
    <div className="bg-slate-950 border border-slate-800 rounded-xl p-4 flex items-center justify-center">
      <svg
        viewBox={`${viewX} ${viewY} ${viewW} ${viewH}`}
        className="w-full max-h-[380px] h-auto"
        role="img"
        aria-label={`Assembled registration board preview for ${config.boardId}`}
      >
        {/* Outer rigid board frame */}
        <rect
          x={0}
          y={0}
          width={config.boardBoundsMm.widthMm}
          height={config.boardBoundsMm.heightMm}
          fill="#f8fafc"
          stroke="#475569"
          strokeWidth={strokeW}
          strokeDasharray={`${strokeW * 4} ${strokeW * 3}`}
        />

        {/* Nominal board drawing surface */}
        <rect
          x={ds.positionMm.xMm}
          y={ds.positionMm.yMm}
          width={ds.widthMm}
          height={ds.heightMm}
          fill={calibrationSurface ? '#f1f5f9' : '#ffffff'}
          stroke={calibrationSurface ? '#94a3b8' : '#d97706'}
          strokeWidth={strokeW * (calibrationSurface ? 0.9 : 1.25)}
          strokeDasharray={`${strokeW * 3} ${strokeW * 2}`}
        />

        {/* Project-specific calibrated paper overlay (when viewing a reusable board with a project surface) */}
        {calibrationSurface && (
          <rect
            x={calibrationSurface.positionMm.xMm}
            y={calibrationSurface.positionMm.yMm}
            width={calibrationSurface.widthMm}
            height={calibrationSurface.heightMm}
            fill={calibrationOverflows ? 'rgba(239, 68, 68, 0.14)' : 'rgba(255, 255, 255, 0.96)'}
            stroke={calibrationOverflows ? '#dc2626' : '#d97706'}
            strokeWidth={strokeW * 1.4}
            strokeDasharray={`${strokeW * 2.5} ${strokeW * 1.8}`}
          />
        )}

        {/* Center diagonal check lines */}
        <line
          x1={config.markers[0].centerMm.xMm}
          y1={config.markers[0].centerMm.yMm}
          x2={config.markers[2].centerMm.xMm}
          y2={config.markers[2].centerMm.yMm}
          stroke="#cbd5e1"
          strokeWidth={strokeW * 0.6}
          strokeDasharray={`${strokeW * 2} ${strokeW * 2}`}
        />
        <line
          x1={config.markers[1].centerMm.xMm}
          y1={config.markers[1].centerMm.yMm}
          x2={config.markers[3].centerMm.xMm}
          y2={config.markers[3].centerMm.yMm}
          stroke="#cbd5e1"
          strokeWidth={strokeW * 0.6}
          strokeDasharray={`${strokeW * 2} ${strokeW * 2}`}
        />

        {/* Paper surface label */}
        <text
          x={
            (calibrationSurface ?? ds).positionMm.xMm +
            (calibrationSurface ?? ds).widthMm / 2
          }
          y={
            (calibrationSurface ?? ds).positionMm.yMm +
            (calibrationSurface ?? ds).heightMm / 2 -
            fontSize * 0.6
          }
          fill={calibrationOverflows ? '#b91c1c' : '#0f172a'}
          fontSize={fontSize * 1.05}
          fontWeight={700}
          textAnchor="middle"
          fontFamily="sans-serif"
        >
          {calibrationSurface ? 'Project Paper' : 'Drawing Surface'}
        </text>
        <text
          x={
            (calibrationSurface ?? ds).positionMm.xMm +
            (calibrationSurface ?? ds).widthMm / 2
          }
          y={
            (calibrationSurface ?? ds).positionMm.yMm +
            (calibrationSurface ?? ds).heightMm / 2 +
            fontSize * 0.85
          }
          fill={calibrationOverflows ? '#dc2626' : '#475569'}
          fontSize={fontSize * 0.85}
          textAnchor="middle"
          fontFamily="monospace"
        >
          {(calibrationSurface ?? ds).name} ({(calibrationSurface ?? ds).widthMm} ×{' '}
          {(calibrationSurface ?? ds).heightMm} mm)
        </text>

        {/* Four genuine ArUco markers */}
        {config.markers.map((m) => (
          <g key={m.corner}>
            <SvgArucoMarker
              dictionary={config.dictionary}
              markerId={m.id}
              xMm={m.topLeftMm.xMm}
              yMm={m.topLeftMm.yMm}
              outerSizeMm={m.outerSizeMm}
              quietZoneMm={m.quietZoneMm}
            />
            <text
              x={m.centerMm.xMm}
              y={
                m.corner === 'TL' || m.corner === 'TR'
                  ? -fontSize * 0.55
                  : config.boardBoundsMm.heightMm + fontSize * 1.25
              }
              fill="#f8fafc"
              fontSize={fontSize * 0.82}
              fontWeight={700}
              textAnchor="middle"
              fontFamily="monospace"
            >
              {m.corner} · ID {m.id}
            </text>
          </g>
        ))}

        {/* Board Origin (0, 0) indicator */}
        <circle cx={0} cy={0} r={strokeW * 2.5} fill="#f59e0b" />
        <text
          x={-strokeW * 4}
          y={-strokeW * 4}
          fill="#fbbf24"
          fontSize={fontSize * 0.78}
          fontWeight={700}
          textAnchor="end"
          fontFamily="monospace"
        >
          (0,0)
        </text>

        {/* Total board width label */}
        <text
          x={config.boardBoundsMm.widthMm / 2}
          y={config.boardBoundsMm.heightMm + fontSize * 2.6}
          fill="#94a3b8"
          fontSize={fontSize * 0.75}
          textAnchor="middle"
          fontFamily="monospace"
        >
          Outer frame: {config.boardBoundsMm.widthMm} × {config.boardBoundsMm.heightMm} mm
        </text>
      </svg>
    </div>
  );
}
