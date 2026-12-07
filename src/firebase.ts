import { deleteApp, getApps, initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  indexedDBLocalPersistence,
  inMemoryPersistence,
  onAuthStateChanged,
  sendPasswordResetEmail,
  setPersistence,
  signInAnonymously,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User as FirebaseUser,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  memoryLocalCache,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from 'firebase/firestore';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { getStorage, ref as storageRef, uploadBytes, getDownloadURL } from 'firebase/storage';
import { FIREBASE_APP_CONFIG as firebaseConfig } from './firebaseConfig';

const app = initializeApp(firebaseConfig);
const configuredFirestoreDatabaseId = firebaseConfig.firestoreDatabaseId || '(default)';
const isDefaultFirestoreDb = !configuredFirestoreDatabaseId || configuredFirestoreDatabaseId === '(default)';

// Enable Firestore Offline Persistence (IndexedDB persistentLocalCache + multi-tab sync)
// so data stays saved locally during temporary internet drops and syncs automatically to Cloud Firestore.
function initPersistentFirestore(): { db: Firestore; offlinePersistenceEnabled: boolean } {
  try {
    const instance = isDefaultFirestoreDb
      ? initializeFirestore(app, {
          localCache: persistentLocalCache({
            tabManager: persistentMultipleTabManager(),
          }),
        })
      : initializeFirestore(
          app,
          {
            localCache: persistentLocalCache({
              tabManager: persistentMultipleTabManager(),
            }),
          },
          configuredFirestoreDatabaseId
        );
    return { db: instance, offlinePersistenceEnabled: true };
  } catch {
    try {
      const singleTabInstance = isDefaultFirestoreDb
        ? initializeFirestore(app, {
            localCache: persistentLocalCache(),
          })
        : initializeFirestore(
            app,
            {
              localCache: persistentLocalCache(),
            },
            configuredFirestoreDatabaseId
          );
      return { db: singleTabInstance, offlinePersistenceEnabled: true };
    } catch {
      try {
        const memInstance = isDefaultFirestoreDb
          ? initializeFirestore(app, { localCache: memoryLocalCache() })
          : initializeFirestore(app, { localCache: memoryLocalCache() }, configuredFirestoreDatabaseId);
        return { db: memInstance, offlinePersistenceEnabled: false };
      } catch {
        return {
          db: isDefaultFirestoreDb ? getFirestore(app) : getFirestore(app, configuredFirestoreDatabaseId),
          offlinePersistenceEnabled: false,
        };
      }
    }
  }
}

const firestoreInit = initPersistentFirestore();
export const db: Firestore = firestoreInit.db;
export const FIRESTORE_OFFLINE_PERSISTENCE_ENABLED = firestoreInit.offlinePersistenceEnabled;
export const auth = getAuth(app);
export const functions = getFunctions(app, 'us-central1');
export const storage = getStorage(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

// Permanently enable browserLocalPersistence so Firebase Auth survives page reloads,
// tab restarts, PWA relaunches, and Render/container server restarts.
export const firebasePersistenceReady: Promise<void> = setPersistence(auth, browserLocalPersistence).catch(
  async () => {
    try {
      await setPersistence(auth, indexedDBLocalPersistence);
    } catch {
      // Restricted browser storage fallback — default SDK persistence remains active
    }
  }
);

/**
 * Waits until Firebase Auth has finished restoring any persisted session from
 * browserLocalPersistence / IndexedDB before the app decides whether the user is signed out.
 */
export async function waitForInitialFirebaseAuth(timeoutMs = 6000): Promise<FirebaseUser | null> {
  await firebasePersistenceReady;
  if (typeof (auth as any).authStateReady === 'function') {
    try {
      await Promise.race([
        (auth as any).authStateReady(),
        new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
      ]);
      return auth.currentUser;
    } catch {
      // Fall through to onAuthStateChanged listener
    }
  }
  return new Promise<FirebaseUser | null>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        unsub();
        resolve(auth.currentUser);
      }
    }, timeoutMs);
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        unsub();
        resolve(fbUser);
      }
    });
  });
}

