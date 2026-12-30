/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Layers, Palette as PaletteIcon, HelpCircle, Sliders, Image as ImageIcon, Sparkles, LogIn, LogOut, Cloud, CloudOff, User as UserIcon, FolderOpen, Save, Camera, Scan } from 'lucide-react';
import Upload from '../components/Upload';
import Toolbar, { StudioMode, ExportResolution } from '../components/Toolbar';
import { APP_VERSION } from '../version';
import LayerViewer from '../components/LayerViewer';
import MobileStudioEditor from '../components/MobileStudioEditor';
import Palette from '../components/Palette';
import Coach from '../components/Coach';
import PaletteManager from '../components/PaletteManager';
import ProjectManager from '../components/ProjectManager';
import TraceMode, { TraceSetup } from '../components/TraceMode';
import TraceMethodModal, { PreparedArTraceContext } from '../components/TraceMethodModal';
import AdvancedArSetupModal from '../components/ar/AdvancedArSetupModal';
import OverheadCameraScreen from '../components/ar/OverheadCameraScreen';
import { BreakdownProject } from '../types/project';
import { ArRegistrationBoard, ArRegistrationConfig } from '../ar/types';
import { evaluateArTraceReadiness } from '../ar/arTraceReadiness';
import {
  resolveActiveCameraOwner,
  resolveTraceSetupReferenceImage,
} from '../ar/arTraceSession';
import {
  doesLockMatchScope,
  type LockedAlignmentSnapshot,
} from '../ar/arTraceLock';
import {
  AtomicBoardRequest,
  createLocalArBoardAtomic,
  deleteLocalArBoardSafe,
  isValidArBoardRecord,
  readLocalArBoards,
  saveExistingLocalArBoardSafe,
  saveMigratedLocalArBoardAtomic,
} from '../ar/allocation';

