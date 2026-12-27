/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { jsPDF } from 'jspdf';
import {
  A4_INTEGRATED_USABLE_AREA_MM,
  A4_PRINT_MARGIN_MM,
  A4_SHEET_MM,
  canFitIntegratedOnA4,
  roundMm,
} from './geometry';
import { generateMarkerMatrix, getDictionarySpec } from './markerService';
import {
  ArRegistrationBoard,
  ArRegistrationConfig,
  MarkerCornerId,
  RegistrationMarker,
} from './types';
import { validateBoard, validateRegistrationConfig } from './validation';

export type PdfExportFormat = 'a4-sheet' | 'assembled-board';

export interface PdfGenerationResult {
  doc: jsPDF;
  filename: string;
  pageCount: number;
  pageWidthMm: number;
  pageHeightMm: number;
  layoutMode: ArRegistrationConfig['layoutMode'];
  exportFormat?: PdfExportFormat;
}

export interface PdfDownloadResult {
  ok: boolean;
  filename?: string;
  error?: string;
}

/**
 * Draw a genuine ArUco marker at exact physical millimetres using pure vector
 * filled rectangles (no rasterization blur, no stretching, exact square geometry).
 *
 * `xMm, yMm` is the top-left corner of the outer BLACK border square.
 * Caller is responsible for keeping the surrounding `quietZoneMm` pure white.
 */
function drawVectorArucoMarker(
  doc: jsPDF,
  dictionaryId: ArRegistrationConfig['dictionary'],
  markerId: number,
  xMm: number,
  yMm: number,
  outerSizeMm: number,
  quietZoneMm: number
): void {
  const data = generateMarkerMatrix(dictionaryId, markerId);
  const cellSizeMm = outerSizeMm / data.totalGridSize;

  // 1. Pure-white quiet zone background
  doc.setFillColor(255, 255, 255);
  doc.rect(
    xMm - quietZoneMm,
    yMm - quietZoneMm,
    outerSizeMm + quietZoneMm * 2,
    outerSizeMm + quietZoneMm * 2,
    'F'
  );

  // 2. Solid pure-black outer marker square (guarantees seamless 1-module black border)
  doc.setFillColor(0, 0, 0);
  doc.rect(xMm, yMm, outerSizeMm, outerSizeMm, 'F');

  // 3. Punch out pure-white inner data modules only where matrix cell is false (white)
  doc.setFillColor(255, 255, 255);
  for (let row = 1; row < data.totalGridSize - 1; row++) {
    for (let col = 1; col < data.totalGridSize - 1; col++) {
      if (!data.matrix[row][col]) {
        doc.rect(
          xMm + col * cellSizeMm,
          yMm + row * cellSizeMm,
          cellSizeMm,
          cellSizeMm,
          'F'
        );
      }
    }
  }
}

/**
 * Draw a precise 100 mm physical verification ruler (10 mm major ticks, 5 mm mid ticks).
 */
function drawVerificationRuler(
  doc: jsPDF,
  xMm: number,
  yMm: number,
  lengthMm: number = 100
): void {
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.3);
  doc.setLineDashPattern([], 0);
  doc.line(xMm, yMm, xMm + lengthMm, yMm);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.setTextColor(0, 0, 0);

  for (let mm = 0; mm <= lengthMm; mm += 5) {
    const isMajor = mm % 10 === 0;
    const isHalf = mm % 50 === 0;
    const tickH = isHalf ? 4.2 : isMajor ? 3.2 : 1.8;
    const tx = xMm + mm;
    doc.line(tx, yMm - tickH, tx, yMm);
    if (isMajor && (mm === 0 || mm === 50 || mm === 100 || mm % 20 === 0)) {
      doc.text(`${mm}`, tx, yMm + 2.8, { align: 'center' });
    }
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.8);
  doc.text(
    `SCALE CHECK: Measure 0 to ${lengthMm} with a physical ruler — MUST equal exactly ${lengthMm} mm`,
    xMm + lengthMm + 4,
    yMm - 0.5
  );
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.2);
  doc.setTextColor(60, 60, 60);
  doc.text(
    'If it measures shorter or longer, reprint with "Actual Size / 100%" and Fit to Page OFF.',
    xMm + lengthMm + 4,
    yMm + 2.6
  );
}

/**
 * Draw prominent monochrome Page 1 header and 100% scale warning.
 */
function drawPage1Header(doc: jsPDF, config: ArRegistrationConfig): void {
  const margin = A4_PRINT_MARGIN_MM;
  const contentW = A4_SHEET_MM.widthMm - margin * 2;

  doc.setTextColor(0, 0, 0);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('PAINT BREAKDOWN — ADVANCED AR REGISTRATION SHEET', margin, 12.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.2);
  doc.setTextColor(40, 40, 40);
  const modeLabel =
    config.layoutMode === 'integrated-frame'
      ? 'Mode: Integrated 1:1 A4 Frame'
      : 'Mode: 1:1 Detachable Corner Tabs';
  doc.text(
    `Board ID: ${config.boardId}   |   Dictionary: ${config.dictionary}   |   Sheet v${config.sheetVersion}   |   ${modeLabel}`,
    margin,
    17
  );

  // High-contrast monochrome print-scale warning box
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.45);
  doc.setFillColor(255, 255, 255);
  doc.rect(margin, 19.5, contentW, 7.2, 'S');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.4);
  doc.setTextColor(0, 0, 0);
  doc.text(
    'PRINT AT 100% / ACTUAL SIZE — DISABLE "FIT TO PAGE", "SHRINK TO FIT", OR AUTOMATIC SCALING.',
    A4_SHEET_MM.widthMm / 2,
    24.1,
    { align: 'center' }
  );
}

/**
 * Draw small crisp L-bracket corner guides for positioning physical drawing paper.
 */
function drawCornerBracket(
  doc: jsPDF,
  xMm: number,
  yMm: number,
  dx: 1 | -1,
  dy: 1 | -1,
  armMm: number = 6
): void {
  doc.line(xMm, yMm, xMm + dx * armMm, yMm);
  doc.line(xMm, yMm, xMm, yMm + dy * armMm);
}

/**
 * Render Page 1 when the full registration board fits at 1:1 scale on A4.
 */