// Configured Google Chat Workspace OAuth scopes (user-delegated scopes registered on the OAuth brand)
export const GOOGLE_CHAT_SCOPES: string[] = [
  'https://www.googleapis.com/auth/chat.admin.delete',
  'https://www.googleapis.com/auth/chat.admin.memberships',
  'https://www.googleapis.com/auth/chat.admin.memberships.readonly',
  'https://www.googleapis.com/auth/chat.admin.spaces',
  'https://www.googleapis.com/auth/chat.admin.spaces.readonly',
  'https://www.googleapis.com/auth/chat.customemojis',
  'https://www.googleapis.com/auth/chat.customemojis.readonly',
  'https://www.googleapis.com/auth/chat.delete',
  'https://www.googleapis.com/auth/chat.memberships',
  'https://www.googleapis.com/auth/chat.memberships.app',
  'https://www.googleapis.com/auth/chat.memberships.readonly',
  'https://www.googleapis.com/auth/chat.messages',
  'https://www.googleapis.com/auth/chat.messages.create',
  'https://www.googleapis.com/auth/chat.messages.reactions',
  'https://www.googleapis.com/auth/chat.messages.reactions.create',
  'https://www.googleapis.com/auth/chat.messages.reactions.readonly',
  'https://www.googleapis.com/auth/chat.messages.readonly',
  'https://www.googleapis.com/auth/chat.spaces',
  'https://www.googleapis.com/auth/chat.spaces.create',
  'https://www.googleapis.com/auth/chat.spaces.readonly',
  'https://www.googleapis.com/auth/chat.users.readstate',
  'https://www.googleapis.com/auth/chat.users.readstate.readonly',
  'https://www.googleapis.com/auth/chat.users.sections',
  'https://www.googleapis.com/auth/chat.users.sections.readonly',
  'https://www.googleapis.com/auth/chat.users.spacesettings',
];

export const googleChatProvider = new GoogleAuthProvider();
GOOGLE_CHAT_SCOPES.forEach((scope) => googleChatProvider.addScope(scope));
googleChatProvider.setCustomParameters({ prompt: 'select_account' });

// Strict in-memory caching for Google Chat OAuth access token (never stored in localStorage/sessionStorage)
let isSigningInGoogleChat = false;
let cachedGoogleChatAccessToken: string | null = null;

// Automatically clear in-memory access token whenever Firebase Auth signs out
onAuthStateChanged(auth, (fbUser) => {
  if (!fbUser) {
    cachedGoogleChatAccessToken = null;
  }
});

export async function uploadImageToFirebaseStorage(
  file: File,
  folder: 'upi_qr' | 'payment_receipts'
): Promise<string | null> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return null;
  if (file.size > 3 * 1024 * 1024) return null;
  if (!/^image\/(png|jpeg|jpg|webp)$/.test(file.type)) return null;

  const safeExt = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
  const path =
    folder === 'upi_qr'
      ? `upi_qr/official_qr_${Date.now()}.${safeExt}`
      : `payment_receipts/${user.uid}/receipt_${Date.now()}.${safeExt}`;

  try {
    const fileRef = storageRef(storage, path);
    const uploadPromise = uploadBytes(fileRef, file, { contentType: file.type }).then(() =>
      getDownloadURL(fileRef)
    );
    const timeoutPromise = new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000));
    return await Promise.race([uploadPromise, timeoutPromise]);
  } catch {
    // Gracefully fall back to secure backend upload if Storage bucket is not activated on project
    return null;
  }
}

export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
export const FIRESTORE_DATABASE_ID = configuredFirestoreDatabaseId;
export const PRIMARY_ADMIN_EMAIL = 'izharahmad46@gmail.com';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  };
}

