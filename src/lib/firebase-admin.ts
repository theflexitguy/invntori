import { initializeApp, getApps, cert, type App } from "firebase-admin/app";
import { getAuth, type Auth } from "firebase-admin/auth";
import { getFirestore, type Firestore } from "firebase-admin/firestore";

export class AdminNotConfiguredError extends Error {
  constructor() {
    super("Firebase Admin is not configured on this server.");
    this.name = "AdminNotConfiguredError";
  }
}

/**
 * Initialised on first use so builds and unauthenticated requests never need
 * credentials. Credentials come from FIREBASE_SERVICE_ACCOUNT_KEY (base64
 * service-account JSON) or Application Default Credentials on GCP.
 */
function app(): App {
  const existing = getApps()[0];
  if (existing) return existing;

  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (raw) {
    const serviceAccount = JSON.parse(Buffer.from(raw, "base64").toString("utf-8"));
    return initializeApp({ credential: cert(serviceAccount), projectId: serviceAccount.project_id });
  }
  const projectId = process.env.FIREBASE_PROJECT_ID ?? process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
  if (!projectId) throw new AdminNotConfiguredError();
  return initializeApp({ projectId });
}

export function getAdminDb(): Firestore {
  return getFirestore(app());
}

export function getAdminAuth(): Auth {
  return getAuth(app());
}

export function adminProjectId(): string | undefined {
  return app().options.projectId;
}