function renderIntegratedFramePage1(doc: jsPDF, config: ArRegistrationConfig): void {
  drawPage1Header(doc, config);

  const area = A4_INTEGRATED_USABLE_AREA_MM;
  const boardW = config.boardBoundsMm.widthMm;
  const boardH = config.boardBoundsMm.heightMm;

  // Strictly centered at 1:1 scale — NO scaling factor applied
  const offsetX = area.xMm + (area.widthMm - boardW) / 2;
  const offsetY = area.yMm + (area.heightMm - boardH) / 2;

  // Outer trim / cutting guide for the rigid registration board
  doc.setDrawColor(90, 90, 90);
  doc.setLineWidth(0.25);
  doc.setLineDashPattern([2.5, 2], 0);
  doc.rect(offsetX, offsetY, boardW, boardH, 'S');
  doc.setLineDashPattern([], 0);

  // Small board origin label (0,0) strictly outside the trim line
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(5.5);
  doc.setTextColor(60, 60, 60);
  doc.text('Board Origin (0, 0) mm — trim on dashed border', offsetX, offsetY - 1.4);

  // Drawing surface placement box (paper guide)
  const surfX = offsetX + config.drawingSurface.positionMm.xMm;
  const surfY = offsetY + config.drawingSurface.positionMm.yMm;
  const surfW = config.drawingSurface.widthMm;
  const surfH = config.drawingSurface.heightMm;

  doc.setDrawColor(120, 120, 120);
  doc.setLineWidth(0.22);
  doc.setLineDashPattern([1.8, 1.8], 0);
  doc.rect(surfX, surfY, surfW, surfH, 'S');
  doc.setLineDashPattern([], 0);

  // Crisp solid corner brackets at exact drawing paper corners
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.4);
  drawCornerBracket(doc, surfX, surfY, 1, 1, 7);
  drawCornerBracket(doc, surfX + surfW, surfY, -1, 1, 7);
  drawCornerBracket(doc, surfX + surfW, surfY + surfH, -1, -1, 7);
  drawCornerBracket(doc, surfX, surfY + surfH, 1, -1, 7);

  // Minimal paper placement text centered inside the drawing guide
  doc.setTextColor(80, 80, 80);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text(
    'DRAWING PAPER PLACEMENT ZONE',
    surfX + surfW / 2,
    surfY + surfH / 2 - 4,
    { align: 'center' }
  );
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.text(
    `${config.drawingSurface.name} — ${config.drawingSurface.widthMm} × ${config.drawingSurface.heightMm} mm`,
    surfX + surfW / 2,
    surfY + surfH / 2 + 1.5,
    { align: 'center' }
  );
  doc.setFontSize(6.2);
  doc.text(
    'Align paper edges inside corner brackets. Keep markers uncovered.',
    surfX + surfW / 2,
    surfY + surfH / 2 + 6,
    { align: 'center' }
  );

  // Draw all 4 genuine vector ArUco markers at exact physical mm coordinates
  for (const m of config.markers) {
    const mx = offsetX + m.topLeftMm.xMm;
    const my = offsetY + m.topLeftMm.yMm;
    drawVectorArucoMarker(
      doc,
      config.dictionary,
      m.id,
      mx,
      my,
      m.outerSizeMm,
      m.quietZoneMm
    );

    // Marker label strictly outside the quiet zone
    const isTop = m.corner === 'TL' || m.corner === 'TR';
    const labelText = `${m.corner} · ID ${m.id} (${m.centerMm.xMm}, ${m.centerMm.yMm}) mm`;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(5.7);
    doc.setTextColor(0, 0, 0);
    const labelX = mx + m.outerSizeMm / 2;
    const labelY = isTop ? my + m.outerSizeMm + m.quietZoneMm + 2.8 : my - m.quietZoneMm - 1.2;
    doc.text(labelText, labelX, labelY, { align: 'center' });
  }

  // Verification ruler & metadata footer
  const rulerY = 276;
  drawVerificationRuler(doc, A4_PRINT_MARGIN_MM, rulerY, 100);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6);
  doc.setTextColor(60, 60, 60);
  doc.text(
    `Marker outer size: ${config.markerOuterSizeMm} mm  |  Quiet zone: ${config.quietZoneMm} mm  |  Paper gap: ${config.markerOffsetFromSurfaceMm} mm  |  Page 1 of 2 (1:1 True Scale)`,
    A4_PRINT_MARGIN_MM,
    287
  );
  doc.text(
    config.projectId ? `Legacy Project: ${config.projectId}` : 'Reusable Physical Board',
    A4_SHEET_MM.widthMm - A4_PRINT_MARGIN_MM,
    287,
    { align: 'right' }
  );
}

/**
 * Draw one detachable corner tab at exact 1:1 physical millimetres.
 * Includes:
 *   - Outer dashed cut border
 *   - Pure-white quiet zone strictly unobstructed
 *   - Vector ArUco marker
 *   - L-shaped paper corner datum guide showing exact paper corner butt-alignment
 *   - Marker ID, corner label, and exact board coordinates outside the quiet zone
 */
