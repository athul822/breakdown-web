/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Camera lifecycle service for fixed overhead camera capture.
 *
 * Strictly separated from ArUco marker detection: manages permissions,
 * video device enumeration, stream acquisition, safe camera switching without
 * leaking tracks, disconnection monitoring, and guaranteed cleanup.
 */

import {
  CameraDeviceInfo,
  CameraResolution,
  CameraServiceError,
  CameraServiceState,
  CameraStartOptions,
  CameraTrackMetadata,
} from './cameraTypes';

export interface MediaDevicesLike {
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
  enumerateDevices(): Promise<MediaDeviceInfo[]>;
  addEventListener?(type: 'devicechange', listener: () => void): void;
  removeEventListener?(type: 'devicechange', listener: () => void): void;
}

export interface CameraServiceOptions {
  /** Override `navigator.mediaDevices` (primarily for automated tests). */
  mediaDevices?: MediaDevicesLike | null;
}

type StateListener = (state: CameraServiceState) => void;

const DEFAULT_IDEAL_WIDTH = 1280;
const DEFAULT_IDEAL_HEIGHT = 720;

export function mapCameraError(err: unknown): CameraServiceError {
  const rawName =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name ?? '')
      : undefined;
  const rawMessage =
    err && typeof err === 'object' && 'message' in err
      ? String((err as { message?: unknown }).message ?? '')
      : String(err ?? '');

  switch (rawName) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return {
        code: 'PERMISSION_DENIED',
        rawName,
        message:
          'Camera permission was denied. Allow camera access in your browser settings and try again.',
      };
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return {
        code: 'DEVICE_NOT_FOUND',
        rawName,
        message: 'No camera was found on this device. Connect an overhead camera and retry.',
      };
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return {
        code: 'DEVICE_IN_USE',
        rawName,
        message:
          'The selected camera is unavailable or already in use by another application.',
      };
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return {
        code: 'OVERCONSTRAINED',
        rawName,
        message:
          'The selected camera is disconnected or does not support the requested video settings.',
      };
    default:
      return {
        code: 'UNKNOWN',
        rawName,
        message: rawMessage || 'Could not start the camera stream.',
      };
  }
}

export function stopStreamTracks(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  try {
    const tracks = stream.getTracks();
    for (const track of tracks) {
      try {
        track.stop();
      } catch {
        // Ignore individual track stop errors during cleanup
      }
    }
  } catch {
    // Ignore errors from already-disposed stream objects
  }
}

function getDefaultMediaDevices(): MediaDevicesLike | null {
  if (typeof navigator === 'undefined') return null;
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    return null;
  }
  return navigator.mediaDevices;
}

function extractVideoDevices(allDevices: MediaDeviceInfo[]): CameraDeviceInfo[] {
  const videoInputs = allDevices.filter((d) => d.kind === 'videoinput');
  return videoInputs.map((d, idx) => ({
    deviceId: d.deviceId,
    label: d.label?.trim() || `Camera ${idx + 1}`,
    groupId: d.groupId || undefined,
  }));
}

function readTrackResolution(track: MediaStreamTrack | null): CameraResolution | null {
  if (!track || typeof track.getSettings !== 'function') return null;
  try {
    const settings = track.getSettings();
    if (
      typeof settings.width === 'number' &&
      settings.width > 0 &&
      typeof settings.height === 'number' &&
      settings.height > 0
    ) {
      return { width: settings.width, height: settings.height };
    }
  } catch {
    // Ignore getSettings failures
  }
  return null;
}

export class CameraService {
  private readonly mediaDevices: MediaDevicesLike | null;
  private readonly listeners = new Set<StateListener>();
  private generation = 0;
  private disposed = false;
  private attachedTrack: MediaStreamTrack | null = null;
  private readonly handleDeviceChangeBound: () => void;
  private readonly handleTrackEndedBound: () => void;

  private state: CameraServiceState = {
    status: 'idle',
    devices: [],
    activeDeviceId: null,
    activeDeviceLabel: null,
    stream: null,
    resolution: null,
    error: null,
  };

  constructor(options?: CameraServiceOptions) {
    this.mediaDevices =
      options && 'mediaDevices' in options
        ? options.mediaDevices ?? null
        : getDefaultMediaDevices();

    this.handleDeviceChangeBound = () => {
      if (this.disposed) return;
      void this.handleDeviceChange();
    };

    this.handleTrackEndedBound = () => {
      if (this.disposed) return;
      this.handleStreamDisconnected();
    };

    if (this.mediaDevices?.addEventListener) {
      this.mediaDevices.addEventListener('devicechange', this.handleDeviceChangeBound);
    }
  }

  public isSupported(): boolean {
    return Boolean(this.mediaDevices && typeof this.mediaDevices.getUserMedia === 'function');
  }

  public getState(): CameraServiceState {
    return { ...this.state, devices: [...this.state.devices] };
  }