export interface FirestoreWriteErrorBannerEvent {
  code: string;
  message: string;
  operation: string;
  path: string | null;
  timestamp: number;
}

type FirestoreWriteErrorListener = (event: FirestoreWriteErrorBannerEvent) => void;
const firestoreWriteErrorListeners = new Set<FirestoreWriteErrorListener>();

export function extractFirebaseErrorCode(error: unknown): string {
  if (!error) return 'unknown';
  const rawCode = typeof (error as any)?.code === 'string' ? String((error as any).code).trim() : '';
  if (rawCode) return rawCode;
  const rawMsg = error instanceof Error ? error.message : String(error);
  // Check if message is JSON-encoded FirestoreErrorInfo
  try {
    if (rawMsg.trim().startsWith('{')) {
      const parsed = JSON.parse(rawMsg);
      if (parsed && typeof parsed.error === 'string') {
        const inner = extractFirebaseErrorCode(parsed.error);
        if (inner !== 'unknown') return inner;
      }
    }
  } catch {
    // Not JSON
  }
  const bracketMatch = rawMsg.match(/\[([a-z0-9_-]+\/[a-z0-9_-]+|permission-denied|unauthenticated|unavailable|failed-precondition|invalid-argument|not-found|already-exists|resource-exhausted)\]/i);
  if (bracketMatch?.[1]) return bracketMatch[1].toLowerCase();
  const parenMatch = rawMsg.match(/\(([a-z0-9_-]+\/[a-z0-9_-]+)\)/i);
  if (parenMatch?.[1]) return parenMatch[1].toLowerCase();
  if (/missing or insufficient permissions|permission[-_ ]denied/i.test(rawMsg)) return 'permission-denied';
  if (/unauthenticated|not signed in|not authenticated|auth session/i.test(rawMsg)) return 'unauthenticated';
  if (/operation-not-allowed/i.test(rawMsg)) return 'auth/operation-not-allowed';
  if (/admin-restricted-operation/i.test(rawMsg)) return 'auth/admin-restricted-operation';
  if (/client is offline|unavailable|network-request-failed/i.test(rawMsg)) return 'unavailable';
  if (/quota exceeded|resource-exhausted/i.test(rawMsg)) return 'resource-exhausted';
  return 'firestore-error';
}

export function formatReadableFirestoreError(error: unknown, path?: string | null): string {
  const code = extractFirebaseErrorCode(error);
  let baseMsg = error instanceof Error ? error.message : String(error || 'Unknown Firebase error');
  try {
    if (baseMsg.trim().startsWith('{')) {
      const parsed = JSON.parse(baseMsg);
      if (parsed && typeof parsed.error === 'string') {
        baseMsg = parsed.error;
      }
    }
  } catch {
    // Keep baseMsg
  }
  const pathSuffix = path ? ` [path: ${path}]` : '';
  if (code === 'auth/admin-restricted-operation' || code === 'auth/operation-not-allowed') {
    return `[${code}] Firebase Authentication provider (Anonymous / Email-Password) is disabled in Firebase Console (${FIREBASE_PROJECT_ID}). Enable it in Authentication → Sign-in method or sign in with Google.${pathSuffix}`;
  }
  if (code === 'permission-denied') {
    return `[permission-denied] Firestore rejected the write (${baseMsg}). Ensure you are signed into Firebase Auth as this committee's Owner/Admin.${pathSuffix}`;
  }
  if (code === 'unauthenticated') {
    return `[unauthenticated] Firebase Authentication session is missing (${baseMsg}). Sign in with Google or enable Email/Password & Anonymous Auth.${pathSuffix}`;
  }
  return baseMsg.includes(`[${code}]`) ? `${baseMsg}${pathSuffix}` : `[${code}] ${baseMsg}${pathSuffix}`;
}

