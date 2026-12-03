import { initializeApp, getApps, getApp } from "firebase/app";
import { getAuth, createUserWithEmailAndPassword, deleteUser, sendPasswordResetEmail, signOut } from "firebase/auth";
import { getFirestore } from "firebase/firestore";
import { getFunctions } from "firebase/functions";
import type { CreatedAccount } from "@/lib/employee-provisioning";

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
 * instance, so the signed-in admin's own session is left untouched. The
 * secondary app stays signed in as the new user until `release`, so `remove`
 * can still delete the account if its records fail to save.
 */
export async function createEmployeeAuthUser(email: string, password: string): Promise<CreatedAccount> {
  const creatorApp = getApps().some((a) => a.name === CREATOR_APP)
    ? getApp(CREATOR_APP)
    : initializeApp(firebaseConfig, CREATOR_APP);
  const creatorAuth = getAuth(creatorApp);
  const cred = await createUserWithEmailAndPassword(creatorAuth, email, password);
  return {
    uid: cred.user.uid,
    remove: () => deleteUser(cred.user),
    release: () => signOut(creatorAuth),
  };
}

/** Emails the employee a link to choose their own password. */
export async function sendEmployeePasswordReset(email: string): Promise<void> {
  await sendPasswordResetEmail(auth, email);
}