  /**
   * Read metadata from the active video track (distinguishing unavailable values as `null`
   * rather than `0`). Note: `reportedFrameRate` comes from `track.getSettings()` and is
   * NOT a measured capture FPS.
   */
  public getTrackMetadata(): CameraTrackMetadata {
    const track = this.attachedTrack ?? this.state.stream?.getVideoTracks()?.[0] ?? null;
    let width: number | null = this.state.resolution?.width ?? null;
    let height: number | null = this.state.resolution?.height ?? null;
    let reportedFrameRate: number | null = null;
    let facingMode: string | null = null;
    let deviceId: string | null = this.state.activeDeviceId;
    let label: string | null = this.state.activeDeviceLabel;

    if (track) {
      if (!label && track.label?.trim()) {
        label = track.label.trim();
      }
      if (typeof track.getSettings === 'function') {
        try {
          const settings = track.getSettings();
          if (typeof settings.width === 'number' && Number.isFinite(settings.width) && settings.width > 0) {
            width = settings.width;
          }
          if (typeof settings.height === 'number' && Number.isFinite(settings.height) && settings.height > 0) {
            height = settings.height;
          }
          if (typeof settings.frameRate === 'number' && Number.isFinite(settings.frameRate) && settings.frameRate > 0) {
            reportedFrameRate = settings.frameRate;
          }
          if (typeof settings.facingMode === 'string' && settings.facingMode.trim()) {
            facingMode = settings.facingMode.trim();
          }
          if (typeof settings.deviceId === 'string' && settings.deviceId.trim()) {
            deviceId = settings.deviceId.trim();
          }
        } catch {
          // Leave unavailable fields as null
        }
      }
    }

    return {
      label: label || null,
      deviceId: deviceId || null,
      width,
      height,
      reportedFrameRate,
      facingMode,
    };
  }

