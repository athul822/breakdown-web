import { StudioMode } from '../components/Toolbar';
import { ArRegistrationConfig } from '../ar/types';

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
  /** Optional Stage 1 Advanced AR registration board configuration. */
  arRegistration?: ArRegistrationConfig;
}
