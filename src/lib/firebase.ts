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
  deleteField,
  query,
  where,
  onSnapshot,
  getDocs,
  runTransaction,
  DocumentData,
  DocumentSnapshot
} from 'firebase/firestore';
import { UnifiedPalette } from '../types/palette';
import { BreakdownProject } from '../types/project';
import { ArRegistrationBoard, ArRegistrationConfig, ArucoDictionaryId } from '../ar/types';
import {
  ArBoardMetadataUpdate,
  ArDictionaryLedger,
  AtomicBoardRequest,
  applyBoardMetadataUpdate,
  assertBoardIdentityImmutable,
  extractProjectReferencedBoardIds,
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

// Save a breakdown project to Firestore while atomically maintaining board
// `referencedByProjectIds` and blocking attachment to boards currently marked `deleting`.
export const saveProjectToFirestore = async (userId: string, project: BreakdownProject) => {
  try {
    const projectRef = doc(db, 'users', userId, 'projects', project.id);

    // Compress the original image BEFORE entering the transaction to keep tx fast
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

    const nextBoardIds = extractProjectReferencedBoardIds(project);
    const nextCalibrationBoardId = project.arCalibration?.boardId?.trim() || null;

    await runTransaction(db, async (tx) => {
      const existingProjectSnap = await tx.get(projectRef);
      const existingData = existingProjectSnap.exists() ? existingProjectSnap.data() : null;
      const prevBoardIds = existingData
        ? extractProjectReferencedBoardIds({
            arCalibration: existingData.arCalibration ?? null,
            arRegistration: existingData.arRegistration ?? null,
          })
        : [];
      const prevCalibrationBoardId =
        typeof existingData?.arCalibration?.boardId === 'string'
          ? existingData.arCalibration.boardId.trim()
          : null;

      // Read every affected board document BEFORE issuing any writes (Firestore requirement)
      const allBoardIds = normalizeUsedBoardIds([...prevBoardIds, ...nextBoardIds]);
      const boardSnaps = new Map<string, DocumentSnapshot<DocumentData>>();
      for (const boardId of allBoardIds) {
        const boardRef = doc(db, 'users', userId, 'arBoards', boardId);
        boardSnaps.set(boardId, await tx.get(boardRef));
      }

      // Validate that every retained/new referenced board can accept this project
      for (const boardId of nextBoardIds) {
        const boardSnap = boardSnaps.get(boardId)!;
        if (boardSnap.exists()) {
          const data = boardSnap.data();
          if (data.lifecycleState === 'deleting') {
            throw new Error(
              `Cannot save project "${project.name}": registration board ${boardId} is currently being deleted. Select a different board or retry after deletion cancels.`
            );
          }
        } else if (nextCalibrationBoardId === boardId && prevCalibrationBoardId !== boardId) {
          throw new Error(
            `Cannot assign project "${project.name}" to registration board ${boardId}: board does not exist or has been deleted.`
          );
        }
      }

      // Apply reference additions for retained/newly attached boards
      for (const boardId of nextBoardIds) {
        const boardSnap = boardSnaps.get(boardId)!;
        if (!boardSnap.exists()) continue;
        const data = boardSnap.data();
        const currentRefs = Array.isArray(data.referencedByProjectIds)
          ? data.referencedByProjectIds
          : [];
        const updatedRefs = normalizeUsedBoardIds([...currentRefs, project.id]);
        if (
          updatedRefs.length !== currentRefs.length ||
          updatedRefs.some((id, idx) => id !== currentRefs[idx]) ||
          data.lifecycleState !== 'active'
        ) {
          const boardRef = doc(db, 'users', userId, 'arBoards', boardId);
          tx.set(
            boardRef,
            {
              lifecycleState: 'active',
              referencedByProjectIds: updatedRefs,
            },
            { merge: true }
          );
        }
      }

      // Apply reference removals for detached boards
      for (const boardId of prevBoardIds) {
        if (nextBoardIds.includes(boardId)) continue;
        const boardSnap = boardSnaps.get(boardId)!;
        if (!boardSnap.exists()) continue;
        const data = boardSnap.data();
        const currentRefs: string[] = Array.isArray(data.referencedByProjectIds)
          ? data.referencedByProjectIds
          : [];
        const updatedRefs = normalizeUsedBoardIds(
          currentRefs.filter((id) => id !== project.id)
        );
        const boardRef = doc(db, 'users', userId, 'arBoards', boardId);
        tx.set(
          boardRef,
          { referencedByProjectIds: updatedRefs },
          { merge: true }
        );
      }

      tx.set(projectRef, payload);
    });
  } catch (error) {
    console.error('Error saving project to Firestore:', error);
    throw error;
  }
};

// Delete a breakdown project from Firestore and atomically remove its ID from any
// referenced AR board's `referencedByProjectIds`.
export const deleteProjectFromFirestore = async (userId: string, projectId: string) => {
  try {
    const projectRef = doc(db, 'users', userId, 'projects', projectId);
    await runTransaction(db, async (tx) => {
      const projectSnap = await tx.get(projectRef);
      if (!projectSnap.exists()) return;

      const data = projectSnap.data();
      const prevBoardIds = extractProjectReferencedBoardIds({
        arCalibration: data.arCalibration ?? null,
        arRegistration: data.arRegistration ?? null,
      });

      const boardSnaps = new Map<string, DocumentSnapshot<DocumentData>>();
      for (const boardId of prevBoardIds) {
        const boardRef = doc(db, 'users', userId, 'arBoards', boardId);
        boardSnaps.set(boardId, await tx.get(boardRef));
      }

      for (const boardId of prevBoardIds) {
        const boardSnap = boardSnaps.get(boardId)!;
        if (!boardSnap.exists()) continue;
        const bData = boardSnap.data();
        const currentRefs: string[] = Array.isArray(bData.referencedByProjectIds)
          ? bData.referencedByProjectIds
          : [];
        const updatedRefs = normalizeUsedBoardIds(
          currentRefs.filter((id) => id !== projectId)
        );
        const boardRef = doc(db, 'users', userId, 'arBoards', boardId);
        tx.set(boardRef, { referencedByProjectIds: updatedRefs }, { merge: true });
      }

      tx.delete(projectRef);
    });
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

// Update ONLY descriptive metadata (name, updatedAt) of an existing physical AR board.
// Never modifies marker IDs, dictionary, coordinates, dimensions, or lifecycle/reference fields.
export const updateArBoardMetadataInFirestore = async (
  userId: string,
  boardId: string,
  update: ArBoardMetadataUpdate
): Promise<ArRegistrationBoard> => {
  const boardRef = doc(db, 'users', userId, 'arBoards', boardId);
  return runTransaction(db, async (tx) => {
    const boardSnap = await tx.get(boardRef);
    if (!boardSnap.exists()) {
      throw new Error(
        `Board "${boardId}" was not found. New boards must be created through atomic allocation.`
      );
    }

    const existing = parseArBoardDoc(boardSnap.data());
    if (!existing) {
      throw new Error(`Board "${boardId}" contains corrupted physical geometry data.`);
    }

    const metaRef = doc(db, 'users', userId, 'arMeta', existing.dictionary);
    const metaSnap = await tx.get(metaRef);

    const updated = applyBoardMetadataUpdate(existing, update);
    assertBoardIdentityImmutable(existing, updated);

    // Ensure marker IDs & boardId remain recorded in the monotonic ledger
    const currentUsedMarkers =
      metaSnap.exists() && Array.isArray(metaSnap.data().usedMarkerIds)
        ? metaSnap.data().usedMarkerIds
        : [];
    const currentUsedBoards =
      metaSnap.exists() && Array.isArray(metaSnap.data().usedBoardIds)
        ? metaSnap.data().usedBoardIds
        : [];

    tx.set(metaRef, {
      dictionary: existing.dictionary,
      usedMarkerIds: normalizeUsedMarkerIds(existing.dictionary, [
        ...currentUsedMarkers,
        ...existing.markers.map((m) => m.id),
      ]),
      usedBoardIds: normalizeUsedBoardIds([...currentUsedBoards, existing.boardId]),
      updatedAt: updated.updatedAt,
      userId,
    });

    // Merge ONLY descriptive metadata so physical identity, lifecycleState,
    // and referencedByProjectIds remain strictly untouched.
    tx.set(
      boardRef,
      {
        name: updated.name,
        updatedAt: updated.updatedAt,
      },
      { merge: true }
    );

    return updated;
  });
};

// Save an existing reusable physical AR registration board to Firestore.
// Enforces physical identity immutability and rejects unknown boards so updates
// cannot bypass atomic marker ID allocation.
export const saveArBoardToFirestore = async (
  userId: string,
  board: ArRegistrationBoard
): Promise<ArRegistrationBoard> => {
  if (!isValidArBoardRecord(board)) {
    throw new Error('Refusing to save invalid AR registration board data.');
  }

  const boardRef = doc(db, 'users', userId, 'arBoards', board.boardId);
  try {
    return await runTransaction(db, async (tx) => {
      const boardSnap = await tx.get(boardRef);
      if (!boardSnap.exists()) {
        throw new Error(
          `Board "${board.boardId}" does not exist. New boards must be created through atomic allocation (createArBoardAtomicInFirestore).`
        );
      }

      const existing = parseArBoardDoc(boardSnap.data());
      if (!existing) {
        throw new Error(`Existing board "${board.boardId}" failed validation.`);
      }

      assertBoardIdentityImmutable(existing, board);
      const updated = applyBoardMetadataUpdate(existing, {
        name: board.name,
        updatedAt: board.updatedAt,
      });

      const metaRef = doc(db, 'users', userId, 'arMeta', existing.dictionary);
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
        dictionary: existing.dictionary,
        usedMarkerIds: normalizeUsedMarkerIds(existing.dictionary, [
          ...currentUsedMarkers,
          ...existing.markers.map((m) => m.id),
        ]),
        usedBoardIds: normalizeUsedBoardIds([...currentUsedBoards, existing.boardId]),
        updatedAt: updated.updatedAt,
        userId,
      });

      tx.set(
        boardRef,
        {
          name: updated.name,
          updatedAt: updated.updatedAt,
        },
        { merge: true }
      );

      return updated;
    });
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
        tx.set(boardRef, {
          ...serializeArBoardPayload(userId, board),
          lifecycleState: 'active',
          referencedByProjectIds: [],
        });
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

    tx.set(boardRef, {
      ...serializeArBoardPayload(userId, board),
      lifecycleState: 'active',
      referencedByProjectIds: [],
    });
    return board;
  });
};