  public subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(partial: Partial<CameraServiceState>): void {
    this.state = {
      ...this.state,
      ...partial,
    };
    const snapshot = this.getState();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  private detachTrackListener(): void {
    if (!this.attachedTrack) return;
    try {
      this.attachedTrack.removeEventListener?.('ended', this.handleTrackEndedBound);
    } catch {
      // Ignore cleanup errors
    }
    this.attachedTrack = null;
  }

  private attachTrackListener(track: MediaStreamTrack | null): void {
    this.detachTrackListener();
    if (!track) return;
    this.attachedTrack = track;
    try {
      track.addEventListener?.('ended', this.handleTrackEndedBound);
    } catch {
      // Older implementations may not support addEventListener on tracks
    }
  }

  private async handleDeviceChange(): Promise<void> {
    const devices = await this.enumerateDevices();
    if (this.disposed) return;

    if (
      this.state.status === 'active' &&
      this.state.activeDeviceId &&
      devices.length > 0 &&
      !devices.some((d) => d.deviceId === this.state.activeDeviceId)
    ) {
      this.handleStreamDisconnected();
    }
  }

  private handleStreamDisconnected(): void {
    this.generation++;
    this.detachTrackListener();
    stopStreamTracks(this.state.stream);
    this.emit({
      status: 'disconnected',
      stream: null,
      resolution: null,
      error: {
        code: 'DISCONNECTED',
        message: 'The active camera was disconnected. Reconnect it or choose another camera.',
      },
    });
  }

  /**
   * Enumerate available video input devices without requesting a stream.
   * Note: browsers only populate human-readable camera labels after permission is granted.
   */
  public async enumerateDevices(): Promise<CameraDeviceInfo[]> {
    if (!this.mediaDevices || typeof this.mediaDevices.enumerateDevices !== 'function') {
      return [];
    }
    try {
      const raw = await this.mediaDevices.enumerateDevices();
      const devices = extractVideoDevices(raw);
      if (!this.disposed) {
        const matchedActive =
          this.state.activeDeviceId
            ? devices.find((d) => d.deviceId === this.state.activeDeviceId)
            : undefined;
        this.emit({
          devices,
          ...(matchedActive ? { activeDeviceLabel: matchedActive.label } : {}),
        });
      }
      return devices;
    } catch {
      return this.state.devices;
    }
  }

  /**
   * Request camera permission and open the requested video stream.
   * Safely stops any prior stream first and guards against concurrent start/stop races.
   */
  public async start(options?: CameraStartOptions): Promise<MediaStream | null> {
    if (this.disposed) return null;

    if (!this.isSupported() || !this.mediaDevices) {
      this.emit({
        status: 'unavailable',
        stream: null,
        resolution: null,
        error: {
          code: 'NOT_SUPPORTED',
          message:
            'Camera access is unavailable in this browser or context. Use a modern browser over HTTPS or localhost.',
        },
      });
      return null;
    }

    // Increment generation before stopping old tracks so any in-flight start() is invalidated.
    const requestGen = ++this.generation;
    this.detachTrackListener();
    stopStreamTracks(this.state.stream);

    const requestedDeviceId = options?.deviceId?.trim() || null;
    const idealWidth = options?.idealWidth ?? DEFAULT_IDEAL_WIDTH;
    const idealHeight = options?.idealHeight ?? DEFAULT_IDEAL_HEIGHT;

    this.emit({
      status: 'waiting-for-permission',
      stream: null,
      resolution: null,
      error: null,
      ...(requestedDeviceId ? { activeDeviceId: requestedDeviceId } : {}),
    });

    const buildVideoConstraints = (includeSize: boolean): MediaTrackConstraints => {
      const constraints: MediaTrackConstraints = {};
      if (requestedDeviceId) {
        constraints.deviceId = { exact: requestedDeviceId };
      }
      if (includeSize) {
        constraints.width = { ideal: idealWidth };
        constraints.height = { ideal: idealHeight };
      }
      return constraints;
    };

    let stream: MediaStream;
    try {
      stream = await this.mediaDevices.getUserMedia({
        video: buildVideoConstraints(true),
        audio: false,
      });
    } catch (err) {
      const mapped = mapCameraError(err);
      // Retry without ideal width/height if a specific fixed-resolution camera rejects them
      if (mapped.code === 'OVERCONSTRAINED' && requestedDeviceId) {
        try {
          stream = await this.mediaDevices.getUserMedia({
            video: buildVideoConstraints(false),
            audio: false,
          });
        } catch (retryErr) {
          if (requestGen !== this.generation || this.disposed) return null;
          this.handleStartError(retryErr);
          return null;
        }
      } else {
        if (requestGen !== this.generation || this.disposed) return null;
        this.handleStartError(err);
        return null;
      }
    }

    // If caller called stop(), switchCamera(), or dispose() while waiting for permission,
    // immediately release every track so the camera never stays active in the background.
    if (requestGen !== this.generation || this.disposed) {
      stopStreamTracks(stream);
      return null;
    }

    const videoTrack = stream.getVideoTracks()[0] ?? null;
    if (!videoTrack) {
      stopStreamTracks(stream);
      this.emit({
        status: 'unavailable',
        stream: null,
        resolution: null,
        error: {
          code: 'DEVICE_NOT_FOUND',
          message: 'Camera stream opened without a video track.',
        },
      });
      return null;
    }

    this.attachTrackListener(videoTrack);

    const settings =
      typeof videoTrack.getSettings === 'function' ? videoTrack.getSettings() : {};
    const resolvedDeviceId =
      (typeof settings.deviceId === 'string' && settings.deviceId) || requestedDeviceId || null;
    const resolution = readTrackResolution(videoTrack);
    const trackLabel = videoTrack.label?.trim() || null;

    this.emit({
      status: 'active',
      stream,
      activeDeviceId: resolvedDeviceId,
      activeDeviceLabel: trackLabel,
      resolution,
      error: null,
    });

    // Refresh device list now that permission is granted so full camera names appear.
    await this.enumerateDevices();
    return stream;
  }

  /**
   * Switch cleanly to another video input device without leaking the previous stream.
   */
  public async switchCamera(
    deviceId: string,
    options?: Omit<CameraStartOptions, 'deviceId'>
  ): Promise<MediaStream | null> {
    return this.start({ ...options, deviceId });
  }

  /**
   * Update resolution once the `<video>` element finishes loading metadata.
   */
  public updateResolution(width: number, height: number): void {
    if (this.disposed || this.state.status !== 'active') return;
    if (width <= 0 || height <= 0) return;
    const current = this.state.resolution;
    if (current && current.width === width && current.height === height) return;
    this.emit({ resolution: { width, height } });
  }

  /**
   * Stop all active media tracks and return to idle state.
   */
  public stop(): void {
    this.generation++;
    this.detachTrackListener();
    const prev = this.state.stream;
    stopStreamTracks(prev);

    if (
      this.state.status !== 'idle' ||
      this.state.stream !== null ||
      this.state.resolution !== null
    ) {
      this.emit({
        status: 'idle',
        stream: null,
        resolution: null,
        error: null,
      });
    }
  }

  /**
   * Permanently tear down the camera service, stopping streams and removing listeners.
   */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    this.detachTrackListener();
    stopStreamTracks(this.state.stream);
    if (this.mediaDevices?.removeEventListener) {
      this.mediaDevices.removeEventListener('devicechange', this.handleDeviceChangeBound);
    }
    this.state = {
      ...this.state,
      status: 'idle',
      stream: null,
      resolution: null,
      error: null,
    };
    this.listeners.clear();
  }

  private handleStartError(err: unknown): void {
    const mapped = mapCameraError(err);
    const status =
      mapped.code === 'PERMISSION_DENIED'
        ? 'permission-denied'
        : mapped.code === 'DEVICE_NOT_FOUND'
        ? 'unavailable'
        : 'error';
    this.emit({
      status,
      stream: null,
      resolution: null,
      error: mapped,
    });
  }
}