function drawDetachableCornerTab(
  doc: jsPDF,
  config: ArRegistrationConfig,
  marker: RegistrationMarker,
  cellX: number,
  cellY: number,
  cellW: number,
  cellH: number
): void {
  const m = marker.outerSizeMm;
  const q = marker.quietZoneMm;
  const gap = config.markerOffsetFromSurfaceMm;
  const footprint = m + 2 * q;

  const isLeft = marker.corner === 'TL' || marker.corner === 'BL';
  const isTop = marker.corner === 'TL' || marker.corner === 'TR';

  // Ensure the tab geometry fits cleanly inside the allotted 1:1 A4 quadrant
  const labelBandH = 14;
  const datumPad = Math.min(Math.max(gap - q, 0) + 5, 10);
  const tabInnerW = footprint + datumPad + 6;
  const tabInnerH = footprint + datumPad + labelBandH;

  if (tabInnerW > cellW + 0.01 || tabInnerH > cellH + 0.01) {
    throw new Error(
      `Marker tab (${roundMm(tabInnerW)} × ${roundMm(tabInnerH)} mm) is too large to print 1:1 inside an A4 corner quadrant (${roundMm(
        cellW
      )} × ${roundMm(cellH)} mm). Reduce marker outer size or quiet zone; markers are never silently scaled down.`
    );
  }

  // Center the tab box inside its quadrant
  const tabX = cellX + (cellW - tabInnerW) / 2;
  const tabY = cellY + (cellH - tabInnerH) / 2;

  // Outer dashed cut guide around the detachable tab
  doc.setDrawColor(60, 60, 60);
  doc.setLineWidth(0.3);
  doc.setLineDashPattern([2.5, 1.8], 0);
  doc.rect(tabX, tabY, tabInnerW, tabInnerH, 'S');
  doc.setLineDashPattern([], 0);

  // Scissor notch ticks on outer cut border
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.2);
  const tickLen = 2.2;
  doc.line(tabX - tickLen, tabY, tabX, tabY);
  doc.line(tabX, tabY - tickLen, tabX, tabY);
  doc.line(tabX + tabInnerW, tabY, tabX + tabInnerW + tickLen, tabY);
  doc.line(tabX + tabInnerW, tabY - tickLen, tabX + tabInnerW, tabY);
  doc.line(tabX - tickLen, tabY + tabInnerH, tabX, tabY + tabInnerH);
  doc.line(tabX, tabY + tabInnerH, tabX, tabY + tabInnerH + tickLen);
  doc.line(tabX + tabInnerW, tabY + tabInnerH, tabX + tabInnerW + tickLen, tabY + tabInnerH);
  doc.line(tabX + tabInnerW, tabY + tabInnerH, tabX + tabInnerW, tabY + tabInnerH + tickLen);

  // Header label strictly above the quiet zone / marker region
  doc.setTextColor(0, 0, 0);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.6);
  doc.text(`${marker.corner} — ${marker.label.toUpperCase()}`, tabX + 3, tabY + 5);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.6);
  doc.text(`ID ${marker.id}`, tabX + tabInnerW - 3, tabY + 5, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(5.7);
  doc.setTextColor(60, 60, 60);
  doc.text(
    `Board Center: (${marker.centerMm.xMm}, ${marker.centerMm.yMm}) mm  ·  Size: ${m} × ${m} mm`,
    tabX + 3,
    tabY + 8.6
  );

  // Exact marker position inside the tab so inner edge sits `gap` mm from paper datum
  const markerRegionTop = tabY + 10.5;
  const markerRegionLeft = isLeft ? tabX + 3 : tabX + tabInnerW - 3 - footprint;
  const markerRegionY = isTop
    ? markerRegionTop
    : markerRegionTop + datumPad;

  const markerBlackX = markerRegionLeft + q;
  const markerBlackY = markerRegionY + q;

  // Render exact 1:1 vector ArUco marker (quiet zone kept strictly pure white)
  drawVectorArucoMarker(
    doc,
    config.dictionary,
    marker.id,
    markerBlackX,
    markerBlackY,
    m,
    q
  );

  // Exact inner paper-corner alignment L-mark (strictly outside the quiet zone!)
  const paperCornerX = isLeft
    ? markerBlackX + m + gap
    : markerBlackX - gap;
  const paperCornerY = isTop
    ? markerBlackY + m + gap
    : markerBlackY - gap;

  const clampedCornerX = Math.max(tabX + 1.5, Math.min(tabX + tabInnerW - 1.5, paperCornerX));
  const clampedCornerY = Math.max(tabY + 10.5, Math.min(tabY + tabInnerH - 4, paperCornerY));

  // Only draw L-mark when it clears the white quiet zone completely
  const dxPaper: 1 | -1 = isLeft ? 1 : -1;
  const dyPaper: 1 | -1 = isTop ? 1 : -1;
  const armLen = 3.5;

  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.45);
  // Short bracket pointing back along the paper corner direction
  doc.line(clampedCornerX, clampedCornerY, clampedCornerX - dxPaper * armLen, clampedCornerY);
  doc.line(clampedCornerX, clampedCornerY, clampedCornerX, clampedCornerY - dyPaper * armLen);
  doc.setFillColor(0, 0, 0);
  doc.circle(clampedCornerX, clampedCornerY, 0.55, 'F');

  // Quiet bottom instruction line strictly outside quiet zone
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(5.3);
  doc.setTextColor(50, 50, 50);
  const cornerNames: Record<MarkerCornerId, string> = {
    TL: 'top-left',
    TR: 'top-right',
    BR: 'bottom-right',
    BL: 'bottom-left',
  };
  doc.text(
    `Cut on dashed line. Butt paper ${cornerNames[marker.corner]} corner to ● mark (${gap} mm gap).`,
    tabX + tabInnerW / 2,
    tabY + tabInnerH - 1.6,
    { align: 'center' }
  );
}

/**
 * Render Page 1 in `detachable-tabs` mode (for A5, A4, Letter, A3, or large custom papers).
 */
function renderDetachableTabsPage1(doc: jsPDF, config: ArRegistrationConfig): void {
  drawPage1Header(doc, config);

  const margin = A4_PRINT_MARGIN_MM;
  const contentW = A4_SHEET_MM.widthMm - margin * 2;

  // Explain why tabs are used (explicit anti-scaling notice)
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(35, 35, 35);
  doc.text(
    `Full rigid frame for ${config.drawingSurface.name} (${config.drawingSurface.widthMm} × ${config.drawingSurface.heightMm} mm) measures ${config.boardBoundsMm.widthMm} × ${config.boardBoundsMm.heightMm} mm — larger than a single A4 page.`,
    margin,
    31.5
  );
  doc.text(
    'To preserve exact 1:1 physical dimensions without scaling down, cut out the 4 corner tabs below and mount them around your paper using Page 2.',
    margin,
    35.3
  );

  // 2x2 grid geometry on A4 (exact mm)
  const gridTop = 41;
  const gridBottom = 250;
  const colGap = 10;
  const rowGap = 10;
  const cellW = (contentW - colGap) / 2; // 90 mm
  const cellH = (gridBottom - gridTop - rowGap) / 2; // 99.5 mm

  // Order tabs visually matching board corners: TL | TR on top, BL | BR on bottom
  const byCorner: Record<MarkerCornerId, RegistrationMarker> = {
    TL: config.markers[0],
    TR: config.markers[1],
    BR: config.markers[2],
    BL: config.markers[3],
  };

  drawDetachableCornerTab(doc, config, byCorner.TL, margin, gridTop, cellW, cellH);
  drawDetachableCornerTab(doc, config, byCorner.TR, margin + cellW + colGap, gridTop, cellW, cellH);
  drawDetachableCornerTab(doc, config, byCorner.BL, margin, gridTop + cellH + rowGap, cellW, cellH);
  drawDetachableCornerTab(
    doc,
    config,
    byCorner.BR,
    margin + cellW + colGap,
    gridTop + cellH + rowGap,
    cellW,
    cellH
  );

  // 100 mm physical verification bar
  drawVerificationRuler(doc, margin, 268, 100);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6);
  doc.setTextColor(60, 60, 60);
  doc.text(
    `Board ID: ${config.boardId}  |  Outer Marker: ${config.markerOuterSizeMm} mm  |  Quiet Zone: ${config.quietZoneMm} mm  |  Paper Gap: ${config.markerOffsetFromSurfaceMm} mm  |  Page 1 of 2 (1:1 True Scale)`,
    margin,
    285
  );
  doc.text(
    config.projectId ? `Legacy Project: ${config.projectId}` : 'Reusable Physical Board',
    A4_SHEET_MM.widthMm - margin,
    285,
    { align: 'right' }
  );
}