// Safely delete a reusable AR registration board from Firestore using a 2-phase
// lifecycle lock (`active` -> `deleting` -> verify projects -> delete):
//   Phase 1: Atomically mark the board `lifecycleState: 'deleting'` if no active
//            references exist (verified against fresh `projects` if stale ids remain).
//            From this moment, `saveProjectToFirestore` transactions see `'deleting'`
//            and refuse to attach any new/updated project to this board.
//   Phase 2: Scan all `projects` docs to catch legacy Stage 1 `arRegistration` or
//            pre-Stage-1.2.1 references not yet recorded in `referencedByProjectIds`.
//            If any reference is found, atomically roll back to `'active'` and throw.
//   Phase 3: Atomically keep deleted marker IDs & boardId permanently reserved in
//            `arMeta/{dictionary}` and delete the board document.
export const deleteArBoardSafelyFromFirestore = async (
  userId: string,
  boardId: string
): Promise<void> => {
  const boardRef = doc(db, 'users', userId, 'arBoards', boardId);

  const loadRemoteProjects = async () => {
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
    return remoteProjects;
  };

  const formatBlockedError = (
    refs: ReturnType<typeof findProjectsReferencingBoard>
  ) => {
    const names = refs.map((r) => `"${r.projectName}"`).join(', ');
    return new Error(
      `Cannot delete board ${boardId} because it is still referenced by ${refs.length} project${
        refs.length === 1 ? '' : 's'
      }: ${names}. Reassign those projects to another board first.`
    );
  };

  // Phase 1: Atomically claim `lifecycleState: 'deleting'`
  const phase1Result = await runTransaction(db, async (tx) => {
    const boardSnap = await tx.get(boardRef);
    if (!boardSnap.exists()) {
      throw new Error(`Board ${boardId} was not found in your account.`);
    }

    const data = boardSnap.data();
    const recordedRefs = normalizeUsedBoardIds(
      Array.isArray(data.referencedByProjectIds) ? data.referencedByProjectIds : []
    );

    if (recordedRefs.length > 0) {
      return { claimed: false as const, recordedRefs };
    }

    if (data.lifecycleState !== 'deleting') {
      const now = new Date().toISOString();
      tx.set(
        boardRef,
        {
          lifecycleState: 'deleting',
          deletingStartedAt: now,
          updatedAt: now,
        },
        { merge: true }
      );
    }

    return { claimed: true as const, recordedRefs: [] as string[] };
  });

  if (!phase1Result.claimed) {
    // Verify against authoritative project docs (self-heals stale IDs if deleted out-of-band)
    const remoteProjects = await loadRemoteProjects();
    const liveRefs = findProjectsReferencingBoard(boardId, remoteProjects);
    if (liveRefs.length > 0) {
      throw formatBlockedError(liveRefs);
    }

    // Recorded refs were stale — clear them and claim `'deleting'` atomically
    await runTransaction(db, async (tx) => {
      const boardSnap = await tx.get(boardRef);
      if (!boardSnap.exists()) {
        throw new Error(`Board ${boardId} was not found in your account.`);
      }
      const data = boardSnap.data();
      const currentRefs = normalizeUsedBoardIds(
        Array.isArray(data.referencedByProjectIds) ? data.referencedByProjectIds : []
      );
      if (currentRefs.some((id) => !phase1Result.recordedRefs.includes(id))) {
        throw new Error(
          `Cannot delete board ${boardId} because a project was just linked to it. Please try again.`
        );
      }
      const now = new Date().toISOString();
      tx.set(
        boardRef,
        {
          referencedByProjectIds: [],
          lifecycleState: 'deleting',
          deletingStartedAt: now,
          updatedAt: now,
        },
        { merge: true }
      );
    });
  }

  // Phase 2: Full scan for any legacy Stage 1 / pre-Stage-1.2.1 references
  const remoteProjects = await loadRemoteProjects();
  const refs = findProjectsReferencingBoard(boardId, remoteProjects);
  if (refs.length > 0) {
    // Roll back `'deleting'` -> `'active'` and backfill discovered project IDs
    await runTransaction(db, async (tx) => {
      const boardSnap = await tx.get(boardRef);
      if (!boardSnap.exists()) return;
      const data = boardSnap.data();
      const currentRefs = Array.isArray(data.referencedByProjectIds)
        ? data.referencedByProjectIds
        : [];
      const mergedRefs = normalizeUsedBoardIds([
        ...currentRefs,
        ...refs.map((r) => r.projectId),
      ]);
      tx.set(
        boardRef,
        {
          lifecycleState: 'active',
          deletingStartedAt: deleteField(),
          referencedByProjectIds: mergedRefs,
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
    });
    throw formatBlockedError(refs);
  }

  // Phase 3: Permanently reserve marker IDs & delete board doc atomically
  await runTransaction(db, async (tx) => {
    const boardSnap = await tx.get(boardRef);
    if (!boardSnap.exists()) {
      return;
    }

    const data = boardSnap.data();
    const currentRefs = normalizeUsedBoardIds(
      Array.isArray(data.referencedByProjectIds) ? data.referencedByProjectIds : []
    );
    if (currentRefs.length > 0) {
      tx.set(
        boardRef,
        {
          lifecycleState: 'active',
          deletingStartedAt: deleteField(),
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
      throw new Error(
        `Cannot delete board ${boardId} because a project reference was added concurrently.`
      );
    }

    if (data.lifecycleState !== 'deleting') {
      throw new Error(
        `Board ${boardId} changed state during deletion. Please retry.`
      );
    }

    const parsed = parseArBoardDoc(data);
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

