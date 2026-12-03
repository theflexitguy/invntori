import { initializeApp, getApps, cert, type App, type ServiceAccount } from "firebase-admin/app";
import { getAuth, type Auth } from "firebase-admin/auth";
import { getFirestore, type Firestore } from "firebase-admin/firestore";

export class AdminNotConfiguredError extends Error {
  constructor(message = "Firebase Admin is not configured on this server.") {
    super(message);
    this.name = "AdminNotConfiguredError";
  }
}

/**
 * Environments where Application Default Credentials exist without a key:
 * an explicit credentials file, Cloud Run, Cloud Functions or App Engine.
 * Elsewhere (Vercel, local dev) a project ID alone has no credentials, and
 * revocation checks would fail as if every token were bad.
 */
function hasApplicationDefaultCredentials(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.GOOGLE_APPLICATION_CREDENTIALS || env.K_SERVICE || env.FUNCTION_TARGET || env.GAE_SERVICE);
}

/**
 * Initialised on first use so builds and unauthenticated requests never need
 * credentials. Credentials come from FIREBASE_SERVICE_ACCOUNT_KEY (base64
 * service-account JSON) or Application Default Credentials on GCP.
 */
function app(): App {
  const existing = getApps()[0];
  if (existing) return existing;

  const env = process.env;
  const raw = env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (raw) {
    let serviceAccount: ServiceAccount & { project_id?: string };
    try {
      serviceAccount = JSON.parse(Buffer.from(raw, "base64").toString("utf-8"));
    } catch {
      throw new AdminNotConfiguredError("FIREBASE_SERVICE_ACCOUNT_KEY is not base64-encoded service-account JSON.");
    }
    return initializeApp({ credential: cert(serviceAccount), projectId: serviceAccount.project_id });
  }
  if (!hasApplicationDefaultCredentials(env)) {
    throw new AdminNotConfiguredError("Firebase Admin has no service-account credentials (FIREBASE_SERVICE_ACCOUNT_KEY is not set).");
  }
  const projectId = env.FIREBASE_PROJECT_ID ?? env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ?? env.GOOGLE_CLOUD_PROJECT;
  if (!projectId) throw new AdminNotConfiguredError();
  return initializeApp({ projectId });
}

/** Admin SDK errors that mean the server's own credentials are unusable, not that the caller's token is bad. */
export function isAdminCredentialError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === "app/invalid-credential";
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