export function emitFirestoreWriteError(
  error: unknown,
  operation: string,
  path: string | null
): FirestoreWriteErrorBannerEvent {
  const code = extractFirebaseErrorCode(error);
  const message = formatReadableFirestoreError(error, path);
  const evt: FirestoreWriteErrorBannerEvent = {
    code,
    message,
    operation,
    path,
    timestamp: Date.now(),
  };
  console.error(`[Firebase ${operation} FAILED]`, evt);
  firestoreWriteErrorListeners.forEach((listener) => {
    try {
      listener(evt);
    } catch {
      // Never break caller
    }
  });
  return evt;
}

export function subscribeToFirestoreWriteErrors(listener: FirestoreWriteErrorListener): () => void {
  firestoreWriteErrorListeners.add(listener);
  return () => {
    firestoreWriteErrorListeners.delete(listener);
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) || [],
    },
    operationType,
    path,
  };
  emitFirestoreWriteError(error, operationType, path);
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function signInWithGoogle(): Promise<FirebaseUser> {
  await firebasePersistenceReady;
  const result = await signInWithPopup(auth, googleProvider);
  return result.user;
}

/**
 * Deterministic synthetic email for custom Owner IDs when an owner registers
 * without a personal email address (used ONLY if Email/Password Auth is enabled).
 */
export function buildOwnerAuthEmail(ownerUniqueId: string, providedEmail?: string): string {
  const cleanEmail = String(providedEmail || '').trim().toLowerCase();
  if (cleanEmail && /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(cleanEmail)) {
    return cleanEmail;
  }
  const slug = String(ownerUniqueId || 'owner')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `${slug || 'owner'}@owners.amanat.app`;
}

/**
 * Optionally registers a new Owner's credentials in Firebase Authentication
 * under browserLocalPersistence. Returns null cleanly if Email/Password auth
 * is not enabled in Firebase Console (caller falls back to signInAnonymously).
 */
