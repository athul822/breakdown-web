/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useRef, useEffect } from 'react';
import {
  ArrowLeft,
  Download,
  Save,
  SlidersHorizontal,
  Layers,
  Grid,
  PenTool,
  Palette as PaletteIcon,
  Camera,
  Sparkles,
  Eye,
  MoreHorizontal,
  X,
  Wand2,
  ChevronLeft,
  ChevronRight,
  CheckSquare,
  FolderOpen,
  LogIn,
  LogOut,
  Upload as UploadIcon,
  Loader2,
  RotateCcw,
  User as UserIcon,
  Scan,
} from 'lucide-react';
import { User } from 'firebase/auth';
import { StudioMode, ExportResolution } from './Toolbar';
import { TraceSetup } from './TraceMode';
import Palette from './Palette';
import Coach from './Coach';
import {
  AIPosterizeGuidance,
  POSTERIZE_PRESETS,
  PosterizePresetId,
  PosterizeSettings,
} from '../types/posterize';
import { UnifiedPalette } from '../types/palette';
import { LAB } from '../utils/image';
import { VectorBreakdown, computeScaledDimensions } from '../utils/vectorize';

type MobileSheetId =
  | null
  | 'style'
  | 'layers'
  | 'grid'
  | 'outline'
  | 'palette'
  | 'coach'
  | 'export'
  | 'view'
  | 'menu';

interface LayerMask {
  levelIdx?: number;
  centroidIdx?: number;
  maskDataUrl: string;
  pixelCount: number;
}

interface MobileStudioEditorProps {
  originalImage: string;
  clusteredCanvasUrl: string | null;
  valueCanvasUrl: string | null;
  outlineUrl: string | null;
  masks: LayerMask[];
  mode: StudioMode;
  onModeChange: (mode: StudioMode) => void;
  layersCount: number;
  onLayersCountChange: (count: number) => void;
  posterizeSettings: PosterizeSettings;
  onPosterizeSettingsChange: (settings: PosterizeSettings) => void;
  aiGuidance: AIPosterizeGuidance | null;
  isAiAnalyzing: boolean;
  aiError: string | null;
  onRunAiPosterizeGuide: () => void;
  onClearAiGuidance: () => void;
  onDismissAiError: () => void;
  showOutline: boolean;
  onToggleOutline: (show: boolean) => void;
  outlineOpacity: number;
  onOutlineOpacityChange: (opacity: number) => void;
  outlineThreshold: number;
  onOutlineThresholdChange: (threshold: number) => void;
  activeIndex: number | null;
  onSelectIndex: (index: number | null) => void;
  centroids: LAB[];
  selectedPaletteId: string;
  onSelectPaletteId: (id: string) => void;
  customPalettes: UnifiedPalette[];
  onPalettesChange: (palettes: UnifiedPalette[]) => void;
  activeOverrides: string[];
  defaultHexes: string[];
  onChangeOverrideColor: (index: number, hex: string) => void;
  onMatchAllToSuggestions: (matchedHexes: string[]) => void;
  onResetAllToDefault: () => void;
  onResetSingleToDefault: (index: number) => void;
  imageDimensions: { width: number; height: number } | null;
  vectorData: VectorBreakdown | null;
  exportResolution: ExportResolution;
  onExportResolutionChange: (res: ExportResolution) => void;
  isExporting: boolean;
  exportError: string | null;
  onDismissExportError: () => void;
  isProcessing: boolean;
  onDownloadCurrent: () => void;
  onDownloadSvg: () => void;
  onDownloadOutline: () => void;
  onOpenTrace: (setup: TraceSetup) => void;
  onOpenAdvancedAr?: () => void;
  onActiveSetupChange: (setup: TraceSetup) => void;
  onBackToUpload: () => void;
  onOpenProjects: () => void;
  onOpenPaletteManager: () => void;
  user: User | null;
  onLogin: () => void;
  onLogout: () => void;
}

const SHEET_TITLES: Record<Exclude<MobileSheetId, null>, string> = {
  style: 'Style & AI Guide',
  layers: 'Layers & Build-Up',
  grid: 'Reference Grid',
  outline: 'Outline Trace',
  palette: 'Palette & Mixing',
  coach: 'AI Painting Coach',
  export: 'Export Artwork',
  view: 'Stage & View',
  menu: 'Studio Menu',
};

