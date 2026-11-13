/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from 'react';
import { Layers, Palette as PaletteIcon, HelpCircle, Sliders, Image as ImageIcon, Sparkles, LogIn, LogOut, Cloud, CloudOff, User as UserIcon, FolderOpen, Save, Camera } from 'lucide-react';
import Upload from '../components/Upload';
import Toolbar, { StudioMode } from '../components/Toolbar';
import LayerViewer from '../components/LayerViewer';
import Palette from '../components/Palette';
import Coach from '../components/Coach';
import PaletteManager from '../components/PaletteManager';
import ProjectManager from '../components/ProjectManager';
import TraceMode, { TraceSetup } from '../components/TraceMode';
import { BreakdownProject } from '../types/project';

import { loadImage, resizeImageToCanvas, RGB, LAB, rgbToLab, hexToRgb, labToRgb, rgbToHex } from '../utils/image';
import { samplePixels, kMeansClustering, applyKMeansToCanvas, renderHighResBreakdownCanvas } from '../utils/kmeans';
import { generateSobelOutline, generateValueBreakdown } from '../utils/edge';
import { UnifiedPalette } from '../types/palette';
import { User, onAuthStateChanged } from 'firebase/auth';
import {
  auth,
  loginWithGoogle,
  logoutUser,
  savePaletteToFirestore,
  deletePaletteFromFirestore,
  subscribeToUserPalettes,
  saveProjectToFirestore,
  deleteProjectFromFirestore,
  subscribeToUserProjects
} from '../lib/firebase';

// Pre-defined high-quality demo references
const DEMO_REFERENCES = [
  {
    name: 'Sunset Lake',
    url: 'https://images.unsplash.com/photo-1506744038136-46273834b3fb?w=600&auto=format&fit=crop&q=80',
    desc: 'Deep warm reds, oranges, and cooler blue shadows.',
  },
  {
    name: 'Still Life Fruit',
    url: 'https://images.unsplash.com/photo-1560806887-1e4cd0b6cbd6?w=600&auto=format&fit=crop&q=80',
    desc: 'Rich crimson, apples, high contrast shadows.',
  },
  {
    name: 'Venice Canal',
    url: 'https://images.unsplash.com/photo-1527631746610-bca00a040d60?w=600&auto=format&fit=crop&q=80',
    desc: 'Complex architectural values, sky, water reflection.',
  },
];

