import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  User
} from 'firebase/auth';
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  deleteDoc,
  query,
  where,
  onSnapshot,
  getDocs,
  DocumentData
} from 'firebase/firestore';
import { UnifiedPalette } from '../types/palette';
import { BreakdownProject } from '../types/project';
import { ArRegistrationBoard } from '../ar/types';
import { compressBase64Image } from '../utils/image';

// Load configuration from config JSON
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = firebaseConfig.firestoreDatabaseId
  ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
  : getFirestore(app);
export const googleProvider = new GoogleAuthProvider();

// Google login popup helper
export const loginWithGoogle = async () => {
  try {
    const result = await signInWithPopup(auth, googleProvider);
    return result.user;
  } catch (error) {
    console.error('Google Sign-In failed:', error);
    throw error;
  }
};

// Logout helper
export const logoutUser = async () => {
  try {
    await signOut(auth);
  } catch (error) {
    console.error('Logout failed:', error);
    throw error;
  }
};

// Save custom palette to Firestore
export const savePaletteToFirestore = async (userId: string, palette: UnifiedPalette) => {
  try {
    const paletteRef = doc(db, 'users', userId, 'palettes', palette.id);
    await setDoc(paletteRef, {
      id: palette.id,
      name: palette.name,
      medium: palette.medium,
      brand: palette.brand,
      sourceType: palette.sourceType || 'custom',
      colors: palette.colors,
      userId: userId,
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error('Error saving palette to Firestore:', error);
    throw error;
  }
};

// Delete custom palette from Firestore
export const deletePaletteFromFirestore = async (userId: string, paletteId: string) => {
  try {
    const paletteRef = doc(db, 'users', userId, 'palettes', paletteId);
    await deleteDoc(paletteRef);
  } catch (error) {
    console.error('Error deleting palette from Firestore:', error);
    throw error;
  }
};

// Real-time synchronization of custom palettes
export const subscribeToUserPalettes = (
  userId: string,
  onPalettesUpdate: (palettes: UnifiedPalette[]) => void
) => {
  const palettesCollection = collection(db, 'users', userId, 'palettes');
  return onSnapshot(
    palettesCollection,
    (snapshot) => {
      const palettes: UnifiedPalette[] = [];
      snapshot.forEach((doc) => {
        const data = doc.data();
        palettes.push({
          id: data.id,
          name: data.name,
          medium: data.medium,
          brand: data.brand,
          sourceType: data.sourceType || 'custom',
          colors: data.colors || [],
        });
      });
      onPalettesUpdate(palettes);
    },
    (error) => {
      console.error('Error listening to palettes:', error);
    }
  );
};

// Save a breakdown project to Firestore
export const saveProjectToFirestore = async (userId: string, project: BreakdownProject) => {
  try {
    const projectRef = doc(db, 'users', userId, 'projects', project.id);
    
    // Compress the original image before saving to avoid Firestore's 1MB limit & slow uploads
    let compressedImage = project.originalImage;
    if (project.originalImage) {
      try {
        compressedImage = await compressBase64Image(project.originalImage, 800);
      } catch (e) {
        console.warn('Failed to compress image during save:', e);
      }
    }

    const payload: Record<string, unknown> = {
      id: project.id,
      name: project.name,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      originalImage: compressedImage,
      mode: project.mode,
      layersCount: project.layersCount,
      showOutline: project.showOutline,
      outlineOpacity: project.outlineOpacity,
      outlineThreshold: project.outlineThreshold,
      selectedPaletteId: project.selectedPaletteId,
      userId: userId,
    };

    if (project.arCalibration) {
      payload.arCalibration = project.arCalibration;
    }

    if (project.arRegistration) {
      payload.arRegistration = project.arRegistration;
    }

    await setDoc(projectRef, payload);
  } catch (error) {
    console.error('Error saving project to Firestore:', error);
    throw error;
  }
};

// Delete a breakdown project from Firestore
export const deleteProjectFromFirestore = async (userId: string, projectId: string) => {
  try {
    const projectRef = doc(db, 'users', userId, 'projects', projectId);
    await deleteDoc(projectRef);
  } catch (error) {
    console.error('Error deleting project from Firestore:', error);
    throw error;
  }
};

// Real-time synchronization of breakdown projects
export const subscribeToUserProjects = (
  userId: string,
  onProjectsUpdate: (projects: BreakdownProject[]) => void
) => {
  const projectsCollection = collection(db, 'users', userId, 'projects');
  return onSnapshot(
    projectsCollection,
    (snapshot) => {
      const projects: BreakdownProject[] = [];
      snapshot.forEach((doc) => {
        const data = doc.data();
        projects.push({
          id: data.id,
          name: data.name,
          createdAt: data.createdAt,
          updatedAt: data.updatedAt,
          originalImage: data.originalImage,
          mode: data.mode,
          layersCount: data.layersCount,
          showOutline: data.showOutline,
          outlineOpacity: data.outlineOpacity,
          outlineThreshold: data.outlineThreshold,
          selectedPaletteId: data.selectedPaletteId,
          ...(data.arCalibration ? { arCalibration: data.arCalibration } : {}),
          ...(data.arRegistration ? { arRegistration: data.arRegistration } : {}),
        });
      });
      // Sort by updatedAt descending by default
      projects.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
      onProjectsUpdate(projects);
    },
    (error) => {
      console.error('Error listening to projects:', error);
    }
  );
};

// Save a reusable physical AR registration board to Firestore
export const saveArBoardToFirestore = async (
  userId: string,
  board: ArRegistrationBoard
) => {
  try {
    const boardRef = doc(db, 'users', userId, 'arBoards', board.boardId);
    const payload: Record<string, unknown> = {
      schemaVersion: board.schemaVersion,
      boardId: board.boardId,
      name: board.name,
      dictionary: board.dictionary,
      layoutMode: board.layoutMode,
      sheetVersion: board.sheetVersion,
      markerOuterSizeMm: board.markerOuterSizeMm,
      quietZoneMm: board.quietZoneMm,
      markerOffsetFromSurfaceMm: board.markerOffsetFromSurfaceMm,
      coordinateSystem: board.coordinateSystem,
      boardBoundsMm: board.boardBoundsMm,
      referenceSurfaceMm: board.referenceSurfaceMm,
      verificationDistancesMm: board.verificationDistancesMm,
      markers: board.markers,
      createdAt: board.createdAt,
      updatedAt: board.updatedAt,
      userId,
    };
    if (board.legacySourceProjectId) {
      payload.legacySourceProjectId = board.legacySourceProjectId;
    }
    await setDoc(boardRef, payload);
  } catch (error) {
    console.error('Error saving AR board to Firestore:', error);
    throw error;
  }
};

// Delete a reusable AR registration board from Firestore
export const deleteArBoardFromFirestore = async (
  userId: string,
  boardId: string
) => {
  try {
    const boardRef = doc(db, 'users', userId, 'arBoards', boardId);
    await deleteDoc(boardRef);
  } catch (error) {
    console.error('Error deleting AR board from Firestore:', error);
    throw error;
  }
};

// Real-time synchronization of user's reusable AR registration boards
export const subscribeToUserArBoards = (
  userId: string,
  onBoardsUpdate: (boards: ArRegistrationBoard[]) => void
) => {
  const boardsCollection = collection(db, 'users', userId, 'arBoards');
  return onSnapshot(
    boardsCollection,
    (snapshot) => {
      const boards: ArRegistrationBoard[] = [];
      snapshot.forEach((docSnap) => {
        const data = docSnap.data();
        boards.push({
          schemaVersion: data.schemaVersion,
          boardId: data.boardId,
          name: data.name,
          dictionary: data.dictionary,
          layoutMode: data.layoutMode,
          sheetVersion: data.sheetVersion,
          markerOuterSizeMm: data.markerOuterSizeMm,
          quietZoneMm: data.quietZoneMm,
          markerOffsetFromSurfaceMm: data.markerOffsetFromSurfaceMm,
          coordinateSystem: data.coordinateSystem,
          boardBoundsMm: data.boardBoundsMm,
          referenceSurfaceMm: data.referenceSurfaceMm,
          verificationDistancesMm: data.verificationDistancesMm,
          markers: data.markers,
          createdAt: data.createdAt,
          updatedAt: data.updatedAt,
          ...(data.legacySourceProjectId
            ? { legacySourceProjectId: data.legacySourceProjectId }
            : {}),
        } as ArRegistrationBoard);
      });
      boards.sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
      onBoardsUpdate(boards);
    },
    (error) => {
      console.error('Error listening to AR boards:', error);
    }
  );
};