/**
 * Render Page 1 as a full-size 1:1 assembled rigid registration board.
 * Page dimensions are sized strictly to fit the full board at true physical
 * millimetres (zero downscaling) plus header/ruler/margin space.
 */
function renderAssembledBoardPage1(
  doc: jsPDF,
  config: ArRegistrationConfig,
  pageW: number,
  pageH: number,
  marginMm: number,
  headerH: number
): void {
  const contentW = pageW - marginMm * 2;
  const boardW = config.boardBoundsMm.widthMm;
  const boardH = config.boardBoundsMm.heightMm;

  // Header
  doc.setTextColor(0, 0, 0);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('PAINT BREAKDOWN — ASSEMBLED AR REGISTRATION BOARD (1:1 FULL SIZE)', marginMm, 12.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.2);
  doc.setTextColor(40, 40, 40);
  doc.text(
    `Board ID: ${config.boardId}   |   Dictionary: ${config.dictionary}   |   Sheet v${config.sheetVersion}   |   Frame: ${boardW} × ${boardH} mm   |   Page Size: ${roundMm(
      pageW
    )} × ${roundMm(pageH)} mm`,
    marginMm,
    17
  );

  // Monochrome 100% scale warning box
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.45);
  doc.setFillColor(255, 255, 255);
  doc.rect(marginMm, 19.5, contentW, 7.2, 'S');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.4);
  doc.setTextColor(0, 0, 0);
  doc.text(
    `PRINT AT 100% / ACTUAL SIZE (${roundMm(pageW)} × ${roundMm(
      pageH
    )} mm SHEET) — DISABLE "FIT TO PAGE", "SHRINK TO FIT", OR AUTOMATIC SCALING.`,
    pageW / 2,
    24.1,
    { align: 'center' }
  );

  // Center the full rigid board at true 1:1 mm scale
  const offsetX = (pageW - boardW) / 2;
  const offsetY = headerH + 6;

  // Outer trim / cutting guide for the assembled rigid board
  doc.setDrawColor(70, 70, 70);
  doc.setLineWidth(0.35);
  doc.setLineDashPattern([3, 2], 0);
  doc.rect(offsetX, offsetY, boardW, boardH, 'S');
  doc.setLineDashPattern([], 0);

  // Origin dot and label strictly outside the trim line
  doc.setFillColor(0, 0, 0);
  doc.circle(offsetX, offsetY, 0.9, 'F');
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(5.8);
  doc.setTextColor(50, 50, 50);
  doc.text(
    `Board Origin (0, 0) mm — trim on dashed outer border (${boardW} × ${boardH} mm)`,
    offsetX + 2.2,
    offsetY - 1.8
  );

  // Reference drawing surface placement box
  const surfX = offsetX + config.drawingSurface.positionMm.xMm;
  const surfY = offsetY + config.drawingSurface.positionMm.yMm;
  const surfW = config.drawingSurface.widthMm;
  const surfH = config.drawingSurface.heightMm;

  doc.setDrawColor(110, 110, 110);
  doc.setLineWidth(0.25);
  doc.setLineDashPattern([2.2, 1.8], 0);
  doc.rect(surfX, surfY, surfW, surfH, 'S');
  doc.setLineDashPattern([], 0);

  // Diagonal center-to-center squareness guide lines
  const tlC = config.markers[0].centerMm;
  const trC = config.markers[1].centerMm;
  const brC = config.markers[2].centerMm;
  const blC = config.markers[3].centerMm;
  doc.setDrawColor(185, 185, 185);
  doc.setLineWidth(0.2);
  doc.setLineDashPattern([1.5, 1.5], 0);
  doc.line(offsetX + tlC.xMm, offsetY + tlC.yMm, offsetX + brC.xMm, offsetY + brC.yMm);
  doc.line(offsetX + trC.xMm, offsetY + trC.yMm, offsetX + blC.xMm, offsetY + blC.yMm);
  doc.setLineDashPattern([], 0);

  // Crisp solid corner brackets at exact drawing paper corners
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.45);
  const bracketArm = Math.min(10, surfW * 0.12, surfH * 0.12);
  drawCornerBracket(doc, surfX, surfY, 1, 1, bracketArm);
  drawCornerBracket(doc, surfX + surfW, surfY, -1, 1, bracketArm);
  drawCornerBracket(doc, surfX + surfW, surfY + surfH, -1, -1, bracketArm);
  drawCornerBracket(doc, surfX, surfY + surfH, 1, -1, bracketArm);

  // Minimal paper placement text centered inside the drawing guide
  doc.setTextColor(70, 70, 70);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text(
    'DRAWING PAPER PLACEMENT ZONE',
    surfX + surfW / 2,
    surfY + surfH / 2 - 5,
    { align: 'center' }
  );
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.6);
  doc.text(
    `${config.drawingSurface.name} — ${surfW} × ${surfH} mm`,
    surfX + surfW / 2,
    surfY + surfH / 2 + 1,
    { align: 'center' }
  );
  doc.setFontSize(6.6);
  doc.text(
    `Diagonal check (TL↔BR & TR↔BL center-to-center): ${config.verificationDistancesMm.diagonalCenterSpanMm} mm`,
    surfX + surfW / 2,
    surfY + surfH / 2 + 6,
    { align: 'center' }
  );
  doc.setFontSize(6.3);
  doc.text(
    'Align paper inside corner brackets. Keep all four markers and white quiet zones uncovered.',
    surfX + surfW / 2,
    surfY + surfH / 2 + 10.5,
    { align: 'center' }
  );

  // Draw all 4 genuine vector ArUco markers at exact physical mm coordinates
  for (const m of config.markers) {
    const mx = offsetX + m.topLeftMm.xMm;
    const my = offsetY + m.topLeftMm.yMm;
    drawVectorArucoMarker(
      doc,
      config.dictionary,
      m.id,
      mx,
      my,
      m.outerSizeMm,
      m.quietZoneMm
    );

    const isTop = m.corner === 'TL' || m.corner === 'TR';
    const labelText = `${m.corner} · ID ${m.id} (${m.centerMm.xMm}, ${m.centerMm.yMm}) mm`;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(5.9);
    doc.setTextColor(0, 0, 0);
    const labelX = mx + m.outerSizeMm / 2;
    const labelY = isTop ? my + m.outerSizeMm + m.quietZoneMm + 3.0 : my - m.quietZoneMm - 1.3;
    doc.text(labelText, labelX, labelY, { align: 'center' });
  }

  // Physical verification ruler below the assembled frame
  const rulerY = offsetY + boardH + 12;
  drawVerificationRuler(doc, marginMm, rulerY, 100);

  // Footer
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.2);
  doc.setTextColor(60, 60, 60);
  doc.text(
    `Marker outer size: ${config.markerOuterSizeMm} mm  |  Quiet zone: ${config.quietZoneMm} mm  |  Paper gap: ${config.markerOffsetFromSurfaceMm} mm  |  Page 1 of 2 (1:1 Full-Size Assembled Board)`,
    marginMm,
    pageH - 7.5
  );
  doc.text(
    config.projectId ? `Legacy Project: ${config.projectId}` : 'Reusable Physical Board',
    pageW - marginMm,
    pageH - 7.5,
    { align: 'right' }
  );
}