export default function Home() {
  const [originalImage, setOriginalImage] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  
  // Customization controls state
  const [mode, setMode] = useState<StudioMode>('color');
  const [layersCount, setLayersCount] = useState<number>(8);
  const [showOutline, setShowOutline] = useState<boolean>(false);
  const [outlineOpacity, setOutlineOpacity] = useState<number>(0.6);
  const [outlineThreshold, setOutlineThreshold] = useState<number>(40);
  
  // Universal Palette States
  const [customPalettes, setCustomPalettes] = useState<UnifiedPalette[]>([]);
  const [selectedPaletteId, setSelectedPaletteId] = useState<string>('doms-12');
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(true);
  const [showHomePaletteManager, setShowHomePaletteManager] = useState<boolean>(false);

  // Breakdown Projects States
  const [projects, setProjects] = useState<BreakdownProject[]>([]);
  const [showHomeProjectManager, setShowHomeProjectManager] = useState<boolean>(false);
  const [activeProject, setActiveProject] = useState<BreakdownProject | null>(null);

  // Load from localStorage or Firestore based on user status
  useEffect(() => {
    const unsubscribeAuth = onAuthStateChanged(auth, async (u) => {
      setUser(u);
      setAuthLoading(false);
      if (u) {
        // Logged in: Sync any local palettes & projects to Firestore!
        try {
          const savedPalettes = localStorage.getItem('paint_breakdown_custom_palettes');
          if (savedPalettes) {
            const localPalettes: UnifiedPalette[] = JSON.parse(savedPalettes);
            if (localPalettes.length > 0) {
              console.log('Syncing local palettes to Firestore for logged-in user:', u.uid);
              for (const p of localPalettes) {
                await savePaletteToFirestore(u.uid, p);
              }
              // Clear from local storage so we don't keep uploading them on every login
              localStorage.removeItem('paint_breakdown_custom_palettes');
            }
          }
        } catch (err) {
          console.error('Failed to sync local palettes to Firestore:', err);
        }

        try {
          const savedProjects = localStorage.getItem('paint_breakdown_projects');
          if (savedProjects) {
            const localProjects: BreakdownProject[] = JSON.parse(savedProjects);
            if (localProjects.length > 0) {
              console.log('Syncing local projects to Firestore for logged-in user:', u.uid);
              for (const p of localProjects) {
                await saveProjectToFirestore(u.uid, p);
              }
              // Clear from local storage
              localStorage.removeItem('paint_breakdown_projects');
            }
          }
        } catch (err) {
          console.error('Failed to sync local projects to Firestore:', err);
        }
      } else {
        // Logged out: load from localStorage
        try {
          const savedPalettes = localStorage.getItem('paint_breakdown_custom_palettes');
          setCustomPalettes(savedPalettes ? JSON.parse(savedPalettes) : []);
        } catch {
          setCustomPalettes([]);
        }

        try {
          const savedProjects = localStorage.getItem('paint_breakdown_projects');
          setProjects(savedProjects ? JSON.parse(savedProjects) : []);
        } catch {
          setProjects([]);
        }
      }
    });
    return () => unsubscribeAuth();
  }, []);

  // Real-time subscribe to user's palettes if logged in
  useEffect(() => {
    if (!user) return;
    const unsubscribePalettes = subscribeToUserPalettes(user.uid, (palettes) => {
      setCustomPalettes(palettes);
    });
    return () => unsubscribePalettes();
  }, [user]);

  // Real-time subscribe to user's projects if logged in
  useEffect(() => {
    if (!user) return;
    const unsubscribeProjects = subscribeToUserProjects(user.uid, (projs) => {
      setProjects(projs);
    });
    return () => unsubscribeProjects();
  }, [user]);

  // Sync custom palettes to localStorage ONLY if NOT logged in
  useEffect(() => {
    if (!user && customPalettes.length > 0) {
      try {
        localStorage.setItem('paint_breakdown_custom_palettes', JSON.stringify(customPalettes));
      } catch (err) {
        console.warn('Failed to save palettes to localStorage:', err);
      }
    }
  }, [customPalettes, user]);

  // Sync projects to localStorage ONLY if NOT logged in
  useEffect(() => {
    if (!user) {
      try {
        localStorage.setItem('paint_breakdown_projects', JSON.stringify(projects));
      } catch (err) {
        console.warn('Failed to save projects to localStorage:', err);
      }
    }
  }, [projects, user]);

  // Handle addition, modification, or deletion of custom palettes
  const handlePalettesChange = async (updated: UnifiedPalette[]) => {
    // Optimistically update the state so that the UI responds instantly without any lag
    setCustomPalettes(updated);

    if (user) {
      const deleted = customPalettes.filter((p) => !updated.some((up) => up.id === p.id));
      const addedOrUpdated = updated.filter((p) => {
        const existing = customPalettes.find((ep) => ep.id === p.id);
        return !existing || JSON.stringify(existing) !== JSON.stringify(p);
      });

      try {
        for (const p of deleted) {
          await deletePaletteFromFirestore(user.uid, p.id);
        }
        for (const p of addedOrUpdated) {
          await savePaletteToFirestore(user.uid, p);
        }
      } catch (err) {
        console.error('Failed to sync changes with Firestore:', err);
      }
    }
  };

  // Save project (adds or updates)
  const handleSaveProject = async (project: BreakdownProject) => {
    // Optimistically update local project list
    setProjects((prev) => {
      const index = prev.findIndex((p) => p.id === project.id);
      if (index >= 0) {
        const next = [...prev];
        next[index] = project;
        return next;
      } else {
        return [project, ...prev];
      }
    });

    setActiveProject(project);

    if (user) {
      try {
        await saveProjectToFirestore(user.uid, project);
      } catch (err) {
        console.error('Failed to save project to Firestore:', err);
        throw err;
      }
    }
  };

  // Delete project
  const handleDeleteProject = async (projectId: string) => {
    // Optimistically update local project list
    setProjects((prev) => prev.filter((p) => p.id !== projectId));

    if (activeProject?.id === projectId) {
      setActiveProject(null);
    }

    if (user) {
      try {
        await deleteProjectFromFirestore(user.uid, projectId);
      } catch (err) {
        console.error('Failed to delete project from Firestore:', err);
        throw err;
      }
    }
  };

  // Load project settings to active studio states
  const handleLoadProject = (project: BreakdownProject) => {
    setOriginalImage(project.originalImage);
    setMode(project.mode);
    setLayersCount(project.layersCount);
    setShowOutline(project.showOutline);
    setOutlineOpacity(project.outlineOpacity);
    setOutlineThreshold(project.outlineThreshold);
    setSelectedPaletteId(project.selectedPaletteId);
    setActiveProject(project);
    setShowHomeProjectManager(false);
  };
  
  // Tab State
  const [activeTab, setActiveTab] = useState<'studio' | 'coach'>('studio');

  // Trace Mode State and visible image selector helper
  const [activeTraceSetup, setActiveTraceSetup] = useState<TraceSetup | null>(null);
  const [traceSetup, setTraceSetup] = useState<TraceSetup | null>(null);

  // Processed Canvas results State
  const [clusteredCanvasUrl, setClusteredCanvasUrl] = useState<string | null>(null);
  const [valueCanvasUrl, setValueCanvasUrl] = useState<string | null>(null);
  const [outlineUrl, setOutlineUrl] = useState<string | null>(null);
  
  const [colorCentroids, setColorCentroids] = useState<LAB[]>([]);
  const [colorMasks, setColorMasks] = useState<{ centroidIdx: number; maskDataUrl: string; pixelCount: number }[]>([]);
  
  const [valueCentroids, setValueCentroids] = useState<LAB[]>([]);
  const [valueMasks, setValueMasks] = useState<{ levelIdx: number; maskDataUrl: string; pixelCount: number; grayValue: number }[]>([]);

  // Raw/un-overridden cluster centroids computed by K-Means and value breakdown
  const [rawColorCentroids, setRawColorCentroids] = useState<LAB[]>([]);
  const [rawValueCentroids, setRawValueCentroids] = useState<LAB[]>([]);

  // Default color hex values (per-layer) of original posterized image
  const [defaultColorHexes, setDefaultColorHexes] = useState<string[]>([]);
  const [defaultValueHexes, setDefaultValueHexes] = useState<string[]>([]);

  // Current active/overridden layer colors in hex
  const [colorOverrides, setColorOverrides] = useState<string[]>([]);
  const [valueOverrides, setValueOverrides] = useState<string[]>([]);

  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [imageDimensions, setImageDimensions] = useState<{ width: number; height: number } | null>(null);

  // Hidden original image ref for canvas pipeline
  const activeCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // 1. Run K-Means and initial value breakdown when image or count changes (Analysis Phase)
  useEffect(() => {
    if (!originalImage) return;

    let isSubscribed = true;

    const runAnalysis = async () => {
      setIsProcessing(true);
      try {
        const img = await loadImage(originalImage);
        if (!isSubscribed) return;

        setImageDimensions({ width: img.naturalWidth, height: img.naturalHeight });

        // Resize to 500px maximum dimension for ultra-fast, responsive processing
        const canvas = resizeImageToCanvas(img, 500);
        activeCanvasRef.current = canvas;

        // Generate Sobel outline trace contour on-the-fly
        const outlineDataUrl = generateSobelOutline(canvas, outlineThreshold);
        if (isSubscribed) {
          setOutlineUrl(outlineDataUrl);
        }

        // Generate raw value layers
        const valueResult = generateValueBreakdown(canvas, layersCount);
        const valCentroids: LAB[] = valueResult.masks.map((m) => rgbToLab({ r: m.grayValue, g: m.grayValue, b: m.grayValue }));
        const initialValueHexes = valCentroids.map((c) => rgbToHex(labToRgb(c)));

        // Run K-Means clustering (in LAB color space)
        const samples = samplePixels(canvas, 3000);
        const centroids = kMeansClustering(samples, layersCount, 15);
        const initialColorHexes = centroids.map((c) => rgbToHex(labToRgb(c)));

        if (isSubscribed) {
          setRawColorCentroids(centroids);
          setRawValueCentroids(valCentroids);

          setDefaultColorHexes(initialColorHexes);
          setColorOverrides(initialColorHexes);

          setDefaultValueHexes(initialValueHexes);
          setValueOverrides(initialValueHexes);
        }
      } catch (error) {
        console.error('Processing analysis failed:', error);
      } finally {
        if (isSubscribed) {
          setIsProcessing(false);
        }
      }
    };

    runAnalysis();

    return () => {
      isSubscribed = false;
    };
  }, [originalImage, layersCount, outlineThreshold]);

  // 2. Re-render display canvas and masks instantly whenever overrides or raw values change (Rendering Phase)
  useEffect(() => {
    if (!originalImage || !activeCanvasRef.current) return;
    if (rawColorCentroids.length === 0 || rawValueCentroids.length === 0) return;
    if (colorOverrides.length === 0 || valueOverrides.length === 0) return;

    try {
      const canvas = activeCanvasRef.current;

      // Render custom color mode
      const colorOverrideRgb = colorOverrides.map(hexToRgb);
      const kMeansResult = applyKMeansToCanvas(canvas, rawColorCentroids, colorOverrideRgb);
      setClusteredCanvasUrl(kMeansResult.canvas.toDataURL('image/png'));
      setColorCentroids(rawColorCentroids);
      setColorMasks(kMeansResult.masks);

      // Render custom value mode
      const valueOverrideRgb = valueOverrides.map(hexToRgb);
      const valueResult = generateValueBreakdown(canvas, layersCount, valueOverrideRgb);
      setValueCanvasUrl(valueResult.canvas.toDataURL('image/png'));
      setValueCentroids(rawValueCentroids);
      setValueMasks(valueResult.masks);
    } catch (err) {
      console.error('Failed to regenerate layer preview overrides:', err);
    }
  }, [colorOverrides, valueOverrides, rawColorCentroids, rawValueCentroids, originalImage, layersCount]);

  // Handle individual layer override coloring
  const handleChangeOverrideColor = (index: number, hex: string) => {
    if (mode === 'color') {
      setColorOverrides((prev) => {
        const next = [...prev];
        next[index] = hex;
        return next;
      });
    } else {
      setValueOverrides((prev) => {
        const next = [...prev];
        next[index] = hex;
        return next;
      });
    }
  };

  // Match all layer colors to suggestions at once
  const handleMatchAllToSuggestions = (matchedHexes: string[]) => {
    if (mode === 'color') {
      setColorOverrides(matchedHexes);
    } else {
      setValueOverrides(matchedHexes);
    }
  };

  // Reset all layer colors to default posterized references
  const handleResetAllToDefault = () => {
    if (mode === 'color') {
      setColorOverrides([...defaultColorHexes]);
    } else {
      setValueOverrides([...defaultValueHexes]);
    }
  };

  // Reset a single layer's color back to its original default posterized value
  const handleResetSingleToDefault = (index: number) => {
    if (mode === 'color') {
      if (defaultColorHexes[index]) {
        setColorOverrides((prev) => {
          const next = [...prev];
          next[index] = defaultColorHexes[index];
          return next;
        });
      }
    } else {
      if (defaultValueHexes[index]) {
        setValueOverrides((prev) => {
          const next = [...prev];
          next[index] = defaultValueHexes[index];
          return next;
        });
      }
    }
  };

  // Handle demo clicks
  const handleLoadDemo = async (url: string) => {
    setIsProcessing(true);
    setOriginalImage(url);
    setActiveIndex(null);
    setActiveProject(null);
  };

  // Trigger high-quality composition download based on the active preview settings
  const handleDownloadCurrent = async () => {
    const triggerBlobDownload = (blob: Blob, filename: string) => {
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    };

    if (!activeTraceSetup) {
      // Fallback to basic download if setup metadata is not ready
      const activeMaskUrl =
        mode === 'color'
          ? activeIndex !== null && colorMasks[activeIndex]
            ? colorMasks[activeIndex].maskDataUrl
            : clusteredCanvasUrl
          : activeIndex !== null && valueMasks[activeIndex]
            ? valueMasks[activeIndex].maskDataUrl
            : valueCanvasUrl;

      if (!activeMaskUrl) return;

      const link = document.createElement('a');
      link.href = activeMaskUrl;
      link.download = `paint-breakdown-${mode}-layer-${activeIndex !== null ? activeIndex + 1 : 'all'}.png`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      return;
    }

    try {
      const resolvedViewType =
        activeTraceSetup.viewType ||
        (activeTraceSetup.imageUrls?.[0] === originalImage ? 'original' : 'breakdown');
      const hasOutline = Boolean(activeTraceSetup.showOutline && activeTraceSetup.outlineUrl);
      const hasGrid = Boolean(activeTraceSetup.grid && activeTraceSetup.grid.showGrid);

      // If viewing the original image with no overlays, download the exact uploaded file untouched
      if (resolvedViewType === 'original' && !hasOutline && !hasGrid && originalImage) {
        const res = await fetch(originalImage);
        const blob = await res.blob();
        const mime = blob.type || 'image/png';
        const ext = mime === 'image/jpeg' ? 'jpg' : (mime.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '');
        triggerBlobDownload(blob, `paint-breakdown-original.${ext}`);
        return;
      }

      // 1. Determine target output dimensions (original image resolution to avoid losing quality)
      const origImg = originalImage ? await loadImage(originalImage) : null;
      const targetWidth = origImg?.naturalWidth || imageDimensions?.width || 1000;
      const targetHeight = origImg?.naturalHeight || imageDimensions?.height || 1000;

      // Create an offline high-quality canvas at exact original resolution
      const exportCanvas = document.createElement('canvas');
      exportCanvas.width = targetWidth;
      exportCanvas.height = targetHeight;
      const ctx = exportCanvas.getContext('2d');
      if (!ctx) return;

      // 2. Render base layer at full original resolution
      if (resolvedViewType === 'original' && origImg) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(origImg, 0, 0, targetWidth, targetHeight);
      } else if (
        origImg &&
        ((mode === 'color' && rawColorCentroids.length > 0) ||
          (mode === 'value' && layersCount > 0))
      ) {
        const activeCentroidsList = mode === 'color' ? rawColorCentroids : rawValueCentroids;
        const activeOverrideHexes = mode === 'color' ? colorOverrides : valueOverrides;
        const overrideRgbColors = activeOverrideHexes.map(hexToRgb);
        const layerState = activeTraceSetup.layers;

        let filterMode: 'all' | 'solo' | 'buildup' = 'all';
        let visibleCount = activeCentroidsList.length || layersCount;
        if (resolvedViewType === 'layers' && layerState) {
          if (layerState.isSoloMode && layerState.activeIndex !== null) {
            filterMode = 'solo';
          } else {
            filterMode = 'buildup';
            const totalLayers = layerState.masks.length || layersCount;
            visibleCount = Math.max(1, Math.round((layerState.timelineProgress / 100) * totalLayers));
          }
        }

        const highResLayerCanvas = renderHighResBreakdownCanvas(origImg, targetWidth, targetHeight, {
          mode,
          centroids: activeCentroidsList,
          layersCount,
          overrideRgbColors,
          filterMode,
          activeIndex: layerState?.activeIndex ?? null,
          visibleCount,
        });
        ctx.drawImage(highResLayerCanvas, 0, 0, targetWidth, targetHeight);
      } else if (activeTraceSetup.imageUrls && activeTraceSetup.imageUrls.length > 0) {
        const loadedBaseImages = await Promise.all(
          activeTraceSetup.imageUrls.map((url) => loadImage(url))
        );
        ctx.imageSmoothingEnabled = false;
        for (const img of loadedBaseImages) {
          ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
        }
      }

      // 3. Draw the Outline trace overlay if enabled and available
      if (hasOutline && activeTraceSetup.outlineUrl) {
        const outlineImg = await loadImage(activeTraceSetup.outlineUrl);
        ctx.save();
        ctx.globalAlpha = activeTraceSetup.outlineOpacity ?? 0.6;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(outlineImg, 0, 0, targetWidth, targetHeight);
        ctx.restore();
      }

      // 4. Draw the Reference Grid if enabled
      if (activeTraceSetup.grid && activeTraceSetup.grid.showGrid) {
        const grid = activeTraceSetup.grid;
        const cols = grid.gridCols;
        const cellSize = targetWidth / cols;
        const rows = Math.ceil(targetHeight / cellSize);

        // Calculate proportional scale from display width to high-quality export width
        const rScale = grid.dimensions.width > 0 ? targetWidth / grid.dimensions.width : 1;
        const thickness = Math.max(0.1, grid.gridThickness * rScale);

        ctx.save();
        ctx.strokeStyle = grid.gridColor;
        ctx.globalAlpha = grid.gridOpacity;
        ctx.lineWidth = thickness;

        // Draw Vertical Grid Lines
        for (let i = 1; i < cols; i++) {
          const x = i * cellSize;
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x, targetHeight);
          ctx.stroke();
        }

        // Draw Horizontal Grid Lines
        for (let j = 1; j < rows; j++) {
          const y = j * cellSize;
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(targetWidth, y);
          ctx.stroke();
        }

        // Draw Outer Border
        ctx.beginPath();
        ctx.rect(0, 0, targetWidth, targetHeight);
        ctx.lineWidth = Math.max(1.5, thickness * 1.2);
        ctx.stroke();

        // Draw Coordinate Labels (Top, Bottom, Left, Right)
        const radius = 8 * rScale;
        ctx.font = `bold ${Math.round(9 * rScale)}px monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        const getRowLabel = (index: number) => {
          if (grid.gridLabelStyle === 'numbers') {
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

        // Draw Top Labels
        if (grid.showTopLabels) {
          for (let i = 0; i < cols; i++) {
            const x = (i + 0.5) * cellSize;
            const y = 14 * rScale;
            if (x > targetWidth) continue;

            ctx.beginPath();
            ctx.arc(x, y, radius, 0, 2 * Math.PI);
            ctx.fillStyle = '#0f172a';
            ctx.globalAlpha = 0.8 * grid.gridOpacity;
            ctx.fill();

            ctx.strokeStyle = grid.gridColor;
            ctx.lineWidth = Math.max(1, rScale);
            ctx.globalAlpha = grid.gridOpacity;
            ctx.stroke();

            ctx.fillStyle = '#ffffff';
            ctx.globalAlpha = 1.0;
            ctx.fillText((i + 1).toString(), x, y);
          }
        }

        // Draw Bottom Labels
        if (grid.showBottomLabels) {
          for (let i = 0; i < cols; i++) {
            const x = (i + 0.5) * cellSize;
            const y = targetHeight - 14 * rScale;
            if (x > targetWidth) continue;

            ctx.beginPath();
            ctx.arc(x, y, radius, 0, 2 * Math.PI);
            ctx.fillStyle = '#0f172a';
            ctx.globalAlpha = 0.8 * grid.gridOpacity;
            ctx.fill();

            ctx.strokeStyle = grid.gridColor;
            ctx.lineWidth = Math.max(1, rScale);
            ctx.globalAlpha = grid.gridOpacity;
            ctx.stroke();

            ctx.fillStyle = '#ffffff';
            ctx.globalAlpha = 1.0;
            ctx.fillText((i + 1).toString(), x, y);
          }
        }

        // Draw Left Labels
        if (grid.showLeftLabels) {
          for (let j = 0; j < rows; j++) {
            const x = 14 * rScale;
            const y = (j + 0.5) * cellSize;
            if (y > targetHeight) continue;

            ctx.beginPath();
            ctx.arc(x, y, radius, 0, 2 * Math.PI);
            ctx.fillStyle = '#0f172a';
            ctx.globalAlpha = 0.8 * grid.gridOpacity;
            ctx.fill();

            ctx.strokeStyle = grid.gridColor;
            ctx.lineWidth = Math.max(1, rScale);
            ctx.globalAlpha = grid.gridOpacity;
            ctx.stroke();

            ctx.fillStyle = '#ffffff';
            ctx.globalAlpha = 1.0;
            ctx.fillText(getRowLabel(j), x, y);
          }
        }

        // Draw Right Labels
        if (grid.showRightLabels) {
          for (let j = 0; j < rows; j++) {
            const x = targetWidth - 14 * rScale;
            const y = (j + 0.5) * cellSize;
            if (y > targetHeight) continue;

            ctx.beginPath();
            ctx.arc(x, y, radius, 0, 2 * Math.PI);
            ctx.fillStyle = '#0f172a';
            ctx.globalAlpha = 0.8 * grid.gridOpacity;
            ctx.fill();

            ctx.strokeStyle = grid.gridColor;
            ctx.lineWidth = Math.max(1, rScale);
            ctx.globalAlpha = grid.gridOpacity;
            ctx.stroke();

            ctx.fillStyle = '#ffffff';
            ctx.globalAlpha = 1.0;
            ctx.fillText(getRowLabel(j), x, y);
          }
        }

        // Draw Diagonal guide lines inside each cell if enabled
        const diagMode = grid.diagonalMode || 'square';
        if (grid.showDiagonalLeftRight) {
          ctx.save();
          ctx.strokeStyle = grid.gridColor;
          ctx.globalAlpha = grid.gridOpacity;
          ctx.lineWidth = thickness;
          for (let c = 0; c < cols; c++) {
            for (let r = 0; r < rows; r++) {
              const x0 = c * cellSize;
              const y0 = r * cellSize;
              if (x0 >= targetWidth || y0 >= targetHeight) continue;

              const x1 = x0;
              const y1 = y0;
              let x2: number;
              let y2: number;

              if (diagMode === 'fit-cell') {
                x2 = Math.min((c + 1) * cellSize, targetWidth);
                y2 = Math.min((r + 1) * cellSize, targetHeight);
              } else {
                const tMax = Math.min(cellSize, targetWidth - x0, targetHeight - y0);
                if (tMax <= 0) continue;
                x2 = x0 + tMax;
                y2 = y0 + tMax;
              }

              ctx.beginPath();
              ctx.moveTo(x1, y1);
              ctx.lineTo(x2, y2);
              ctx.stroke();
            }
          }
          ctx.restore();
        }
        if (grid.showDiagonalRightLeft) {
          ctx.save();
          ctx.strokeStyle = grid.gridColor;
          ctx.globalAlpha = grid.gridOpacity;
          ctx.lineWidth = thickness;
          for (let c = 0; c < cols; c++) {
            for (let r = 0; r < rows; r++) {
              const x0 = c * cellSize;
              const y0 = r * cellSize;
              if (x0 >= targetWidth || y0 >= targetHeight) continue;

              let x1: number;
              let y1: number;
              let x2: number;
              let y2: number;

              if (diagMode === 'fit-cell') {
                x1 = Math.min((c + 1) * cellSize, targetWidth);
                y1 = y0;
                x2 = x0;
                y2 = Math.min((r + 1) * cellSize, targetHeight);
              } else {
                const tMin = Math.max(0, (x0 + cellSize) - targetWidth);
                const tMax = Math.min(cellSize, x0 + cellSize, targetHeight - y0);
                if (tMax <= tMin) continue;
                x1 = x0 + cellSize - tMin;
                y1 = y0 + tMin;
                x2 = x0 + cellSize - tMax;
                y2 = y0 + tMax;
              }

              ctx.beginPath();
              ctx.moveTo(x1, y1);
              ctx.lineTo(x2, y2);
              ctx.stroke();
            }
          }
          ctx.restore();
        }

        ctx.restore();
      }

      // 5. Trigger download of composite image with descriptive name
      let labelType = 'composite';
      if (resolvedViewType === 'original') {
        labelType = 'original';
      } else if (resolvedViewType === 'layers' && activeTraceSetup.layers) {
        const { isSoloMode, activeIndex } = activeTraceSetup.layers;
        if (isSoloMode && activeIndex !== null) {
          labelType = `layer-${activeIndex + 1}-solo`;
        } else {
          labelType = `layers-buildup`;
        }
      } else {
        labelType = 'posterized';
      }

      const hasGridStr = hasGrid ? '-grid' : '';
      const hasOutlineStr = hasOutline ? '-outline' : '';
      const filename = `paint-breakdown-${labelType}${hasGridStr}${hasOutlineStr}-highres.png`;

      const blob = await new Promise<Blob | null>((resolve) =>
        exportCanvas.toBlob((b) => resolve(b), 'image/png')
      );
      if (blob) {
        triggerBlobDownload(blob, filename);
      } else {
        const dataUrl = exportCanvas.toDataURL('image/png');
        const link = document.createElement('a');
        link.href = dataUrl;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      }

    } catch (err) {
      console.error('Failed to export high-quality composition:', err);
      // Fallback
      if (activeTraceSetup.imageUrls && activeTraceSetup.imageUrls[0]) {
        const link = document.createElement('a');
        link.href = activeTraceSetup.imageUrls[0];
        link.download = `paint-breakdown-fallback.png`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      }
    }
  };

  // Trigger outline template file download
  const handleDownloadOutline = () => {
    if (!outlineUrl) return;

    const link = document.createElement('a');
    link.href = outlineUrl;
    link.download = `paint-breakdown-outline-template.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Active representations
  const activeCentroids = mode === 'color' ? colorCentroids : valueCentroids;
  const activeMasksMap = mode === 'color' ? colorMasks : valueMasks;

  if (traceSetup) {
    return <TraceMode setup={traceSetup} onClose={() => setTraceSetup(null)} />;
  }

  return (
    <div id="paint-breakdown-studio-page" className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans select-none antialiased selection:bg-amber-500/25">
      {/* Visual Navigation Header */}
      <header className="bg-slate-900 border-b border-slate-800 py-3 px-4 sm:px-6 shadow-md shrink-0">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Layers className="w-5 h-5 text-amber-500" />
            <div>
              <h1 className="text-xs sm:text-sm font-black tracking-tight text-slate-100 uppercase">Paint Breakdown</h1>
            </div>
          </div>
          
          <div className="flex items-center gap-2 sm:gap-3">
            {/* Project Gallery Trigger */}
            <button
              onClick={() => setShowHomeProjectManager(true)}
              className="flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-950 hover:bg-slate-850 text-amber-400 hover:text-amber-300 font-bold border border-slate-800 rounded-xl text-xs transition duration-200 cursor-pointer"
              style={{ minHeight: '34px' }}
              title="Open saved projects and breakdowns"
            >
              <FolderOpen className="w-4 h-4 text-amber-500" />
              <span className="hidden sm:inline">Projects</span>
            </button>

            {/* Palette Manager Trigger */}
            <button
              onClick={() => setShowHomePaletteManager(true)}
              className="flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-950 hover:bg-slate-850 text-amber-400 hover:text-amber-300 font-bold border border-slate-800 rounded-xl text-xs transition duration-200 cursor-pointer"
              style={{ minHeight: '34px' }}
            >
              <PaletteIcon className="w-4 h-4 text-amber-500" />
              <span className="hidden sm:inline">Palettes</span>
            </button>

            {/* Connection status (Simple dot indicator with tooltip) */}
            <div className="flex items-center p-1" title={user ? 'Cloud Sync Active' : 'Local Workspace (Local Storage)'}>
              <span className="flex h-2 w-2 relative">
                <span className={`animate-ping absolute inline-flex h-full w-full rounded-full ${user ? 'bg-emerald-400' : 'bg-amber-400'} opacity-75`}></span>
                <span className={`relative inline-flex rounded-full h-2 w-2 ${user ? 'bg-emerald-500' : 'bg-amber-500'}`}></span>
              </span>
            </div>

            {/* User Login/Profile */}
            {authLoading ? (
              <div className="h-8 w-8 bg-slate-850/50 animate-pulse rounded-full border border-slate-800" />
            ) : user ? (
              <div className="flex items-center gap-2">
                {user.photoURL ? (
                  <img
                    src={user.photoURL}
                    alt={user.displayName || 'User'}
                    className="w-7 h-7 rounded-full border border-amber-500/20"
                    referrerPolicy="no-referrer"
                    title={`${user.displayName || 'Artist Profile'} (${user.email})`}
                  />
                ) : (
                  <div 
                    className="w-7 h-7 bg-amber-500/20 text-amber-400 border border-amber-500/30 rounded-full flex items-center justify-center text-[10px] font-black uppercase"
                    title={`${user.displayName || 'Artist Profile'} (${user.email})`}
                  >
                    {user.displayName ? user.displayName.charAt(0) : <UserIcon className="w-3.5 h-3.5" />}
                  </div>
                )}
                <button
                  onClick={logoutUser}
                  className="p-1.5 bg-slate-950 hover:bg-red-950/30 hover:text-red-400 text-slate-400 hover:border-red-900/40 rounded-xl border border-slate-800 transition cursor-pointer"
                  title="Sign Out"
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <button
                onClick={loginWithGoogle}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black rounded-xl text-xs transition duration-250 border border-amber-500/15 cursor-pointer"
                style={{ minHeight: '34px' }}
              >
                <LogIn className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Sign In</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Core Layout */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 lg:p-8 space-y-8">
        {/* Upload Reference Section (Hidden if image is loaded to maximize screen density) */}
        {!originalImage && (
          <div className="max-w-2xl mx-auto space-y-6 pt-8 animate-fadeIn">
            <div className="text-center space-y-3">
              <h2 className="text-2xl font-extrabold tracking-tight text-slate-100 sm:text-3xl">
                Ready to break down your painting project?
              </h2>
              <p className="text-sm text-slate-400 max-w-lg mx-auto leading-relaxed">
                Our algorithm translates light and texture into human-friendly layers, so you can paint step-by-step from deep underpaintings to ultimate highlights.
              </p>
            </div>

            <Upload
              onImageSelected={(dataUrl) => {
                setOriginalImage(dataUrl);
                setActiveIndex(null);
                setActiveProject(null);
              }}
            />

            {/* Pre-made demo click cards */}
            <div className="space-y-3 pt-4">
              <p className="text-xs font-bold text-slate-400 uppercase tracking-wider text-center">
                Or pick a classic reference to test instantly
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {DEMO_REFERENCES.map((demo, idx) => (
                  <button
                    key={idx}
                    onClick={() => handleLoadDemo(demo.url)}
                    className="group relative flex items-start gap-3 bg-slate-900 border border-slate-850 hover:border-slate-700 rounded-xl p-3 text-left transition duration-200"
                    style={{ minHeight: '44px' }}
                  >
                    <div className="h-10 w-10 shrink-0 rounded overflow-hidden bg-slate-950">
                      <img src={demo.url} alt={demo.name} className="h-full w-full object-cover group-hover:scale-105 transition" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-slate-200">{demo.name}</h4>
                      <p className="text-[10px] text-slate-400 line-clamp-1 mt-0.5">{demo.desc}</p>
                    </div>
                  </button>
                ))}
              </div>
            </div>

            {/* Palette Manager Quick Access Card */}
            <div className="bg-gradient-to-r from-slate-900 via-slate-900 to-slate-950 border border-slate-800 rounded-2xl p-6 flex flex-col sm:flex-row items-center justify-between gap-6 shadow-2xl mt-8">
              <div className="space-y-1.5 text-center sm:text-left">
                <h3 className="text-sm font-bold text-slate-100 flex items-center justify-center sm:justify-start gap-2">
                  <PaletteIcon className="w-4.5 h-4.5 text-amber-500 animate-pulse" />
                  Universal Palette System
                </h3>
                <p className="text-xs text-slate-400 max-w-md leading-relaxed">
                  Configure custom physical media palettes, extract color swatches from photos, import JSON palette templates, or sync securely across devices.
                </p>
              </div>
              <button
                onClick={() => setShowHomePaletteManager(true)}
                className="w-full sm:w-auto px-5 py-2.5 bg-slate-900 hover:bg-slate-850 text-amber-400 hover:text-amber-300 font-bold border border-slate-800 rounded-xl text-xs transition duration-200 flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
                style={{ minHeight: '40px' }}
              >
                <Sparkles className="w-3.5 h-3.5" />
                Manage Palettes
              </button>
            </div>
          </div>
        )}

        {/* Studio Active Workspace */}
        {originalImage && (
          <div className="space-y-8 animate-fadeIn">
            {/* Quick Actions Bar */}
            <div className="flex flex-col sm:flex-row items-center justify-between gap-4 bg-slate-900 border border-slate-800 rounded-xl px-6 py-3 shadow-md">
              <div className="flex items-center gap-3">
                <div className="p-1 bg-slate-950 rounded-full">
                  <span className="w-5 h-5 flex items-center justify-center text-xs font-bold text-slate-400">#</span>
                </div>
                <span className="text-xs text-slate-400 font-semibold">
                  Analyzing current workspace: <span className="text-amber-400 font-bold">Painting Guide</span>
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => {
                    if (activeTraceSetup) {
                      setTraceSetup(activeTraceSetup);
                    } else if (originalImage) {
                      setTraceSetup({
                        imageUrls: [originalImage],
                        originalImageUrl: originalImage,
                        grid: null,
                      });
                    }
                  }}
                  className="flex items-center gap-1.5 text-xs font-black text-slate-950 bg-amber-500 hover:bg-amber-400 px-4 py-2 rounded-lg transition"
                  style={{ minHeight: '38px' }}
                >
                  <Camera className="w-3.5 h-3.5" />
                  Trace Mode
                </button>
                <button
                  onClick={() => setShowHomeProjectManager(true)}
                  className="flex items-center gap-1.5 text-xs font-bold text-amber-400 hover:text-amber-300 px-4 py-2 bg-slate-950 hover:bg-slate-850 border border-slate-850 rounded-lg transition"
                  style={{ minHeight: '38px' }}
                >
                  <Save className="w-3.5 h-3.5" />
                  Save / Manage Projects
                </button>
                <button
                  onClick={() => {
                    setOriginalImage(null);
                    setActiveIndex(null);
                    setClusteredCanvasUrl(null);
                    setValueCanvasUrl(null);
                    setImageDimensions(null);
                    setActiveProject(null);
                  }}
                  className="text-xs font-bold text-slate-400 hover:text-slate-100 px-4 py-2 bg-slate-950 border border-slate-850 rounded-lg hover:border-slate-700 transition"
                  style={{ minHeight: '38px' }}
                >
                  Upload Different Reference
                </button>
              </div>
            </div>

            {/* Split Panel workspace */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
              {/* Right Column Stage representation (Ordered first on mobile) */}
              <div className="order-1 lg:order-2 lg:col-span-8">
                {activeTab === 'studio' ? (
                  <LayerViewer
                    originalImage={originalImage}
                    clusteredCanvasUrl={clusteredCanvasUrl}
                    valueCanvasUrl={valueCanvasUrl}
                    outlineUrl={outlineUrl}
                    masks={activeMasksMap}
                    mode={mode}
                    showOutline={showOutline}
                    outlineOpacity={outlineOpacity}
                    activeIndex={activeIndex}
                    onSelectIndex={setActiveIndex}
                    imageDimensions={imageDimensions}
                    onOpenTrace={setTraceSetup}
                    onActiveSetupChange={setActiveTraceSetup}
                    onDownloadPreview={handleDownloadCurrent}
                  />
                ) : (
                  <Coach referenceImage={originalImage} />
                )}
              </div>

              {/* Left Column Controls (Ordered second on mobile) */}
              <div className="order-2 lg:order-1 lg:col-span-4 space-y-8">
                <Toolbar
                  mode={mode}
                  onModeChange={(m) => {
                    setMode(m);
                    setActiveIndex(null);
                  }}
                  layersCount={layersCount}
                  onLayersCountChange={setLayersCount}
                  showOutline={showOutline}
                  onToggleOutline={setShowOutline}
                  outlineOpacity={outlineOpacity}
                  onOutlineOpacityChange={setOutlineOpacity}
                  outlineThreshold={outlineThreshold}
                  onOutlineThresholdChange={setOutlineThreshold}
                  onDownloadCurrent={handleDownloadCurrent}
                  onDownloadOutline={handleDownloadOutline}
                  isProcessing={isProcessing}
                  activeTab={activeTab}
                  onTabChange={setActiveTab}
                />

                {activeTab === 'studio' && (
                  <Palette
                    centroids={activeCentroids}
                    activeIndex={activeIndex}
                    onSelectColorIndex={setActiveIndex}
                    selectedPaletteId={selectedPaletteId}
                    onSelectPaletteId={setSelectedPaletteId}
                    customPalettes={customPalettes}
                    onPalettesChange={handlePalettesChange}
                    activeOverrides={mode === 'color' ? colorOverrides : valueOverrides}
                    defaultHexes={mode === 'color' ? defaultColorHexes : defaultValueHexes}
                    onChangeOverrideColor={handleChangeOverrideColor}
                    onMatchAllToSuggestions={handleMatchAllToSuggestions}
                    onResetAllToDefault={handleResetAllToDefault}
                    onResetSingleToDefault={handleResetSingleToDefault}
                  />
                )}
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Visual Workspace footer */}
      <footer className="bg-slate-900 border-t border-slate-800/80 py-5 px-6 shrink-0 mt-auto text-center text-slate-500 text-[11px] font-semibold tracking-wide uppercase">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4">
          <span>Paint Breakdown Studio — Crafted for Easel & Studio Workspace</span>
          <span>© 2026 Google AI Studio Build</span>
        </div>
      </footer>
      {showHomePaletteManager && (
        <PaletteManager
          customPalettes={customPalettes}
          onPalettesChange={handlePalettesChange}
          selectedPaletteId={selectedPaletteId}
          onSelectPalette={setSelectedPaletteId}
          onClose={() => setShowHomePaletteManager(false)}
        />
      )}
      {showHomeProjectManager && (
        <ProjectManager
          user={user}
          projects={projects}
          onSaveProject={handleSaveProject}
          onDeleteProject={handleDeleteProject}
          onLoadProject={handleLoadProject}
          onClose={() => setShowHomeProjectManager(false)}
          activeProject={activeProject}
          currentStudioState={{
            originalImage,
            mode,
            layersCount,
            showOutline,
            outlineOpacity,
            outlineThreshold,
            selectedPaletteId,
          }}
        />
      )}
    </div>
  );
}
