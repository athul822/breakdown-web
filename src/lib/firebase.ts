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
  runTransaction,
  DocumentData
} from 'firebase/firestore';
import { UnifiedPalette } from '../types/palette';
import { BreakdownProject } from '../types/project';
import { ArRegistrationBoard, ArRegistrationConfig, ArucoDictionaryId } from '../ar/types';
import {
  ArDictionaryLedger,
  AtomicBoardRequest,
  extractSeedIdsForDictionary,
  findProjectsReferencingBoard,
  isValidArBoardRecord,
  normalizeUsedBoardIds,
  normalizeUsedMarkerIds,
  reserveNextBoardAndLedger,
} from '../ar/allocation';
import { DEFAULT_ARUCO_DICTIONARY } from '../ar/markerService';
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

// Build a clean Firestore payload for an ArRegistrationBoard
function serializeArBoardPayload(userId: string, board: ArRegistrationBoard): Record<string, unknown> {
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
  return payload;
}

// Parse a Firestore document into a validated ArRegistrationBoard (returns null if malformed)
function parseArBoardDoc(data: DocumentData): ArRegistrationBoard | null {
  const board = {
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
  };
  return isValidArBoardRecord(board) ? board : null;
}

// Save a reusable physical AR registration board to Firestore (validated)
export const saveArBoardToFirestore = async (
  userId: string,
  board: ArRegistrationBoard
) => {
  if (!isValidArBoardRecord(board)) {
    throw new Error('Refusing to save invalid AR registration board data.');
  }
  try {
    const boardRef = doc(db, 'users', userId, 'arBoards', board.boardId);
    await setDoc(boardRef, serializeArBoardPayload(userId, board));
  } catch (error) {
    console.error('Error saving AR board to Firestore:', error);
    throw error;
  }
};

// Atomically allocate 4 unique unused marker IDs and persist a new reusable AR board.
// Uses a per-user, per-dictionary reservation ledger (`arMeta/{dictionary}`) inside
// a Firestore transaction so concurrent browser tabs or devices can never collide.
export const createArBoardAtomicInFirestore = async (
  userId: string,
  request: AtomicBoardRequest
): Promise<ArRegistrationBoard> => {
  const dictionary: ArucoDictionaryId = request.dictionary ?? DEFAULT_ARUCO_DICTIONARY;
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      // Seed the transaction with all existing boards & legacy project registrations
      // so pre-ledger data is always protected from collisions.
      const [boardsSnap, projectsSnap] = await Promise.all([
        getDocs(collection(db, 'users', userId, 'arBoards')),
        getDocs(collection(db, 'users', userId, 'projects')),
      ]);

      const existingBoards: ArRegistrationBoard[] = [];
      boardsSnap.forEach((docSnap) => {
        const parsed = parseArBoardDoc(docSnap.data());
        if (parsed) existingBoards.push(parsed);
      });

      const legacyRegistrations: ArRegistrationConfig[] = [];
      projectsSnap.forEach((docSnap) => {
        const data = docSnap.data();
        if (data.arRegistration) {
          legacyRegistrations.push(data.arRegistration as ArRegistrationConfig);
        }
      });

      const seed = extractSeedIdsForDictionary(
        dictionary,
        existingBoards,
        legacyRegistrations
      );

      const metaRef = doc(db, 'users', userId, 'arMeta', dictionary);

      const createdBoard = await runTransaction(db, async (tx) => {
        const metaSnap = await tx.get(metaRef);
        const currentLedger: ArDictionaryLedger | null = metaSnap.exists()
          ? {
              dictionary,
              usedMarkerIds: Array.isArray(metaSnap.data().usedMarkerIds)
                ? metaSnap.data().usedMarkerIds
                : [],
              usedBoardIds: Array.isArray(metaSnap.data().usedBoardIds)
                ? metaSnap.data().usedBoardIds
                : [],
              updatedAt:
                typeof metaSnap.data().updatedAt === 'string'
                  ? metaSnap.data().updatedAt
                  : '',
            }
          : null;

        const { board, nextLedger } = reserveNextBoardAndLedger({
          request: { ...request, dictionary },
          currentLedger,
          seedUsedMarkerIds: seed.usedMarkerIds,
          seedUsedBoardIds: seed.usedBoardIds,
        });

        const boardRef = doc(db, 'users', userId, 'arBoards', board.boardId);
        const existingBoardSnap = await tx.get(boardRef);
        if (existingBoardSnap.exists()) {
          throw Object.assign(
            new Error(`Board ID collision detected for ${board.boardId}.`),
            { code: 'aborted' }
          );
        }

        tx.set(metaRef, {
          dictionary: nextLedger.dictionary,
          usedMarkerIds: nextLedger.usedMarkerIds,
          usedBoardIds: nextLedger.usedBoardIds,
          updatedAt: nextLedger.updatedAt,
          userId,
        });
        tx.set(boardRef, serializeArBoardPayload(userId, board));
        return board;
      });

      return createdBoard;
    } catch (error: any) {
      const code = error?.code;
      const isRetryable = code === 'aborted' || code === 'failed-precondition';
      if (isRetryable && attempt < maxAttempts) {
        continue;
      }
      console.error('Atomic AR board creation failed:', error);
      throw error;
    }
  }

  throw new Error('Could not allocate unique marker IDs due to concurrent updates. Please try again.');
};

