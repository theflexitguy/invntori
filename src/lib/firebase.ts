import { initializeApp, getApps, getApp } from "firebase/app";
import {
  getAuth,
  initializeAuth,
  inMemoryPersistence,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut,
  type Auth,
} from "firebase/auth";
import { getFirestore } from "firebase/firestore";
import { getFunctions } from "firebase/functions";

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

const app = getApps().find((a) => a.name === "[DEFAULT]") ?? initializeApp(firebaseConfig);

export const auth = getAuth(app);
export const db = getFirestore(app);
export const functions = getFunctions(app);

const CREATOR_APP = "employee-creator";

/**
 * Creates a Firebase Auth account for a new employee on a secondary app
 * instance, so the signed-in admin's own session is left untouched.
 */
export async function createEmployeeAuthUser(email: string, password: string): Promise<string> {
  const creatorApp = getApps().some((a) => a.name === CREATOR_APP)
    ? getApp(CREATOR_APP)
    : initializeApp(firebaseConfig, CREATOR_APP);
  const creatorAuth = getAuth(creatorApp);
  const cred = await createUserWithEmailAndPassword(creatorAuth, email, password);
  await signOut(creatorAuth);
  return cred.user.uid;
}

const CONNECT_APP = "mcp-connect";

/**
 * Sign-in for the bot Connect page. It lives on its own app instance and only
 * in memory, so connecting a bot never signs this browser in or out of the app.
 */
export function connectAuth(): Auth {
  const existing = getApps().find((a) => a.name === CONNECT_APP);
  if (existing) return getAuth(existing);
  return initializeAuth(initializeApp(firebaseConfig, CONNECT_APP), { persistence: inMemoryPersistence });
}

/** Emails the employee a link to choose their own password. */
export async function sendEmployeePasswordReset(email: string): Promise<void> {
  await sendPasswordResetEmail(auth, email);
}