/**
 * Render Page 2: Assembly diagram (NOT TO SCALE), coordinate specifications table,
 * squareness diagonal check, and printing/mounting instructions.
 */
function renderAssemblyAndSpecsPage2(
  doc: jsPDF,
  config: ArRegistrationConfig,
  exportFormat: PdfExportFormat = 'a4-sheet'
): void {
  doc.addPage([A4_SHEET_MM.widthMm, A4_SHEET_MM.heightMm], 'portrait');

  const margin = A4_PRINT_MARGIN_MM;
  const contentW = A4_SHEET_MM.widthMm - margin * 2;
  const spec = getDictionarySpec(config.dictionary);

  // Header
  doc.setTextColor(0, 0, 0);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('REGISTRATION BOARD BLUEPRINT & ASSEMBLY GUIDE', margin, 14);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.2);
  doc.setTextColor(60, 60, 60);
  doc.text(
    `Board ID: ${config.boardId}   |   Dictionary: ${config.dictionary}   |   Sheet v${config.sheetVersion}   |   Page 2 of 2`,
    margin,
    19
  );

  // Proportional schematic diagram (clearly labeled NOT TO SCALE)
  const boxX = margin;
  const boxY = 24;
  const boxW = contentW;
  const boxH = 98;

  doc.setDrawColor(170, 170, 170);
  doc.setLineWidth(0.25);
  doc.rect(boxX, boxY, boxW, boxH, 'S');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  doc.setTextColor(0, 0, 0);
  doc.text('ASSEMBLY DIAGRAM — NOT TO SCALE (Use mm measurements below)', boxX + 4, boxY + 5.5);

  const diagPadX = 24;
  const diagPadTop = 14;
  const diagPadBottom = 14;
  const maxDiagW = boxW - diagPadX * 2;
  const maxDiagH = boxH - diagPadTop - diagPadBottom;
  const scale = Math.min(
    maxDiagW / config.boardBoundsMm.widthMm,
    maxDiagH / config.boardBoundsMm.heightMm
  );
  const drawW = config.boardBoundsMm.widthMm * scale;
  const drawH = config.boardBoundsMm.heightMm * scale;
  const dX = boxX + (boxW - drawW) / 2;
  const dY = boxY + diagPadTop + (maxDiagH - drawH) / 2;

  // Outer board frame rectangle
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.35);
  doc.rect(dX, dY, drawW, drawH, 'S');

  // Drawing surface rectangle
  const dsX = dX + config.drawingSurface.positionMm.xMm * scale;
  const dsY = dY + config.drawingSurface.positionMm.yMm * scale;
  const dsW = config.drawingSurface.widthMm * scale;
  const dsH = config.drawingSurface.heightMm * scale;

  doc.setFillColor(246, 246, 246);
  doc.setDrawColor(90, 90, 90);
  doc.setLineWidth(0.25);
  doc.setLineDashPattern([1.5, 1.2], 0);
  doc.rect(dsX, dsY, dsW, dsH, 'FD');
  doc.setLineDashPattern([], 0);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.5);
  doc.setTextColor(50, 50, 50);
  doc.text(config.drawingSurface.name, dsX + dsW / 2, dsY + dsH / 2 - 1.5, {
    align: 'center',
  });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(5.8);
  doc.text(
    `${config.drawingSurface.widthMm} × ${config.drawingSurface.heightMm} mm`,
    dsX + dsW / 2,
    dsY + dsH / 2 + 2.5,
    { align: 'center' }
  );

  // Diagonal center-to-center line for squareness verification
  const tlC = config.markers[0].centerMm;
  const brC = config.markers[2].centerMm;
  const trC = config.markers[1].centerMm;
  const blC = config.markers[3].centerMm;
  doc.setDrawColor(140, 140, 140);
  doc.setLineWidth(0.2);
  doc.setLineDashPattern([1, 1], 0);
  doc.line(dX + tlC.xMm * scale, dY + tlC.yMm * scale, dX + brC.xMm * scale, dY + brC.yMm * scale);
  doc.line(dX + trC.xMm * scale, dY + trC.yMm * scale, dX + blC.xMm * scale, dY + blC.yMm * scale);
  doc.setLineDashPattern([], 0);

  // Draw small schematic markers
  for (const m of config.markers) {
    const mx = dX + m.topLeftMm.xMm * scale;
    const my = dY + m.topLeftMm.yMm * scale;
    const ms = m.outerSizeMm * scale;
    doc.setFillColor(0, 0, 0);
    doc.rect(mx, my, ms, ms, 'F');
    doc.setFillColor(255, 255, 255);
    doc.rect(mx + ms * 0.25, my + ms * 0.25, ms * 0.5, ms * 0.5, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(5.5);
    doc.setTextColor(0, 0, 0);
    const labelY = m.corner === 'TL' || m.corner === 'TR' ? dY - 2 : dY + drawH + 3.5;
    doc.text(`${m.corner}: ID ${m.id}`, mx + ms / 2, labelY, { align: 'center' });
  }

  // Origin dot
  doc.setFillColor(0, 0, 0);
  doc.circle(dX, dY, 0.9, 'F');
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(5.2);
  doc.text('(0,0)', dX - 1.5, dY - 1.5, { align: 'right' });

  // Outer span dimensions
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6);
  doc.setTextColor(30, 30, 30);
  doc.text(
    `Board Width: ${config.boardBoundsMm.widthMm} mm   |   Center-to-Center H: ${config.verificationDistancesMm.horizontalCenterSpanMm} mm   |   Diagonal: ${config.verificationDistancesMm.diagonalCenterSpanMm} mm`,
    boxX + boxW / 2,
    boxY + boxH - 3.2,
    { align: 'center' }
  );
  doc.text(
    `${config.boardBoundsMm.heightMm} mm`,
    dX + drawW + 3,
    dY + drawH / 2,
    { angle: -90, align: 'center' }
  );

  // Configuration Specs Section
  let curY = 132;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(0, 0, 0);
  doc.text('1. Registration Specifications', margin, curY);
  curY += 2.5;
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.3);
  doc.line(margin, curY, margin + contentW, curY);
  curY += 5;

  const specRows: Array<[string, string, string, string]> = [
    [
      config.projectId ? 'Legacy Project' : 'Board Scope',
      config.projectId || 'Reusable across projects',
      'Board ID',
      config.boardId,
    ],
    ['Dictionary', spec.displayName, 'Sheet Version', `v${config.sheetVersion}`],
    [
      'Drawing Surface',
      `${config.drawingSurface.name} (${config.drawingSurface.widthMm} × ${config.drawingSurface.heightMm} mm)`,
      'Surface Origin',
      `(${config.drawingSurface.positionMm.xMm}, ${config.drawingSurface.positionMm.yMm}) mm`,
    ],
    [
      'Board Outer Size',
      `${config.boardBoundsMm.widthMm} × ${config.boardBoundsMm.heightMm} mm`,
      'Layout Mode',
      config.layoutMode === 'integrated-frame' ? 'Integrated A4 Frame' : 'Detachable Corner Tabs',
    ],
    [
      'Marker Outer Size',
      `${config.markerOuterSizeMm} × ${config.markerOuterSizeMm} mm`,
      'Quiet Zone / Paper Gap',
      `${config.quietZoneMm} mm / ${config.markerOffsetFromSurfaceMm} mm`,
    ],
    [
      'Center Span (H × V)',
      `${config.verificationDistancesMm.horizontalCenterSpanMm} × ${config.verificationDistancesMm.verticalCenterSpanMm} mm`,
      'Diagonal Check (TL↔BR)',
      `${config.verificationDistancesMm.diagonalCenterSpanMm} mm`,
    ],
  ];

  doc.setFontSize(6.8);
  for (const [k1, v1, k2, v2] of specRows) {
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(70, 70, 70);
    doc.text(k1, margin, curY);
    doc.text(k2, margin + 102, curY);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(0, 0, 0);
    doc.text(v1, margin + 30, curY);
    doc.text(v2, margin + 134, curY);
    curY += 5;
  }

  // Exact Marker Coordinates Table
  curY += 4;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('2. Exact Marker Coordinates (Relative to Board Origin 0, 0 mm)', margin, curY);
  curY += 2.5;
  doc.line(margin, curY, margin + contentW, curY);
  curY += 4.5;

  const cols = [margin, margin + 28, margin + 50, margin + 84, margin + 118, margin + 154];
  doc.setFontSize(6.7);
  doc.setFont('helvetica', 'bold');
  doc.text('Corner', cols[0], curY);
  doc.text('Marker ID', cols[1], curY);
  doc.text('Center X (mm)', cols[2], curY);
  doc.text('Center Y (mm)', cols[3], curY);
  doc.text('Top-Left X (mm)', cols[4], curY);
  doc.text('Top-Left Y (mm)', cols[5], curY);
  curY += 1.5;
  doc.setDrawColor(180, 180, 180);
  doc.setLineWidth(0.2);
  doc.line(margin, curY, margin + contentW, curY);
  curY += 4.5;

  doc.setFont('helvetica', 'normal');
  for (const m of config.markers) {
    doc.text(`${m.corner} (${m.label})`, cols[0], curY);
    doc.setFont('helvetica', 'bold');
    doc.text(`${m.id}`, cols[1], curY);
    doc.setFont('helvetica', 'normal');
    doc.text(m.centerMm.xMm.toFixed(2), cols[2], curY);
    doc.text(m.centerMm.yMm.toFixed(2), cols[3], curY);
    doc.text(m.topLeftMm.xMm.toFixed(2), cols[4], curY);
    doc.text(m.topLeftMm.yMm.toFixed(2), cols[5], curY);
    curY += 4.8;
  }

  // Coordinate Convention Note
  curY += 2;
  doc.setFontSize(6.3);
  doc.setTextColor(65, 65, 65);
  doc.text(
    `Coordinate system: Origin (0, 0) mm is the outer top-left corner of the registration frame enclosing the TL quiet zone. +X right, +Y down.`,
    margin,
    curY
  );

  // Printing & Mounting Instructions
  curY += 9;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(0, 0, 0);
  doc.text('3. Printing & Rigid Frame Attachment Instructions', margin, curY);
  curY += 2.5;
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.3);
  doc.line(margin, curY, margin + contentW, curY);
  curY += 5.5;

  const isAssembledExport = exportFormat === 'assembled-board';
  const assembledPage = isAssembledExport
    ? computeAssembledPdfPageSizeMm(config.boardBoundsMm)
    : null;
  const instructions = [
    assembledPage
      ? `1. Print Page 1 only at 100% / Actual Size on a sheet large enough for the full assembled frame (${assembledPage.widthMm} × ${assembledPage.heightMm} mm, e.g., wide-format/print-shop paper). Disable "Fit to Page", "Shrink to Fit", and borderless scaling.`
      : '1. Print Page 1 only at 100% / Actual Size on A4 (210 × 297 mm) matte white paper. Disable "Fit to Page", "Shrink to Fit", and borderless scaling.',
    '2. Verify print scale immediately: measure the 100 mm verification bar at the bottom of Page 1 with a ruler. It must read exactly 100 mm (±0.5 mm).',
    '3. Avoid glossy paper or laminating film over the markers; glare reduces camera detection accuracy in future AR tracking sessions.',
    isAssembledExport || config.layoutMode === 'integrated-frame'
      ? '4. Mount Page 1 flat onto a rigid backing board (foam core, hardboard, or thick cardboard) so the plane stays strictly flat and uncurled.'
      : '4. Cut out all 4 corner tabs cleanly along the outer dashed lines. Do NOT trim into the white quiet zone surrounding each black square.',
    isAssembledExport || config.layoutMode === 'integrated-frame'
      ? '5. Secure your drawing paper inside the dashed placement box using low-tack tape or clips kept outside the marker quiet zones.'
      : `5. Lay your drawing paper flat on a rigid backing board. Align each tab's ● corner mark to its matching paper corner (${config.markerOffsetFromSurfaceMm} mm gap) and tape tabs flat to the backing board.`,
    `6. Check frame squareness with a ruler: both diagonals (TL↔BR and TR↔BL center-to-center) must measure ${config.verificationDistancesMm.diagonalCenterSpanMm} mm.`,
    '7. Keep this printed sheet flat and safe. This physical board and its four marker IDs can be reused across multiple painting projects.',
  ];

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.9);
  doc.setTextColor(25, 25, 25);
  for (const line of instructions) {
    const wrapped = doc.splitTextToSize(line, contentW);
    doc.text(wrapped, margin, curY);
    curY += wrapped.length * 3.7 + 1.8;
  }

  // Footer
  doc.setFontSize(6);
  doc.setTextColor(80, 80, 80);
  doc.text(`Created: ${new Date(config.createdAt).toISOString()}`, margin, 287);
  doc.text(
    'Stage 1 Registration Foundation — Keep markers clean and flat for Stage 2 tracking.',
    A4_SHEET_MM.widthMm - margin,
    287,
    { align: 'right' }
  );
}

