import { initializeApp, getApps, cert } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

function init() {
  if (getApps().length > 0) return getApps()[0];

  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (raw) {
    const serviceAccount = JSON.parse(Buffer.from(raw, "base64").toString("utf-8"));
    return initializeApp({ credential: cert(serviceAccount) });
  }

  // Fall back to Application Default Credentials (works on GCP/Cloud Run)
  return initializeApp({ projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID });
}

export const adminDb = getFirestore(init());
