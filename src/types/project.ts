import { StudioMode } from '../components/Toolbar';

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
}