/**
 * Generate a safe, clean filename for a project's registration sheet PDF.
 */
export function buildRegistrationPdfFilename(config: ArRegistrationConfig): string {
  const safeBoard = config.boardId.replace(/[^a-zA-Z0-9_-]/g, '');
  const safePaper = config.drawingSurface.presetId.toLowerCase();
  return `paint-breakdown-ar-${safeBoard}-${safePaper}-${config.layoutMode}.pdf`;
}

/**
 * Generate the print-ready exact-millimetre A4 PDF document for a registration config.
 * Exported directly so automated tests can inspect page size, page count, and structure.
 */
export function generateRegistrationPdfDocument(
  config: ArRegistrationConfig
): PdfGenerationResult {
  const validation = validateRegistrationConfig(config);
  if (!validation.valid) {
    throw new Error(
      `Cannot generate PDF: ${validation.errors.map((e) => e.message).join(' ')}`
    );
  }

  if (
    config.layoutMode === 'integrated-frame' &&
    !canFitIntegratedOnA4(config.boardBoundsMm)
  ) {
    throw new Error(
      'Integrated registration frame exceeds A4 printable area. Switch to Detachable Corner Tabs instead of scaling markers.'
    );
  }

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: [A4_SHEET_MM.widthMm, A4_SHEET_MM.heightMm],
    compress: true,
  });

  doc.setProperties({
    title: `Paint Breakdown AR Registration Sheet — ${config.boardId}`,
    subject: `ArUco ${config.dictionary} registration markers (${config.layoutMode})`,
    creator: 'Paint Breakdown',
  });

  if (config.layoutMode === 'integrated-frame') {
    renderIntegratedFramePage1(doc, config);
  } else {
    renderDetachableTabsPage1(doc, config);
  }

  renderAssemblyAndSpecsPage2(doc, config);

  const pageWidthMm = roundMm(doc.internal.pageSize.getWidth());
  const pageHeightMm = roundMm(doc.internal.pageSize.getHeight());

  return {
    doc,
    filename: buildRegistrationPdfFilename(config),
    pageCount: doc.getNumberOfPages(),
    pageWidthMm,
    pageHeightMm,
    layoutMode: config.layoutMode,
  };
}

