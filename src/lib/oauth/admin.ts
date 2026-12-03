import { getAdminAuth, getAdminDb } from "@/lib/firebase-admin";
import { findEmployeeForUid } from "@/lib/mcp/auth";
import { ToolError } from "@/lib/mcp/types";
import { oauthKey } from "@/lib/oauth/config";
import type { OAuthDeps } from "@/lib/oauth/server";
import { firestoreOAuthStore } from "@/lib/oauth/store";

/** Throws OAuthNotConfiguredError when the server has no service account key. */
export function adminOAuthDeps(): OAuthDeps {
  const key = oauthKey();
  const db = getAdminDb();
  return {
    store: firestoreOAuthStore(db, key),
    key,
    now: Date.now,
    verifyIdToken: async (idToken) => {
      const decoded = await getAdminAuth().verifyIdToken(idToken, true);
      return { uid: decoded.uid, email: decoded.email, authTime: decoded.auth_time * 1000 };
    },
    findEmployee: (uid) => findEmployeeForUid(db, uid),
    accountStatus: async (uid) => {
      try {
        const user = await getAdminAuth().getUser(uid);
        return { disabled: user.disabled, validSince: user.tokensValidAfterTime ? Date.parse(user.tokensValidAfterTime) : null };
      } catch (err) {
        if ((err as { code?: string }).code === "auth/user-not-found") return null;
        throw err;
      }
    },
  };
}

/**
 * Bot callers have no Firebase ID token, and their OAuth token must never be
 * forwarded. When a tool needs a callable Cloud Function, mint a short-lived
 * ID token for the same uid so the function still sees that user.
 */
export function idTokenMinter(uid: string, fetchImpl: typeof fetch = fetch): () => Promise<string> {
  let pending: Promise<string> | null = null;
  return () => {
    pending ??= (async () => {
      const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY;
      if (!apiKey) throw new ToolError("Cloud Functions are not configured on this server.");
      const customToken = await getAdminAuth().createCustomToken(uid);
      const res = await fetchImpl(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${apiKey}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: customToken, returnSecureToken: true }),
      });
      const body = (await res.json().catch(() => ({}))) as { idToken?: string };
      if (!res.ok || !body.idToken) throw new ToolError("Could not act as you in Cloud Functions. Try again.");
      return body.idToken;
    })();
    pending.catch(() => (pending = null));
    return pending;
  };
}
