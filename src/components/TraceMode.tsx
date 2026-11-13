/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from 'react';
import { 
  Camera, 
  X, 
  Lock, 
  Unlock, 
  RotateCcw, 
  Save, 
  Sun, 
  Sparkles, 
  FlipHorizontal, 
  FlipVertical, 
  Eye, 
  EyeOff, 
  Zap, 
  RefreshCw,
  Sliders,
  Check,
  ZoomIn,
  ChevronLeft,
  ChevronRight,
  CheckSquare,
  Layers
} from 'lucide-react';

export interface TraceSetup {
  viewType?: 'original' | 'breakdown' | 'layers';
  imageUrls: string[];
  originalImageUrl?: string | null;
  outlineUrl?: string | null;
  showOutline?: boolean;
  outlineOpacity?: number;
  grid?: {
    showGrid: boolean;
    gridCols: number;
    gridColor: string;
    gridOpacity: number;
    gridThickness: number;
    gridLabelStyle: 'letters' | 'numbers';
    showLeftLabels: boolean;
    showRightLabels: boolean;
    showTopLabels: boolean;
    showBottomLabels: boolean;
    showDiagonalLeftRight?: boolean;
    showDiagonalRightLeft?: boolean;
    diagonalMode?: 'square' | 'fit-cell';
    dimensions: { width: number; height: number };
  } | null;
  layers?: {
    masks: { maskDataUrl: string; centroidIdx?: number; levelIdx?: number }[];
    activeIndex: number | null;
    isSoloMode: boolean;
    timelineProgress: number;
  } | null;
}

interface TraceModeProps {
  setup: TraceSetup;
  onClose: () => void;
}

interface SavedTraceSetup {
  pan: { x: number; y: number };
  zoom: number;
  rotation: number;
  opacity: number;
  isLocked: boolean;
  isMirroredH: boolean;
  isMirroredV: boolean;
  cameraPan?: { x: number; y: number };
  cameraZoom?: number;
}

