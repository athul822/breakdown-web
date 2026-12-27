import { StudioMode } from '../components/Toolbar';
import { ArProjectCalibration, ArRegistrationConfig } from '../ar/types';

export interface BreakdownProject {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  originalImage: string; // URL or base64 data URL
  mode: StudioMode;
  layersCount: number;
  showOutline: boolean;
  outlineOpacity: number;
  outlineThreshold: number;
  selectedPaletteId: string;
  /** Stage 1.1+ project-specific calibration referencing a reusable ArRegistrationBoard by boardId. */
  arCalibration?: ArProjectCalibration;
  /** Legacy Stage 1 project-specific registration board config (kept for backward compatibility). */
  arRegistration?: ArRegistrationConfig;
}