import { loadImage, resizeImageToCanvas, compressBase64Image, LAB, rgbToLab, hexToRgb, labToRgb, rgbToHex } from '../utils/image';
import { renderHighResBreakdownCanvas } from '../utils/kmeans';
import { generateSobelOutline } from '../utils/edge';
import {
  applyEdgePreservingSmoothing,
  sampleWeightedPixels,
  kMeansClusteringWeighted,
  computeColorLabelMap,
  computeValueLabelMap,
  refineLabelMap,
} from '../utils/posterize';
import {
  VectorBreakdown,
  traceLabelMapToVectorLayers,
  buildLayeredSvgString,
  buildSingleLayerSvgDataUrl,
  computeScaledDimensions,
  renderSvgToCanvas,
} from '../utils/vectorize';
import {
  AIPosterizeGuidance,
  DEFAULT_POSTERIZE_SETTINGS,
  POSTERIZE_PRESETS,
  PosterizePresetId,
  PosterizeSettings,
} from '../types/posterize';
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
  subscribeToUserProjects,
  saveArBoardToFirestore,
  createArBoardAtomicInFirestore,
  saveMigratedArBoardAtomicInFirestore,
  deleteArBoardSafelyFromFirestore,
  subscribeToUserArBoards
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
  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 1023px)').matches : false
  );

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1023px)');
    const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    setIsMobile(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  
  // Customization controls state
  const [mode, setMode] = useState<StudioMode>('color');
  const [layersCount, setLayersCount] = useState<number>(8);
  const [posterizeSettings, setPosterizeSettings] = useState<PosterizeSettings>(DEFAULT_POSTERIZE_SETTINGS);
  const [aiGuidance, setAiGuidance] = useState<AIPosterizeGuidance | null>(null);
  const [isAiAnalyzing, setIsAiAnalyzing] = useState<boolean>(false);
  const [aiError, setAiError] = useState<string | null>(null);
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
  const [arBoards, setArBoards] = useState<ArRegistrationBoard[]>([]);
  const [localArLoaded, setLocalArLoaded] = useState<boolean>(false);
  const [cloudArLoaded, setCloudArLoaded] = useState<boolean>(false);
  const [arBoardsLoadError, setArBoardsLoadError] = useState<string | null>(null);
  const [showHomeProjectManager, setShowHomeProjectManager] = useState<boolean>(false);
  const [activeProject, setActiveProject] = useState<BreakdownProject | null>(null);
  const [showAdvancedArSetup, setShowAdvancedArSetup] = useState<boolean>(false);
  const [arTargetProject, setArTargetProject] = useState<BreakdownProject | null>(null);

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

        try {
          const localBoards = readLocalArBoards(localStorage);
          if (localBoards.length > 0) {
            console.log('Syncing local AR boards to Firestore for logged-in user:', u.uid);
            for (const b of localBoards) {
              await saveMigratedArBoardAtomicInFirestore(u.uid, b);
            }
            localStorage.removeItem('paint_breakdown_ar_boards');
          }
        } catch (err) {
          console.error('Failed to sync local AR boards to Firestore:', err);
        }
        setLocalArLoaded(false);
        setCloudArLoaded(false);
        setArBoardsLoadError(null);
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

        setArBoards(readLocalArBoards(localStorage));
        setLocalArLoaded(true);
        setCloudArLoaded(false);
        setArBoardsLoadError(null);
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

  // Real-time subscribe to user's reusable AR boards if logged in
  useEffect(() => {
    if (!user) return;
    setCloudArLoaded(false);
    setArBoardsLoadError(null);
    const unsubscribeBoards = subscribeToUserArBoards(
      user.uid,
      (boards) => {
        setArBoards(boards);
        setArBoardsLoadError(null);
        setCloudArLoaded(true);
      },
      (error) => {
        setArBoardsLoadError(error.message || 'Failed to sync AR registration boards.');
        setCloudArLoaded(true);
      }
    );
    return () => unsubscribeBoards();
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

  // Sync reusable AR boards to localStorage ONLY when logged out AND initial load finished
  // (avoids overwriting persisted boards with [] on initial mount before auth resolves)
  useEffect(() => {
    if (!user && localArLoaded) {
      try {
        localStorage.setItem('paint_breakdown_ar_boards', JSON.stringify(arBoards));
      } catch (err) {
        console.warn('Failed to save AR boards to localStorage:', err);
      }
    }
  }, [arBoards, user, localArLoaded]);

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

  // Save Advanced AR project calibration — commits persistence BEFORE updating React state
  // so failed Firestore/localStorage writes never leave falsely saved UI state.
  const handleSaveArProject = async (project: BreakdownProject) => {
    if (user) {
      try {
        await saveProjectToFirestore(user.uid, project);
      } catch (err) {
        console.error('Failed to save Advanced AR registration to Firestore:', err);
        throw err;
      }
    } else {
      const nextProjects = (() => {
        const index = projects.findIndex((p) => p.id === project.id);
        if (index >= 0) {
          const next = [...projects];
          next[index] = project;
          return next;
        }
        return [project, ...projects];
      })();
      localStorage.setItem('paint_breakdown_projects', JSON.stringify(nextProjects));
    }

    setProjects((prev) => {
      const index = prev.findIndex((p) => p.id === project.id);
      if (index >= 0) {
        const next = [...prev];
        next[index] = project;
        return next;
      }
      return [project, ...prev];
    });

    if (!activeProject || activeProject.id === project.id) {
      setActiveProject(project);
    }
    setArTargetProject(project);
  };

  // Atomically allocate marker IDs and persist a new reusable physical AR board
  const handleCreateArBoard = async (
    request: AtomicBoardRequest
  ): Promise<ArRegistrationBoard> => {
    let created: ArRegistrationBoard;
    if (user) {
      created = await createArBoardAtomicInFirestore(user.uid, request);
    } else {
      const legacyRegistrations = projects
        .map((p) => p.arRegistration)
        .filter((r): r is ArRegistrationConfig => Boolean(r));
      created = await createLocalArBoardAtomic(request, legacyRegistrations, localStorage);
    }

    setArBoards((prev) => {
      if (prev.some((b) => b.boardId === created.boardId)) {
        return prev;
      }
      return [created, ...prev];
    });
    return created;
  };

  // Safely import a migrated legacy Stage 1 board without overwriting existing valid boards
  const handleImportLegacyArBoard = async (
    board: ArRegistrationBoard
  ): Promise<ArRegistrationBoard> => {
    let saved: ArRegistrationBoard;
    if (user) {
      saved = await saveMigratedArBoardAtomicInFirestore(user.uid, board);
    } else {
      saved = await saveMigratedLocalArBoardAtomic(board, localStorage);
    }

    setArBoards((prev) => {
      if (prev.some((b) => b.boardId === saved.boardId)) {
        return prev;
      }
      return [saved, ...prev];
    });
    return saved;
  };

  // Update descriptive metadata of an existing reusable physical AR board.
  // Rejects unknown boards (cannot bypass atomic allocation) and rejects any change
  // to marker IDs, dictionary, coordinates, or physical dimensions.
  const handleSaveArBoard = async (board: ArRegistrationBoard) => {
    if (!isValidArBoardRecord(board)) {
      throw new Error('Cannot save invalid AR registration board data.');
    }

    let saved: ArRegistrationBoard;
    if (user) {
      saved = await saveArBoardToFirestore(user.uid, board);
    } else {
      saved = await saveExistingLocalArBoardSafe(board, localStorage);
    }

    setArBoards((prev) => {
      const idx = prev.findIndex((b) => b.boardId === saved.boardId);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = saved;
        return next;
      }
      return [saved, ...prev];
    });
  };

  // Safely delete an unreferenced reusable AR board (blocks if any project references it)
  const handleDeleteArBoard = async (boardId: string) => {
    if (user) {
      await deleteArBoardSafelyFromFirestore(user.uid, boardId);
    } else {
      await deleteLocalArBoardSafe(boardId, projects, localStorage);
    }

    setArBoards((prev) => prev.filter((b) => b.boardId !== boardId));
  };

  const handleOpenAdvancedArForProject = (project: BreakdownProject | null) => {
    setTraceSetup(null);
    setActiveArTraceContext(null);
    setArTargetProject(project);
    setShowAdvancedArSetup(true);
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
  const [pendingTraceSetup, setPendingTraceSetup] = useState<TraceSetup | null>(null);
  const [activeArTraceContext, setActiveArTraceContext] =
    useState<PreparedArTraceContext | null>(null);
  // Active-session locked AR alignment snapshot (scoped strictly to project/board/calibration).
  // Kept strictly in client session state — no Firestore schema change required.
  const [sessionArTraceLock, setSessionArTraceLock] =
    useState<LockedAlignmentSnapshot | null>(null);
  const [pendingSetupHandover, setPendingSetupHandover] = useState<{
    project: BreakdownProject | null;
  } | null>(null);

  // Strict single-owner camera invariant: AR Trace unmounts & disposes its stream
  // before Advanced AR Setup is allowed to mount.
  useEffect(() => {
    if (!pendingSetupHandover || activeArTraceContext || traceSetup) return;
    setArTargetProject(pendingSetupHandover.project);
    setShowAdvancedArSetup(true);
    setPendingSetupHandover(null);
  }, [pendingSetupHandover, activeArTraceContext, traceSetup]);

  const arBoardsLoading = authLoading || (user ? !cloudArLoaded : !localArLoaded);

  const arTraceReadiness = useMemo(
    () =>
      evaluateArTraceReadiness(activeProject, arBoards, {
        boardsLoading: arBoardsLoading,
        boardsLoadError: arBoardsLoadError,
      }),
    [activeProject, arBoards, arBoardsLoading, arBoardsLoadError]
  );

  const activeCameraOwner = resolveActiveCameraOwner({
    hasStandardTrace: Boolean(traceSetup),
    hasArTrace: Boolean(activeArTraceContext),
    hasAdvancedArSetup: showAdvancedArSetup,
    isHandingOffToSetup: Boolean(pendingSetupHandover),
  });

  const handleRequestOpenTrace = (setup: TraceSetup) => {
    setPendingTraceSetup(setup);
  };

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

  // Vectorized solid-color layers (infinitely zoomable SVG paths) & export settings
  const [colorVectorData, setColorVectorData] = useState<VectorBreakdown | null>(null);
  const [valueVectorData, setValueVectorData] = useState<VectorBreakdown | null>(null);
  const [exportResolution, setExportResolution] = useState<ExportResolution>('original');
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [exportError, setExportError] = useState<string | null>(null);

  // Hidden working canvases for multi-stage CV pipeline
  const activeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const smoothedCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [rawCanvasVersion, setRawCanvasVersion] = useState<number>(0);
  const [smoothedVersion, setSmoothedVersion] = useState<number>(0);

  // Stage 1A: Load image into working canvas when originalImage changes
  useEffect(() => {
    if (!originalImage) return;

    let isSubscribed = true;
    setAiGuidance(null);
    setAiError(null);

    const loadWorkingCanvas = async () => {
      setIsProcessing(true);
      try {
        const img = await loadImage(originalImage);
        if (!isSubscribed) return;

        setImageDimensions({ width: img.naturalWidth, height: img.naturalHeight });

        // Resize to 600px maximum dimension for fast, crisp painterly filtering
        const canvas = resizeImageToCanvas(img, 600);
        activeCanvasRef.current = canvas;
        setRawCanvasVersion((v) => v + 1);
      } catch (error) {
        console.error('Failed to load reference image:', error);
        if (isSubscribed) setIsProcessing(false);
      }
    };

    loadWorkingCanvas();

    return () => {
      isSubscribed = false;
    };
  }, [originalImage]);

  // Stage 1B: Regenerate Sobel outline trace whenever working canvas or threshold changes
  useEffect(() => {
    if (!activeCanvasRef.current || rawCanvasVersion === 0) return;
    try {
      const outlineDataUrl = generateSobelOutline(activeCanvasRef.current, outlineThreshold);
      setOutlineUrl(outlineDataUrl);
    } catch (err) {
      console.error('Failed to generate Sobel outline:', err);
    }
  }, [rawCanvasVersion, outlineThreshold]);

  // Stage 1C: Apply edge-preserving Bilateral / Kuwahara smoothing when working canvas or smoothing changes
  useEffect(() => {
    if (!activeCanvasRef.current || rawCanvasVersion === 0) return;
    try {
      const smoothed = applyEdgePreservingSmoothing(
        activeCanvasRef.current,
        posterizeSettings.smoothing
      );
      smoothedCanvasRef.current = smoothed;
      setSmoothedVersion((v) => v + 1);
    } catch (err) {
      console.error('Failed to apply edge-preserving smoothing:', err);
    }
  }, [rawCanvasVersion, posterizeSettings.smoothing]);

  // Stage 2: Run weighted & AI-seeded K-Means clustering when smoothed canvas, layer count, accentBoost, or AI guidance changes
  useEffect(() => {
    if (!smoothedCanvasRef.current || smoothedVersion === 0) return;

    setIsProcessing(true);
    try {
      const canvas = smoothedCanvasRef.current;

      // Value levels centroids (dark -> light)
      const valCentroids: LAB[] = Array.from({ length: layersCount }, (_, idx) => {
        const grayValue = Math.round((idx / Math.max(1, layersCount - 1)) * 255);
        return rgbToLab({ r: grayValue, g: grayValue, b: grayValue });
      });
      const initialValueHexes = valCentroids.map((c) => rgbToHex(labToRgb(c)));

      // Weighted chromaticity + focal LAB clustering
      const samples = sampleWeightedPixels(
        canvas,
        4500,
        posterizeSettings.accentBoost,
        aiGuidance
      );
      const centroids = kMeansClusteringWeighted(samples, layersCount, 16, aiGuidance);
      const initialColorHexes = centroids.map((c) => rgbToHex(labToRgb(c)));

      setRawColorCentroids(centroids);
      setRawValueCentroids(valCentroids);

      setDefaultColorHexes(initialColorHexes);
      setColorOverrides(initialColorHexes);

      setDefaultValueHexes(initialValueHexes);
      setValueOverrides(initialValueHexes);
    } catch (error) {
      console.error('Processing clustering failed:', error);
    } finally {
      setIsProcessing(false);
    }
  }, [smoothedVersion, layersCount, posterizeSettings.accentBoost, aiGuidance]);

  // Stage 3A: Refine label maps (speckle cleanup) and trace crisp, watertight SVG vector paths
  useEffect(() => {
    if (!originalImage || !smoothedCanvasRef.current || smoothedVersion === 0) return;
    if (rawColorCentroids.length === 0 || rawValueCentroids.length === 0) return;

    try {
      const canvas = smoothedCanvasRef.current;
      const w = canvas.width;
      const h = canvas.height;

      // Color mode: compute labels -> merge tiny speckles -> trace smooth vector SVG layers
      const rawColorLabels = computeColorLabelMap(canvas, rawColorCentroids);
      const cleanedColorLabels = refineLabelMap(
        rawColorLabels,
        w,
        h,
        rawColorCentroids.length,
        posterizeSettings.minRegionSize,
        posterizeSettings.edgeSoftness
      );
      const tracedColor = traceLabelMapToVectorLayers(
        cleanedColorLabels,
        w,
        h,
        rawColorCentroids.length,
        posterizeSettings.edgeSoftness
      );
      setColorVectorData(tracedColor);
      setColorCentroids(rawColorCentroids);

      // Value mode: compute labels -> merge tiny speckles -> trace smooth vector SVG layers
      const rawValueLabels = computeValueLabelMap(canvas, layersCount);
      const cleanedValueLabels = refineLabelMap(
        rawValueLabels,
        w,
        h,
        layersCount,
        posterizeSettings.minRegionSize,
        posterizeSettings.edgeSoftness
      );
      const tracedValue = traceLabelMapToVectorLayers(
        cleanedValueLabels,
        w,
        h,
        layersCount,
        posterizeSettings.edgeSoftness
      );
      setValueVectorData(tracedValue);
      setValueCentroids(rawValueCentroids);
    } catch (err) {
      console.error('Failed to trace vector layers:', err);
    }
  }, [
    smoothedVersion,
    rawColorCentroids,
    rawValueCentroids,
    originalImage,
    layersCount,
    posterizeSettings.minRegionSize,
    posterizeSettings.edgeSoftness,
  ]);

  // Stage 3B: Map active palette hex colors onto traced vector layers instantly (no re-tracing!)
  useEffect(() => {
    if (colorVectorData && colorOverrides.length === colorVectorData.layers.length) {
      const fullSvg = buildLayeredSvgString({
        vectorData: colorVectorData,
        paletteHexes: colorOverrides,
        filterMode: 'all',
        includeSeamSeal: true,
      });
      setClusteredCanvasUrl(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(fullSvg)}`);
      setColorMasks(
        colorVectorData.layers.map((layer) => ({
          centroidIdx: layer.idx,
          maskDataUrl: buildSingleLayerSvgDataUrl(
            colorVectorData,
            layer.idx,
            colorOverrides[layer.idx] || '#000000'
          ),
          pixelCount: layer.pixelCount,
        }))
      );
    }
  }, [colorVectorData, colorOverrides]);

  useEffect(() => {
    if (valueVectorData && valueOverrides.length === valueVectorData.layers.length) {
      const fullSvg = buildLayeredSvgString({
        vectorData: valueVectorData,
        paletteHexes: valueOverrides,
        filterMode: 'all',
        includeSeamSeal: true,
      });
      setValueCanvasUrl(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(fullSvg)}`);
      setValueMasks(
        valueVectorData.layers.map((layer) => ({
          levelIdx: layer.idx,
          maskDataUrl: buildSingleLayerSvgDataUrl(
            valueVectorData,
            layer.idx,
            valueOverrides[layer.idx] || '#000000'
          ),
          pixelCount: layer.pixelCount,
          grayValue: Math.round((layer.idx / Math.max(1, layersCount - 1)) * 255),
        }))
      );
    }
  }, [valueVectorData, valueOverrides, layersCount]);

  // Call Gemini 4 Hydrogen for AI focal & accent guidance
  const handleRunAiPosterizeGuide = async () => {
    setIsAiAnalyzing(true);
    setAiError(null);

    try {
      let compactDataUrl = '';

      if (activeCanvasRef.current && activeCanvasRef.current.width > 0 && activeCanvasRef.current.height > 0) {
        try {
          compactDataUrl = activeCanvasRef.current.toDataURL('image/jpeg', 0.85);
        } catch {
          compactDataUrl = '';
        }
      }

      if (!compactDataUrl && originalImage) {
        if (originalImage.startsWith('data:image/')) {
          compactDataUrl = await compressBase64Image(originalImage, 600);
        } else {
          const img = await loadImage(originalImage);
          const canvas = resizeImageToCanvas(img, 600);
          compactDataUrl = canvas.toDataURL('image/jpeg', 0.85);
        }
      }

      if (!compactDataUrl || !compactDataUrl.startsWith('data:image/')) {
        throw new Error('Reference image is still loading or cannot be read. Please re-upload and try again.');
      }

      const res = await fetch('/api/posterize-guide', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          image: compactDataUrl,
          layersCount,
          mode,
        }),
      });

      const rawText = await res.text();
      let data: any = null;
      try {
        data = rawText ? JSON.parse(rawText) : null;
      } catch {
        data = null;
      }

      if (!res.ok) {
        const errorMsg =
          data?.error ||
          (res.status === 413
            ? 'Image payload is too large for AI analysis.'
            : `AI Smart Posterize Guide failed (HTTP ${res.status}).`);
        throw new Error(errorMsg);
      }

      if (!data || typeof data !== 'object') {
        throw new Error('Unexpected response from AI analysis server. Please try again.');
      }

      const validPreset: Exclude<PosterizePresetId, 'custom'> =
        typeof data.recommendedPreset === 'string' && data.recommendedPreset in POSTERIZE_PRESETS
          ? (data.recommendedPreset as Exclude<PosterizePresetId, 'custom'>)
          : 'clean';

      const clampPct = (val: unknown, fallback: number) => {
        const n = Number(val);
        return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : fallback;
      };

      const guidance: AIPosterizeGuidance = {
        recommendedPreset: validPreset,
        smoothing: clampPct(data.smoothing, POSTERIZE_PRESETS[validPreset].settings.smoothing),
        minRegionSize: clampPct(data.minRegionSize, POSTERIZE_PRESETS[validPreset].settings.minRegionSize),
        accentBoost: clampPct(data.accentBoost, POSTERIZE_PRESETS[validPreset].settings.accentBoost),
        edgeSoftness: clampPct(data.edgeSoftness, POSTERIZE_PRESETS[validPreset].settings.edgeSoftness),
        focalRegions: Array.isArray(data.focalRegions) ? data.focalRegions : [],
        keyAccentColors: Array.isArray(data.keyAccentColors) ? data.keyAccentColors : [],
        artisticNote:
          typeof data.artisticNote === 'string' && data.artisticNote.trim()
            ? data.artisticNote
            : 'Balanced shape simplification and accent preservation applied.',
      };

      setAiGuidance(guidance);
      setPosterizeSettings({
        preset: guidance.recommendedPreset,
        smoothing: guidance.smoothing,
        minRegionSize: guidance.minRegionSize,
        accentBoost: guidance.accentBoost,
        edgeSoftness: guidance.edgeSoftness,
      });
    } catch (err: any) {
      console.error('AI Posterize Guide error:', err);
      setAiError(err?.message || 'Unable to run AI Smart Posterize Guide.');
    } finally {
      setIsAiAnalyzing(false);
    }
  };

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

  // Helper to resolve export filename suffix and layer filter state from active preview
  const getExportViewMeta = () => {
    const resolvedViewType =
      activeTraceSetup?.viewType ||
      (activeTraceSetup?.imageUrls?.[0] === originalImage ? 'original' : 'breakdown');
    const hasOutline = Boolean(activeTraceSetup?.showOutline && activeTraceSetup?.outlineUrl);
    const hasGrid = Boolean(activeTraceSetup?.grid && activeTraceSetup.grid.showGrid);
    const layerState = activeTraceSetup?.layers;
    const activeVec = mode === 'color' ? colorVectorData : valueVectorData;
    const totalLayers = activeVec?.layers.length || layerState?.masks.length || layersCount;

    let filterMode: 'all' | 'solo' | 'buildup' = 'all';
    let visibleCount = totalLayers;
    let labelType = 'posterized';

    if (resolvedViewType === 'original') {
      labelType = 'original';
    } else if (resolvedViewType === 'layers' && layerState) {
      if (layerState.isSoloMode && layerState.activeIndex !== null) {
        filterMode = 'solo';
        labelType = `layer-${layerState.activeIndex + 1}-solo`;
      } else {
        filterMode = 'buildup';
        visibleCount = Math.max(1, Math.round((layerState.timelineProgress / 100) * totalLayers));
        labelType = `layers-buildup`;
      }
    }

    return {
      resolvedViewType,
      hasOutline,
      hasGrid,
      layerState,
      filterMode,
      visibleCount,
      labelType,
      hasGridStr: hasGrid ? '-grid' : '',
      hasOutlineStr: hasOutline ? '-outline' : '',
    };
  };

  // Download infinitely zoomable, cleanly grouped layered Vector SVG
  const handleDownloadSvg = () => {
    setExportError(null);
    const activeVec = mode === 'color' ? colorVectorData : valueVectorData;
    const activeHexes = mode === 'color' ? colorOverrides : valueOverrides;
    if (!activeVec || activeHexes.length === 0) {
      setExportError('Vector layers are still preparing. Please try again in a moment.');
      return;
    }

    try {
      const meta = getExportViewMeta();
      const targetDims =
        exportResolution === '8k' && imageDimensions
          ? computeScaledDimensions(imageDimensions.width, imageDimensions.height, 7680)
          : exportResolution === '4k' && imageDimensions
            ? computeScaledDimensions(imageDimensions.width, imageDimensions.height, 3840)
            : imageDimensions || { width: activeVec.width, height: activeVec.height };

      const svgString = buildLayeredSvgString({
        vectorData: activeVec,
        paletteHexes: activeHexes,
        outputWidth: targetDims.width,
        outputHeight: targetDims.height,
        filterMode: meta.resolvedViewType === 'original' ? 'all' : meta.filterMode,
        activeIndex: meta.layerState?.activeIndex ?? null,
        visibleCount: meta.visibleCount,
        includeSeamSeal: meta.filterMode !== 'solo',
        outlineOverlay:
          meta.hasOutline && activeTraceSetup?.outlineUrl
            ? {
                dataUrl: activeTraceSetup.outlineUrl,
                opacity: activeTraceSetup.outlineOpacity ?? 0.6,
              }
            : null,
        grid: meta.hasGrid ? activeTraceSetup?.grid || null : null,
      });

      const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
      const filename = `paint-breakdown-${mode}-${meta.labelType}${meta.hasGridStr}${meta.hasOutlineStr}-vector.svg`;
      triggerBlobDownload(blob, filename);
    } catch (err: any) {
      console.error('Failed to export vector SVG:', err);
      setExportError(err?.message || 'Unable to generate Vector SVG.');
    }
  };

  // Trigger high-quality composition download based on the active preview settings & resolution (Original / 4K / 8K)
  const handleDownloadCurrent = async () => {
    setExportError(null);

    if (!activeTraceSetup) {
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
      link.download = `paint-breakdown-${mode}-layer-${activeIndex !== null ? activeIndex + 1 : 'all'}.svg`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      return;
    }

    setIsExporting(true);
    try {
      const meta = getExportViewMeta();
      const { resolvedViewType, hasOutline, hasGrid, layerState, filterMode, visibleCount, labelType, hasGridStr, hasOutlineStr } = meta;

      // If viewing the original image at Original resolution with no overlays, download the exact uploaded file untouched
      if (resolvedViewType === 'original' && exportResolution === 'original' && !hasOutline && !hasGrid && originalImage) {
        const res = await fetch(originalImage);
        const blob = await res.blob();
        const mime = blob.type || 'image/png';
        const ext = mime === 'image/jpeg' ? 'jpg' : (mime.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '');
        triggerBlobDownload(blob, `paint-breakdown-original.${ext}`);
        return;
      }

      // 1. Determine target output dimensions (Original, 4K long-edge 3840, or 8K long-edge 7680)
      const origImg = originalImage && resolvedViewType === 'original' ? await loadImage(originalImage) : null;
      const baseWidth = origImg?.naturalWidth || imageDimensions?.width || colorVectorData?.width || 1000;
      const baseHeight = origImg?.naturalHeight || imageDimensions?.height || colorVectorData?.height || 1000;

      const { width: targetWidth, height: targetHeight } =
        exportResolution === '8k'
          ? computeScaledDimensions(baseWidth, baseHeight, 7680)
          : exportResolution === '4k'
            ? computeScaledDimensions(baseWidth, baseHeight, 3840)
            : { width: baseWidth, height: baseHeight };

      const activeVec = mode === 'color' ? colorVectorData : valueVectorData;
      const activeHexes = mode === 'color' ? colorOverrides : valueOverrides;
      const resTag = exportResolution === 'original' ? 'highres' : exportResolution;
      const filename = `paint-breakdown-${labelType}${hasGridStr}${hasOutlineStr}-${resTag}.png`;

      // Fast path: for Posterized & Layer Maps, rasterize natively from crisp Vector SVG at full 4K/8K/Original!
      if (resolvedViewType !== 'original' && activeVec && activeHexes.length === activeVec.layers.length) {
        const svgString = buildLayeredSvgString({
          vectorData: activeVec,
          paletteHexes: activeHexes,
          outputWidth: targetWidth,
          outputHeight: targetHeight,
          filterMode,
          activeIndex: layerState?.activeIndex ?? null,
          visibleCount,
          includeSeamSeal: filterMode !== 'solo',
          outlineOverlay:
            hasOutline && activeTraceSetup.outlineUrl
              ? {
                  dataUrl: activeTraceSetup.outlineUrl,
                  opacity: activeTraceSetup.outlineOpacity ?? 0.6,
                }
              : null,
          grid: hasGrid ? activeTraceSetup.grid || null : null,
        });

        const exportCanvas = await renderSvgToCanvas(svgString, targetWidth, targetHeight);
        const blob = await new Promise<Blob | null>((resolve) =>
          exportCanvas.toBlob((b) => resolve(b), 'image/png')
        );
        if (blob) {
          triggerBlobDownload(blob, filename);
          return;
        }
        throw new Error(
          `Your browser could not encode a ${targetWidth}×${targetHeight} PNG. Try 4K or Vector SVG (which never runs out of memory).`
        );
      }

      // Fallback / Original image path: draw onto high-resolution canvas
      const exportCanvas = document.createElement('canvas');
      exportCanvas.width = targetWidth;
      exportCanvas.height = targetHeight;
      const ctx = exportCanvas.getContext('2d');
      if (!ctx) {
        throw new Error(`Could not allocate canvas for ${targetWidth}×${targetHeight}. Try 4K or Vector SVG.`);
      }

      if (resolvedViewType === 'original' && origImg) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(origImg, 0, 0, targetWidth, targetHeight);
      } else if (originalImage) {
        const loadedOrig = origImg || (await loadImage(originalImage));
        const activeCentroidsList = mode === 'color' ? rawColorCentroids : rawValueCentroids;
        const overrideRgbColors = activeHexes.map(hexToRgb);
        const highResLayerCanvas = renderHighResBreakdownCanvas(loadedOrig, targetWidth, targetHeight, {
          mode,
          centroids: activeCentroidsList,
          layersCount,
          overrideRgbColors,
          filterMode,
          activeIndex: layerState?.activeIndex ?? null,
          visibleCount,
          posterizeSettings,
        });
        ctx.drawImage(highResLayerCanvas, 0, 0, targetWidth, targetHeight);
      }

      if (hasOutline && activeTraceSetup.outlineUrl) {
        const outlineImg = await loadImage(activeTraceSetup.outlineUrl);
        ctx.save();
        ctx.globalAlpha = activeTraceSetup.outlineOpacity ?? 0.6;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(outlineImg, 0, 0, targetWidth, targetHeight);
        ctx.restore();
      }

      if (hasGrid && activeTraceSetup.grid) {
        const grid = activeTraceSetup.grid;
        const cols = grid.gridCols;
        const cellSize = targetWidth / cols;
        const rows = Math.ceil(targetHeight / cellSize);
        const rScale = grid.dimensions.width > 0 ? targetWidth / grid.dimensions.width : 1;
        const thickness = Math.max(0.1, grid.gridThickness * rScale);

        ctx.save();
        ctx.strokeStyle = grid.gridColor;
        ctx.globalAlpha = grid.gridOpacity;
        ctx.lineWidth = thickness;

        for (let i = 1; i < cols; i++) {
          const x = i * cellSize;
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x, targetHeight);
          ctx.stroke();
        }
        for (let j = 1; j < rows; j++) {
          const y = j * cellSize;
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(targetWidth, y);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.rect(0, 0, targetWidth, targetHeight);
        ctx.lineWidth = Math.max(1.5, thickness * 1.2);
        ctx.stroke();

        const diagMode = grid.diagonalMode || 'square';
        if (grid.showDiagonalLeftRight) {
          ctx.lineWidth = thickness;
          for (let c = 0; c < cols; c++) {
            for (let r = 0; r < rows; r++) {
              const x0 = c * cellSize;
              const y0 = r * cellSize;
              if (x0 >= targetWidth || y0 >= targetHeight) continue;
              const x2 =
                diagMode === 'fit-cell'
                  ? Math.min((c + 1) * cellSize, targetWidth)
                  : x0 + Math.min(cellSize, targetWidth - x0, targetHeight - y0);
              const y2 =
                diagMode === 'fit-cell'
                  ? Math.min((r + 1) * cellSize, targetHeight)
                  : y0 + Math.min(cellSize, targetWidth - x0, targetHeight - y0);
              ctx.beginPath();
              ctx.moveTo(x0, y0);
              ctx.lineTo(x2, y2);
              ctx.stroke();
            }
          }
        }
        if (grid.showDiagonalRightLeft) {
          ctx.lineWidth = thickness;
          for (let c = 0; c < cols; c++) {
            for (let r = 0; r < rows; r++) {
              const x0 = c * cellSize;
              const y0 = r * cellSize;
              if (x0 >= targetWidth || y0 >= targetHeight) continue;
              let x1: number, y1: number, x2: number, y2: number;
              if (diagMode === 'fit-cell') {
                x1 = Math.min((c + 1) * cellSize, targetWidth);
                y1 = y0;
                x2 = x0;
                y2 = Math.min((r + 1) * cellSize, targetHeight);
              } else {
                const tMin = Math.max(0, x0 + cellSize - targetWidth);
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
        }

        const radius = 8 * rScale;
        ctx.font = `bold ${Math.round(9 * rScale)}px monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const getRowLabel = (index: number) => {
          if (grid.gridLabelStyle === 'numbers') return String(index + 1);
          let label = '';
          let temp = index;
          while (temp >= 0) {
            label = String.fromCharCode((temp % 26) + 65) + label;
            temp = Math.floor(temp / 26) - 1;
          }
          return label;
        };
        const drawLabel = (x: number, y: number, text: string) => {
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
          ctx.fillText(text, x, y);
        };
        if (grid.showTopLabels) {
          for (let i = 0; i < cols; i++) {
            const x = (i + 0.5) * cellSize;
            if (x <= targetWidth) drawLabel(x, 14 * rScale, String(i + 1));
          }
        }
        if (grid.showBottomLabels) {
          for (let i = 0; i < cols; i++) {
            const x = (i + 0.5) * cellSize;
            if (x <= targetWidth) drawLabel(x, targetHeight - 14 * rScale, String(i + 1));
          }
        }
        if (grid.showLeftLabels) {
          for (let j = 0; j < rows; j++) {
            const y = (j + 0.5) * cellSize;
            if (y <= targetHeight) drawLabel(14 * rScale, y, getRowLabel(j));
          }
        }
        if (grid.showRightLabels) {
          for (let j = 0; j < rows; j++) {
            const y = (j + 0.5) * cellSize;
            if (y <= targetHeight) drawLabel(targetWidth - 14 * rScale, y, getRowLabel(j));
          }
        }
        ctx.restore();
      }

      const blob = await new Promise<Blob | null>((resolve) =>
        exportCanvas.toBlob((b) => resolve(b), 'image/png')
      );
      if (blob) {
        triggerBlobDownload(blob, filename);
      } else {
        throw new Error(
          `Your browser could not encode a ${targetWidth}×${targetHeight} PNG. Try 4K or Vector SVG.`
        );
      }
    } catch (err: any) {
      console.error('Failed to export high-quality composition:', err);
      setExportError(err?.message || 'Failed to export high-resolution image. Try 4K or Vector SVG.');
    } finally {
      setIsExporting(false);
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

  const handleBackToUpload = () => {
    setOriginalImage(null);
    setActiveIndex(null);
    setClusteredCanvasUrl(null);
    setValueCanvasUrl(null);
    setColorVectorData(null);
    setValueVectorData(null);
    setExportError(null);
    setImageDimensions(null);
    setActiveProject(null);
    setAiGuidance(null);
    setAiError(null);
    setActiveTraceSetup(null);
    setPendingTraceSetup(null);
    setActiveArTraceContext(null);
    activeCanvasRef.current = null;
    smoothedCanvasRef.current = null;
  };

  // Active representations
  const activeCentroids = mode === 'color' ? colorCentroids : valueCentroids;
  const activeMasksMap = mode === 'color' ? colorMasks : valueMasks;

  if (activeCameraOwner === 'standard-trace' && traceSetup) {
    return <TraceMode setup={traceSetup} onClose={() => setTraceSetup(null)} />;
  }

  if (activeCameraOwner === 'ar-trace' && activeArTraceContext) {
    const resolvedRef = resolveTraceSetupReferenceImage(
      activeArTraceContext.traceSetup,
      activeProject?.name ?? null
    );
    const liveCalibrationValid =
      arTraceReadiness.status === 'ready' &&
      arTraceReadiness.projectId === activeArTraceContext.projectId &&
      arTraceReadiness.board.boardId === activeArTraceContext.board.boardId;
    const calibrationUnavailableMsg =
      arTraceReadiness.status === 'blocked'
        ? arTraceReadiness.message
        : arTraceReadiness.status === 'loading'
        ? arTraceReadiness.message
        : !liveCalibrationValid
        ? 'The active project or board calibration changed. Open Advanced AR Setup to confirm calibration.'
        : null;

    const activeCalibrationId = `${activeArTraceContext.projectId}:${activeArTraceContext.board.boardId}:${activeArTraceContext.calibration.updatedAt}`;
    const matchingLock = doesLockMatchScope(sessionArTraceLock, {
      projectId: activeArTraceContext.projectId,
      boardId: activeArTraceContext.board.boardId,
      calibrationId: activeCalibrationId,
    })
      ? sessionArTraceLock
      : null;

    return (
      <OverheadCameraScreen
        key={`ar-trace:${activeCalibrationId}`}
        presentationMode="trace"
        board={activeArTraceContext.board}
        drawingSurface={activeArTraceContext.drawingSurface}
        paperSurfaceSource="project-calibration"
        projectId={activeArTraceContext.projectId}
        projectName={activeProject?.name ?? null}
        calibrationId={activeCalibrationId}
        projectReferenceImage={resolvedRef.src}
        projectReferenceName={resolvedRef.name}
        referenceNote={
          resolvedRef.isCumulativeLayerNote
            ? 'Showing Layer 1 from the build-up view. Switch to Solo layer, Posterized, or Original for a single sheet reference.'
            : null
        }
        isCalibrationValid={liveCalibrationValid}
        calibrationUnavailableMessage={calibrationUnavailableMsg}
        initialLockedAlignment={matchingLock}
        onLockedAlignmentChange={(nextLock) => setSessionArTraceLock(nextLock)}
        onOpenSetup={() => {
          setActiveArTraceContext(null);
          setPendingSetupHandover({ project: activeProject });
        }}
        onBack={() => setActiveArTraceContext(null)}
        onClose={() => setActiveArTraceContext(null)}
      />
    );
  }

  return (
    <div id="paint-breakdown-studio-page" className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans select-none antialiased selection:bg-amber-500/25">
      {originalImage && isMobile ? (
        <MobileStudioEditor
          originalImage={originalImage}
          clusteredCanvasUrl={clusteredCanvasUrl}
          valueCanvasUrl={valueCanvasUrl}
          outlineUrl={outlineUrl}
          masks={activeMasksMap}
          mode={mode}
          onModeChange={(m) => {
            setMode(m);
            setActiveIndex(null);
          }}
          layersCount={layersCount}
          onLayersCountChange={(count) => {
            setLayersCount(count);
            if (activeIndex !== null && activeIndex >= count) {
              setActiveIndex(null);
            }
          }}
          posterizeSettings={posterizeSettings}
          onPosterizeSettingsChange={setPosterizeSettings}
          aiGuidance={aiGuidance}
          isAiAnalyzing={isAiAnalyzing}
          aiError={aiError}
          onRunAiPosterizeGuide={handleRunAiPosterizeGuide}
          onClearAiGuidance={() => setAiGuidance(null)}
          onDismissAiError={() => setAiError(null)}
          showOutline={showOutline}
          onToggleOutline={setShowOutline}
          outlineOpacity={outlineOpacity}
          onOutlineOpacityChange={setOutlineOpacity}
          outlineThreshold={outlineThreshold}
          onOutlineThresholdChange={setOutlineThreshold}
          activeIndex={activeIndex}
          onSelectIndex={setActiveIndex}
          centroids={activeCentroids}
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
          imageDimensions={imageDimensions}
          vectorData={mode === 'color' ? colorVectorData : valueVectorData}
          exportResolution={exportResolution}
          onExportResolutionChange={(r) => {
            setExportResolution(r);
            setExportError(null);
          }}
          isExporting={isExporting}
          exportError={exportError}
          onDismissExportError={() => setExportError(null)}
          isProcessing={isProcessing}
          onDownloadCurrent={handleDownloadCurrent}
          onDownloadSvg={handleDownloadSvg}
          onDownloadOutline={handleDownloadOutline}
          onOpenTrace={handleRequestOpenTrace}
          onOpenAdvancedAr={() => handleOpenAdvancedArForProject(activeProject)}
          onActiveSetupChange={setActiveTraceSetup}
          onBackToUpload={handleBackToUpload}
          onOpenProjects={() => setShowHomeProjectManager(true)}
          onOpenPaletteManager={() => setShowHomePaletteManager(true)}
          user={user}
          onLogin={loginWithGoogle}
          onLogout={logoutUser}
        />
      ) : (
      <>
      {/* Visual Navigation Header */}
      <header className="bg-slate-900 border-b border-slate-800 py-3 px-4 sm:px-6 shadow-md shrink-0">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Layers className="w-5 h-5 text-amber-500" />
            <div className="flex items-baseline gap-2 min-w-0">
              <h1 className="text-xs sm:text-sm font-black tracking-tight text-slate-100 uppercase whitespace-nowrap">Paint Breakdown</h1>
              <span className="text-[10px] font-mono text-slate-400 tabular-nums shrink-0" title="App version">
                v{APP_VERSION}
              </span>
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
                      <img src={demo.url} alt={demo.name} crossOrigin="anonymous" className="h-full w-full object-cover group-hover:scale-105 transition" />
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
                      handleRequestOpenTrace(activeTraceSetup);
                    } else if (originalImage) {
                      handleRequestOpenTrace({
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
                  onClick={() => handleOpenAdvancedArForProject(activeProject)}
                  className="flex items-center gap-1.5 text-xs font-bold text-slate-200 hover:text-amber-300 px-4 py-2 bg-slate-950 hover:bg-slate-800 border border-slate-800 rounded-lg transition cursor-pointer whitespace-nowrap"
                  style={{ minHeight: '38px' }}
                  title="Configure project-specific ArUco registration board and download printable A4 PDF"
                >
                  <Scan className="w-3.5 h-3.5 text-amber-500" />
                  <span>Advanced AR</span>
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
                  onClick={handleBackToUpload}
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
                    onOpenTrace={handleRequestOpenTrace}
                    onActiveSetupChange={setActiveTraceSetup}
                    onDownloadPreview={handleDownloadCurrent}
                    onDownloadSvg={handleDownloadSvg}
                    vectorData={mode === 'color' ? colorVectorData : valueVectorData}
                    activeOverrides={mode === 'color' ? colorOverrides : valueOverrides}
                    isExporting={isExporting}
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
                  onLayersCountChange={(count) => {
                    setLayersCount(count);
                    if (activeIndex !== null && activeIndex >= count) {
                      setActiveIndex(null);
                    }
                  }}
                  posterizeSettings={posterizeSettings}
                  onPosterizeSettingsChange={setPosterizeSettings}
                  aiGuidance={aiGuidance}
                  isAiAnalyzing={isAiAnalyzing}
                  aiError={aiError}
                  onRunAiPosterizeGuide={handleRunAiPosterizeGuide}
                  onClearAiGuidance={() => setAiGuidance(null)}
                  onDismissAiError={() => setAiError(null)}
                  showOutline={showOutline}
                  onToggleOutline={setShowOutline}
                  outlineOpacity={outlineOpacity}
                  onOutlineOpacityChange={setOutlineOpacity}
                  outlineThreshold={outlineThreshold}
                  onOutlineThresholdChange={setOutlineThreshold}
                  onDownloadCurrent={handleDownloadCurrent}
                  onDownloadSvg={handleDownloadSvg}
                  onDownloadOutline={handleDownloadOutline}
                  exportResolution={exportResolution}
                  onExportResolutionChange={(r) => {
                    setExportResolution(r);
                    setExportError(null);
                  }}
                  isExporting={isExporting}
                  exportError={exportError}
                  onDismissExportError={() => setExportError(null)}
                  imageDimensions={imageDimensions}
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
      </>
      )}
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
          onOpenAdvancedAr={(proj) => {
            setShowHomeProjectManager(false);
            handleOpenAdvancedArForProject(proj);
          }}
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
      {showAdvancedArSetup && activeCameraOwner === 'ar-setup' && (
        <AdvancedArSetupModal
          project={arTargetProject}
          allProjects={projects}
          boards={arBoards}
          currentStudioState={{
            originalImage,
            mode,
            layersCount,
            showOutline,
            outlineOpacity,
            outlineThreshold,
            selectedPaletteId,
          }}
          isCloudSynced={!!user}
          onCreateBoard={handleCreateArBoard}
          onImportLegacyBoard={handleImportLegacyArBoard}
          onSaveBoard={handleSaveArBoard}
          onDeleteBoard={handleDeleteArBoard}
          onSaveProject={handleSaveArProject}
          onClose={() => setShowAdvancedArSetup(false)}
        />
      )}
      {pendingTraceSetup && (
        <TraceMethodModal
          setup={pendingTraceSetup}
          projectName={activeProject?.name ?? null}
          readiness={arTraceReadiness}
          onSelectStandardTrace={() => {
            const selected = pendingTraceSetup;
            setPendingTraceSetup(null);
            setActiveArTraceContext(null);
            setShowAdvancedArSetup(false);
            setTraceSetup(selected);
          }}
          onSelectArTrace={(context) => {
            setPendingTraceSetup(null);
            setTraceSetup(null);
            setShowAdvancedArSetup(false);
            setActiveArTraceContext(context);
          }}
          onOpenAdvancedArSetup={() => {
            setPendingTraceSetup(null);
            handleOpenAdvancedArForProject(activeProject);
          }}
          onClose={() => {
            setPendingTraceSetup(null);
          }}
        />
      )}
    </div>
  );
}
