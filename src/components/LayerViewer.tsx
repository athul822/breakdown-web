/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useRef, useEffect } from 'react';
import { Eye, ChevronLeft, ChevronRight, Play, Maximize2, Minimize2, Layers, CheckSquare, Grid, Settings, Camera, Download } from 'lucide-react';
import { StudioMode } from './Toolbar';
import { TraceSetup } from './TraceMode';
import { VectorBreakdown } from '../utils/vectorize';

interface LayerMask {
  levelIdx?: number;
  centroidIdx?: number;
  maskDataUrl: string;
  pixelCount: number;
}

interface LayerViewerProps {
  originalImage: string | null;
  clusteredCanvasUrl: string | null;
  valueCanvasUrl: string | null;
  outlineUrl: string | null;
  masks: LayerMask[];
  mode: StudioMode;
  showOutline: boolean;
  outlineOpacity: number;
  activeIndex: number | null;
  onSelectIndex: (index: number | null) => void;
  imageDimensions?: { width: number; height: number } | null;
  onOpenTrace?: (setup: TraceSetup) => void;
  onActiveSetupChange?: (setup: TraceSetup) => void;
  onDownloadPreview?: () => void;
  onDownloadSvg?: () => void;
  vectorData?: VectorBreakdown | null;
  activeOverrides?: string[];
  isExporting?: boolean;
}