export default function TraceMode({ setup, onClose }: TraceModeProps) {
  // References
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const wakeLockRef = useRef<any>(null);

  // Stream state
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraPermission, setCameraPermission] = useState<'prompt' | 'granted' | 'denied'>('prompt');
  const [isTorchSupported, setIsTorchSupported] = useState<boolean>(false);
  const [isTorchOn, setIsTorchOn] = useState<boolean>(false);

  // Overlay states
  // Get initial saved state safely from localStorage
  const initialSaved = (() => {
    try {
      const primaryImageUrl = setup.originalImageUrl || setup.imageUrls[0] || '';
      const cleanUrl = primaryImageUrl.substring(0, 150).replace(/[^a-zA-Z0-9]/g, '_');
      const key = `trace_setup_${cleanUrl}`;
      const saved = localStorage.getItem(key);
      if (saved) {
        return JSON.parse(saved) as SavedTraceSetup;
      }
    } catch (e) {
      console.warn('Failed to parse saved state:', e);
    }
    return null;
  })();

  const [pan, setPan] = useState<{ x: number; y: number }>(() => initialSaved?.pan || { x: 0, y: 0 });
  const [zoom, setZoom] = useState<number>(() => initialSaved?.zoom || 1);
  const [rotation, setRotation] = useState<number>(() => initialSaved?.rotation || 0);
  const [opacity, setOpacity] = useState<number>(() => initialSaved?.opacity !== undefined ? initialSaved.opacity : 0.5);
  const [isLocked, setIsLocked] = useState<boolean>(() => !!initialSaved?.isLocked);
  const [isMirroredH, setIsMirroredH] = useState<boolean>(() => !!initialSaved?.isMirroredH);
  const [isMirroredV, setIsMirroredV] = useState<boolean>(() => !!initialSaved?.isMirroredV);

  // Joint camera/image viewport pan and zoom (for when locked)
  const [cameraPan, setCameraPan] = useState<{ x: number; y: number }>(() => initialSaved?.cameraPan || { x: 0, y: 0 });
  const [cameraZoom, setCameraZoom] = useState<number>(() => initialSaved?.cameraZoom || 1);

  // Local state for layers modification inside TraceMode
  const [traceActiveIndex, setTraceActiveIndex] = useState<number | null>(() => {
    return setup.layers ? setup.layers.activeIndex : null;
  });
  const [traceIsSoloMode, setTraceIsSoloMode] = useState<boolean>(() => {
    return setup.layers ? setup.layers.isSoloMode : false;
  });

  // Dynamically compute the active overlay images to display based on selected layer and solo mode
  const activeImageUrls = (() => {
    if (!setup.layers) {
      return setup.imageUrls;
    }
    const { masks } = setup.layers;
    if (traceIsSoloMode) {
      if (traceActiveIndex !== null && masks[traceActiveIndex]) {
        return [masks[traceActiveIndex].maskDataUrl];
      }
      return [];
    } else {
      // Cumulative up to traceActiveIndex (inclusive)
      const index = traceActiveIndex !== null ? traceActiveIndex : Math.max(0, masks.length - 1);
      return masks.slice(0, index + 1).map(m => m.maskDataUrl);
    }
  })();

  // Custom utilities
  const [brightness, setBrightness] = useState<number>(1.0); // Simulated screen brightness (0.1 to 1.0)
  const [isControlsVisible, setIsControlsVisible] = useState<boolean>(true);
  const [isHUDManuallyHidden, setIsHUDManuallyHidden] = useState<boolean>(false);
  const [saveSuccess, setSaveSuccess] = useState<boolean>(false);
  
  // Touch Gestures States
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const dragStart = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const initialPan = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const didDragRef = useRef<boolean>(false);

  // Two-Finger Pinch & Rotate tracking
  const initialTouchDist = useRef<number>(0);
  const initialTouchAngle = useRef<number>(0);
  const initialZoom = useRef<number>(1);
  const initialRotation = useRef<number>(0);

  // Inactivity timeout to auto-hide controls
  const controlsTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Generate storage key unique to this artwork
  const getStorageKey = () => {
    // Generate simple identifier string from image url / source
    const primaryImageUrl = setup.originalImageUrl || setup.imageUrls[0] || '';
    const cleanUrl = primaryImageUrl.substring(0, 150).replace(/[^a-zA-Z0-9]/g, '_');
    return `trace_setup_${cleanUrl}`;
  };

  // Keep screen awake using standard Wake Lock API
  const requestWakeLock = async () => {
    if ('wakeLock' in navigator) {
      try {
        wakeLockRef.current = await (navigator as any).wakeLock.request('screen');
        console.log('Screen Wake Lock is active!');
      } catch (err: any) {
        console.warn('Screen Wake Lock request failed:', err.message);
      }
    }
  };

  const releaseWakeLock = () => {
    if (wakeLockRef.current) {
      try {
        wakeLockRef.current.release();
        wakeLockRef.current = null;
        console.log('Screen Wake Lock released.');
      } catch (err) {
        console.error('Error releasing screen wake lock:', err);
      }
    }
  };

  // Full Screen Immersive triggers
  const requestFullScreen = async () => {
    try {
      if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      }
    } catch (err) {
      console.warn('Request full screen was blocked or not supported:', err);
    }
  };

  const exitFullScreen = async () => {
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch (err) {
      console.warn('Exit full screen error:', err);
    }
  };

  // Initialize and request camera stream
  const startCamera = async () => {
    setCameraError(null);
    try {
      // Release any active stream first
      if (stream) {
        stream.getTracks().forEach(track => track.stop());
      }

      // Request rear-facing camera stream if possible, falling back to any video source
      const constraints: MediaStreamConstraints = {
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 }
        },
        audio: false
      };

      const mediaStream = await navigator.mediaDevices.getUserMedia(constraints);
      setStream(mediaStream);
      setCameraPermission('granted');

      if (videoRef.current) {
        videoRef.current.srcObject = mediaStream;
      }

      // Check for torch capability
      const videoTrack = mediaStream.getVideoTracks()[0];
      if (videoTrack) {
        const capabilities = (videoTrack as any).getCapabilities?.() || {};
        setIsTorchSupported(!!capabilities.torch);
      }
    } catch (err: any) {
      console.error('Error starting camera preview:', err);
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        setCameraPermission('denied');
        setCameraError('Camera access denied. Please grant permission in your browser or device settings to use tracing.');
      } else {
        setCameraPermission('prompt');
        setCameraError(`Camera unavailable: ${err.message || 'Unknown source error'}. Please verify device camera connections.`);
      }
    }
  };

  // Handle Torch (Flashlight)
  const toggleTorch = async () => {
    if (!stream || !isTorchSupported) return;
    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      try {
        const nextTorch = !isTorchOn;
        await (videoTrack as any).applyConstraints({
          advanced: [{ torch: nextTorch }]
        });
        setIsTorchOn(nextTorch);
      } catch (err) {
        console.error('Failed to toggle camera flash torch:', err);
      }
    }
  };

  // Trigger controls visibility timer
  const resetControlsTimer = () => {
    if (isHUDManuallyHidden) return;
    setIsControlsVisible(true);
    if (controlsTimeoutRef.current) {
      clearTimeout(controlsTimeoutRef.current);
    }
    controlsTimeoutRef.current = setTimeout(() => {
      // Only auto-hide controls if user is not hovering / focusing or if locked
      setIsControlsVisible(false);
    }, 4000);
  };

  // Toggle controls visibility manually by tapping tracing canvas
  const handleStageTap = (e: React.MouseEvent | React.TouchEvent) => {
    // Prevent hiding if a drag/pinch zoom gesture was just performed
    if (didDragRef.current) {
      didDragRef.current = false;
      return;
    }

    // Prevent hiding if the click is on active buttons/inputs
    const target = e.target as HTMLElement;
    if (target.closest('.interactive-control')) {
      resetControlsTimer();
      return;
    }

    const nextHidden = !isHUDManuallyHidden;
    setIsHUDManuallyHidden(nextHidden);
    if (nextHidden) {
      setIsControlsVisible(false);
      if (controlsTimeoutRef.current) {
        clearTimeout(controlsTimeoutRef.current);
      }
    } else {
      setIsControlsVisible(true);
      if (controlsTimeoutRef.current) {
        clearTimeout(controlsTimeoutRef.current);
      }
      controlsTimeoutRef.current = setTimeout(() => {
        setIsControlsVisible(false);
      }, 4000);
    }
  };

  // Mount effects
  useEffect(() => {
    // Start camera stream
    startCamera();

    // Prevent device sleeping
    requestWakeLock();

    // Immersive fullscreen mode
    requestFullScreen();

    // Auto-hide controls timer
    resetControlsTimer();

    // Clean up
    return () => {
      releaseWakeLock();
      exitFullScreen();
      if (controlsTimeoutRef.current) {
        clearTimeout(controlsTimeoutRef.current);
      }
      if (stream) {
        stream.getTracks().forEach(track => track.stop());
      }
    };
  }, [setup]);

  // Auto-save trace setup state to localStorage on every change
  useEffect(() => {
    try {
      const payload: SavedTraceSetup = {
        pan,
        zoom,
        rotation,
        opacity,
        isLocked,
        isMirroredH,
        isMirroredV,
        cameraPan,
        cameraZoom,
      };
      localStorage.setItem(getStorageKey(), JSON.stringify(payload));
    } catch (err) {
      console.error('Failed to auto-save trace setup state:', err);
    }
  }, [pan, zoom, rotation, opacity, isLocked, isMirroredH, isMirroredV, cameraPan, cameraZoom, setup]);

  // Handle saving current setup manually
  const saveSetup = () => {
    try {
      const payload: SavedTraceSetup = {
        pan,
        zoom,
        rotation,
        opacity,
        isLocked,
        isMirroredH,
        isMirroredV,
        cameraPan,
        cameraZoom,
      };
      localStorage.setItem(getStorageKey(), JSON.stringify(payload));
      setSaveSuccess(true);
      setTimeout(() => setSaveSuccess(false), 2000);
    } catch (err) {
      console.error('Failed to save trace setup state:', err);
    }
  };

  // Reset overlay transforms to centered defaults
  const resetSetup = () => {
    setPan({ x: 0, y: 0 });
    setZoom(1);
    setRotation(0);
    setOpacity(0.5);
    setIsLocked(false);
    setIsMirroredH(false);
    setIsMirroredV(false);
    setCameraPan({ x: 0, y: 0 });
    setCameraZoom(1);
  };

  // --- Gesture Event Handlers ---
  const handleMouseDown = (e: React.MouseEvent) => {
    resetControlsTimer();
    setIsDragging(true);
    didDragRef.current = false;
    dragStart.current = { x: e.clientX, y: e.clientY };
    if (isLocked) {
      initialPan.current = { ...cameraPan };
    } else {
      initialPan.current = { ...pan };
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!isDragging) return;
    resetControlsTimer();
    const deltaX = e.clientX - dragStart.current.x;
    const deltaY = e.clientY - dragStart.current.y;
    
    if (Math.abs(deltaX) > 3 || Math.abs(deltaY) > 3) {
      didDragRef.current = true;
    }

    // Smooth translation with hardware acceleration
    if (isLocked) {
      setCameraPan({
        x: initialPan.current.x + deltaX,
        y: initialPan.current.y + deltaY
      });
    } else {
      setPan({
        x: initialPan.current.x + deltaX,
        y: initialPan.current.y + deltaY
      });
    }
  };

  const handleMouseUp = () => {
    setIsDragging(false);
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    resetControlsTimer();
    didDragRef.current = false;

    if (e.touches.length === 1) {
      // Single touch drag
      setIsDragging(true);
      const touch = e.touches[0];
      dragStart.current = { x: touch.clientX, y: touch.clientY };
      if (isLocked) {
        initialPan.current = { ...cameraPan };
      } else {
        initialPan.current = { ...pan };
      }
    } else if (e.touches.length === 2) {
      // Multi-touch pinch & rotate zoom
      setIsDragging(false); // Stop single finger drag
      const t1 = e.touches[0];
      const t2 = e.touches[1];

      // Distance for zoom
      const dist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
      initialTouchDist.current = dist;
      if (isLocked) {
        initialZoom.current = cameraZoom;
      } else {
        initialZoom.current = zoom;
      }

      // Angle for rotation
      const angle = Math.atan2(t2.clientY - t1.clientY, t2.clientX - t1.clientX) * (180 / Math.PI);
      initialTouchAngle.current = angle;
      initialRotation.current = rotation;
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    resetControlsTimer();

    if (e.touches.length === 1 && isDragging) {
      // Single finger drag
      const touch = e.touches[0];
      const deltaX = touch.clientX - dragStart.current.x;
      const deltaY = touch.clientY - dragStart.current.y;

      if (Math.abs(deltaX) > 3 || Math.abs(deltaY) > 3) {
        didDragRef.current = true;
      }

      if (isLocked) {
        setCameraPan({
          x: initialPan.current.x + deltaX,
          y: initialPan.current.y + deltaY
        });
      } else {
        setPan({
          x: initialPan.current.x + deltaX,
          y: initialPan.current.y + deltaY
        });
      }
    } else if (e.touches.length === 2) {
      didDragRef.current = true;
      // Two finger pinch to scale & rotation
      const t1 = e.touches[0];
      const t2 = e.touches[1];

      // Distance calculation
      const dist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
      if (initialTouchDist.current > 0) {
        const scaleFactor = dist / initialTouchDist.current;
        if (isLocked) {
          // Limit joint zoom between 0.5 and 10
          const newCameraZoom = Math.max(0.5, Math.min(10, initialZoom.current * scaleFactor));
          setCameraZoom(newCameraZoom);
        } else {
          // Limit reference zoom between 0.1 and 10
          const newZoom = Math.max(0.1, Math.min(10, initialZoom.current * scaleFactor));
          setZoom(newZoom);
        }
      }

      // Angle rotation calculation (Only when unlocked)
      if (!isLocked) {
        const angle = Math.atan2(t2.clientY - t1.clientY, t2.clientX - t1.clientX) * (180 / Math.PI);
        const angleDelta = angle - initialTouchAngle.current;
        setRotation(initialRotation.current + angleDelta);
      }
    }
  };

  const handleTouchEnd = () => {
    setIsDragging(false);
    initialTouchDist.current = 0;
  };

  const loadImageElement = (src: string): Promise<HTMLImageElement> => {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = (e) => reject(e);
      img.src = src;
    });
  };

  // Generate screenshot of setup
  const captureScreenshot = async () => {
    if (!videoRef.current) return;
    resetControlsTimer();
    
    try {
      const canvas = document.createElement('canvas');
      canvas.width = videoRef.current.videoWidth || 1280;
      canvas.height = videoRef.current.videoHeight || 720;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      // Draw camera frame
      ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);

      // Load all trace images
      const loadedImages = await Promise.all(
        activeImageUrls.map(url => loadImageElement(url).catch(() => null))
      );

      // Load outline image if enabled
      let loadedOutline: HTMLImageElement | null = null;
      if (setup.showOutline && setup.outlineUrl) {
        loadedOutline = await loadImageElement(setup.outlineUrl).catch(() => null);
      }

      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.translate(canvas.width / 2 + pan.x, canvas.height / 2 + pan.y);
      ctx.rotate((rotation * Math.PI) / 180);

      // Use the first image for aspect ratio sizing, fallback to default ratio if empty
      const referenceImg = loadedImages.find(img => img !== null) || loadedOutline;
      if (referenceImg) {
        let w = canvas.width * 0.6 * zoom;
        let h = (canvas.width * 0.6 * (referenceImg.height / referenceImg.width)) * zoom;

        // Apply mirroring
        const scaleX = isMirroredH ? -1 : 1;
        const scaleY = isMirroredV ? -1 : 1;
        ctx.scale(scaleX, scaleY);

        // Draw trace layers
        loadedImages.forEach(img => {
          if (img) {
            ctx.drawImage(img, -w / 2, -h / 2, w, h);
          }
        });

        // Draw outline if present
        if (loadedOutline) {
          ctx.save();
          if (setup.outlineOpacity !== undefined) {
            ctx.globalAlpha = opacity * setup.outlineOpacity;
          }
          ctx.drawImage(loadedOutline, -w / 2, -h / 2, w, h);
          ctx.restore();
        }
      }

      ctx.restore();

      // Download image trigger
      const link = document.createElement('a');
      link.href = canvas.toDataURL('image/png');
      link.download = `trace-session-snapshot-${Date.now()}.png`;
      link.click();
    } catch (e) {
      console.error('Failed to create trace session snapshot:', e);
    }
  };

  // Style overlays dynamically
  const overlayStyle: React.CSSProperties = {
    transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom}) rotate(${rotation}deg)`,
    opacity: opacity,
    transformOrigin: 'center center',
    willChange: 'transform',
    pointerEvents: isLocked ? 'none' : 'auto',
    cursor: isLocked ? 'default' : isDragging ? 'grabbing' : 'grab',
  };

  return (
    <div 
      id="immersive-trace-screen" 
      ref={containerRef}
      className="fixed inset-0 bg-black text-slate-100 overflow-hidden select-none z-[99999] flex flex-col justify-between"
      onTouchStart={resetControlsTimer}
      onMouseMove={resetControlsTimer}
    >
      {/* 1. Simulated screen brightness cover (overlay element) */}
      <div 
        className="absolute inset-0 bg-black pointer-events-none mix-blend-multiply z-50 transition-opacity duration-300"
        style={{ opacity: 1 - brightness }}
      />

      {/* Zoomable & Pannable Viewport (holds both Camera and Art Overlay) */}
      <div
        className="absolute inset-0 w-full h-full"
        style={{
          transform: `translate3d(${cameraPan.x}px, ${cameraPan.y}px, 0) scale(${cameraZoom})`,
          transformOrigin: 'center center',
        }}
      >
        {/* 2. Live Camera Preview Background */}
        <div 
          className="absolute inset-0 w-full h-full z-0 cursor-pointer"
          onClick={handleStageTap}
          onMouseDown={isLocked ? handleMouseDown : undefined}
          onMouseMove={isLocked ? handleMouseMove : undefined}
          onMouseUp={isLocked ? handleMouseUp : undefined}
          onMouseLeave={isLocked ? handleMouseUp : undefined}
          onTouchStart={isLocked ? handleTouchStart : undefined}
          onTouchMove={isLocked ? handleTouchMove : undefined}
          onTouchEnd={isLocked ? handleTouchEnd : undefined}
        >
        {cameraError ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-slate-950 z-10">
            <Camera className="w-16 h-16 text-red-500 mb-4 animate-pulse" />
            <h3 className="text-lg font-black text-slate-200 mb-2">Camera Integration Alert</h3>
            <p className="text-xs text-slate-400 max-w-sm leading-relaxed mb-6">
              {cameraError}
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={startCamera}
                className="flex items-center gap-2 px-5 py-2.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs rounded-xl transition-all cursor-pointer shadow-md interactive-control"
              >
                <RefreshCw className="w-4 h-4 animate-spin-slow" />
                Retry Connection
              </button>
              <button
                type="button"
                onClick={onClose}
                className="px-5 py-2.5 bg-slate-900 border border-slate-800 hover:bg-slate-850 text-slate-300 font-bold text-xs rounded-xl transition-all cursor-pointer interactive-control"
              >
                Go Back
              </button>
            </div>
          </div>
        ) : (
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className="w-full h-full object-cover pointer-events-none"
          />
        )}
      </div>

      {/* 3. Interactive Tracing Art Overlay */}
      {!cameraError && (
        <div 
          className="absolute inset-0 flex items-center justify-center pointer-events-none overflow-hidden z-10"
          style={{ width: '100vw', height: '100vh' }}
        >
          <div
            className="relative pointer-events-auto max-w-[85vw] max-h-[85vh] inline-block transition-shadow duration-300"
            style={overlayStyle}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onMouseLeave={handleMouseUp}
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
          >
            {/* Base sizing spacer matching the aspect ratio, using the first image in the array */}
            {(activeImageUrls[0] || setup.originalImageUrl || setup.imageUrls[0]) && (
              <img
                src={activeImageUrls[0] || setup.originalImageUrl || setup.imageUrls[0]}
                alt="Sizing Spacer"
                className={`max-w-[70vw] max-h-[70vh] w-auto h-auto block select-none opacity-0 pointer-events-none ${
                  isMirroredH ? 'scale-x-[-1]' : 'scale-x-[1]'
                } ${
                  isMirroredV ? 'scale-y-[-1]' : 'scale-y-[1]'
                }`}
              />
            )}

            {/* Images stacked sequentially */}
            <div className="absolute inset-0 w-full h-full">
              {activeImageUrls.map((url, idx) => (
                <img
                  key={idx}
                  src={url}
                  alt={`Trace Overlay Layer ${idx + 1}`}
                  className={`absolute inset-0 w-full h-full block select-none pointer-events-none rounded transition-transform ${
                    isMirroredH ? 'scale-x-[-1]' : 'scale-x-[1]'
                  } ${
                    isMirroredV ? 'scale-y-[-1]' : 'scale-y-[1]'
                  }`}
                />
              ))}

              {/* Optional Outline Overlay */}
              {setup.showOutline && setup.outlineUrl && (
                <img
                  src={setup.outlineUrl}
                  alt="Outline Overlay"
                  className="absolute inset-0 w-full h-full block select-none pointer-events-none rounded"
                  style={{ 
                    opacity: setup.outlineOpacity !== undefined ? setup.outlineOpacity : 1.0,
                    transform: `scaleX(${isMirroredH ? -1 : 1}) scaleY(${isMirroredV ? -1 : 1})`
                  }}
                />
              )}

              {/* Display the SVG Grid here if it is enabled in preview setup */}
              {setup.grid && setup.grid.showGrid && (
                <div 
                  className="absolute inset-0 pointer-events-none w-full h-full select-none"
                  style={{
                    transform: `scaleX(${isMirroredH ? -1 : 1}) scaleY(${isMirroredV ? -1 : 1})`
                  }}
                >
                  {(() => {
                    const {
                      gridCols: cols,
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
                      diagonalMode = 'square',
                      dimensions,
                    } = setup.grid;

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
                        ))}

                        {/* Diagonal Guide Lines inside each cell */}
                        {showDiagonalLeftRight && (() => {
                          const lines = [];
                          for (let c = 0; c < cols; c++) {
                            for (let r = 0; r < rows; r++) {
                              const x0 = c * cellSize;
                              const y0 = r * cellSize;
                              if (x0 >= dimensions.width || y0 >= dimensions.height) continue;

                              let x1 = x0;
                              let y1 = y0;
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
                    );
                  })()}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      </div>

      {/* 5. Floating Controls Overlay HUD (Hidable after inactivity) */}
      <div 
        className={`absolute inset-0 pointer-events-none flex flex-col justify-between p-4 md:p-6 transition-all duration-300 z-30 ${
          isControlsVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2 pointer-events-none'
        }`}
      >
        {/* Top Floating Control Bar */}
        <div className="flex justify-between items-center w-full pointer-events-auto">
          {/* Exit / Back button */}
          <button
            type="button"
            onClick={onClose}
            className="flex items-center gap-1.5 px-4 py-2.5 rounded-full bg-slate-900/90 hover:bg-slate-800 text-slate-200 hover:text-white font-black text-xs border border-slate-800 shadow-lg transition-all cursor-pointer interactive-control"
            style={{ minHeight: '40px' }}
          >
            <X className="w-4 h-4 text-red-400" />
            <span>Exit Trace</span>
          </button>

          {/* Setup HUD readout */}
          <div className="hidden md:flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-slate-950/80 border border-slate-800 text-[10px] font-bold text-slate-400 tracking-wider uppercase">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
            <span>Trace Studio Active</span>
            <span className="text-slate-600">|</span>
            <span>Zoom: {Math.round(zoom * 100)}%</span>
            <span>Angle: {Math.round(rotation)}°</span>
          </div>

          {/* Right quick actions */}
          <div className="flex gap-2">
            {/* Flashlight/Torch toggle */}
            {isTorchSupported && (
              <button
                type="button"
                onClick={toggleTorch}
                className={`p-2.5 rounded-full border shadow-lg transition-all cursor-pointer interactive-control ${
                  isTorchOn
                    ? 'bg-amber-500 text-slate-950 border-amber-400'
                    : 'bg-slate-900/90 hover:bg-slate-800 text-slate-300 hover:text-white border-slate-800'
                }`}
                style={{ width: '40px', height: '40px' }}
                title="Toggle Torch (Flashlight)"
              >
                <Zap className="w-4 h-4" />
              </button>
            )}

            {/* Quick Screenshot of current setup */}
            <button
              type="button"
              onClick={captureScreenshot}
              className="p-2.5 rounded-full bg-slate-900/90 hover:bg-slate-800 text-slate-300 hover:text-white border border-slate-800 shadow-lg transition-all cursor-pointer interactive-control"
              style={{ width: '40px', height: '40px' }}
              title="Capture Canvas Snapshot"
            >
              <Camera className="w-4 h-4" />
            </button>

            {/* Reset button */}
            <button
              type="button"
              onClick={resetSetup}
              className="p-2.5 rounded-full bg-slate-900/90 hover:bg-slate-800 text-slate-300 hover:text-white border border-slate-800 shadow-lg transition-all cursor-pointer interactive-control"
              style={{ width: '40px', height: '40px' }}
              title="Reset Position & Scaling"
            >
              <RotateCcw className="w-4 h-4 text-amber-500" />
            </button>

            {/* Save current setup configuration */}
            <button
              type="button"
              onClick={saveSetup}
              className={`px-4 py-2.5 rounded-full border shadow-lg transition-all cursor-pointer flex items-center justify-center gap-1.5 text-xs font-black interactive-control ${
                saveSuccess
                  ? 'bg-emerald-600 border-emerald-500 text-white animate-scale-up'
                  : 'bg-amber-500 hover:bg-amber-400 text-slate-950 border-amber-400'
              }`}
              style={{ minHeight: '40px' }}
              title="Save tracing transformations"
            >
              {saveSuccess ? <Check className="w-4 h-4" /> : <Save className="w-4 h-4" />}
              <span>{saveSuccess ? 'Saved!' : 'Save Setup'}</span>
            </button>
          </div>
        </div>

        {/* Floating Side Utility Panel (Rotation/Flip buttons) */}
        <div className="absolute left-4 top-1/2 -translate-y-1/2 flex flex-col gap-3 pointer-events-auto">
          {/* Flip Horizontal */}
          <button
            type="button"
            onClick={() => setIsMirroredH(!isMirroredH)}
            className={`p-3 rounded-xl border shadow-lg transition-all cursor-pointer interactive-control ${
              isMirroredH
                ? 'bg-amber-500/15 border-amber-500/40 text-amber-400'
                : 'bg-slate-900/90 hover:bg-slate-800 text-slate-300 border-slate-800'
            }`}
            style={{ width: '44px', height: '44px' }}
            title="Mirror Horizontally"
          >
            <FlipHorizontal className="w-4.5 h-4.5" />
          </button>

          {/* Flip Vertical */}
          <button
            type="button"
            onClick={() => setIsMirroredV(!isMirroredV)}
            className={`p-3 rounded-xl border shadow-lg transition-all cursor-pointer interactive-control ${
              isMirroredV
                ? 'bg-amber-500/15 border-amber-500/40 text-amber-400'
                : 'bg-slate-900/90 hover:bg-slate-800 text-slate-300 border-slate-800'
            }`}
            style={{ width: '44px', height: '44px' }}
            title="Mirror Vertically"
          >
            <FlipVertical className="w-4.5 h-4.5" />
          </button>

          {/* Quick lock toggle */}
          <button
            type="button"
            onClick={() => setIsLocked(!isLocked)}
            className={`p-3 rounded-xl border shadow-lg transition-all cursor-pointer interactive-control ${
              isLocked
                ? 'bg-red-500/20 border-red-500/40 text-red-400'
                : 'bg-slate-900/90 hover:bg-slate-800 text-slate-300 border-slate-800'
            }`}
            style={{ width: '44px', height: '44px' }}
            title={isLocked ? "Unlock Canvas Movements" : "Lock Canvas Movements"}
          >
            {isLocked ? <Lock className="w-4.5 h-4.5" /> : <Unlock className="w-4.5 h-4.5" />}
          </button>
        </div>

        {/* Bottom Panel with Sliders */}
        <div className="w-full max-w-xl mx-auto bg-slate-900/95 border border-slate-800/80 rounded-2xl p-4 md:p-5 shadow-2xl pointer-events-auto flex flex-col gap-4 interactive-control">
          {/* Sliders Grid */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Opacity Slider */}
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs text-slate-300 font-bold">
                <span className="flex items-center gap-1.5">
                  <Sliders className="w-3.5 h-3.5 text-amber-500" />
                  Artwork Opacity
                </span>
                <span className="text-amber-400 bg-slate-950 px-2 py-0.5 rounded text-[10px] border border-slate-850">
                  {Math.round(opacity * 100)}%
                </span>
              </div>
              <input
                type="range"
                min="0.0"
                max="1.0"
                step="0.01"
                value={opacity}
                onChange={(e) => setOpacity(parseFloat(e.target.value))}
                className="w-full h-1.5 bg-slate-950 rounded-lg appearance-none cursor-pointer accent-amber-500"
              />
            </div>

            {/* Zoom Slider */}
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs text-slate-300 font-bold">
                <span className="flex items-center gap-1.5">
                  <ZoomIn className="w-3.5 h-3.5 text-amber-500" />
                  {isLocked ? "View Zoom" : "Artwork Zoom"}
                </span>
                <span className="text-amber-400 bg-slate-950 px-2 py-0.5 rounded text-[10px] border border-slate-850">
                  {Math.round((isLocked ? cameraZoom : zoom) * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={isLocked ? "0.5" : "0.1"}
                max={isLocked ? "5.0" : "5.0"}
                step="0.05"
                value={isLocked ? cameraZoom : zoom}
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  if (isLocked) {
                    setCameraZoom(val);
                  } else {
                    setZoom(val);
                  }
                }}
                className="w-full h-1.5 bg-slate-950 rounded-lg appearance-none cursor-pointer accent-amber-500"
              />
            </div>

            {/* simulated Brightness Slider */}
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs text-slate-300 font-bold">
                <span className="flex items-center gap-1.5">
                  <Sun className="w-3.5 h-3.5 text-amber-500" />
                  Screen Brightness
                </span>
                <span className="text-amber-400 bg-slate-950 px-2 py-0.5 rounded text-[10px] border border-slate-850">
                  {Math.round(brightness * 100)}%
                </span>
              </div>
              <input
                type="range"
                min="0.1"
                max="1.0"
                step="0.01"
                value={brightness}
                onChange={(e) => setBrightness(parseFloat(e.target.value))}
                className="w-full h-1.5 bg-slate-950 rounded-lg appearance-none cursor-pointer accent-amber-500"
              />
            </div>
          </div>

          {setup.layers && (
            <div className="border-t border-slate-800/60 pt-4 flex flex-col md:flex-row items-center justify-between gap-4">
              {/* Layer Selection Slider / Navigation */}
              <div className="flex-1 w-full space-y-1.5">
                <div className="flex justify-between text-xs text-slate-300 font-bold">
                  <span className="flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-amber-500" />
                    Active Layer
                  </span>
                  <span className="text-amber-400 bg-slate-950 px-2 py-0.5 rounded text-[10px] border border-slate-850 font-mono">
                    Layer {traceActiveIndex !== null ? traceActiveIndex + 1 : 1} of {setup.layers.masks.length}
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <button
                    onClick={() => {
                      if (traceActiveIndex !== null && traceActiveIndex > 0) {
                        setTraceActiveIndex(traceActiveIndex - 1);
                      }
                    }}
                    disabled={traceActiveIndex === 0}
                    className="p-1.5 bg-slate-950 hover:bg-slate-800 disabled:opacity-30 disabled:hover:bg-slate-950 text-slate-300 border border-slate-800 rounded transition-colors cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <input
                    type="range"
                    min="0"
                    max={setup.layers.masks.length - 1}
                    step="1"
                    value={traceActiveIndex !== null ? traceActiveIndex : 0}
                    onChange={(e) => setTraceActiveIndex(parseInt(e.target.value))}
                    className="flex-1 h-1.5 bg-slate-950 rounded-lg appearance-none cursor-pointer accent-amber-500"
                  />
                  <button
                    onClick={() => {
                      if (traceActiveIndex !== null && traceActiveIndex < setup.layers!.masks.length - 1) {
                        setTraceActiveIndex(traceActiveIndex + 1);
                      }
                    }}
                    disabled={traceActiveIndex === setup.layers.masks.length - 1}
                    className="p-1.5 bg-slate-950 hover:bg-slate-800 disabled:opacity-30 disabled:hover:bg-slate-950 text-slate-300 border border-slate-800 rounded transition-colors cursor-pointer"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Solo Toggle */}
              <div className="flex items-center gap-3 bg-slate-950 border border-slate-800/80 rounded-xl px-4 py-2.5 w-full md:w-auto shrink-0 justify-between md:justify-start">
                <span className="text-xs text-slate-300 font-bold flex items-center gap-1.5">
                  <CheckSquare className="w-3.5 h-3.5 text-amber-500" />
                  Solo Filter Mode
                </span>
                <button
                  onClick={() => setTraceIsSoloMode(!traceIsSoloMode)}
                  className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                    traceIsSoloMode ? 'bg-amber-500' : 'bg-slate-800'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                      traceIsSoloMode ? 'translate-x-4' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>
          )}

          {/* Quick Helper hint */}
          <div className="text-[10px] text-slate-500 text-center select-none pt-1">
            {isLocked ? (
              <span className="text-red-400/80 font-semibold">Moves are locked. Drag or pinch to zoom/pan both camera & artwork together.</span>
            ) : (
              <span>Tip: Drag to move artwork overlay. Use pinch or two fingers to rotate/scale over canvas reference.</span>
            )}
          </div>
        </div>
      </div>

      {/* 6. Persistent Low-Opacity HUD Toggle Button */}
      <button
        type="button"
        onClick={() => {
          const nextHidden = !isHUDManuallyHidden;
          setIsHUDManuallyHidden(nextHidden);
          if (nextHidden) {
            setIsControlsVisible(false);
            if (controlsTimeoutRef.current) {
              clearTimeout(controlsTimeoutRef.current);
            }
          } else {
            setIsControlsVisible(true);
            if (controlsTimeoutRef.current) {
              clearTimeout(controlsTimeoutRef.current);
            }
            controlsTimeoutRef.current = setTimeout(() => {
              setIsControlsVisible(false);
            }, 4000);
          }
        }}
        className="absolute bottom-6 right-6 z-50 p-3 rounded-full bg-slate-900/40 hover:bg-slate-900/80 text-slate-400 hover:text-white border border-slate-800/40 hover:border-slate-800 shadow-md backdrop-blur-xs transition-all duration-300 cursor-pointer flex items-center justify-center gap-1.5 opacity-50 hover:opacity-100 interactive-control"
        style={{ width: '44px', height: '44px' }}
        title={isHUDManuallyHidden ? "Show Controls HUD" : "Hide Controls HUD"}
      >
        {isHUDManuallyHidden ? <Eye className="w-5 h-5" /> : <EyeOff className="w-5 h-5" />}
      </button>
    </div>
  );
}
