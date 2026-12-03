import type { DocumentReference, Firestore, Transaction } from "firebase-admin/firestore";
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

/** Tokens to write together with consuming a code or refresh token. Ids are keyed hashes. */
export interface TokenIssue {
  grantId: string;
  accessTokenId: string;
  accessToken: StoredAccessToken;
  refreshTokenId: string;
  refreshToken: StoredRefreshToken;
}

/** `issued` is false when the code or token was already used (or the grant revoked) inside the transaction; nothing was written then. */
export type Claim<T> = { previous: T; issued: boolean } | null;

/**
 * Tokens and codes are stored under a keyed hash of their value, never the
 * value itself. Client ids and grant ids are random and not secret.
 */
export interface OAuthStore {
  getClient(clientId: string): Promise<StoredClient | null>;
  putClient(clientId: string, client: StoredClient): Promise<void>;
  putCode(id: string, code: StoredCode): Promise<void>;
  getCode(id: string): Promise<StoredCode | null>;
  /**
   * One transaction: if the code is still unused, mark it used by
   * `issue.grantId` and create that grant and its first tokens. A replay can
   * therefore never find the code used without its grant existing.
   */
  redeemCode(id: string, now: number, grant: StoredGrant, issue: TokenIssue): Promise<Claim<StoredCode>>;
  getGrant(grantId: string): Promise<StoredGrant | null>;
  revokeGrant(grantId: string, now: number): Promise<void>;
  getAccessToken(id: string): Promise<StoredAccessToken | null>;
  getRefreshToken(id: string): Promise<StoredRefreshToken | null>;
  /**
   * One transaction: if the refresh token is unused and its grant is not
   * revoked, mark it used and write the replacement tokens. The old token is
   * only ever consumed together with the new ones being stored.
   */
  rotateRefreshToken(id: string, now: number, issue: TokenIssue): Promise<Claim<StoredRefreshToken>>;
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

  const sealedSet = (tx: Transaction, collection: string, id: string, record: object) => {
    const doc = ref(collection, id);
    tx.set(doc, sealed(doc.path, record));
  };
  const writeTokens = (tx: Transaction, issue: TokenIssue) => {
    sealedSet(tx, OAUTH_COLLECTIONS.accessTokens, issue.accessTokenId, issue.accessToken);
    sealedSet(tx, OAUTH_COLLECTIONS.refreshTokens, issue.refreshTokenId, issue.refreshToken);
  };
  const txGet = async <T extends object>(tx: Transaction, collection: string, id: string): Promise<T | null> => {
    const doc: DocumentReference = ref(collection, id);
    const snap = await tx.get(doc);
    return snap.exists ? open<T>(doc.path, snap.data()) : null;
  };

  return {
    getClient: (id) => get<StoredClient>(OAUTH_COLLECTIONS.clients, id),
    putClient: (id, client) => put(OAUTH_COLLECTIONS.clients, id, client),
    putCode: (id, code) => put(OAUTH_COLLECTIONS.codes, id, code),
    getCode: (id) => get<StoredCode>(OAUTH_COLLECTIONS.codes, id),
    redeemCode: (id, now, grant, issue) =>
      db.runTransaction(async (tx) => {
        const code = await txGet<StoredCode>(tx, OAUTH_COLLECTIONS.codes, id);
        if (!code) return null;
        if (code.usedAt !== null) return { previous: code, issued: false };
        sealedSet(tx, OAUTH_COLLECTIONS.codes, id, { ...code, usedAt: now, grantId: issue.grantId });
        sealedSet(tx, OAUTH_COLLECTIONS.grants, issue.grantId, grant);
        writeTokens(tx, issue);
        return { previous: code, issued: true };
      }),
    getGrant: (id) => get<StoredGrant>(OAUTH_COLLECTIONS.grants, id),
    revokeGrant: async (id, now) => {
      await db.runTransaction(async (tx) => {
        const grant = await txGet<StoredGrant>(tx, OAUTH_COLLECTIONS.grants, id);
        if (grant && grant.revokedAt === null) sealedSet(tx, OAUTH_COLLECTIONS.grants, id, { ...grant, revokedAt: now });
      });
    },
    getAccessToken: (id) => get<StoredAccessToken>(OAUTH_COLLECTIONS.accessTokens, id),
    getRefreshToken: (id) => get<StoredRefreshToken>(OAUTH_COLLECTIONS.refreshTokens, id),
    rotateRefreshToken: (id, now, issue) =>
      db.runTransaction(async (tx) => {
        const token = await txGet<StoredRefreshToken>(tx, OAUTH_COLLECTIONS.refreshTokens, id);
        if (!token) return null;
        const grant = await txGet<StoredGrant>(tx, OAUTH_COLLECTIONS.grants, token.grantId);
        if (token.usedAt !== null || !grant || grant.revokedAt !== null) return { previous: token, issued: false };
        sealedSet(tx, OAUTH_COLLECTIONS.refreshTokens, id, { ...token, usedAt: now });
        writeTokens(tx, issue);
        return { previous: token, issued: true };
      }),
  };
}