export async function tryRegisterOwnerFirebaseEmailPassword(params: {
  ownerUniqueId: string;
  password: string;
  fullName: string;
  email?: string;
}): Promise<{ user: FirebaseUser; idToken: string } | null> {
  const authEmail = buildOwnerAuthEmail(params.ownerUniqueId, params.email);
  try {
    await firebasePersistenceReady;
    const cred = await createUserWithEmailAndPassword(auth, authEmail, params.password);
    try {
      await updateProfile(cred.user, { displayName: params.fullName.trim().slice(0, 120) });
    } catch {
      // Non-fatal
    }
    const idToken = await cred.user.getIdToken(true);
    return { user: cred.user, idToken };
  } catch (err: any) {
    const code = String(err?.code || '');
    if (code === 'auth/email-already-in-use') {
      try {
        const cred = await signInWithEmailAndPassword(auth, authEmail, params.password);
        const idToken = await cred.user.getIdToken(true);
        return { user: cred.user, idToken };
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * Optionally signs an existing Owner into Firebase Authentication using their
 * Owner ID / email + password so browserLocalPersistence keeps them signed in.
 */
export async function trySignInOwnerFirebaseEmailPassword(params: {
  loginId: string;
  password: string;
  email?: string;
}): Promise<{ user: FirebaseUser; idToken: string } | null> {
  const authEmail = buildOwnerAuthEmail(params.loginId, params.email);
  try {
    await firebasePersistenceReady;
    const cred = await signInWithEmailAndPassword(auth, authEmail, params.password);
    const idToken = await cred.user.getIdToken(true);
    return { user: cred.user, idToken };
  } catch {
    return null;
  }
}

export interface EnsureFirebaseAuthResult {
  user: FirebaseUser | null;
  idToken: string | null;
  method: 'existing' | 'email_password' | 'anonymous' | 'failed';
  errorCode?: string;
  errorMessage?: string;
}

/**
 * Guarantees an active Firebase Authentication session (`request.auth != null`)
 * for EVERY login method (Owner ID/Password, Admin ID/Password, Member ID/Password,
 * and New Committee Registration) BEFORE any Firestore read/write is attempted.
 *
 * Order:
 *  1. Reuse active Firebase session (unless switching to a different explicit email).
 *  2. Try Email/Password (`createUserWithEmailAndPassword` for registration or `signInWithEmailAndPassword` for login).
 *  3. Fall back to `signInAnonymously(auth)` so custom ID logins still get a real Firebase Auth UID.
 *  4. If all providers fail (e.g. `auth/admin-restricted-operation` / `auth/operation-not-allowed`),
 *     emit a visible red Firebase error alert with the exact error code (never silent!).
 */
export async function ensureFirebaseAuthSession(params: {
  mode: 'login' | 'register' | 'anonymous';
  loginId?: string;
  email?: string;
  password?: string;
  fullName?: string;
  emitErrorOnFailure?: boolean;
}): Promise<EnsureFirebaseAuthResult> {
  await firebasePersistenceReady;

  const cleanEmail = String(params.email || '').trim().toLowerCase();
  const hasExplicitEmail = Boolean(cleanEmail && cleanEmail.includes('@'));

  // 1. Reuse existing Firebase Auth user if already authenticated (and matching explicit email if provided)
  if (
    auth.currentUser &&
    (!hasExplicitEmail ||
      auth.currentUser.isAnonymous ||
      auth.currentUser.email?.toLowerCase() === cleanEmail)
  ) {
    // If currently anonymous and user now provided real email + password, try upgrading to Email/Password first
    if (!(auth.currentUser.isAnonymous && params.password && (params.loginId || hasExplicitEmail))) {
      try {
        const idToken = await auth.currentUser.getIdToken(false);
        return { user: auth.currentUser, idToken, method: 'existing' };
      } catch {
        // Continue to fresh sign-in
      }
    }
  }

  let emailPasswordError: unknown = null;

  // 2. Try Email/Password authentication when credentials are provided
  if (params.mode === 'register' && params.password && (params.loginId || hasExplicitEmail)) {
    const authEmail = buildOwnerAuthEmail(params.loginId || cleanEmail, hasExplicitEmail ? cleanEmail : undefined);
    try {
      const cred = await createUserWithEmailAndPassword(auth, authEmail, params.password);
      if (params.fullName) {
        try {
          await updateProfile(cred.user, { displayName: params.fullName.trim().slice(0, 120) });
        } catch {
          // Non-fatal
        }
      }
      const idToken = await cred.user.getIdToken(true);
      return { user: cred.user, idToken, method: 'email_password' };
    } catch (err: any) {
      if (String(err?.code || '') === 'auth/email-already-in-use') {
        try {
          const cred = await signInWithEmailAndPassword(auth, authEmail, params.password);
          const idToken = await cred.user.getIdToken(true);
          return { user: cred.user, idToken, method: 'email_password' };
        } catch (signInErr) {
          emailPasswordError = signInErr;
        }
      } else {
        emailPasswordError = err;
      }
    }
  } else if (params.mode === 'login' && params.password && (params.loginId || hasExplicitEmail)) {
    const authEmail = buildOwnerAuthEmail(params.loginId || cleanEmail, hasExplicitEmail ? cleanEmail : undefined);
    try {
      const cred = await signInWithEmailAndPassword(auth, authEmail, params.password);
      const idToken = await cred.user.getIdToken(true);
      return { user: cred.user, idToken, method: 'email_password' };
    } catch (err) {
      emailPasswordError = err;
    }
  }

  // If already signed in (even anonymously) and Email/Password attempt failed, keep current active session
  if (auth.currentUser) {
    try {
      const idToken = await auth.currentUser.getIdToken(false);
      return { user: auth.currentUser, idToken, method: 'existing' };
    } catch {
      // Proceed to anonymous fallback
    }
  }

  // 3. Fallback to Anonymous Firebase Authentication so custom ID logins have request.auth != null
  try {
    const anonCred = await signInAnonymously(auth);
    const idToken = await anonCred.user.getIdToken(true);
    return { user: anonCred.user, idToken, method: 'anonymous' };
  } catch (anonErr) {
    const primaryErr = anonErr || emailPasswordError || new Error('Firebase Authentication failed.');
    const errorCode = extractFirebaseErrorCode(primaryErr);
    const errorMessage = formatReadableFirestoreError(primaryErr, 'firebase/auth');
    if (params.emitErrorOnFailure !== false) {
      emitFirestoreWriteError(primaryErr, 'AUTH', 'firebase/auth');
    }
    return {
      user: null,
      idToken: null,
      method: 'failed',
      errorCode,
      errorMessage,
    };
  }
}

export const GOOGLE_CHAT_CONSOLE_URL = `https://console.cloud.google.com/apis/api/chat.googleapis.com/hangouts-chat?project=${FIREBASE_PROJECT_ID}`;

export function initGoogleChatAuth(
  onAuthSuccess?: (user: FirebaseUser, token: string) => void,
  onAuthFailure?: () => void
) {
  return onAuthStateChanged(auth, (user: FirebaseUser | null) => {
    if (user) {
      if (cachedGoogleChatAccessToken) {
        onAuthSuccess?.(user, cachedGoogleChatAccessToken);
      } else if (!isSigningInGoogleChat) {
        cachedGoogleChatAccessToken = null;
        onAuthFailure?.();
      }
    } else {
      cachedGoogleChatAccessToken = null;
      onAuthFailure?.();
    }
  });
}

export async function signInWithGoogleChat(): Promise<{ user: FirebaseUser; accessToken: string }> {
  try {
    await firebasePersistenceReady;
    isSigningInGoogleChat = true;
    const result = await signInWithPopup(auth, googleChatProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Failed to obtain Google Chat OAuth access token from Google Sign-In.');
    }
    cachedGoogleChatAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedGoogleChatAccessToken };
  } finally {
    isSigningInGoogleChat = false;
  }
}

export async function getGoogleChatAccessToken(): Promise<string | null> {
  return cachedGoogleChatAccessToken;
}

export function clearGoogleChatAccessToken(): void {
  cachedGoogleChatAccessToken = null;
}

export async function signOutFirebase(): Promise<void> {
  cachedGoogleChatAccessToken = null;
  if (auth.currentUser) {
    await signOut(auth);
  }
}

export async function triggerFirebasePasswordResetEmail(email: string): Promise<{ email: string }> {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || cleanEmail.length > 160 || !/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(cleanEmail)) {
    throw new Error('Please enter a valid registered email address.');
  }

  try {
    await sendPasswordResetEmail(auth, cleanEmail);
    return { email: cleanEmail };
  } catch (err: any) {
    const code = String(err?.code || '');
    if (code === 'auth/user-not-found') {
      throw new Error(
        `No Firebase Auth account exists for "${cleanEmail}". Ask the user to sign in once with Firebase or register this email in Firebase Authentication first.`
      );
    }
    if (code === 'auth/invalid-email') {
      throw new Error('The email address format is invalid.');
    }
    if (code === 'auth/too-many-requests') {
      throw new Error('Too many password reset requests for this email. Please wait a few minutes and try again.');
    }
    if (code === 'auth/operation-not-allowed') {
      throw new Error(
        'Email/Password sign-in is not yet enabled in Firebase Console. Enable it under Firebase Console → Authentication → Sign-in method → Email/Password.'
      );
    }
    if (code === 'auth/network-request-failed') {
      throw new Error('Network error while contacting Firebase Authentication. Please check your internet connection.');
    }
    throw new Error(err?.message || 'Failed to send Firebase password reset email.');
  }
}

export async function invokePasswordResetCloudFunction(params: {
  email: string;
  targetUserId: string;
  targetUsername: string;
  reason?: string;
}): Promise<{ email: string; dispatchedVia: 'cloud_function' | 'firebase_auth_sdk' }> {
  const cleanEmail = String(params.email || '').trim().toLowerCase();
  if (!cleanEmail || cleanEmail.length > 160 || !/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(cleanEmail)) {
    throw new Error('Please enter a valid registered email address.');
  }

  // Prefer the deployed Firebase Callable Cloud Function when signed in via Firebase Auth
  if (auth.currentUser) {
    try {
      const triggerResetFn = httpsCallable<
        { email: string; targetUserId: string; targetUsername: string; reason?: string },
        { ok: boolean; email: string; dispatchedVia: 'cloud_function' }
      >(functions, 'triggerUserPasswordReset');

      const result = await triggerResetFn({
        email: cleanEmail,
        targetUserId: params.targetUserId,
        targetUsername: params.targetUsername,
        reason: params.reason,
      });

      if (result.data?.ok) {
        return { email: result.data.email || cleanEmail, dispatchedVia: 'cloud_function' };
      }
    } catch (err: any) {
      const code = String(err?.code || '');
      // Surface explicit authorization/validation errors directly from the Cloud Function
      if (
        code === 'functions/permission-denied' ||
        code === 'functions/invalid-argument' ||
        code === 'functions/resource-exhausted'
      ) {
        throw new Error(err?.message || 'Cloud Function rejected the password reset request.');
      }
      // If the Cloud Function is not yet deployed on this Firebase project (e.g. Starter Tier preview),
      // seamlessly fall back to calling sendPasswordResetEmail directly via the Firebase Auth SDK.
    }
  }

  const fallback = await triggerFirebasePasswordResetEmail(cleanEmail);
  return { email: fallback.email, dispatchedVia: 'firebase_auth_sdk' };
}

export interface ProvisionFirebaseAdminParams {
  fullName: string;
  email: string;
  phone: string;
  role: 'admin_main' | 'admin_secondary' | 'committee_admin';
  initialPassword?: string;
  sendResetEmail?: boolean;
}

export interface ProvisionFirebaseAdminResult {
  uid: string;
  email: string;
  role: 'admin_main' | 'admin_secondary' | 'committee_admin';
  authUserCreated: boolean;
  existingAuthUser?: boolean;
  firestoreAssignedByFunction: boolean;
  resetEmailSent: boolean;
  dispatchedVia: 'cloud_function' | 'secondary_auth_app';
}

function generateStrongTemporaryPassword(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*';
  let out = 'Sgn#9';
  for (let i = 0; i < bytes.length; i += 1) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

/**
 * Attempts Firebase Email/Password sign-in for an Admin or Member using their email
 * so Render cold-start login recovery can verify their identity against Cloud Firestore.
 */
export async function trySignInFirebaseEmailPassword(
  email: string,
  password: string
): Promise<{ user: FirebaseUser; idToken: string } | null> {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@') || !password || password.length < 6) {
    return null;
  }
  await firebasePersistenceReady;
  try {
    const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
    const idToken = await cred.user.getIdToken(true);
    return { user: cred.user, idToken };
  } catch {
    return null;
  }
}

/**
 * Creates a Firebase Authentication user for a newly appointed Admin without
 * interrupting the currently signed-in Owner's Firebase session, using an isolated
 * secondary Firebase App instance ('SecondaryAdminCreator') with inMemoryPersistence.
 *
 * - If the email already exists in Firebase Auth (`auth/email-already-in-use`), does NOT fail:
 *   returns `existingAuthUser: true` so the Owner can still link that account as Admin in Firestore.
 * - Only reports "Email/Password not enabled" on exact `auth/operation-not-allowed`.
 * - Surfaces exact Firebase error code and message for all other errors.
 */
export async function provisionFirebaseAuthAdminUser(
  params: ProvisionFirebaseAdminParams
): Promise<ProvisionFirebaseAdminResult> {
  const cleanName = String(params.fullName || '').trim().slice(0, 120);
  const cleanEmail = String(params.email || '').trim().toLowerCase().slice(0, 254);
  const cleanRole = params.role;

  if (!cleanName || cleanName.length < 2) {
    throw new Error('Admin Name is required.');
  }
  if (!cleanEmail || !/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(cleanEmail)) {
    throw new Error('Please enter a valid Admin Email address.');
  }
  if (cleanEmail === PRIMARY_ADMIN_EMAIL.toLowerCase()) {
    throw new Error('The Primary Owner email cannot be created as a secondary Admin.');
  }
  if (!auth.currentUser) {
    throw new Error('Please connect your Owner Firebase account before creating a Firebase Admin.');
  }

  const passwordToUse =
    params.initialPassword && params.initialPassword.length >= 8
      ? params.initialPassword
      : generateStrongTemporaryPassword();

  // Clean up any leftover SecondaryAdminCreator app instance before creating a fresh isolated one
  const SECONDARY_APP_NAME = 'SecondaryAdminCreator';
  const existingSecondary = getApps().find((a) => a.name === SECONDARY_APP_NAME);
  if (existingSecondary) {
    try {
      await deleteApp(existingSecondary);
    } catch {
      // Proceed even if prior app cleanup already ran
    }
  }

  const secondaryApp = initializeApp(firebaseConfig, SECONDARY_APP_NAME);
  const secondaryAuth = getAuth(secondaryApp);

  let createdUid = '';
  let authUserCreated = false;
  let existingAuthUser = false;

  try {
    await setPersistence(secondaryAuth, inMemoryPersistence);
    const cred = await createUserWithEmailAndPassword(secondaryAuth, cleanEmail, passwordToUse);
    createdUid = cred.user.uid;
    authUserCreated = true;
    try {
      await updateProfile(cred.user, { displayName: cleanName });
    } catch {
      // Non-fatal: Firestore profile stores authoritative fullName
    }
    try {
      await signOut(secondaryAuth);
    } catch {
      // Non-fatal cleanup
    }
  } catch (err: any) {
    const code = String(err?.code || '');
    if (code === 'auth/email-already-in-use') {
      // Do NOT fail when the Firebase Auth account already exists — link this user as Admin in Firestore!
      existingAuthUser = true;
      authUserCreated = false;
    } else if (code === 'auth/operation-not-allowed') {
      throw new Error(
        '[auth/operation-not-allowed] Email/Password sign-in is disabled in Firebase Console. Enable it under Authentication → Sign-in method → Email/Password.'
      );
    } else if (code === 'auth/weak-password') {
      throw new Error('[auth/weak-password] Password is too weak. Please enter at least 8 characters.');
    } else if (code === 'auth/invalid-email') {
      throw new Error('[auth/invalid-email] The Admin email address format is invalid.');
    } else {
      const detail = err?.message || 'Failed to create Firebase Auth account for the new Admin.';
      throw new Error(code ? `[${code}] ${detail}` : detail);
    }
  } finally {
    try {
      await deleteApp(secondaryApp);
    } catch {
      // Ignore cleanup error
    }
  }

  let resetEmailSent = false;
  if (params.sendResetEmail !== false) {
    try {
      await sendPasswordResetEmail(auth, cleanEmail);
      resetEmailSent = true;
    } catch {
      resetEmailSent = false;
    }
  }

  return {
    uid: createdUid,
    email: cleanEmail,
    role: cleanRole,
    authUserCreated,
    existingAuthUser,
    firestoreAssignedByFunction: false,
    resetEmailSent,
    dispatchedVia: 'secondary_auth_app',
  };
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration. Firestore client is offline.');
    }
    // Permission errors on test/connection are expected due to default-deny security rules.
  }
}

void testConnection();