/**
 * Adapt a reusable `ArRegistrationBoard` into the internal printable layout shape.
 * Produces identical physical board geometry, marker IDs, and reference frame
 * regardless of which project is currently open.
 */
function boardToPrintableConfig(board: ArRegistrationBoard): ArRegistrationConfig {
  return {
    schemaVersion: 1,
    sheetVersion: board.sheetVersion,
    projectId: '',
    boardId: board.boardId,
    dictionary: board.dictionary,
    layoutMode: board.layoutMode,
    markerOuterSizeMm: board.markerOuterSizeMm,
    quietZoneMm: board.quietZoneMm,
    markerOffsetFromSurfaceMm: board.markerOffsetFromSurfaceMm,
    coordinateSystem: board.coordinateSystem,
    boardBoundsMm: board.boardBoundsMm,
    verificationDistancesMm: board.verificationDistancesMm,
    drawingSurface: board.referenceSurfaceMm,
    markers: board.markers,
    createdAt: board.createdAt,
    updatedAt: board.updatedAt,
  };
}

/**
 * Generate a safe, clean filename for a reusable registration board PDF.
 */
export function buildBoardPdfFilename(board: ArRegistrationBoard): string {
  const safeBoard = board.boardId.replace(/[^a-zA-Z0-9_-]/g, '');
  const safePaper = board.referenceSurfaceMm.presetId.toLowerCase();
  return `paint-breakdown-ar-board-${safeBoard}-${safePaper}-${board.layoutMode}.pdf`;
}

/**
 * Generate the print-ready exact-millimetre A4 PDF for a reusable physical board.
 * Reprinting the same board always produces identical marker patterns, IDs,
 * coordinates, and dimensions.
 */
export function generateBoardPdfDocument(
  board: ArRegistrationBoard
): PdfGenerationResult {
  const validation = validateBoard(board);
  if (!validation.valid) {
    throw new Error(
      `Cannot generate board PDF: ${validation.errors.map((e) => e.message).join(' ')}`
    );
  }

  const printable = boardToPrintableConfig(board);
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: [A4_SHEET_MM.widthMm, A4_SHEET_MM.heightMm],
    compress: true,
  });

  doc.setProperties({
    title: `Paint Breakdown AR Board — ${board.name} (${board.boardId})`,
    subject: `ArUco ${board.dictionary} reusable registration board (${board.layoutMode})`,
    creator: 'Paint Breakdown',
  });

  // Ensure deterministic PDF metadata timestamp when reprinting the same board
  const creationDate = new Date(board.createdAt);
  if (!Number.isNaN(creationDate.getTime())) {
    doc.setCreationDate(creationDate);
  }

  if (printable.layoutMode === 'integrated-frame') {
    renderIntegratedFramePage1(doc, printable);
  } else {
    renderDetachableTabsPage1(doc, printable);
  }

  renderAssemblyAndSpecsPage2(doc, printable);

  const pageWidthMm = roundMm(doc.internal.pageSize.getWidth());
  const pageHeightMm = roundMm(doc.internal.pageSize.getHeight());

  return {
    doc,
    filename: buildBoardPdfFilename(board),
    pageCount: doc.getNumberOfPages(),
    pageWidthMm,
    pageHeightMm,
    layoutMode: board.layoutMode,
  };
}

/**
 * Compute custom sheet dimensions (mm) for a 1:1 full-size assembled board PDF.
 * Ensures comfortable outer margins, header space, 100 mm ruler space, and a
 * minimum width so the header and 100 mm scale bar never clip on compact boards.
 */