export default function MobileStudioEditor({
  originalImage,
  clusteredCanvasUrl,
  valueCanvasUrl,
  outlineUrl,
  masks,
  mode,
  onModeChange,
  layersCount,
  onLayersCountChange,
  posterizeSettings,
  onPosterizeSettingsChange,
  aiGuidance,
  isAiAnalyzing,
  aiError,
  onRunAiPosterizeGuide,
  onClearAiGuidance,
  onDismissAiError,
  showOutline,
  onToggleOutline,
  outlineOpacity,
  onOutlineOpacityChange,
  outlineThreshold,
  onOutlineThresholdChange,
  activeIndex,
  onSelectIndex,
  centroids,
  selectedPaletteId,
  onSelectPaletteId,
  customPalettes,
  onPalettesChange,
  activeOverrides,
  defaultHexes,
  onChangeOverrideColor,
  onMatchAllToSuggestions,
  onResetAllToDefault,
  onResetSingleToDefault,
  imageDimensions,
  vectorData,
  exportResolution,
  onExportResolutionChange,
  isExporting,
  exportError,
  onDismissExportError,
  isProcessing,
  onDownloadCurrent,
  onDownloadSvg,
  onDownloadOutline,
  onOpenTrace,
  onOpenAdvancedAr,
  onActiveSetupChange,
  onBackToUpload,
  onOpenProjects,
  onOpenPaletteManager,
  user,
  onLogin,
  onLogout,
}: MobileStudioEditorProps) {
  const [activeSheet, setActiveSheet] = useState<MobileSheetId>(null);
  const [viewType, setViewType] = useState<'original' | 'breakdown' | 'layers'>('breakdown');
  const [timelineProgress, setTimelineProgress] = useState<number>(100);
  const [isSoloMode, setIsSoloMode] = useState<boolean>(false);
  const [previewBg, setPreviewBg] = useState<'dark' | 'grid-dark' | 'grid-light' | 'gray'>('dark');

  // Reference Grid states
  const [showGrid, setShowGrid] = useState<boolean>(false);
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

  // Canvas measurement for exact grid alignment
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!containerRef.current) return;
    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setDimensions({
          width: entry.contentRect.width,
          height: entry.contentRect.height,
        });
      }
    });
    resizeObserver.observe(containerRef.current);
    return () => resizeObserver.disconnect();
  }, []);

  // Zoom & Pan (pinch up to 20x vector zoom)
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const dragStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const touchDistRef = useRef<number | null>(null);
  const touchStartZoomRef = useRef<number>(1);
  const touchMidRef = useRef<{ x: number; y: number } | null>(null);
  const touchStartPanRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const lastTapRef = useRef<number>(0);

  const handleZoomReset = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 1) {
      const now = Date.now();
      if (now - lastTapRef.current < 280) {
        // Double tap toggles zoom
        if (zoom > 1) {
          handleZoomReset();
        } else {
          setZoom(2.5);
        }
        lastTapRef.current = 0;
        return;
      }
      lastTapRef.current = now;

      if (zoom > 1) {
        const t = e.touches[0];
        setIsDragging(true);
        dragStartRef.current = { x: t.clientX - pan.x, y: t.clientY - pan.y };
      }
    } else if (e.touches.length === 2) {
      setIsDragging(false);
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      touchDistRef.current = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
      touchStartZoomRef.current = zoom;
      touchMidRef.current = {
        x: (t1.clientX + t2.clientX) / 2,
        y: (t1.clientY + t2.clientY) / 2,
      };
      touchStartPanRef.current = { ...pan };
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 1 && isDragging && zoom > 1) {
      if (e.cancelable) e.preventDefault();
      const t = e.touches[0];
      setPan({ x: t.clientX - dragStartRef.current.x, y: t.clientY - dragStartRef.current.y });
    } else if (e.touches.length === 2 && touchDistRef.current && touchMidRef.current) {
      if (e.cancelable) e.preventDefault();
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      const dist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
      const newZoom = Math.max(1, Math.min(20, touchStartZoomRef.current * (dist / touchDistRef.current)));
      setZoom(newZoom);
      if (newZoom > 1) {
        const midX = (t1.clientX + t2.clientX) / 2;
        const midY = (t1.clientY + t2.clientY) / 2;
        setPan({
          x: touchStartPanRef.current.x + (midX - touchMidRef.current.x),
          y: touchStartPanRef.current.y + (midY - touchMidRef.current.y),
        });
      } else {
        setPan({ x: 0, y: 0 });
      }
    }
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    setIsDragging(false);
    touchDistRef.current = null;
    touchMidRef.current = null;
    if (e.touches.length === 1 && zoom > 1) {
      const t = e.touches[0];
      setIsDragging(true);
      dragStartRef.current = { x: t.clientX - pan.x, y: t.clientY - pan.y };
    }
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (zoom <= 1) return;
    setIsDragging(true);
    dragStartRef.current = { x: e.clientX - pan.x, y: e.clientY - pan.y };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    setPan({ x: e.clientX - dragStartRef.current.x, y: e.clientY - dragStartRef.current.y });
  };

  const handleMouseUp = () => setIsDragging(false);

  const totalLayers = masks.length || vectorData?.layers.length || layersCount;
  const visibleCount = Math.max(1, Math.round((timelineProgress / 100) * totalLayers));

  useEffect(() => {
    if (activeIndex !== null && totalLayers > 0) {
      setTimelineProgress(Math.round(((activeIndex + 1) / totalLayers) * 100));
    }
  }, [activeIndex, totalLayers]);

  // Synchronize TraceSetup to Home for accurate Trace Mode & PNG/SVG exports
  const [currentTraceSetup, setCurrentTraceSetup] = useState<TraceSetup | null>(null);

  useEffect(() => {
    let urls: string[] = [];
    if (viewType === 'original') {
      urls = [originalImage];
    } else if (viewType === 'breakdown') {
      const breakdownImg = mode === 'color' ? clusteredCanvasUrl : valueCanvasUrl;
      urls = breakdownImg ? [breakdownImg] : [originalImage];
    } else {
      if (isSoloMode && activeIndex !== null && masks[activeIndex]) {
        urls = [masks[activeIndex].maskDataUrl];
      } else {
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
      grid:
        showGrid && dimensions.width > 0 && dimensions.height > 0
          ? {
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
            }
          : null,
      layers:
        masks && masks.length > 0
          ? {
              masks,
              activeIndex,
              isSoloMode,
              timelineProgress,
            }
          : null,
    };

    setCurrentTraceSetup(setup);
    onActiveSetupChange(setup);
  }, [
    viewType,
    timelineProgress,
    isSoloMode,
    activeIndex,
    originalImage,
    clusteredCanvasUrl,
    valueCanvasUrl,
    masks,
    mode,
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
    visibleCount,
    onActiveSetupChange,
  ]);

  const toggleSheet = (sheet: Exclude<MobileSheetId, null>) => {
    if (sheet === 'layers') {
      setViewType('layers');
    }
    setActiveSheet((prev) => (prev === sheet ? null : sheet));
  };

  const handleSelectPreset = (presetId: Exclude<PosterizePresetId, 'custom'>) => {
    onPosterizeSettingsChange({ ...POSTERIZE_PRESETS[presetId].settings });
  };

  const handleSliderChange = (
    key: 'smoothing' | 'minRegionSize' | 'accentBoost' | 'edgeSoftness',
    value: number
  ) => {
    onPosterizeSettingsChange({
      ...posterizeSettings,
      preset: 'custom',
      [key]: value,
    });
  };

  const handlePrevStep = () => {
    if (totalLayers === 0) return;
    if (activeIndex === null) onSelectIndex(totalLayers - 1);
    else if (activeIndex > 0) onSelectIndex(activeIndex - 1);
    else onSelectIndex(null);
  };

  const handleNextStep = () => {
    if (totalLayers === 0) return;
    if (activeIndex === null) onSelectIndex(0);
    else if (activeIndex < totalLayers - 1) onSelectIndex(activeIndex + 1);
    else onSelectIndex(null);
  };

  const handleFloatingAiClick = () => {
    setActiveSheet('style');
    if (!aiGuidance && !isAiAnalyzing) {
      onRunAiPosterizeGuide();
    }
  };

  const getBgStyle = (): React.CSSProperties => {
    switch (previewBg) {
      case 'grid-dark':
        return {
          backgroundImage:
            'conic-gradient(#1e293b 0.25turn, #0f172a 0.25turn 0.5turn, #1e293b 0.5turn 0.75turn, #0f172a 0.75turn)',
          backgroundSize: '14px 14px',
        };
      case 'grid-light':
        return {
          backgroundImage:
            'conic-gradient(#cbd5e1 0.25turn, #f1f5f9 0.25turn 0.5turn, #cbd5e1 0.5turn 0.75turn, #f1f5f9 0.75turn)',
          backgroundSize: '14px 14px',
        };
      case 'gray':
        return { backgroundColor: '#64748b' };
      case 'dark':
      default:
        return { backgroundColor: '#0c0c0f' };
    }
  };

  const getRowLabel = (index: number) => {
    if (gridLabelStyle === 'numbers') return String(index + 1);
    let label = '';
    let temp = index;
    while (temp >= 0) {
      label = String.fromCharCode((temp % 26) + 65) + label;
      temp = Math.floor(temp / 26) - 1;
    }
    return label;
  };

  const isTallSheet = activeSheet === 'palette' || activeSheet === 'coach';

  const dockItems: {
    id: MobileSheetId | 'trace';
    label: string;
    icon: React.ReactNode;
    hasDot?: boolean;
  }[] = [
    {
      id: 'style',
      label: 'Style',
      icon: <SlidersHorizontal className="w-5 h-5" />,
      hasDot: Boolean(aiGuidance),
    },
    {
      id: 'layers',
      label: 'Layers',
      icon: <Layers className="w-5 h-5" />,
      hasDot: viewType === 'layers',
    },
    {
      id: 'grid',
      label: 'Grid',
      icon: <Grid className="w-5 h-5" />,
      hasDot: showGrid,
    },
    {
      id: 'outline',
      label: 'Outline',
      icon: <PenTool className="w-5 h-5" />,
      hasDot: showOutline,
    },
    {
      id: 'palette',
      label: 'Palette',
      icon: <PaletteIcon className="w-5 h-5" />,
    },
    {
      id: 'trace',
      label: 'Trace',
      icon: <Camera className="w-5 h-5" />,
    },
    {
      id: 'coach',
      label: 'Coach',
      icon: <Sparkles className="w-5 h-5" />,
    },
    {
      id: 'export',
      label: 'Export',
      icon: <Download className="w-5 h-5" />,
    },
    {
      id: 'view',
      label: 'View',
      icon: <Eye className="w-5 h-5" />,
    },
    {
      id: 'menu',
      label: 'More',
      icon: <MoreHorizontal className="w-5 h-5" />,
    },
  ];

  return (
    <div
      id="mobile-studio-editor"
      className="fixed inset-0 w-full h-[100dvh] bg-[#0c0c0f] text-slate-100 flex flex-col overflow-hidden select-none z-30"
    >
      {/* Minimal PicsArt-Style Top Action Bar */}
      <header
        className="shrink-0 bg-[#121216] px-2 flex items-center justify-between gap-2 z-40"
        style={{ paddingTop: 'env(safe-area-inset-top)', minHeight: '48px' }}
      >
        {/* Left: Back */}
        <button
          type="button"
          onClick={activeSheet ? () => setActiveSheet(null) : onBackToUpload}
          className="w-11 h-11 flex items-center justify-center text-slate-200 active:bg-white/10 rounded-full transition-colors cursor-pointer shrink-0"
          aria-label={activeSheet ? 'Close tool panel' : 'Back to upload'}
        >
          <ArrowLeft className="w-5 h-5" />
        </button>

        {/* Center: Compact View Switcher */}
        <div className="flex items-center bg-white/[0.06] p-0.5 rounded-lg">
          {([
            { id: 'original', label: 'Orig' },
            { id: 'breakdown', label: 'Poster' },
            { id: 'layers', label: 'Layers' },
          ] as { id: 'original' | 'breakdown' | 'layers'; label: string }[]).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setViewType(tab.id)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                viewType === tab.id
                  ? 'bg-amber-500 text-slate-950 font-bold'
                  : 'text-slate-300 active:text-white'
              }`}
              style={{ minHeight: '32px' }}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Right: Save + Download */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onOpenProjects}
            className="w-11 h-11 flex items-center justify-center text-slate-200 active:bg-white/10 rounded-full transition-colors cursor-pointer"
            aria-label="Save or open projects"
          >
            <Save className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={() => toggleSheet('export')}
            className="w-11 h-11 flex items-center justify-center text-slate-100 active:bg-white/10 rounded-full transition-colors cursor-pointer"
            aria-label="Export artwork"
          >
            <Download className="w-5 h-5" />
          </button>
        </div>
      </header>

      {/* Full-Bleed, Zero-Border Edge-to-Edge Image Viewport */}
      <main
        className="relative flex-1 min-h-0 w-full flex items-center justify-center overflow-hidden bg-[#0c0c0f]"
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onClick={() => {
          if (activeSheet) setActiveSheet(null);
        }}
        style={{
          ...getBgStyle(),
          touchAction: zoom > 1 ? 'none' : 'pan-y',
        }}
      >
        <div
          ref={containerRef}
          className="relative w-full max-h-full flex items-center justify-center"
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            transformOrigin: 'center center',
          }}
        >
          {/* Invisible spacer sets exact full-width aspect-preserving bounds */}
          <img
            src={originalImage}
            alt=""
            aria-hidden="true"
            className="w-full h-auto max-h-[calc(100dvh-112px)] object-contain block opacity-0 pointer-events-none select-none"
          />

          {/* Active Visual Layer Stack */}
          <div className="absolute inset-0 w-full h-full flex items-center justify-center pointer-events-none">
            {viewType === 'original' && (
              <img
                src={originalImage}
                alt="Original Reference"
                className="w-full h-full object-contain block select-none"
              />
            )}

            {viewType === 'breakdown' &&
              (vectorData && activeOverrides.length > 0 ? (
                <svg
                  viewBox={`0 0 ${vectorData.width} ${vectorData.height}`}
                  preserveAspectRatio="xMidYMid meet"
                  shapeRendering="geometricPrecision"
                  className="w-full h-full block select-none"
                  aria-label="Posterized Vector Artwork"
                >
                  {vectorData.layers.map((layer) => {
                    if (!layer.pathData) return null;
                    const hex = activeOverrides[layer.idx] || '#000000';
                    return (
                      <path
                        key={`mob-vec-full-${layer.idx}`}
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
                  alt="Posterized Breakdown"
                  className="w-full h-full object-contain block select-none"
                />
              ))}

            {viewType === 'layers' &&
              (vectorData && activeOverrides.length > 0 ? (
                <svg
                  viewBox={`0 0 ${vectorData.width} ${vectorData.height}`}
                  preserveAspectRatio="xMidYMid meet"
                  shapeRendering="geometricPrecision"
                  className="w-full h-full block select-none"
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
                        key={`mob-vec-layer-${layer.idx}`}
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
              ) : isSoloMode && activeIndex !== null && masks[activeIndex] ? (
                <img
                  src={masks[activeIndex].maskDataUrl}
                  alt={`Solo Layer ${activeIndex + 1}`}
                  className="w-full h-full object-contain block select-none"
                />
              ) : (
                <div className="relative w-full h-full">
                  {masks.slice(0, visibleCount).map((m, idx) => (
                    <img
                      key={idx}
                      src={m.maskDataUrl}
                      alt={`Layer ${idx + 1}`}
                      className="absolute inset-0 w-full h-full object-contain block select-none"
                    />
                  ))}
                </div>
              ))}

            {/* Sobel Outline Overlay */}
            {showOutline && outlineUrl && (
              <img
                src={outlineUrl}
                alt="Contour Outline"
                className="absolute inset-0 w-full h-full object-contain block select-none z-20"
                style={{ opacity: outlineOpacity }}
              />
            )}
          </div>

          {/* Reference Grid SVG Overlay */}
          {showGrid && dimensions.width > 0 && dimensions.height > 0 && (() => {
            const cols = gridCols;
            const cellSize = dimensions.width / cols;
            const rows = cellSize > 0 ? Math.ceil(dimensions.height / cellSize) : 0;

            return (
              <div className="absolute inset-0 z-30 pointer-events-none w-full h-full">
                <svg
                  width="100%"
                  height="100%"
                  viewBox={`0 0 ${dimensions.width} ${dimensions.height}`}
                  className="absolute inset-0 overflow-visible"
                >
                  {Array.from({ length: cols - 1 }).map((_, idx) => {
                    const x = (idx + 1) * cellSize;
                    return (
                      <line
                        key={`mv-${idx}`}
                        x1={x}
                        y1={0}
                        x2={x}
                        y2={dimensions.height}
                        stroke={gridColor}
                        strokeWidth={gridThickness}
                        strokeOpacity={gridOpacity}
                      />
                    );
                  })}
                  {Array.from({ length: Math.max(0, rows - 1) }).map((_, idx) => {
                    const y = (idx + 1) * cellSize;
                    return (
                      <line
                        key={`mh-${idx}`}
                        x1={0}
                        y1={y}
                        x2={dimensions.width}
                        y2={y}
                        stroke={gridColor}
                        strokeWidth={gridThickness}
                        strokeOpacity={gridOpacity}
                      />
                    );
                  })}
                  {showDiagonalLeftRight &&
                    Array.from({ length: cols }).flatMap((_, c) =>
                      Array.from({ length: rows }).map((__, r) => {
                        const x0 = c * cellSize;
                        const y0 = r * cellSize;
                        if (x0 >= dimensions.width || y0 >= dimensions.height) return null;
                        const x2 =
                          diagonalMode === 'fit-cell'
                            ? Math.min((c + 1) * cellSize, dimensions.width)
                            : x0 + Math.min(cellSize, dimensions.width - x0, dimensions.height - y0);
                        const y2 =
                          diagonalMode === 'fit-cell'
                            ? Math.min((r + 1) * cellSize, dimensions.height)
                            : y0 + Math.min(cellSize, dimensions.width - x0, dimensions.height - y0);
                        return (
                          <line
                            key={`mdlr-${c}-${r}`}
                            x1={x0}
                            y1={y0}
                            x2={x2}
                            y2={y2}
                            stroke={gridColor}
                            strokeWidth={gridThickness}
                            strokeOpacity={gridOpacity}
                          />
                        );
                      })
                    )}
                  {showDiagonalRightLeft &&
                    Array.from({ length: cols }).flatMap((_, c) =>
                      Array.from({ length: rows }).map((__, r) => {
                        const x0 = c * cellSize;
                        const y0 = r * cellSize;
                        if (x0 >= dimensions.width || y0 >= dimensions.height) return null;
                        let x1: number, y1: number, x2: number, y2: number;
                        if (diagonalMode === 'fit-cell') {
                          x1 = Math.min((c + 1) * cellSize, dimensions.width);
                          y1 = y0;
                          x2 = x0;
                          y2 = Math.min((r + 1) * cellSize, dimensions.height);
                        } else {
                          const tMin = Math.max(0, x0 + cellSize - dimensions.width);
                          const tMax = Math.min(cellSize, x0 + cellSize, dimensions.height - y0);
                          if (tMax <= tMin) return null;
                          x1 = x0 + cellSize - tMin;
                          y1 = y0 + tMin;
                          x2 = x0 + cellSize - tMax;
                          y2 = y0 + tMax;
                        }
                        return (
                          <line
                            key={`mdrl-${c}-${r}`}
                            x1={x1}
                            y1={y1}
                            x2={x2}
                            y2={y2}
                            stroke={gridColor}
                            strokeWidth={gridThickness}
                            strokeOpacity={gridOpacity}
                          />
                        );
                      })
                    )}
                  <rect
                    x={0}
                    y={0}
                    width={dimensions.width}
                    height={dimensions.height}
                    fill="none"
                    stroke={gridColor}
                    strokeWidth={Math.max(1.2, gridThickness * 1.2)}
                    strokeOpacity={gridOpacity}
                  />
                  {showTopLabels &&
                    Array.from({ length: cols }).map((_, i) => {
                      const x = (i + 0.5) * cellSize;
                      if (x > dimensions.width) return null;
                      return (
                        <g key={`mt-${i}`}>
                          <circle cx={x} cy={12} r={7.5} fill="#0f172a" fillOpacity={0.8 * gridOpacity} stroke={gridColor} strokeWidth={1} strokeOpacity={gridOpacity} />
                          <text x={x} y={12} textAnchor="middle" dominantBaseline="central" fill="#fff" fontSize="8px" fontWeight="bold" className="font-mono">
                            {i + 1}
                          </text>
                        </g>
                      );
                    })}
                  {showBottomLabels &&
                    Array.from({ length: cols }).map((_, i) => {
                      const x = (i + 0.5) * cellSize;
                      if (x > dimensions.width) return null;
                      const y = dimensions.height - 12;
                      return (
                        <g key={`mb-${i}`}>
                          <circle cx={x} cy={y} r={7.5} fill="#0f172a" fillOpacity={0.8 * gridOpacity} stroke={gridColor} strokeWidth={1} strokeOpacity={gridOpacity} />
                          <text x={x} y={y} textAnchor="middle" dominantBaseline="central" fill="#fff" fontSize="8px" fontWeight="bold" className="font-mono">
                            {i + 1}
                          </text>
                        </g>
                      );
                    })}
                  {showLeftLabels &&
                    Array.from({ length: rows }).map((_, j) => {
                      const y = (j + 0.5) * cellSize;
                      if (y > dimensions.height) return null;
                      return (
                        <g key={`ml-${j}`}>
                          <circle cx={12} cy={y} r={7.5} fill="#0f172a" fillOpacity={0.8 * gridOpacity} stroke={gridColor} strokeWidth={1} strokeOpacity={gridOpacity} />
                          <text x={12} y={y} textAnchor="middle" dominantBaseline="central" fill="#fff" fontSize="8px" fontWeight="bold" className="font-mono">
                            {getRowLabel(j)}
                          </text>
                        </g>
                      );
                    })}
                  {showRightLabels &&
                    Array.from({ length: rows }).map((_, j) => {
                      const y = (j + 0.5) * cellSize;
                      if (y > dimensions.height) return null;
                      const x = dimensions.width - 12;
                      return (
                        <g key={`mr-${j}`}>
                          <circle cx={x} cy={y} r={7.5} fill="#0f172a" fillOpacity={0.8 * gridOpacity} stroke={gridColor} strokeWidth={1} strokeOpacity={gridOpacity} />
                          <text x={x} y={y} textAnchor="middle" dominantBaseline="central" fill="#fff" fontSize="8px" fontWeight="bold" className="font-mono">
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

        {/* Subtle Zoom Reset Button (visible only while zoomed in) */}
        {zoom > 1.05 && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleZoomReset();
            }}
            className="absolute top-3 left-3 z-40 flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-neutral-950/75 backdrop-blur-md border border-white/15 text-xs font-bold text-amber-400 tabular-nums shadow-lg cursor-pointer"
            style={{ minHeight: '36px' }}
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{zoom.toFixed(1)}× · Reset</span>
          </button>
        )}

        {/* Quick Processing Indicator */}
        {isProcessing && (
          <div className="absolute top-3 right-3 z-40 flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-neutral-950/75 backdrop-blur-md border border-white/10 text-[11px] font-semibold text-amber-400">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>Processing...</span>
          </div>
        )}

        {/* Compact Floating Layer Step Strip (when in Layers view with no sheet open) */}
        {viewType === 'layers' && !activeSheet && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute bottom-3 left-3 right-20 z-30 flex items-center gap-1.5 px-2 py-1.5 rounded-2xl bg-neutral-950/75 backdrop-blur-md border border-white/10 shadow-xl"
          >
            <button
              type="button"
              onClick={handlePrevStep}
              className="w-9 h-9 flex items-center justify-center rounded-xl text-slate-200 active:bg-white/10 shrink-0 cursor-pointer"
              aria-label="Previous layer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="flex-1 text-center text-[11px] font-bold font-mono text-amber-400 tabular-nums truncate">
              L{activeIndex !== null ? activeIndex + 1 : visibleCount}/{totalLayers}
            </span>
            <button
              type="button"
              onClick={handleNextStep}
              className="w-9 h-9 flex items-center justify-center rounded-xl text-slate-200 active:bg-white/10 shrink-0 cursor-pointer"
              aria-label="Next layer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setIsSoloMode((s) => !s)}
              className={`px-2.5 h-9 rounded-xl text-[10px] font-bold whitespace-nowrap cursor-pointer ${
                isSoloMode ? 'bg-amber-500 text-slate-950' : 'bg-white/10 text-slate-200'
              }`}
            >
              Solo
            </button>
          </div>
        )}

        {/* Floating Round AI Button (PicsArt-style bottom-right FAB, hidden when a sheet is open) */}
        {!activeSheet && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleFloatingAiClick();
            }}
            className="absolute bottom-3 right-3 z-40 w-12 h-12 rounded-full bg-amber-500 active:bg-amber-400 text-slate-950 shadow-[0_8px_24px_rgba(245,158,11,0.4)] flex items-center justify-center transition-transform active:scale-95 cursor-pointer"
            aria-label="Run AI Smart Posterize Guide"
            title="AI Smart Posterize Guide"
          >
            {isAiAnalyzing ? (
              <Loader2 className="w-5 h-5 animate-spin" />
            ) : (
              <Wand2 className="w-5 h-5" />
            )}
          </button>
        )}
      </main>

      {/* Semi-Transparent Glass Floating Overlay Bottom Sheet */}
      {activeSheet && (
        <section
          className={`fixed left-0 right-0 z-50 bg-neutral-950/82 backdrop-blur-xl border-t border-white/15 rounded-t-3xl shadow-[0_-12px_40px_rgba(0,0,0,0.65)] flex flex-col animate-mobile-sheet ${
            isTallSheet
              ? activeSheet === 'coach'
                ? 'max-h-[82dvh]'
                : 'max-h-[70dvh]'
              : 'max-h-[48dvh]'
          }`}
          style={{ bottom: 'calc(4rem + env(safe-area-inset-bottom))' }}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Sheet Drag Handle & Header */}
          <div className="shrink-0 pt-2 pb-2 px-4 border-b border-white/10">
            <div className="w-10 h-1 rounded-full bg-white/25 mx-auto mb-2" />
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-bold text-slate-100 tracking-wide uppercase">
                {SHEET_TITLES[activeSheet]}
              </h2>
              <button
                type="button"
                onClick={() => setActiveSheet(null)}
                className="w-9 h-9 flex items-center justify-center rounded-full text-slate-300 active:bg-white/10 cursor-pointer"
                aria-label="Close panel"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Scrollable Sheet Body */}
          <div className="overflow-y-auto overscroll-contain px-4 py-3.5 space-y-4">
            {/* STYLE & AI SHEET */}
            {activeSheet === 'style' && (
              <>
                <div className="grid grid-cols-2 gap-1.5 bg-white/[0.06] p-1 rounded-xl">
                  <button
                    type="button"
                    onClick={() => onModeChange('value')}
                    className={`py-2 text-xs font-semibold rounded-lg cursor-pointer ${
                      mode === 'value' ? 'bg-amber-500 text-slate-950 font-bold' : 'text-slate-300'
                    }`}
                    style={{ minHeight: '40px' }}
                  >
                    Tonal Values
                  </button>
                  <button
                    type="button"
                    onClick={() => onModeChange('color')}
                    className={`py-2 text-xs font-semibold rounded-lg cursor-pointer ${
                      mode === 'color' ? 'bg-amber-500 text-slate-950 font-bold' : 'text-slate-300'
                    }`}
                    style={{ minHeight: '40px' }}
                  >
                    Color Clusters
                  </button>
                </div>

                {/* Layers Count */}
                <div className="space-y-1.5">
                  <div className="flex justify-between items-center text-xs">
                    <span className="font-semibold text-slate-300">Number of Layers</span>
                    <span className="font-mono font-bold text-amber-400 tabular-nums">{layersCount}</span>
                  </div>
                  <input
                    type="range"
                    min="3"
                    max="20"
                    step="1"
                    value={layersCount}
                    onChange={(e) => onLayersCountChange(parseInt(e.target.value, 10))}
                    className="w-full h-2 bg-white/10 rounded-lg appearance-none accent-amber-500"
                  />
                </div>

                {/* Artist Presets */}
                <div className="space-y-1.5">
                  <div className="flex justify-between items-center text-xs">
                    <span className="font-semibold text-slate-300">Posterization Style</span>
                    <span className="text-[11px] font-semibold text-amber-400">
                      {posterizeSettings.preset === 'custom'
                        ? 'Custom'
                        : POSTERIZE_PRESETS[posterizeSettings.preset]?.label ?? 'Custom'}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(Object.keys(POSTERIZE_PRESETS) as Exclude<PosterizePresetId, 'custom'>[]).map((key) => {
                      const active = posterizeSettings.preset === key;
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => handleSelectPreset(key)}
                          className={`py-2 px-3 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                            active
                              ? 'bg-amber-500/20 text-amber-300 border border-amber-500/50'
                              : 'bg-white/[0.06] text-slate-300 border border-transparent'
                          }`}
                          style={{ minHeight: '42px' }}
                        >
                          {POSTERIZE_PRESETS[key].label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* AI Smart Posterize Guide */}
                <button
                  type="button"
                  onClick={onRunAiPosterizeGuide}
                  disabled={isAiAnalyzing || isProcessing}
                  className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-amber-500 active:bg-amber-400 disabled:opacity-60 text-xs font-bold text-slate-950 cursor-pointer"
                  style={{ minHeight: '44px' }}
                >
                  <Wand2 className={`w-4 h-4 ${isAiAnalyzing ? 'animate-spin' : ''}`} />
                  <span>{isAiAnalyzing ? 'Analyzing Focal Colors...' : 'AI Smart Posterize Guide'}</span>
                </button>

                {aiError && (
                  <div className="flex items-start justify-between gap-2 bg-red-950/60 border border-red-500/40 rounded-xl p-3 text-[11px] text-red-200">
                    <span>{aiError}</span>
                    <button type="button" onClick={onDismissAiError} className="p-0.5 text-red-300">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {aiGuidance && (
                  <div className="bg-white/[0.06] border border-white/10 rounded-xl p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold text-amber-400">AI Guide Active</span>
                      <button type="button" onClick={onClearAiGuidance} className="text-[11px] text-slate-300 font-semibold">
                        Clear
                      </button>
                    </div>
                    <p className="text-[11px] text-slate-200 leading-relaxed">{aiGuidance.artisticNote}</p>
                    {aiGuidance.keyAccentColors.length > 0 && (
                      <div className="flex flex-wrap gap-2 pt-1">
                        {aiGuidance.keyAccentColors.map((c, idx) => (
                          <div key={idx} className="flex items-center gap-1.5 text-[10px] text-slate-200">
                            <span className="w-3 h-3 rounded-sm border border-white/20" style={{ backgroundColor: c.hex }} />
                            <span>{c.role}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Refinement Sliders */}
                <div className="space-y-3 pt-1 border-t border-white/10">
                  {([
                    { key: 'smoothing', label: 'Shape Smoothing' },
                    { key: 'minRegionSize', label: 'Speckle Cleanup' },
                    { key: 'accentBoost', label: 'Accent Preservation' },
                    { key: 'edgeSoftness', label: 'Edge Softness' },
                  ] as const).map((item) => (
                    <div key={item.key} className="space-y-1">
                      <div className="flex justify-between text-xs">
                        <span className="text-slate-300 font-medium">{item.label}</span>
                        <span className="font-mono font-bold text-amber-400 tabular-nums">
                          {posterizeSettings[item.key]}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min="0"
                        max="100"
                        step="5"
                        value={posterizeSettings[item.key]}
                        onChange={(e) => handleSliderChange(item.key, parseInt(e.target.value, 10))}
                        className="w-full h-2 bg-white/10 rounded-lg appearance-none accent-amber-500"
                      />
                    </div>
                  ))}
                </div>
              </>
            )}

            {/* LAYERS & TIMELINE SHEET */}
            {activeSheet === 'layers' && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setIsSoloMode((s) => !s)}
                    className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer ${
                      isSoloMode
                        ? 'bg-amber-500 text-slate-950'
                        : 'bg-white/[0.08] text-slate-200'
                    }`}
                    style={{ minHeight: '42px' }}
                  >
                    <CheckSquare className="w-4 h-4" />
                    <span>{isSoloMode ? 'Solo Layer: On' : 'Build-Up Mode'}</span>
                  </button>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={handlePrevStep}
                      className="w-10 h-10 flex items-center justify-center rounded-xl bg-white/[0.08] text-slate-200 cursor-pointer"
                    >
                      <ChevronLeft className="w-5 h-5" />
                    </button>
                    <span className="min-w-[54px] text-center font-mono text-xs font-bold text-amber-400 tabular-nums">
                      {activeIndex !== null ? activeIndex + 1 : visibleCount}/{totalLayers}
                    </span>
                    <button
                      type="button"
                      onClick={handleNextStep}
                      className="w-10 h-10 flex items-center justify-center rounded-xl bg-white/[0.08] text-slate-200 cursor-pointer"
                    >
                      <ChevronRight className="w-5 h-5" />
                    </button>
                  </div>
                </div>

                {/* Scrubber */}
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs">
                    <span className="text-slate-300 font-medium">Timeline Build-Up</span>
                    <span className="font-mono font-bold text-amber-400 tabular-nums">
                      {Math.round(timelineProgress)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    step={Math.max(1, Math.round(100 / Math.max(1, totalLayers)))}
                    value={timelineProgress}
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10);
                      setTimelineProgress(val);
                      setIsSoloMode(false);
                      onSelectIndex(Math.min(totalLayers - 1, Math.floor((val / 100) * totalLayers)));
                    }}
                    className="w-full h-2 bg-white/10 rounded-lg appearance-none accent-amber-500"
                  />
                </div>

                {/* Quick Solid Layer Swatches */}
                <div className="space-y-2">
                  <span className="text-[11px] font-semibold text-slate-400 block">
                    Tap a layer swatch to jump to it
                  </span>
                  <div className="flex gap-2 overflow-x-auto no-scrollbar pb-1">
                    {activeOverrides.map((hex, idx) => {
                      const isSel = activeIndex === idx;
                      return (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => {
                            onSelectIndex(idx);
                            setViewType('layers');
                          }}
                          className={`shrink-0 w-12 flex flex-col items-center gap-1 p-1.5 rounded-xl border transition-all cursor-pointer ${
                            isSel
                              ? 'border-amber-400 bg-amber-500/15'
                              : 'border-white/10 bg-white/[0.04]'
                          }`}
                        >
                          <span
                            className="w-8 h-8 rounded-lg border border-white/20 block"
                            style={{ backgroundColor: hex }}
                          />
                          <span className="text-[10px] font-mono font-bold text-slate-200 tabular-nums">
                            {idx + 1}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}

            {/* REFERENCE GRID SHEET */}
            {activeSheet === 'grid' && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setShowGrid((g) => !g)}
                    className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold cursor-pointer ${
                      showGrid ? 'bg-amber-500 text-slate-950' : 'bg-white/[0.08] text-slate-200'
                    }`}
                    style={{ minHeight: '42px' }}
                  >
                    <Grid className="w-4 h-4" />
                    <span>{showGrid ? 'Grid Active' : 'Enable Grid'}</span>
                  </button>

                  <div className="flex bg-white/[0.06] p-0.5 rounded-lg">
                    {(['letters', 'numbers'] as const).map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setGridLabelStyle(st)}
                        className={`px-3 py-1.5 text-[11px] font-bold rounded-md cursor-pointer ${
                          gridLabelStyle === st ? 'bg-amber-500 text-slate-950' : 'text-slate-300'
                        }`}
                        style={{ minHeight: '34px' }}
                      >
                        {st === 'letters' ? 'A-B-C' : '1-2-3'}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Sliders */}
                <div className="space-y-3">
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-slate-300">Grid Columns</span>
                      <span className="font-mono font-bold text-amber-400 tabular-nums">
                        {gridCols} cols
                        {dimensions.width > 0
                          ? ` × ${Math.ceil(dimensions.height / (dimensions.width / gridCols))} rows`
                          : ''}
                      </span>
                    </div>
                    <input
                      type="range"
                      min="2"
                      max="24"
                      value={gridCols}
                      onChange={(e) => setGridCols(parseInt(e.target.value, 10))}
                      className="w-full h-2 bg-white/10 rounded-lg appearance-none accent-amber-500"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-slate-300">Line Thickness</span>
                      <span className="font-mono font-bold text-amber-400 tabular-nums">{gridThickness}px</span>
                    </div>
                    <input
                      type="range"
                      min="0.25"
                      max="6"
                      step="0.25"
                      value={gridThickness}
                      onChange={(e) => setGridThickness(parseFloat(e.target.value))}
                      className="w-full h-2 bg-white/10 rounded-lg appearance-none accent-amber-500"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-slate-300">Line Opacity</span>
                      <span className="font-mono font-bold text-amber-400 tabular-nums">
                        {Math.round(gridOpacity * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min="10"
                      max="100"
                      value={Math.round(gridOpacity * 100)}
                      onChange={(e) => setGridOpacity(parseInt(e.target.value, 10) / 100)}
                      className="w-full h-2 bg-white/10 rounded-lg appearance-none accent-amber-500"
                    />
                  </div>
                </div>

                {/* Colors */}
                <div className="grid grid-cols-6 gap-2">
                  {[
                    { name: 'Amber', value: '#f59e0b' },
                    { name: 'White', value: '#ffffff' },
                    { name: 'Black', value: '#000000' },
                    { name: 'Red', value: '#ef4444' },
                    { name: 'Green', value: '#22c55e' },
                    { name: 'Cyan', value: '#06b6d4' },
                  ].map((c) => (
                    <button
                      key={c.value}
                      type="button"
                      onClick={() => setGridColor(c.value)}
                      className={`h-9 rounded-xl border transition-transform cursor-pointer ${
                        gridColor === c.value ? 'ring-2 ring-amber-400 scale-105 border-white' : 'border-white/20'
                      }`}
                      style={{ backgroundColor: c.value }}
                      aria-label={c.name}
                    />
                  ))}
                </div>

                {/* Border Labels */}
                <div className="grid grid-cols-2 gap-2 pt-2 border-t border-white/10">
                  {([
                    { label: 'Top Labels', val: showTopLabels, set: setShowTopLabels },
                    { label: 'Bottom Labels', val: showBottomLabels, set: setShowBottomLabels },
                    { label: 'Left Labels', val: showLeftLabels, set: setShowLeftLabels },
                    { label: 'Right Labels', val: showRightLabels, set: setShowRightLabels },
                  ]).map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      onClick={() => item.set(!item.val)}
                      className={`py-2 px-3 rounded-xl text-xs font-semibold cursor-pointer ${
                        item.val ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40' : 'bg-white/[0.06] text-slate-300 border border-transparent'
                      }`}
                      style={{ minHeight: '40px' }}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                {/* Diagonals */}
                <div className="space-y-2 pt-2 border-t border-white/10">
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setShowDiagonalLeftRight((v) => !v)}
                      className={`py-2 px-3 rounded-xl text-xs font-semibold cursor-pointer ${
                        showDiagonalLeftRight
                          ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                          : 'bg-white/[0.06] text-slate-300 border border-transparent'
                      }`}
                      style={{ minHeight: '40px' }}
                    >
                      Diagonal (\)
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowDiagonalRightLeft((v) => !v)}
                      className={`py-2 px-3 rounded-xl text-xs font-semibold cursor-pointer ${
                        showDiagonalRightLeft
                          ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                          : 'bg-white/[0.06] text-slate-300 border border-transparent'
                      }`}
                      style={{ minHeight: '40px' }}
                    >
                      Diagonal (/)
                    </button>
                  </div>
                  {(showDiagonalLeftRight || showDiagonalRightLeft) && (
                    <div className="grid grid-cols-2 gap-1 bg-white/[0.06] p-1 rounded-xl">
                      <button
                        type="button"
                        onClick={() => setDiagonalMode('square')}
                        className={`py-1.5 text-xs font-bold rounded-lg cursor-pointer ${
                          diagonalMode === 'square' ? 'bg-amber-500 text-slate-950' : 'text-slate-300'
                        }`}
                        style={{ minHeight: '36px' }}
                      >
                        Square 45°
                      </button>
                      <button
                        type="button"
                        onClick={() => setDiagonalMode('fit-cell')}
                        className={`py-1.5 text-xs font-bold rounded-lg cursor-pointer ${
                          diagonalMode === 'fit-cell' ? 'bg-amber-500 text-slate-950' : 'text-slate-300'
                        }`}
                        style={{ minHeight: '36px' }}
                      >
                        Fit Cell
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}

            {/* OUTLINE TRACE SHEET */}
            {activeSheet === 'outline' && (
              <>
                <button
                  type="button"
                  onClick={() => onToggleOutline(!showOutline)}
                  className={`w-full py-2.5 px-4 rounded-xl text-xs font-bold cursor-pointer ${
                    showOutline ? 'bg-amber-500 text-slate-950' : 'bg-white/[0.08] text-slate-200'
                  }`}
                  style={{ minHeight: '44px' }}
                >
                  {showOutline ? 'Outline Trace: Enabled' : 'Enable Outline Trace Overlay'}
                </button>

                <div className="space-y-3">
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-slate-300">Outline Opacity</span>
                      <span className="font-mono font-bold text-amber-400 tabular-nums">
                        {Math.round(outlineOpacity * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min="0.1"
                      max="1"
                      step="0.05"
                      value={outlineOpacity}
                      onChange={(e) => onOutlineOpacityChange(parseFloat(e.target.value))}
                      className="w-full h-2 bg-white/10 rounded-lg appearance-none accent-amber-500"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-slate-300">Contour Detail</span>
                      <span className="font-mono font-bold text-amber-400 tabular-nums">
                        {110 - outlineThreshold}
                      </span>
                    </div>
                    <input
                      type="range"
                      min="15"
                      max="95"
                      step="1"
                      value={outlineThreshold}
                      onChange={(e) => onOutlineThresholdChange(parseInt(e.target.value, 10))}
                      className="w-full h-2 bg-white/10 rounded-lg appearance-none accent-amber-500"
                    />
                  </div>
                </div>

                <button
                  type="button"
                  onClick={onDownloadOutline}
                  className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-white/[0.08] text-xs font-semibold text-slate-100 cursor-pointer"
                  style={{ minHeight: '44px' }}
                >
                  <Download className="w-4 h-4 text-amber-400" />
                  <span>Download Transparent Trace Template</span>
                </button>
              </>
            )}

            {/* PALETTE & MIXING SHEET */}
            {activeSheet === 'palette' && (
              <div className="-mx-2">
                <Palette
                  centroids={centroids}
                  activeIndex={activeIndex}
                  onSelectColorIndex={onSelectIndex}
                  selectedPaletteId={selectedPaletteId}
                  onSelectPaletteId={onSelectPaletteId}
                  customPalettes={customPalettes}
                  onPalettesChange={onPalettesChange}
                  activeOverrides={activeOverrides}
                  defaultHexes={defaultHexes}
                  onChangeOverrideColor={onChangeOverrideColor}
                  onMatchAllToSuggestions={onMatchAllToSuggestions}
                  onResetAllToDefault={onResetAllToDefault}
                  onResetSingleToDefault={onResetSingleToDefault}
                />
              </div>
            )}

            {/* AI PAINTING COACH SHEET */}
            {activeSheet === 'coach' && (
              <div className="-mx-2">
                <Coach referenceImage={originalImage} />
              </div>
            )}

            {/* EXPORT SHEET */}
            {activeSheet === 'export' && (
              <>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-300 font-semibold">Output Resolution</span>
                  {imageDimensions && (() => {
                    const dims =
                      exportResolution === '8k'
                        ? computeScaledDimensions(imageDimensions.width, imageDimensions.height, 7680)
                        : exportResolution === '4k'
                          ? computeScaledDimensions(imageDimensions.width, imageDimensions.height, 3840)
                          : imageDimensions;
                    return (
                      <span className="font-mono text-amber-400 font-bold tabular-nums">
                        {dims.width} × {dims.height} px
                      </span>
                    );
                  })()}
                </div>

                <div className="grid grid-cols-3 gap-1.5 bg-white/[0.06] p-1 rounded-xl">
                  {([
                    { id: 'original', label: 'Original' },
                    { id: '4k', label: '4K' },
                    { id: '8k', label: '8K' },
                  ] as { id: ExportResolution; label: string }[]).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onExportResolutionChange(opt.id)}
                      className={`py-2 text-xs font-bold rounded-lg cursor-pointer ${
                        exportResolution === opt.id ? 'bg-amber-500 text-slate-950' : 'text-slate-300'
                      }`}
                      style={{ minHeight: '40px' }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={onDownloadCurrent}
                  disabled={isExporting || isProcessing}
                  className="w-full flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-amber-500 active:bg-amber-400 disabled:opacity-60 text-xs font-bold text-slate-950 cursor-pointer"
                  style={{ minHeight: '46px' }}
                >
                  {isExporting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Rendering {exportResolution.toUpperCase()}...</span>
                    </>
                  ) : (
                    <>
                      <Download className="w-4 h-4" />
                      <span>
                        {exportResolution === '8k'
                          ? 'Download 8K Vector-Crisp PNG'
                          : exportResolution === '4k'
                            ? 'Download 4K Vector-Crisp PNG'
                            : 'Download High-Quality PNG'}
                      </span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={onDownloadSvg}
                  disabled={isExporting || isProcessing}
                  className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-white/[0.08] border border-amber-500/40 text-xs font-bold text-amber-300 cursor-pointer"
                  style={{ minHeight: '44px' }}
                >
                  <Download className="w-4 h-4" />
                  <span>Download Vector SVG (Infinite Zoom)</span>
                </button>

                <button
                  type="button"
                  onClick={onDownloadOutline}
                  className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-white/[0.06] text-xs font-semibold text-slate-200 cursor-pointer"
                  style={{ minHeight: '42px' }}
                >
                  <Download className="w-4 h-4 text-amber-400" />
                  <span>Download Transparent Trace Template</span>
                </button>

                {exportError && (
                  <div className="flex items-start justify-between gap-2 bg-red-950/60 border border-red-500/40 rounded-xl p-3 text-[11px] text-red-200">
                    <span>{exportError}</span>
                    <button type="button" onClick={onDismissExportError} className="p-0.5 text-red-300">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </>
            )}

            {/* VIEW / STAGE SHEET */}
            {activeSheet === 'view' && (
              <>
                <div className="space-y-2">
                  <span className="text-xs font-semibold text-slate-300 block">Stage Background</span>
                  <div className="grid grid-cols-4 gap-2">
                    {([
                      { id: 'dark', label: 'Black', style: { backgroundColor: '#0c0c0f' } },
                      {
                        id: 'grid-dark',
                        label: 'Dark Grid',
                        style: {
                          backgroundImage:
                            'conic-gradient(#1e293b 0.25turn, #0f172a 0.25turn 0.5turn, #1e293b 0.5turn 0.75turn, #0f172a 0.75turn)',
                          backgroundSize: '8px 8px',
                        },
                      },
                      {
                        id: 'grid-light',
                        label: 'Light Grid',
                        style: {
                          backgroundImage:
                            'conic-gradient(#cbd5e1 0.25turn, #f1f5f9 0.25turn 0.5turn, #cbd5e1 0.5turn 0.75turn, #f1f5f9 0.75turn)',
                          backgroundSize: '8px 8px',
                        },
                      },
                      { id: 'gray', label: 'Mid Gray', style: { backgroundColor: '#64748b' } },
                    ] as const).map((bg) => (
                      <button
                        key={bg.id}
                        type="button"
                        onClick={() => setPreviewBg(bg.id)}
                        className={`flex flex-col items-center gap-1.5 p-2 rounded-xl border cursor-pointer ${
                          previewBg === bg.id
                            ? 'border-amber-400 bg-amber-500/15'
                            : 'border-white/10 bg-white/[0.04]'
                        }`}
                      >
                        <span className="w-8 h-8 rounded-lg border border-white/20 block" style={bg.style} />
                        <span className="text-[10px] font-semibold text-slate-200">{bg.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={handleZoomReset}
                    className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-white/[0.08] text-xs font-semibold text-slate-200 cursor-pointer"
                    style={{ minHeight: '44px' }}
                  >
                    <RotateCcw className="w-4 h-4 text-amber-400" />
                    <span>Reset Zoom ({zoom.toFixed(1)}×)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (currentTraceSetup) onOpenTrace(currentTraceSetup);
                    }}
                    className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-amber-500 text-xs font-bold text-slate-950 cursor-pointer"
                    style={{ minHeight: '44px' }}
                  >
                    <Camera className="w-4 h-4" />
                    <span>Trace Camera</span>
                  </button>
                </div>
              </>
            )}

            {/* STUDIO MENU SHEET */}
            {activeSheet === 'menu' && (
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => {
                    setActiveSheet(null);
                    onOpenProjects();
                  }}
                  className="w-full flex items-center gap-3 px-4 py-3 rounded-xl bg-white/[0.06] text-xs font-semibold text-slate-100 cursor-pointer"
                  style={{ minHeight: '48px' }}
                >
                  <FolderOpen className="w-4 h-4 text-amber-400" />
                  <span>Save / Manage Projects</span>
                </button>
                {onOpenAdvancedAr && (
                  <button
                    type="button"
                    onClick={() => {
                      setActiveSheet(null);
                      onOpenAdvancedAr();
                    }}
                    className="w-full flex items-center gap-3 px-4 py-3 rounded-xl bg-white/[0.06] text-xs font-semibold text-slate-100 cursor-pointer"
                    style={{ minHeight: '48px' }}
                  >
                    <Scan className="w-4 h-4 text-amber-400" />
                    <span>Advanced AR Registration Setup</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setActiveSheet(null);
                    onOpenPaletteManager();
                  }}
                  className="w-full flex items-center gap-3 px-4 py-3 rounded-xl bg-white/[0.06] text-xs font-semibold text-slate-100 cursor-pointer"
                  style={{ minHeight: '48px' }}
                >
                  <PaletteIcon className="w-4 h-4 text-amber-400" />
                  <span>Manage Custom Palettes</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveSheet(null);
                    onBackToUpload();
                  }}
                  className="w-full flex items-center gap-3 px-4 py-3 rounded-xl bg-white/[0.06] text-xs font-semibold text-slate-100 cursor-pointer"
                  style={{ minHeight: '48px' }}
                >
                  <UploadIcon className="w-4 h-4 text-amber-400" />
                  <span>Upload Different Reference</span>
                </button>
                {user ? (
                  <button
                    type="button"
                    onClick={onLogout}
                    className="w-full flex items-center justify-between px-4 py-3 rounded-xl bg-white/[0.06] text-xs font-semibold text-red-300 cursor-pointer"
                    style={{ minHeight: '48px' }}
                  >
                    <span className="flex items-center gap-2.5 truncate">
                      <UserIcon className="w-4 h-4 text-slate-400 shrink-0" />
                      <span className="truncate">{user.displayName || user.email}</span>
                    </span>
                    <span className="flex items-center gap-1 shrink-0">
                      <LogOut className="w-4 h-4" />
                      Sign Out
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onLogin}
                    className="w-full flex items-center gap-3 px-4 py-3 rounded-xl bg-amber-500 text-xs font-bold text-slate-950 cursor-pointer"
                    style={{ minHeight: '48px' }}
                  >
                    <LogIn className="w-4 h-4" />
                    <span>Sign In for Cloud Sync</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </section>
      )}

      {/* PicsArt-Style Horizontally Scrollable Bottom Tool Dock */}
      <nav
        aria-label="Mobile studio tools"
        className="shrink-0 bg-[#121216] border-t border-white/[0.08] z-50"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className="flex items-center overflow-x-auto no-scrollbar h-16 px-1">
          {dockItems.map((item) => {
            const isActive = item.id !== 'trace' && activeSheet === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  if (item.id === 'trace') {
                    if (currentTraceSetup) onOpenTrace(currentTraceSetup);
                    return;
                  }
                  if (item.id) toggleSheet(item.id);
                }}
                className={`relative shrink-0 min-w-[66px] h-14 flex flex-col items-center justify-center gap-1 rounded-xl transition-colors cursor-pointer ${
                  isActive ? 'text-amber-400' : 'text-slate-200 active:text-white'
                }`}
              >
                {item.hasDot && (
                  <span className="absolute top-1.5 right-3.5 w-1.5 h-1.5 rounded-full bg-amber-500" />
                )}
                {item.icon}
                <span className="text-[10px] font-semibold tracking-tight whitespace-nowrap leading-none">
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