// Safely import a migrated legacy Stage 1 board or sync a local board into Firestore
// without overwriting an existing board and while recording its marker IDs in `arMeta`.
export const saveMigratedArBoardAtomicInFirestore = async (
  userId: string,
  board: ArRegistrationBoard
): Promise<ArRegistrationBoard> => {
  if (!isValidArBoardRecord(board)) {
    throw new Error('Refusing to import invalid legacy AR board data.');
  }

  const metaRef = doc(db, 'users', userId, 'arMeta', board.dictionary);
  const boardRef = doc(db, 'users', userId, 'arBoards', board.boardId);

  return runTransaction(db, async (tx) => {
    const [existingBoardSnap, metaSnap] = await Promise.all([
      tx.get(boardRef),
      tx.get(metaRef),
    ]);

    const currentUsedMarkers =
      metaSnap.exists() && Array.isArray(metaSnap.data().usedMarkerIds)
        ? metaSnap.data().usedMarkerIds
        : [];
    const currentUsedBoards =
      metaSnap.exists() && Array.isArray(metaSnap.data().usedBoardIds)
        ? metaSnap.data().usedBoardIds
        : [];

    const nextLedger: ArDictionaryLedger = {
      dictionary: board.dictionary,
      usedMarkerIds: normalizeUsedMarkerIds(board.dictionary, [
        ...currentUsedMarkers,
        ...board.markers.map((m) => m.id),
      ]),
      usedBoardIds: normalizeUsedBoardIds([...currentUsedBoards, board.boardId]),
      updatedAt: new Date().toISOString(),
    };

    tx.set(metaRef, {
      dictionary: nextLedger.dictionary,
      usedMarkerIds: nextLedger.usedMarkerIds,
      usedBoardIds: nextLedger.usedBoardIds,
      updatedAt: nextLedger.updatedAt,
      userId,
    });

    if (existingBoardSnap.exists()) {
      // Preserve existing valid cloud board without overwriting
      const existingParsed = parseArBoardDoc(existingBoardSnap.data());
      if (existingParsed) {
        return existingParsed;
      }
    }

    tx.set(boardRef, serializeArBoardPayload(userId, board));
    return board;
  });
};

// Safely delete a reusable AR registration board from Firestore.
// Checks fresh project documents first so boards still referenced by any project
// (including projects updated in another tab) cannot be deleted.
// Keeps deleted board marker IDs permanently reserved in `arMeta/{dictionary}`.
export const deleteArBoardSafelyFromFirestore = async (
  userId: string,
  boardId: string
): Promise<void> => {
  const projectsSnap = await getDocs(collection(db, 'users', userId, 'projects'));
  const remoteProjects: Array<{
    id: string;
    name: string;
    arCalibration?: { boardId?: string } | null;
    arRegistration?: { boardId?: string } | null;
  }> = [];

  projectsSnap.forEach((docSnap) => {
    const data = docSnap.data();
    remoteProjects.push({
      id: data.id || docSnap.id,
      name: data.name || docSnap.id,
      arCalibration: data.arCalibration ?? null,
      arRegistration: data.arRegistration ?? null,
    });
  });

  const refs = findProjectsReferencingBoard(boardId, remoteProjects);
  if (refs.length > 0) {
    const names = refs.map((r) => `"${r.projectName}"`).join(', ');
    throw new Error(
      `Cannot delete board ${boardId} because it is still referenced by ${refs.length} project${
        refs.length === 1 ? '' : 's'
      }: ${names}. Reassign those projects to another board first.`
    );
  }

  const boardRef = doc(db, 'users', userId, 'arBoards', boardId);
  await runTransaction(db, async (tx) => {
    const boardSnap = await tx.get(boardRef);
    if (!boardSnap.exists()) {
      throw new Error(`Board ${boardId} was not found in your account.`);
    }

    const parsed = parseArBoardDoc(boardSnap.data());
    if (parsed) {
      const metaRef = doc(db, 'users', userId, 'arMeta', parsed.dictionary);
      const metaSnap = await tx.get(metaRef);
      const currentUsedMarkers =
        metaSnap.exists() && Array.isArray(metaSnap.data().usedMarkerIds)
          ? metaSnap.data().usedMarkerIds
          : [];
      const currentUsedBoards =
        metaSnap.exists() && Array.isArray(metaSnap.data().usedBoardIds)
          ? metaSnap.data().usedBoardIds
          : [];

      tx.set(metaRef, {
        dictionary: parsed.dictionary,
        usedMarkerIds: normalizeUsedMarkerIds(parsed.dictionary, [
          ...currentUsedMarkers,
          ...parsed.markers.map((m) => m.id),
        ]),
        usedBoardIds: normalizeUsedBoardIds([...currentUsedBoards, parsed.boardId]),
        updatedAt: new Date().toISOString(),
        userId,
      });
    }

    tx.delete(boardRef);
  });
};

// Backwards-compatible wrapper used internally (delegates to safe delete)
export const deleteArBoardFromFirestore = async (
  userId: string,
  boardId: string
) => {
  return deleteArBoardSafelyFromFirestore(userId, boardId);
};

// Real-time synchronization of user's reusable AR registration boards
export const subscribeToUserArBoards = (
  userId: string,
  onBoardsUpdate: (boards: ArRegistrationBoard[]) => void,
  onError?: (error: Error) => void
) => {
  const boardsCollection = collection(db, 'users', userId, 'arBoards');
  return onSnapshot(
    boardsCollection,
    (snapshot) => {
      const boards: ArRegistrationBoard[] = [];
      let skipped = 0;
      snapshot.forEach((docSnap) => {
        const parsed = parseArBoardDoc(docSnap.data());
        if (parsed) {
          boards.push(parsed);
        } else {
          skipped++;
        }
      });
      if (skipped > 0) {
        console.warn(`Skipped ${skipped} invalid AR board record(s) from Firestore.`);
      }
      boards.sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
      onBoardsUpdate(boards);
    },
    (error) => {
      console.error('Error listening to AR boards:', error);
      onError?.(error);
    }
  );
};