export function computeAssembledPdfPageSizeMm(boardBoundsMm: {
  widthMm: number;
  heightMm: number;
}): { widthMm: number; heightMm: number; marginMm: number; headerHeightMm: number } {
  const marginMm = 14;
  const headerHeightMm = 30;
  const footerAndRulerMm = 26;
  const minWidthForHeaderAndRuler = 210; // A4 width minimum so 100mm ruler & text fit cleanly
  const widthMm = roundMm(Math.max(minWidthForHeaderAndRuler, boardBoundsMm.widthMm + marginMm * 2));
  const heightMm = roundMm(Math.max(297, headerHeightMm + 6 + boardBoundsMm.heightMm + footerAndRulerMm));
  return { widthMm, heightMm, marginMm, headerHeightMm };
}

/**
 * Generate a safe, clean filename for a full-size 1:1 assembled board PDF.
 */
export function buildAssembledBoardPdfFilename(board: ArRegistrationBoard): string {
  const safeBoard = board.boardId.replace(/[^a-zA-Z0-9_-]/g, '');
  const safePaper = board.referenceSurfaceMm.presetId.toLowerCase();
  return `paint-breakdown-ar-board-${safeBoard}-${safePaper}-assembled-1to1.pdf`;
}

/**
 * Generate a safe, clean filename for a legacy config's full-size assembled board PDF.
 */
export function buildAssembledRegistrationPdfFilename(config: ArRegistrationConfig): string {
  const safeBoard = config.boardId.replace(/[^a-zA-Z0-9_-]/g, '');
  const safePaper = config.drawingSurface.presetId.toLowerCase();
  return `paint-breakdown-ar-${safeBoard}-${safePaper}-assembled-1to1.pdf`;
}

/**
 * Core generator for a full-size 1:1 assembled board PDF (Page 1 = full board, Page 2 = A4 blueprint).
 */
function buildAssembledPdf(
  printable: ArRegistrationConfig,
  filename: string,
  title: string,
  subject: string,
  creationDateIso?: string
): PdfGenerationResult {
  const { widthMm, heightMm, marginMm, headerHeightMm } = computeAssembledPdfPageSizeMm(
    printable.boardBoundsMm
  );
  const orientation = widthMm > heightMm ? 'landscape' : 'portrait';
  // jsPDF swaps format dimensions when orientation === 'landscape' and format[0] > format[1] in some versions;
  // passing [min, max] with explicit orientation guarantees exact page width & height.
  const shortSide = Math.min(widthMm, heightMm);
  const longSide = Math.max(widthMm, heightMm);

  const doc = new jsPDF({
    orientation,
    unit: 'mm',
    format: [shortSide, longSide],
    compress: true,
  });

  doc.setProperties({
    title,
    subject,
    creator: 'Paint Breakdown',
  });

  if (creationDateIso) {
    const creationDate = new Date(creationDateIso);
    if (!Number.isNaN(creationDate.getTime())) {
      doc.setCreationDate(creationDate);
    }
  }

  const pageWidthMm = roundMm(doc.internal.pageSize.getWidth());
  const pageHeightMm = roundMm(doc.internal.pageSize.getHeight());

  renderAssembledBoardPage1(doc, printable, pageWidthMm, pageHeightMm, marginMm, headerHeightMm);
  renderAssemblyAndSpecsPage2(doc, printable, 'assembled-board');

  return {
    doc,
    filename,
    pageCount: doc.getNumberOfPages(),
    pageWidthMm,
    pageHeightMm,
    layoutMode: printable.layoutMode,
    exportFormat: 'assembled-board',
  };
}

/**
 * Generate the full-size 1:1 assembled board PDF for a reusable physical registration board.
 * Page 1 is sized strictly to the board's true physical mm dimensions (never scaled down).
 */
export function generateAssembledBoardPdfDocument(
  board: ArRegistrationBoard
): PdfGenerationResult {
  const validation = validateBoard(board);
  if (!validation.valid) {
    throw new Error(
      `Cannot generate assembled board PDF: ${validation.errors.map((e) => e.message).join(' ')}`
    );
  }

  const printable = boardToPrintableConfig(board);
  return buildAssembledPdf(
    printable,
    buildAssembledBoardPdfFilename(board),
    `Paint Breakdown AR Assembled Board — ${board.name} (${board.boardId})`,
    `ArUco ${board.dictionary} full-size 1:1 assembled registration board`,
    board.createdAt
  );
}

/**
 * Generate the full-size 1:1 assembled board PDF for a legacy Stage 1 registration config.
 */
export function generateAssembledRegistrationPdfDocument(
  config: ArRegistrationConfig
): PdfGenerationResult {
  const validation = validateRegistrationConfig(config);
  if (!validation.valid) {
    throw new Error(
      `Cannot generate assembled board PDF: ${validation.errors.map((e) => e.message).join(' ')}`
    );
  }

  return buildAssembledPdf(
    config,
    buildAssembledRegistrationPdfFilename(config),
    `Paint Breakdown AR Assembled Board — ${config.boardId}`,
    `ArUco ${config.dictionary} full-size 1:1 assembled registration board`,
    config.createdAt
  );
}

/**
 * Generate and download the printable A4 PDF for a reusable physical registration board.
 */
export function downloadBoardPdf(
  board: ArRegistrationBoard,
  exportFormat: PdfExportFormat = 'a4-sheet'
): PdfDownloadResult {
  try {
    const result =
      exportFormat === 'assembled-board'
        ? generateAssembledBoardPdfDocument(board)
        : generateBoardPdfDocument(board);
    result.doc.save(result.filename);
    return {
      ok: true,
      filename: result.filename,
    };
  } catch (err: any) {
    return {
      ok: false,
      error:
        err?.message ||
        'Could not generate the printable PDF. Please check board dimensions and try again.',
    };
  }
}

/**
 * Generate and download the printable A4 registration sheet PDF in the browser
 * for a legacy Stage 1 `ArRegistrationConfig` with graceful error handling.
 */
export function downloadRegistrationPdf(
  config: ArRegistrationConfig,
  exportFormat: PdfExportFormat = 'a4-sheet'
): PdfDownloadResult {
  try {
    const result =
      exportFormat === 'assembled-board'
        ? generateAssembledRegistrationPdfDocument(config)
        : generateRegistrationPdfDocument(config);
    result.doc.save(result.filename);
    return {
      ok: true,
      filename: result.filename,
    };
  } catch (err: any) {
    return {
      ok: false,
      error:
        err?.message ||
        'Could not generate the printable PDF. Please check your dimensions and try again.',
    };
  }
}