export default function LayerViewer({
  originalImage,
  clusteredCanvasUrl,
  valueCanvasUrl,
  outlineUrl,
  masks,
  mode,
  showOutline,
  outlineOpacity,
  activeIndex,
  onSelectIndex,
  imageDimensions,
  onOpenTrace,
  onActiveSetupChange,
  onDownloadPreview,
  onDownloadSvg,
  vectorData,
  activeOverrides,
  isExporting = false,
}: LayerViewerProps) {
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
  const [viewType, setViewType] = useState<'original' | 'breakdown' | 'layers'>('breakdown');
  const [timelineProgress, setTimelineProgress] = useState<number>(100); // 0 to 100%
  const [isSoloMode, setIsSoloMode] = useState<boolean>(false);
  const [previewBg, setPreviewBg] = useState<'grid-dark' | 'grid-light' | 'gray' | 'dark'>('grid-dark');

  // Reference Grid States
  const [showGrid, setShowGrid] = useState<boolean>(false);
  const [showGridSettings, setShowGridSettings] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [gridCols, setGridCols] = useState<number>(8);
  const [gridColor, setGridColor] = useState<string>('#f59e0b');
  const [gridOpacity, setGridOpacity] = useState<number>(0.6);
  const [gridThickness, setGridThickness] = useState<number>(1);
  const [gridLabelStyle, setGridLabelStyle] = useState<'letters' | 'numbers'>('letters');
  const [showLeftLabels, setShowLeftLabels] = useState<boolean>(true);
  const [showRightLabels, setShowRightLabels] = useState<boolean>(true);
  const [showTopLabels, setShowTopLabels] = useState<boolean>(true);
  const [showBottomLabels, setShowBottomLabels] = useState<boolean>(true);
  const [showDiagonalLeftRight, setShowDiagonalLeftRight] = useState<boolean>(false);
  const [showDiagonalRightLeft, setShowDiagonalRightLeft] = useState<boolean>(false);
  const [diagonalMode, setDiagonalMode] = useState<'square' | 'fit-cell'>('square');

  // Synchronize current TraceSetup to parent
  const [currentTraceSetup, setCurrentTraceSetup] = useState<TraceSetup | null>(null);

  useEffect(() => {
    let urls: string[] = [];
    if (viewType === 'original' && originalImage) {
      urls = [originalImage];
    } else if (viewType === 'breakdown') {
      const breakdownImg = mode === 'color' ? clusteredCanvasUrl : valueCanvasUrl;
      if (breakdownImg) {
        urls = [breakdownImg];
      } else if (originalImage) {
        urls = [originalImage];
      }
    } else if (viewType === 'layers') {
      if (isSoloMode && activeIndex !== null && masks[activeIndex]) {
        urls = [masks[activeIndex].maskDataUrl];
      } else {
        const totalLayers = masks.length;
        const visibleCount = Math.max(1, Math.round((timelineProgress / 100) * totalLayers));
        urls = masks.slice(0, visibleCount).map((m) => m.maskDataUrl);
      }
    }

    const setup: TraceSetup = {
      viewType,
      imageUrls: urls,
      originalImageUrl: originalImage,
      outlineUrl: showOutline ? outlineUrl : null,
      showOutline,
      outlineOpacity,
      grid: showGrid && dimensions.width > 0 && dimensions.height > 0 ? {
        showGrid,
        gridCols,
        gridColor,
        gridOpacity,
        gridThickness,
        gridLabelStyle,
        showLeftLabels,
        showRightLabels,
        showTopLabels,
        showBottomLabels,
        showDiagonalLeftRight,
        showDiagonalRightLeft,
        diagonalMode,
        dimensions,
      } : null,
      layers: masks && masks.length > 0 ? {
        masks,
        activeIndex,
        isSoloMode,
        timelineProgress,
      } : null,
    };

    setCurrentTraceSetup(setup);
    if (onActiveSetupChange) {
      onActiveSetupChange(setup);
    }
  }, [
    viewType,
    timelineProgress,
    isSoloMode,
    activeIndex,
    originalImage,
    clusteredCanvasUrl,
    valueCanvasUrl,
    masks,
    showOutline,
    outlineUrl,
    outlineOpacity,
    showGrid,
    gridCols,
    gridColor,
    gridOpacity,
    gridThickness,
    gridLabelStyle,
    showLeftLabels,
    showRightLabels,
    showTopLabels,
    showBottomLabels,
    showDiagonalLeftRight,
    showDiagonalRightLeft,
    diagonalMode,
    dimensions,
    onActiveSetupChange,
  ]);

  // Zoom & Pan States
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [dragStart, setDragStart] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  // Touch Gesture States
  const [touchStartDist, setTouchStartDist] = useState<number | null>(null);
  const [touchStartZoom, setTouchStartZoom] = useState<number>(1);
  const [touchStartMidpoint, setTouchStartMidpoint] = useState<{ x: number; y: number } | null>(null);
  const [touchStartPan, setTouchStartPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (zoom <= 1) return;
    setIsDragging(true);
    setDragStart({ x: e.clientX - pan.x, y: e.clientY - pan.y });
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    setPan({
      x: e.clientX - dragStart.x,
      y: e.clientY - dragStart.y,
    });
  };

  const handleMouseUpOrLeave = () => {
    setIsDragging(false);
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 1) {
      // Single finger drag to pan
      if (zoom <= 1) return;
      const touch = e.touches[0];
      setIsDragging(true);
      setDragStart({ x: touch.clientX - pan.x, y: touch.clientY - pan.y });
    } else if (e.touches.length === 2) {
      // Two-finger pinch to zoom
      setIsDragging(false);
      const touch1 = e.touches[0];
      const touch2 = e.touches[1];
      const dist = Math.hypot(touch1.clientX - touch2.clientX, touch1.clientY - touch2.clientY);
      setTouchStartDist(dist);
      setTouchStartZoom(zoom);

      const midX = (touch1.clientX + touch2.clientX) / 2;
      const midY = (touch1.clientY + touch2.clientY) / 2;
      setTouchStartMidpoint({ x: midX, y: midY });
      setTouchStartPan({ ...pan });
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 1) {
      // Single finger drag to pan
      if (!isDragging || zoom <= 1) return;
      if (e.cancelable) {
        e.preventDefault();
      }
      const touch = e.touches[0];
      setPan({
        x: touch.clientX - dragStart.x,
        y: touch.clientY - dragStart.y,
      });
    } else if (e.touches.length === 2 && touchStartDist !== null && touchStartMidpoint !== null) {
      // Pinch to zoom
      if (e.cancelable) {
        e.preventDefault();
      }
      const touch1 = e.touches[0];
      const touch2 = e.touches[1];
      const currentDist = Math.hypot(touch1.clientX - touch2.clientX, touch1.clientY - touch2.clientY);

      if (touchStartDist > 0) {
        const factor = currentDist / touchStartDist;
        const newZoom = Math.max(1, Math.min(20, touchStartZoom * factor));
        setZoom(newZoom);

        const currentMidX = (touch1.clientX + touch2.clientX) / 2;
        const currentMidY = (touch1.clientY + touch2.clientY) / 2;
        const deltaX = currentMidX - touchStartMidpoint.x;
        const deltaY = currentMidY - touchStartMidpoint.y;

        if (newZoom > 1) {
          setPan({
            x: touchStartPan.x + deltaX,
            y: touchStartPan.y + deltaY,
          });
        } else {
          setPan({ x: 0, y: 0 });
        }
      }
    }
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    setIsDragging(false);
    setTouchStartDist(null);
    setTouchStartMidpoint(null);

    // If one touch point remains and zoom is active, switch to single-finger panning
    if (e.touches.length === 1 && zoom > 1) {
      const touch = e.touches[0];
      setIsDragging(true);
      setDragStart({ x: touch.clientX - pan.x, y: touch.clientY - pan.y });
    }
  };

  const handleZoomIn = () => {
    setZoom((prev) => Math.min(20, prev < 4 ? prev + 0.5 : prev < 10 ? prev + 1 : prev + 2));
  };

  const handleZoomOut = () => {
    setZoom((prev) => {
      const next = Math.max(1, prev <= 4 ? prev - 0.5 : prev <= 10 ? prev - 1 : prev - 2);
      if (next === 1) {
        setPan({ x: 0, y: 0 });
      }
      return next;
    });
  };

  const handleZoomReset = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const handleDoubleClick = () => {
    if (zoom > 1) {
      handleZoomReset();
    } else {
      setZoom(2.5);
    }
  };

  // ResizeObserver for measuring actual displayed size of the image
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!containerRef.current) return;
    const resizeObserver = new ResizeObserver((entries) => {
      for (let entry of entries) {
        setDimensions({
          width: entry.contentRect.width,
          height: entry.contentRect.height,
        });
      }
    });
    resizeObserver.observe(containerRef.current);
    return () => resizeObserver.disconnect();
  }, []);

  useEffect(() => {
    if (isFullscreen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isFullscreen]);

  // Determine active total layers
  const totalLayers = masks.length;

  // Calculate active progressive layers based on timeline progress
  const visibleCount = Math.max(1, Math.round((timelineProgress / 100) * totalLayers));

  // Background style helper for image frame
  const getBgStyle = () => {
    switch (previewBg) {
      case 'grid-dark':
        return {
          className: 'bg-slate-900 border border-slate-800',
          style: {
            backgroundImage: 'conic-gradient(#1e293b 0.25turn, #0f172a 0.25turn 0.5turn, #1e293b 0.5turn 0.75turn, #0f172a 0.75turn)',
            backgroundSize: '16px 16px',
          }
        };
      case 'grid-light':
        return {
          className: 'bg-slate-100 border border-slate-200',
          style: {
            backgroundImage: 'conic-gradient(#cbd5e1 0.25turn, #f1f5f9 0.25turn 0.5turn, #cbd5e1 0.5turn 0.75turn, #f1f5f9 0.75turn)',
            backgroundSize: '16px 16px',
          }
        };
      case 'gray':
        return {
          className: 'bg-slate-500 border border-slate-600',
          style: {}
        };
      case 'dark':
        return {
          className: 'bg-slate-950 border border-slate-900',
          style: {}
        };
    }
  };

  const bgStyleInfo = getBgStyle();

  // Controls for Easel Step-by-Step
  const handlePrevStep = () => {
    if (activeIndex === null) {
      onSelectIndex(totalLayers - 1);
    } else if (activeIndex > 0) {
      onSelectIndex(activeIndex - 1);
    } else {
      onSelectIndex(null); // Clear solo selection
    }
  };

  const handleNextStep = () => {
    if (activeIndex === null) {
      onSelectIndex(0);
    } else if (activeIndex < totalLayers - 1) {
      onSelectIndex(activeIndex + 1);
    } else {
      onSelectIndex(null); // Clear solo selection
    }
  };

  // Sync timeline progress with selected index if they change
  React.useEffect(() => {
    if (activeIndex !== null) {
      const pct = Math.round(((activeIndex + 1) / totalLayers) * 100);
      setTimelineProgress(pct);
    }
  }, [activeIndex, totalLayers]);

  return (
    <div id="drawing-board" className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-2xl flex flex-col">
      {/* Top Header Controls */}
      <div className="bg-slate-950 px-6 py-4 border-b border-slate-800 flex flex-col sm:flex-row items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Layers className="w-5 h-5 text-amber-500 animate-pulse" />
          <div>
            <h3 className="text-sm font-bold text-slate-200">Interactive Painting Stage</h3>
            <p className="text-[10px] text-slate-500 font-medium">Scrub timeline or tap steps to view the build-up</p>
          </div>
        </div>

        {/* View Switcher buttons */}
        <div className="flex bg-slate-900 p-0.5 rounded-lg border border-slate-800">
          <button
            onClick={() => setViewType('original')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all ${viewType === 'original'
              ? 'bg-slate-800 text-amber-400 font-bold'
              : 'text-slate-400 hover:text-slate-200'
              }`}
            style={{ minHeight: '36px' }}
          >
            Original
          </button>
          <button
            onClick={() => setViewType('breakdown')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all ${viewType === 'breakdown'
              ? 'bg-slate-800 text-amber-400 font-bold'
              : 'text-slate-400 hover:text-slate-200'
              }`}
            style={{ minHeight: '36px' }}
          >
            Posterized
          </button>
          <button
            onClick={() => setViewType('layers')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all ${viewType === 'layers'
              ? 'bg-slate-800 text-amber-400 font-bold'
              : 'text-slate-400 hover:text-slate-200'
              }`}
            style={{ minHeight: '36px' }}
          >
            Layer Maps
          </button>
        </div>
        

        <div className="flex items-center gap-2">
          <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
          <span>
            {viewType === 'original' && 'Reference Mode'}
            {viewType === 'breakdown' && `Posterized (${mode === 'color' ? 'LAB Clustered' : 'Value Grayscale'})`}
            {viewType === 'layers' &&
              (isSoloMode
                ? `Solo View: Layer ${activeIndex !== null ? activeIndex + 1 : 'None'}`
                : `Timeline Build-Up: Darkest → Lightest (${visibleCount}/${totalLayers} layers)`)}
          </span>
        </div>

        {/* Background Preset Buttons & Fullscreen Toggle */}
        <div className="flex items-center gap-2 border-t sm:border-t-0 pt-2 sm:pt-0 border-slate-800/60 justify-end flex-wrap">
          <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider mr-1">Stage BG:</span>

          {/* Dark Grid */}
          <button
            type="button"
            title="Dark Checkerboard Grid"
            onClick={() => setPreviewBg('grid-dark')}
            className={`w-5 h-5 rounded border transition-all ${previewBg === 'grid-dark'
              ? 'border-amber-400 scale-110 ring-2 ring-amber-500/30'
              : 'border-slate-700 hover:border-slate-500'
              }`}
            style={{
              backgroundImage: 'conic-gradient(#1e293b 0.25turn, #0f172a 0.25turn 0.5turn, #1e293b 0.5turn 0.75turn, #0f172a 0.75turn)',
              backgroundSize: '6px 6px',
            }}
          />

          {/* Light Grid */}
          <button
            type="button"
            title="Light Checkerboard Grid"
            onClick={() => setPreviewBg('grid-light')}
            className={`w-5 h-5 rounded border transition-all ${previewBg === 'grid-light'
              ? 'border-amber-400 scale-110 ring-2 ring-amber-500/30'
              : 'border-slate-500 hover:border-slate-400'
              }`}
            style={{
              backgroundImage: 'conic-gradient(#cbd5e1 0.25turn, #f1f5f9 0.25turn 0.5turn, #cbd5e1 0.5turn 0.75turn, #f1f5f9 0.75turn)',
              backgroundSize: '6px 6px',
            }}
          />

          {/* Mid Gray */}
          <button
            type="button"
            title="Solid Mid-Tone Gray"
            onClick={() => setPreviewBg('gray')}
            className={`w-5 h-5 rounded border bg-slate-500 transition-all ${previewBg === 'gray'
              ? 'border-amber-400 scale-110 ring-2 ring-amber-500/30'
              : 'border-slate-700 hover:border-slate-600'
              }`}
          />

          {/* Pitch Black */}
          <button
            type="button"
            title="Solid Black"
            onClick={() => setPreviewBg('dark')}
            className={`w-5 h-5 rounded border bg-slate-950 transition-all ${previewBg === 'dark'
              ? 'border-amber-400 scale-110 ring-2 ring-amber-500/30'
              : 'border-slate-850 hover:border-slate-700'
              }`}
          />

          {/* Full Screen Toggle Button */}
          <button
            type="button"
            onClick={() => setIsFullscreen(!isFullscreen)}
            className="ml-2 flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] font-bold text-amber-400 hover:text-amber-300 transition-all shadow-sm"
            title={isFullscreen ? "Exit Full Screen" : "Full Screen Preview"}
            style={{ minHeight: '26px' }}
          >
            {isFullscreen ? (
              <>
                <Minimize2 className="w-3.5 h-3.5" />
                <span>Minimize</span>
              </>
            ) : (
              <>
                <Maximize2 className="w-3.5 h-3.5" />
                <span>Full Screen</span>
              </>
            )}
          </button>

          {/* Download Preview & Vector SVG Buttons */}
          {originalImage && onDownloadPreview && (
            <button
              type="button"
              onClick={onDownloadPreview}
              disabled={isExporting}
              className="ml-2 flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-60 border border-amber-600/20 text-[11px] font-bold text-slate-950 transition-all shadow-md cursor-pointer whitespace-nowrap"
              title="Download high-resolution composition shown in the preview (Original / 4K / 8K)"
              style={{ minHeight: '26px' }}
            >
              <Download className="w-3.5 h-3.5" />
              <span>{isExporting ? 'Exporting...' : 'Download'}</span>
            </button>
          )}
          {originalImage && onDownloadSvg && viewType !== 'original' && vectorData && (
            <button
              type="button"
              onClick={onDownloadSvg}
              disabled={isExporting}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-60 border border-amber-500/35 text-[11px] font-bold text-amber-400 hover:text-amber-300 transition-all shadow-sm cursor-pointer whitespace-nowrap"
              title="Download infinitely zoomable layered Vector SVG"
              style={{ minHeight: '26px' }}
            >
              <Download className="w-3 h-3" />
              <span>SVG</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Canvas Canvas Frame */}
      <div className={isFullscreen
        ? "fixed inset-0 bg-slate-950 z-[9999] p-4 md:p-8 flex flex-col items-center justify-center overflow-hidden animate-in fade-in duration-200"
        : "relative flex-1 bg-slate-950 p-6 flex flex-col items-center justify-center min-h-[380px] max-h-[540px] overflow-hidden group"
      }>
        {!originalImage ? (
          <div className="text-center py-20">
            <Eye className="w-12 h-12 text-slate-800 mx-auto mb-4 animate-bounce" />
            <p className="text-sm text-slate-500 font-semibold">Please upload an image to start the breakdown</p>
          </div>
        ) : (
          <>
            <div
              className={`relative rounded-lg overflow-hidden shadow-xl mx-auto max-w-full flex items-center justify-center transition-all duration-200 ${isFullscreen ? 'max-h-[80vh] w-auto h-auto' : 'max-h-[400px]'} ${bgStyleInfo.className} ${zoom > 1 ? 'cursor-grab' : ''
                } ${isDragging ? 'cursor-grabbing' : ''}`}
              style={bgStyleInfo.style}
              onMouseDown={handleMouseDown}
              onMouseMove={handleMouseMove}
              onMouseUp={handleMouseUpOrLeave}
              onMouseLeave={handleMouseUpOrLeave}
              onTouchStart={handleTouchStart}
              onTouchMove={handleTouchMove}
              onTouchEnd={handleTouchEnd}
              onDoubleClick={handleDoubleClick}
            >
              <div ref={containerRef} className={`relative max-w-full ${isFullscreen ? 'max-h-[80vh]' : 'max-h-[400px]'} inline-block`}>
                {/* 1. Sizing Spacer (invisible) to establish the container bounds matching the exact aspect ratio */}
                <img
                  src={originalImage}
                  alt="Spacer"
                  className={`max-w-full ${isFullscreen ? 'max-h-[80vh]' : 'max-h-[400px]'} w-auto h-auto block select-none opacity-0 pointer-events-none`}
                />

                {/* Wrapper that applies the Zoom and Pan Transformations */}
                <div
                  className="absolute inset-0 w-full h-full flex items-center justify-center select-none"
                  style={{
                    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                    transformOrigin: 'center center',
                  }}
                >
                  {/* 2. Absolute Content Box containing all viewing modes */}
                  <div className="absolute inset-0 w-full h-full flex items-center justify-center">
                    {/* Original Reference Image */}
                    {viewType === 'original' && (
                      <img
                        src={originalImage}
                        alt="Original Reference"
                        className="w-full h-full block select-none"
                      />
                    )}

                    {/* Posterized Breakdown Image (Inline Vector SVG for infinite zoom sharpness) */}
                    {viewType === 'breakdown' && (
                      vectorData && activeOverrides && activeOverrides.length > 0 ? (
                        <svg
                          viewBox={`0 0 ${vectorData.width} ${vectorData.height}`}
                          preserveAspectRatio="none"
                          shapeRendering="geometricPrecision"
                          className="w-full h-full block select-none"
                          aria-label="Full Vector Breakdown"
                        >
                          {vectorData.layers.map((layer) => {
                            if (!layer.pathData) return null;
                            const hex = activeOverrides[layer.idx] || '#000000';
                            return (
                              <path
                                key={`vec-full-${layer.idx}`}
                                d={layer.pathData}
                                fill={hex}
                                fillRule="evenodd"
                                stroke={hex}
                                strokeWidth={0.6}
                                strokeLinejoin="round"
                                paintOrder="stroke fill"
                              />
                            );
                          })}
                        </svg>
                      ) : (
                        <img
                          src={mode === 'color' ? clusteredCanvasUrl || undefined : valueCanvasUrl || undefined}
                          alt="Full Breakdown"
                          className="w-full h-full block select-none"
                        />
                      )
                    )}

                    {/* Layer Maps (Inline Vector SVG for infinite zoom sharpness) */}
                    {viewType === 'layers' && (
                      <div className="relative w-full h-full bg-transparent flex items-center justify-center">
                        {vectorData && activeOverrides && activeOverrides.length > 0 ? (
                          <svg
                            viewBox={`0 0 ${vectorData.width} ${vectorData.height}`}
                            preserveAspectRatio="none"
                            shapeRendering="geometricPrecision"
                            className="absolute inset-0 w-full h-full z-10 select-none"
                            aria-label="Vector Layer Map"
                          >
                            {vectorData.layers.map((layer) => {
                              if (!layer.pathData) return null;
                              if (isSoloMode && activeIndex !== null) {
                                if (layer.idx !== activeIndex) return null;
                              } else if (layer.idx >= visibleCount) {
                                return null;
                              }
                              const hex = activeOverrides[layer.idx] || '#000000';
                              const isSolo = isSoloMode && activeIndex !== null;
                              return (
                                <path
                                  key={`vec-layer-${layer.idx}`}
                                  d={layer.pathData}
                                  fill={hex}
                                  fillRule="evenodd"
                                  stroke={isSolo ? undefined : hex}
                                  strokeWidth={isSolo ? undefined : 0.6}
                                  strokeLinejoin="round"
                                  paintOrder="stroke fill"
                                />
                              );
                            })}
                          </svg>
                        ) : isSoloMode && activeIndex !== null ? (
                          <img
                            src={masks[activeIndex]?.maskDataUrl}
                            alt={`Solo Layer ${activeIndex + 1}`}
                            className="absolute inset-0 w-full h-full z-10 select-none"
                          />
                        ) : (
                          <div className="absolute inset-0 w-full h-full">
                            {masks.slice(0, visibleCount).map((mask, index) => (
                              <img
                                key={index}
                                src={mask.maskDataUrl}
                                alt={`Step Layer ${index + 1}`}
                                className="absolute inset-0 w-full h-full select-none z-10"
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Overlay Trace Outline (Sobel) */}
                    {showOutline && outlineUrl && (
                      <img
                        src={outlineUrl}
                        alt="Contour Outline Overlay"
                        className="absolute inset-0 w-full h-full select-none z-30 pointer-events-none"
                        style={{ opacity: outlineOpacity }}
                      />
                    )}
                  </div>

                  {/* 3. Reference Grid Overlay */}
                  {showGrid && dimensions.width > 0 && dimensions.height > 0 && (() => {
                    const cols = gridCols;
                    const cellSize = dimensions.width / cols;
                    const rows = cellSize > 0 ? Math.ceil(dimensions.height / cellSize) : 0;

                    const vLines = [];
                    for (let i = 1; i < cols; i++) {
                      vLines.push(i * cellSize);
                    }

                    const hLines = [];
                    for (let j = 1; j < rows; j++) {
                      hLines.push(j * cellSize);
                    }

                    const getRowLabel = (index: number) => {
                      if (gridLabelStyle === 'numbers') {
                        return (index + 1).toString();
                      }
                      let label = '';
                      let temp = index;
                      while (temp >= 0) {
                        label = String.fromCharCode((temp % 26) + 65) + label;
                        temp = Math.floor(temp / 26) - 1;
                      }
                      return label;
                    };

                    return (
                      <div className="absolute inset-0 z-40 pointer-events-none w-full h-full select-none">
                        <svg
                          width="100%"
                          height="100%"
                          viewBox={`0 0 ${dimensions.width} ${dimensions.height}`}
                          className="absolute inset-0 overflow-visible"
                        >
                          {/* Vertical Grid Lines */}
                          {vLines.map((x, idx) => (
                            <line
                              key={`grid-v-${idx}`}
                              x1={x}
                              y1={0}
                              x2={x}
                              y2={dimensions.height}
                              stroke={gridColor}
                              strokeWidth={gridThickness}
                              strokeOpacity={gridOpacity}
                            />
                          ))}

                          {/* Horizontal Grid Lines */}
                          {hLines.map((y, idx) => (
                            <line
                              key={`grid-h-${idx}`}
                              x1={0}
                              y1={y}
                              x2={dimensions.width}
                              y2={y}
                              stroke={gridColor}
                              strokeWidth={gridThickness}
                              strokeOpacity={gridOpacity}
                            />
                          ))}                          {/* Diagonal Guide Lines inside each cell */}
                          {showDiagonalLeftRight && (() => {
                            const lines = [];
                            for (let c = 0; c < cols; c++) {
                              for (let r = 0; r < rows; r++) {
                                const x0 = c * cellSize;
                                const y0 = r * cellSize;
                                if (x0 >= dimensions.width || y0 >= dimensions.height) continue;

                                const x1 = x0;
                                const y1 = y0;
                                let x2: number;
                                let y2: number;

                                if (diagonalMode === 'fit-cell') {
                                  x2 = Math.min((c + 1) * cellSize, dimensions.width);
                                  y2 = Math.min((r + 1) * cellSize, dimensions.height);
                                } else {
                                  const tMax = Math.min(cellSize, dimensions.width - x0, dimensions.height - y0);
                                  if (tMax <= 0) continue;
                                  x2 = x0 + tMax;
                                  y2 = y0 + tMax;
                                }

                                lines.push(
                                  <line
                                    key={`grid-diag-lr-${c}-${r}`}
                                    x1={x1}
                                    y1={y1}
                                    x2={x2}
                                    y2={y2}
                                    stroke={gridColor}
                                    strokeWidth={gridThickness}
                                    strokeOpacity={gridOpacity}
                                  />
                                );
                              }
                            }
                            return lines;
                          })()}
                          {showDiagonalRightLeft && (() => {
                            const lines = [];
                            for (let c = 0; c < cols; c++) {
                              for (let r = 0; r < rows; r++) {
                                const x0 = c * cellSize;
                                const y0 = r * cellSize;
                                if (x0 >= dimensions.width || y0 >= dimensions.height) continue;

                                let x1: number;
                                let y1: number;
                                let x2: number;
                                let y2: number;

                                if (diagonalMode === 'fit-cell') {
                                  x1 = Math.min((c + 1) * cellSize, dimensions.width);
                                  y1 = y0;
                                  x2 = x0;
                                  y2 = Math.min((r + 1) * cellSize, dimensions.height);
                                } else {
                                  const tMin = Math.max(0, (x0 + cellSize) - dimensions.width);
                                  const tMax = Math.min(cellSize, x0 + cellSize, dimensions.height - y0);
                                  if (tMax <= tMin) continue;
                                  x1 = x0 + cellSize - tMin;
                                  y1 = y0 + tMin;
                                  x2 = x0 + cellSize - tMax;
                                  y2 = y0 + tMax;
                                }

                                lines.push(
                                  <line
                                    key={`grid-diag-rl-${c}-${r}`}
                                    x1={x1}
                                    y1={y1}
                                    x2={x2}
                                    y2={y2}
                                    stroke={gridColor}
                                    strokeWidth={gridThickness}
                                    strokeOpacity={gridOpacity}
                                  />
                                );
                              }
                            }
                            return lines;
                          })()}

                          {/* Outer Grid Border */}
                          <rect
                            x={0}
                            y={0}
                            width={dimensions.width}
                            height={dimensions.height}
                            fill="none"
                            stroke={gridColor}
                            strokeWidth={Math.max(1.5, gridThickness * 1.2)}
                            strokeOpacity={gridOpacity}
                          />

                          {/* Top Coordinate Labels */}
                          {showTopLabels &&
                            Array.from({ length: cols }).map((_, i) => {
                              const x = (i + 0.5) * cellSize;
                              const y = 14;
                              if (x > dimensions.width) return null;
                              return (
                                <g key={`lbl-top-${i}`}>
                                  <circle
                                    cx={x}
                                    cy={y}
                                    r={8}
                                    fill="#0f172a"
                                    fillOpacity={0.8}
                                    stroke={gridColor}
                                    strokeWidth={1}
                                    strokeOpacity={gridOpacity}
                                  />
                                  <text
                                    x={x}
                                    y={y}
                                    textAnchor="middle"
                                    dominantBaseline="central"
                                    fill="#ffffff"
                                    fontSize="9px"
                                    fontWeight="bold"
                                    className="font-mono select-none"
                                  >
                                    {i + 1}
                                  </text>
                                </g>
                              );
                            })}

                          {/* Bottom Coordinate Labels */}
                          {showBottomLabels &&
                            Array.from({ length: cols }).map((_, i) => {
                              const x = (i + 0.5) * cellSize;
                              const y = dimensions.height - 14;
                              if (x > dimensions.width) return null;
                              return (
                                <g key={`lbl-bottom-${i}`}>
                                  <circle
                                    cx={x}
                                    cy={y}
                                    r={8}
                                    fill="#0f172a"
                                    fillOpacity={0.8}
                                    stroke={gridColor}
                                    strokeWidth={1}
                                    strokeOpacity={gridOpacity}
                                  />
                                  <text
                                    x={x}
                                    y={y}
                                    textAnchor="middle"
                                    dominantBaseline="central"
                                    fill="#ffffff"
                                    fontSize="9px"
                                    fontWeight="bold"
                                    className="font-mono select-none"
                                  >
                                    {i + 1}
                                  </text>
                                </g>
                              );
                            })}

                          {/* Left Coordinate Labels */}
                          {showLeftLabels &&
                            Array.from({ length: rows }).map((_, j) => {
                              const x = 14;
                              const y = (j + 0.5) * cellSize;
                              if (y > dimensions.height) return null;
                              return (
                                <g key={`lbl-left-${j}`}>
                                  <circle
                                    cx={x}
                                    cy={y}
                                    r={8}
                                    fill="#0f172a"
                                    fillOpacity={0.8}
                                    stroke={gridColor}
                                    strokeWidth={1}
                                    strokeOpacity={gridOpacity}
                                  />
                                  <text
                                    x={x}
                                    y={y}
                                    textAnchor="middle"
                                    dominantBaseline="central"
                                    fill="#ffffff"
                                    fontSize="9px"
                                    fontWeight="bold"
                                    className="font-mono select-none"
                                  >
                                    {getRowLabel(j)}
                                  </text>
                                </g>
                              );
                            })}

                          {/* Right Coordinate Labels */}
                          {showRightLabels &&
                            Array.from({ length: rows }).map((_, j) => {
                              const x = dimensions.width - 14;
                              const y = (j + 0.5) * cellSize;
                              if (y > dimensions.height) return null;
                              return (
                                <g key={`lbl-right-${j}`}>
                                  <circle
                                    cx={x}
                                    cy={y}
                                    r={8}
                                    fill="#0f172a"
                                    fillOpacity={0.8}
                                    stroke={gridColor}
                                    strokeWidth={1}
                                    strokeOpacity={gridOpacity}
                                  />
                                  <text
                                    x={x}
                                    y={y}
                                    textAnchor="middle"
                                    dominantBaseline="central"
                                    fill="#ffffff"
                                    fontSize="9px"
                                    fontWeight="bold"
                                    className="font-mono select-none"
                                  >
                                    {getRowLabel(j)}
                                  </text>
                                </g>
                              );
                            })}
                        </svg>
                      </div>
                    );
                  })()}
                </div>
              </div>
            </div>

            {/* Zoom / Pan Controls & Indicators Outside the image preview */}
            <div className="mt-3 flex flex-col sm:flex-row items-center justify-between gap-3 w-full max-w-xl mx-auto px-1 select-none z-20">
              <div className="flex items-center gap-2">
                {zoom > 1 ? (
                  <div className="px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-[10px] text-emerald-400 font-bold tracking-wide flex items-center gap-1.5 animate-pulse">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                    <span>Zoom Active ({zoom.toFixed(1)}x) — Drag/Swipe to Pan / Double-tap to Reset</span>
                  </div>
                ) : (
                  <span className="text-[10px] text-slate-500 font-bold tracking-wider uppercase">Zoom & Pan: 1.0x (Pinch/Double-tap to Zoom)</span>
                )}
              </div>

              <div className="flex items-center gap-1.5 bg-slate-900 border border-slate-800 p-1.5 rounded-xl shadow-lg">
                <span className="text-[10px] font-mono font-bold text-slate-400 px-2 select-none">
                  {zoom.toFixed(1)}x
                </span>
                <button
                  type="button"
                  onClick={handleZoomOut}
                  disabled={zoom <= 1}
                  className="p-1 rounded-lg bg-slate-950 hover:bg-slate-800 text-slate-400 hover:text-white border border-slate-800 disabled:opacity-30 disabled:hover:text-slate-400 transition flex items-center justify-center font-bold"
                  title="Zoom Out"
                  style={{ width: '28px', height: '28px', minHeight: '28px' }}
                >
                  -
                </button>
                <button
                  type="button"
                  onClick={handleZoomIn}
                  disabled={zoom >= 20}
                  className="p-1 rounded-lg bg-slate-950 hover:bg-slate-800 text-slate-400 hover:text-white border border-slate-800 disabled:opacity-30 disabled:hover:text-slate-400 transition flex items-center justify-center font-bold"
                  title="Zoom In (up to 20x Vector Zoom)"
                  style={{ width: '28px', height: '28px', minHeight: '28px' }}
                >
                  +
                </button>
                <button
                  type="button"
                  onClick={handleZoomReset}
                  className="px-2 py-1 text-[10px] font-bold rounded-lg bg-slate-950 hover:bg-slate-800 text-amber-500 hover:text-amber-400 border border-slate-800 transition flex items-center justify-center"
                  title="Reset Zoom & Pan"
                  style={{ height: '28px', minHeight: '28px' }}
                >
                  Reset
                </button>
                <button
                  type="button"
                  onClick={() => setIsFullscreen(!isFullscreen)}
                  className="px-2 py-1 text-[10px] font-bold rounded-lg bg-slate-950 hover:bg-slate-800 text-amber-500 hover:text-amber-400 border border-slate-800 transition flex items-center justify-center gap-1"
                  title={isFullscreen ? "Exit Full Screen" : "Full Screen"}
                  style={{ height: '28px', minHeight: '28px' }}
                >
                  {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                  <span>{isFullscreen ? 'Exit Full Screen' : 'Full Screen'}</span>
                </button>
                {onOpenTrace && (
                  <button
                    type="button"
                    onClick={() => {
                      if (currentTraceSetup) {
                        onOpenTrace(currentTraceSetup);
                      }
                    }}
                    className="px-2 py-1 text-[10px] font-bold rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 transition flex items-center justify-center gap-1"
                    title="Open Immersive Trace Screen with Rear Camera overlay"
                    style={{ height: '28px', minHeight: '28px' }}
                  >
                    <Camera className="w-3.5 h-3.5" />
                    <span>Trace</span>
                  </button>
                )}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Progressive Timeline controls and Easel controls (footer) */}
      {originalImage && (
        <div className="bg-slate-950 p-6 border-t border-slate-800 space-y-5">
          {/* Timeline scrubbing bar (Only relevant when viewing Layers tab) */}
          {viewType === 'layers' && (
            <div className="space-y-2">
              <div className="flex justify-between items-center text-xs text-slate-400 font-semibold">
                <span className="flex items-center gap-1.5">
                  <Play className="w-3.5 h-3.5 text-amber-500" />
                  Timeline Scrubber (Paint Build-Up Process)
                </span>
                <span className="text-amber-400 font-bold">{Math.round(timelineProgress)}% Completed</span>
              </div>
              <div className="flex items-center gap-4">
                <span className="text-[10px] text-slate-500 font-bold tracking-wider">UNDERPAINTING</span>
                <input
                  type="range"
                  min="0"
                  max="100"
                  step={Math.max(1, Math.round(100 / totalLayers))}
                  value={timelineProgress}
                  onChange={(e) => {
                    const val = parseInt(e.target.value);
                    setTimelineProgress(val);
                    setIsSoloMode(false); // Disable solo mode if scrubbing
                    const targetIdx = Math.min(totalLayers - 1, Math.floor((val / 100) * totalLayers));
                    onSelectIndex(targetIdx);
                  }}
                  className="flex-1 h-2 bg-slate-900 rounded-lg appearance-none cursor-pointer accent-amber-500"
                />
                <span className="text-[10px] text-slate-500 font-bold tracking-wider">DETAILS</span>
              </div>
            </div>
          )}

          {/* Reference Grid Overlay Panel */}
          <div className="border-t border-slate-900/60 pt-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const nextVal = !showGrid;
                    setShowGrid(nextVal);
                    if (nextVal) {
                      setShowGridSettings(true); // Automatically expand settings when enabling
                    }
                  }}
                  className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold border transition-all ${showGrid
                    ? 'bg-amber-500/15 border-amber-500/40 text-amber-400'
                    : 'bg-slate-900 border-slate-850 text-slate-400 hover:text-slate-200'
                    }`}
                  style={{ minHeight: '40px' }}
                >
                  <Grid className="w-4 h-4" />
                  {showGrid ? 'Reference Grid Overlay: Active' : 'Enable Reference Grid Overlay'}
                </button>

                {showGrid && (
                  <button
                    type="button"
                    onClick={() => setShowGridSettings(!showGridSettings)}
                    className={`flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-bold border transition-all ${showGridSettings
                      ? 'bg-slate-800 border-slate-700 text-amber-400'
                      : 'bg-slate-900 border-slate-850 text-slate-400 hover:text-slate-200'
                      }`}
                    style={{ minHeight: '40px' }}
                  >
                    <Settings className="w-4 h-4" />
                    {showGridSettings ? 'Hide Grid Settings' : 'Customize Grid Layout...'}
                  </button>
                )}
              </div>

              {showGrid && showGridSettings && (
                <div className="flex items-center gap-3">
                  <span className="text-[10px] text-slate-500 font-bold tracking-wider uppercase">ROW LABELING:</span>
                  <div className="flex bg-slate-900 p-0.5 rounded-lg border border-slate-800">
                    <button
                      type="button"
                      onClick={() => setGridLabelStyle('letters')}
                      className={`px-2 py-1 text-[10px] font-bold rounded ${gridLabelStyle === 'letters'
                        ? 'bg-slate-800 text-amber-400'
                        : 'text-slate-400 hover:text-slate-200'
                        }`}
                    >
                      Letters (A-B-C)
                    </button>
                    <button
                      type="button"
                      onClick={() => setGridLabelStyle('numbers')}
                      className={`px-2 py-1 text-[10px] font-bold rounded ${gridLabelStyle === 'numbers'
                        ? 'bg-slate-800 text-amber-400'
                        : 'text-slate-400 hover:text-slate-200'
                        }`}
                    >
                      Numbers (1-2-3)
                    </button>
                  </div>
                </div>
              )}
            </div>

            {showGrid && showGridSettings && dimensions.width > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-5 bg-slate-900/40 p-4 rounded-xl border border-slate-900/60 transition-all duration-200">
                {/* 1. Grid Divisions & Opacity */}
                <div className="space-y-3">
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px] font-bold text-slate-400">
                      <span>GRID COLUMNS (SQUARES)</span>
                      <span className="text-amber-500 font-mono font-bold">
                        {gridCols} cols × {dimensions.width > 0 ? Math.ceil(dimensions.height / (dimensions.width / gridCols)) : 0} rows
                      </span>
                    </div>
                    <input
                      type="range"
                      min="2"
                      max="24"
                      value={gridCols}
                      onChange={(e) => setGridCols(parseInt(e.target.value))}
                      className="w-full h-1.5 bg-slate-950 rounded-lg appearance-none cursor-pointer accent-amber-500"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px] font-bold text-slate-400">
                      <span>GRID LINE OPACITY</span>
                      <span className="text-amber-500 font-mono font-bold">{Math.round(gridOpacity * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min="10"
                      max="100"
                      value={Math.round(gridOpacity * 100)}
                      onChange={(e) => setGridOpacity(parseInt(e.target.value) / 100)}
                      className="w-full h-1.5 bg-slate-950 rounded-lg appearance-none cursor-pointer accent-amber-500"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px] font-bold text-slate-400">
                      <span>GRID LINE THICKNESS</span>
                      <span className="text-amber-500 font-mono font-bold">{gridThickness}px</span>
                    </div>
                    <input
                      type="range"
                      min="0.25"
                      max="6"
                      step="0.25"
                      value={gridThickness}
                      onChange={(e) => setGridThickness(parseFloat(e.target.value))}
                      className="w-full h-1.5 bg-slate-950 rounded-lg appearance-none cursor-pointer accent-amber-500"
                    />
                  </div>
                </div>

                {/* 2. Grid Color */}
                <div className="space-y-2">
                  <span className="text-[11px] font-bold text-slate-400 block uppercase tracking-wider">GRID COLOR</span>
                  <div className="grid grid-cols-6 gap-1.5">
                    {[
                      { name: 'Amber', value: '#f59e0b', bg: 'bg-amber-500' },
                      { name: 'White', value: '#ffffff', bg: 'bg-white' },
                      { name: 'Black', value: '#000000', bg: 'bg-black border border-slate-800' },
                      { name: 'Red', value: '#ef4444', bg: 'bg-red-500' },
                      { name: 'Green', value: '#22c55e', bg: 'bg-green-500' },
                      { name: 'Cyan', value: '#06b6d4', bg: 'bg-cyan-500' },
                    ].map((col) => (
                      <button
                        key={col.value}
                        type="button"
                        onClick={() => setGridColor(col.value)}
                        className={`h-7 rounded-lg flex items-center justify-center transition-all ${gridColor === col.value ? 'ring-2 ring-amber-500 scale-105 opacity-100' : 'opacity-60 hover:opacity-100'
                          } ${col.bg}`}
                        title={col.name}
                        style={{ minHeight: '28px' }}
                      />
                    ))}
                  </div>
                </div>

                {/* 3. Label Borders */}
                <div className="space-y-4">
                  <div className="space-y-2">
                    <span className="text-[11px] font-bold text-slate-400 block uppercase tracking-wider">SHOW BORDER LABELS</span>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="flex items-center gap-2 text-xs text-slate-400 font-semibold cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={showLeftLabels}
                          onChange={(e) => setShowLeftLabels(e.target.checked)}
                          className="w-4 h-4 rounded border-slate-800 bg-slate-950 text-amber-500 focus:ring-amber-500/50 cursor-pointer"
                        />
                        Left Border
                      </label>
                      <label className="flex items-center gap-2 text-xs text-slate-400 font-semibold cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={showRightLabels}
                          onChange={(e) => setShowRightLabels(e.target.checked)}
                          className="w-4 h-4 rounded border-slate-800 bg-slate-950 text-amber-500 focus:ring-amber-500/50 cursor-pointer"
                        />
                        Right Border
                      </label>
                      <label className="flex items-center gap-2 text-xs text-slate-400 font-semibold cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={showTopLabels}
                          onChange={(e) => setShowTopLabels(e.target.checked)}
                          className="w-4 h-4 rounded border-slate-800 bg-slate-950 text-amber-500 focus:ring-amber-500/50 cursor-pointer"
                        />
                        Top Border
                      </label>
                      <label className="flex items-center gap-2 text-xs text-slate-400 font-semibold cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={showBottomLabels}
                          onChange={(e) => setShowBottomLabels(e.target.checked)}
                          className="w-4 h-4 rounded border-slate-800 bg-slate-950 text-amber-500 focus:ring-amber-500/50 cursor-pointer"
                        />
                        Bottom Border
                      </label>
                    </div>
                  </div>

                  <div className="space-y-2 border-t border-slate-800/60 pt-3">
                    <span className="text-[11px] font-bold text-slate-400 block uppercase tracking-wider">DIAGONAL COLUMNS (GUIDES)</span>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="flex items-center gap-2 text-xs text-slate-400 font-semibold cursor-pointer select-none" title="Left to Right diagonal (\)">
                        <input
                          type="checkbox"
                          checked={showDiagonalLeftRight}
                          onChange={(e) => setShowDiagonalLeftRight(e.target.checked)}
                          className="w-4 h-4 rounded border-slate-800 bg-slate-950 text-amber-500 focus:ring-amber-500/50 cursor-pointer"
                        />
                        Left-to-Right (\)
                      </label>
                      <label className="flex items-center gap-2 text-xs text-slate-400 font-semibold cursor-pointer select-none" title="Right to Left diagonal (/)">
                        <input
                          type="checkbox"
                          checked={showDiagonalRightLeft}
                          onChange={(e) => setShowDiagonalRightLeft(e.target.checked)}
                          className="w-4 h-4 rounded border-slate-800 bg-slate-950 text-amber-500 focus:ring-amber-500/50 cursor-pointer"
                        />
                        Right-to-Left (/)
                      </label>
                    </div>
                    {(showDiagonalLeftRight || showDiagonalRightLeft) && (
                      <div className="flex items-center justify-between gap-2 pt-1">
                        <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Edge Cell Style</span>
                        <div className="flex bg-slate-950 p-0.5 rounded-lg border border-slate-800">
                          <button
                            type="button"
                            onClick={() => setDiagonalMode('square')}
                            className={`px-2 py-1 text-[10px] font-bold rounded ${diagonalMode === 'square'
                              ? 'bg-slate-800 text-amber-400'
                              : 'text-slate-400 hover:text-slate-200'
                              }`}
                            title="Draw true 45° square diagonals clipped at the image edge"
                          >
                            Square 45°
                          </button>
                          <button
                            type="button"
                            onClick={() => setDiagonalMode('fit-cell')}
                            className={`px-2 py-1 text-[10px] font-bold rounded ${diagonalMode === 'fit-cell'
                              ? 'bg-slate-800 text-amber-400'
                              : 'text-slate-400 hover:text-slate-200'
                              }`}
                            title="Stretch diagonals corner-to-corner inside partial edge cells"
                          >
                            Fit Cell
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Bottom Controls Panel */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4 pt-1 border-t border-slate-900">
            {/* Solo Layer painting mode vs progressive mode */}
            {viewType === 'layers' && (
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setIsSoloMode(!isSoloMode)}
                  className={`flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-semibold border transition-all duration-200 ${isSoloMode
                    ? 'bg-amber-500/10 border-amber-500/40 text-amber-400'
                    : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  style={{ minHeight: '44px' }}
                >
                  <CheckSquare className="w-4 h-4" />
                  Solo Filter Mode (Single Layer View)
                </button>
              </div>
            )}

            {/* Step back / Step forward easel buttons */}
            <div className="flex items-center gap-3">
              <button
                onClick={handlePrevStep}
                disabled={totalLayers === 0}
                className="p-3 bg-slate-900 hover:bg-slate-850 text-slate-200 hover:text-white rounded-lg border border-slate-800 transition-all disabled:opacity-40"
                style={{ minHeight: '44px', minWidth: '44px' }}
                title="Previous Layer"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>

              <div className="bg-slate-950 border border-slate-800 px-4 py-2 rounded-lg text-xs font-mono font-bold text-amber-400">
                Layer {activeIndex !== null ? activeIndex + 1 : '1'} of {totalLayers || '0'}
              </div>

              <button
                onClick={handleNextStep}
                disabled={totalLayers === 0}
                className="p-3 bg-slate-900 hover:bg-slate-850 text-slate-200 hover:text-white rounded-lg border border-slate-800 transition-all disabled:opacity-40"
                style={{ minHeight: '44px', minWidth: '44px' }}
                title="Next Layer"
              >
                <ChevronRight className="w-5 h-5" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
