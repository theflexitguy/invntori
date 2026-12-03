import type { DocumentReference, Firestore } from "firebase-admin/firestore";
import { safeEqual, sealRecord } from "@/lib/oauth/crypto";

export type ClientAuthMethod = "none" | "client_secret_post" | "client_secret_basic";

/** All times are epoch milliseconds. Optional values are null because Firestore rejects undefined. */
export interface StoredClient {
  clientName: string | null;
  redirectUris: string[];
  authMethod: ClientAuthMethod;
  secretHash: string | null;
  createdAt: number;
}

export interface StoredCode {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  resource: string;
  scope: string;
  uid: string;
  companyID: string;
  authTime: number;
  expiresAt: number;
  usedAt: number | null;
  grantId: string | null;
}

export interface StoredGrant {
  clientId: string;
  uid: string;
  companyID: string;
  scope: string;
  resource: string;
  /** When the person typed their password; sign-outs forced after this end the grant. */
  authTime: number;
  createdAt: number;
  revokedAt: number | null;
}

export interface StoredAccessToken {
  grantId: string;
  clientId: string;
  uid: string;
  companyID: string;
  scope: string;
  resource: string;
  expiresAt: number;
}

export interface StoredRefreshToken {
  grantId: string;
  clientId: string;
  expiresAt: number;
  usedAt: number | null;
}

/**
 * Tokens and codes are stored under a keyed hash of their value, never the
 * value itself. Client ids and grant ids are random and not secret.
 */
export interface OAuthStore {
  getClient(clientId: string): Promise<StoredClient | null>;
  putClient(clientId: string, client: StoredClient): Promise<void>;
  putCode(id: string, code: StoredCode): Promise<void>;
  /** Atomically marks an unused code as used by `grantId`. Returns the code as it was before the call. */
  claimCode(id: string, grantId: string, now: number): Promise<StoredCode | null>;
  putGrant(grantId: string, grant: StoredGrant): Promise<void>;
  getGrant(grantId: string): Promise<StoredGrant | null>;
  revokeGrant(grantId: string, now: number): Promise<void>;
  putAccessToken(id: string, token: StoredAccessToken): Promise<void>;
  getAccessToken(id: string): Promise<StoredAccessToken | null>;
  putRefreshToken(id: string, token: StoredRefreshToken): Promise<void>;
  getRefreshToken(id: string): Promise<StoredRefreshToken | null>;
  /** Atomically marks an unused refresh token as used. Returns the token as it was before the call. */
  claimRefreshToken(id: string, now: number): Promise<StoredRefreshToken | null>;
}

export const OAUTH_COLLECTIONS = {
  clients: "mcpOAuthClients",
  codes: "mcpOAuthCodes",
  grants: "mcpOAuthGrants",
  accessTokens: "mcpOAuthAccessTokens",
  refreshTokens: "mcpOAuthRefreshTokens",
} as const;

/** Server-only collections, written with Admin credentials. Every document carries a seal checked on read. */
export function firestoreOAuthStore(db: Firestore, key: Buffer): OAuthStore {
  const ref = (collection: string, id: string) => db.collection(collection).doc(id);
  const sealed = (path: string, record: object) => ({ ...record, seal: sealRecord(key, path, record) });

  function open<T extends object>(path: string, data: Record<string, unknown> | undefined): T | null {
    if (!data) return null;
    const { seal, ...record } = data;
    if (typeof seal !== "string" || !safeEqual(seal, sealRecord(key, path, record))) {
      console.warn(`[oauth] ignoring a ${path.split("/")[0]} document whose seal does not match`);
      return null;
    }
    return record as T;
  }

  const put = async (collection: string, id: string, record: object) => {
    const doc = ref(collection, id);
    await doc.set(sealed(doc.path, record));
  };
  const get = async <T extends object>(collection: string, id: string): Promise<T | null> => {
    const doc = ref(collection, id);
    const snap = await doc.get();
    return snap.exists ? open<T>(doc.path, snap.data()) : null;
  };

  /** Reads, optionally rewrites, and returns the record as it was, in one transaction. */
  const update = <T extends object>(collection: string, id: string, change: (current: T) => T | null) =>
    db.runTransaction(async (tx) => {
      const doc: DocumentReference = ref(collection, id);
      const snap = await tx.get(doc);
      const current = snap.exists ? open<T>(doc.path, snap.data()) : null;
      if (!current) return null;
      const next = change(current);
      if (next) tx.set(doc, sealed(doc.path, next));
      return current;
    });

  return {
    getClient: (id) => get<StoredClient>(OAUTH_COLLECTIONS.clients, id),
    putClient: (id, client) => put(OAUTH_COLLECTIONS.clients, id, client),
    putCode: (id, code) => put(OAUTH_COLLECTIONS.codes, id, code),
    claimCode: (id, grantId, now) =>
      update<StoredCode>(OAUTH_COLLECTIONS.codes, id, (c) => (c.usedAt === null ? { ...c, usedAt: now, grantId } : null)),
    putGrant: (id, grant) => put(OAUTH_COLLECTIONS.grants, id, grant),
    getGrant: (id) => get<StoredGrant>(OAUTH_COLLECTIONS.grants, id),
    revokeGrant: async (id, now) => {
      await update<StoredGrant>(OAUTH_COLLECTIONS.grants, id, (g) => (g.revokedAt === null ? { ...g, revokedAt: now } : null));
    },
    putAccessToken: (id, token) => put(OAUTH_COLLECTIONS.accessTokens, id, token),
    getAccessToken: (id) => get<StoredAccessToken>(OAUTH_COLLECTIONS.accessTokens, id),
    putRefreshToken: (id, token) => put(OAUTH_COLLECTIONS.refreshTokens, id, token),
    getRefreshToken: (id) => get<StoredRefreshToken>(OAUTH_COLLECTIONS.refreshTokens, id),
    claimRefreshToken: (id, now) =>
      update<StoredRefreshToken>(OAUTH_COLLECTIONS.refreshTokens, id, (t) => (t.usedAt === null ? { ...t, usedAt: now } : null)),
  };
}
