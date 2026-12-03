import { randomBytes } from "node:crypto";
import { activeCallerFromEmployee, McpAuthError, type EmployeeRecord, type McpCaller } from "@/lib/mcp/auth";
import {
  ACCESS_TOKEN_TTL_S,
  CODE_TTL_S,
  OAUTH_SCOPE,
  isServerConfigError,
  oauthUrls,
  REFRESH_TOKEN_TTL_S,
  SIGN_IN_MAX_AGE_S,
  TOKEN_PREFIX,
} from "@/lib/oauth/config";
import { keyedHash, PKCE_CHALLENGE, randomToken, safeEqual, verifyPkce } from "@/lib/oauth/crypto";
import type { ClientAuthMethod, OAuthStore, StoredClient, StoredCode, StoredGrant, TokenIssue } from "@/lib/oauth/store";

export interface SignedInAccount {
  uid: string;
  email?: string;
  /** When the password was entered, epoch ms. */
  authTime: number;
}

export interface AccountStatus {
  disabled: boolean;
  /** Firebase `tokensValidAfterTime` in epoch ms: sessions that started earlier were revoked. */
  validSince: number | null;
}

export interface OAuthDeps {
  store: OAuthStore;
  key: Buffer;
  now(): number;
  /** Must reject expired, malformed, revoked and disabled-account tokens. */
  verifyIdToken(idToken: string): Promise<SignedInAccount>;
  findEmployee(uid: string): Promise<EmployeeRecord | null>;
  /** null when the Firebase account no longer exists. */
  accountStatus(uid: string): Promise<AccountStatus | null>;
}

/** An RFC 6749 error. `message` is the error_description and is safe to show. */
export class OAuthError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "OAuthError";
  }

  body() {
    return { error: this.code, error_description: this.message };
  }
}

const invalidRequest = (message: string) => new OAuthError(400, "invalid_request", message);
const invalidGrant = (message: string) => new OAuthError(400, "invalid_grant", message);
const invalidClient = () => new OAuthError(401, "invalid_client", "Client authentication failed.");
const serverNotConfigured = () =>
  new OAuthError(503, "server_not_configured", "Firebase Admin credentials on this server are missing or were rejected.");

/* ───────────────────────── Dynamic client registration (RFC 7591) ───────────────────────── */

const AUTH_METHODS: readonly ClientAuthMethod[] = ["none", "client_secret_post", "client_secret_basic"];
const BLOCKED_SCHEMES = new Set(["javascript:", "data:", "file:", "vbscript:", "blob:", "about:", "filesystem:", "ws:", "wss:"]);
const MAX_REDIRECT_URIS = 10;

const isLoopback = (url: URL) => url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";

function invalidMetadata(message: string, code = "invalid_client_metadata") {
  return new OAuthError(400, code, message);
}

/** https anywhere, http only on loopback (RFC 8252 §7.3), and private-use schemes for native apps (§7.1). */
function checkRedirectUri(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2000) {
    throw invalidMetadata("Each redirect_uri must be a URL.", "invalid_redirect_uri");
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalidMetadata(`Not a valid URL: ${value}`, "invalid_redirect_uri");
  }
  if (url.hash || url.username || url.password) {
    throw invalidMetadata("redirect_uri must not contain a fragment or credentials.", "invalid_redirect_uri");
  }
  if (BLOCKED_SCHEMES.has(url.protocol)) throw invalidMetadata(`Scheme ${url.protocol} is not allowed.`, "invalid_redirect_uri");
  if (url.protocol === "http:" && !isLoopback(url)) {
    throw invalidMetadata("http redirect URIs must use localhost or 127.0.0.1; use https otherwise.", "invalid_redirect_uri");
  }
  return value;
}

function cleanClientName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 100);
  return name || null;
}

export async function registerClient(body: unknown, deps: OAuthDeps) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw invalidMetadata("Send the client metadata as a JSON object.");
  const meta = body as Record<string, unknown>;

  if (!Array.isArray(meta.redirect_uris) || meta.redirect_uris.length === 0) {
    throw invalidMetadata("redirect_uris is required.", "invalid_redirect_uri");
  }
  if (meta.redirect_uris.length > MAX_REDIRECT_URIS) throw invalidMetadata(`At most ${MAX_REDIRECT_URIS} redirect_uris.`, "invalid_redirect_uri");
  const redirectUris = [...new Set(meta.redirect_uris.map(checkRedirectUri))];

  const authMethod = (meta.token_endpoint_auth_method ?? "client_secret_basic") as ClientAuthMethod;
  if (!AUTH_METHODS.includes(authMethod)) throw invalidMetadata(`token_endpoint_auth_method must be one of ${AUTH_METHODS.join(", ")}.`);

  if (meta.grant_types !== undefined) {
    const grants = Array.isArray(meta.grant_types) ? meta.grant_types : [];
    if (!grants.includes("authorization_code") || grants.some((g) => g !== "authorization_code" && g !== "refresh_token")) {
      throw invalidMetadata("grant_types may only be authorization_code and refresh_token.");
    }
  }
  if (meta.response_types !== undefined) {
    const types = Array.isArray(meta.response_types) ? meta.response_types : [];
    if (types.length === 0 || types.some((t) => t !== "code")) throw invalidMetadata('response_types may only be "code".');
  }

  const clientId = `mcpc_${randomBytes(16).toString("base64url")}`;
  const secret = authMethod === "none" ? null : randomToken(TOKEN_PREFIX.clientSecret);
  const now = deps.now();
  const client: StoredClient = {
    clientName: cleanClientName(meta.client_name),
    redirectUris,
    authMethod,
    secretHash: secret ? keyedHash(deps.key, secret) : null,
    createdAt: now,
  };
  await deps.store.putClient(clientId, client);

  return {
    client_id: clientId,
    client_id_issued_at: Math.floor(now / 1000),
    ...(client.clientName ? { client_name: client.clientName } : {}),
    redirect_uris: redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: authMethod,
    scope: OAUTH_SCOPE,
    ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
  };
}

/* ───────────────────────── Authorization request ───────────────────────── */

export type AuthorizeParams = Record<string, string | undefined>;

export interface AuthorizeRequest {
  clientId: string;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  resource: string;
  scope: string;
}

export type AuthorizeCheck =
  | { kind: "ok"; request: AuthorizeRequest; client: StoredClient }
  /** The request is bad but the redirect URI is trusted: send the error back to the bot. */
  | { kind: "redirect"; redirect: string }
  /** Unknown client or unregistered redirect URI: never redirect, show this instead. */
  | { kind: "invalid"; message: string };

/** Exact match, except that loopback redirects may use any port (RFC 8252 §7.3). */
function isRegisteredRedirect(client: StoredClient, candidate: string): boolean {
  if (client.redirectUris.includes(candidate)) return true;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" || !isLoopback(url)) return false;
  return client.redirectUris.some((registered) => {
    const r = new URL(registered);
    return r.protocol === "http:" && r.hostname === url.hostname && r.pathname === url.pathname && r.search === url.search;
  });
}

export function redirectWith(redirectUri: string, params: Record<string, string | null | undefined>): string {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v != null) url.searchParams.set(k, v);
  return url.toString();
}

/**
 * RFC 8707 resource indicator. Only this server's MCP endpoint (or its bare
 * origin) is accepted; tokens are always bound to the MCP endpoint.
 */
export function canonicalResource(value: string | null | undefined, origin: string): string | null {
  const mcp = oauthUrls(origin).resource;
  if (!value) return mcp;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.hash || url.search) return null;
  const normalized = `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
  return normalized === mcp || normalized === origin ? mcp : null;
}

export async function checkAuthorizeRequest(params: AuthorizeParams, origin: string, deps: OAuthDeps): Promise<AuthorizeCheck> {
  const invalid = (message: string): AuthorizeCheck => ({ kind: "invalid", message });
  const clientId = params.client_id;
  if (!clientId) return invalid("This connection link is missing its client. Go back to your bot and try connecting again.");
  const client = await deps.store.getClient(clientId);
  if (!client) return invalid("This bot is not registered with Inventory. Go back to your bot and try connecting again.");

  const redirectUri = params.redirect_uri ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : undefined);
  if (!redirectUri || !isRegisteredRedirect(client, redirectUri)) {
    return invalid("This connection link does not match the bot it names. Go back to your bot and try connecting again.");
  }

  const state = params.state ?? null;
  const fail = (error: string, description: string): AuthorizeCheck => ({
    kind: "redirect",
    redirect: redirectWith(redirectUri, { error, error_description: description, state, iss: origin }),
  });

  if (params.response_type !== "code") return fail("unsupported_response_type", 'Only response_type "code" is supported.');
  if (params.code_challenge_method !== "S256" || !PKCE_CHALLENGE.test(params.code_challenge ?? "")) {
    return fail("invalid_request", "PKCE is required: send code_challenge with code_challenge_method S256.");
  }
  if (state !== null && state.length > 2000) return fail("invalid_request", "state is too long.");
  const resource = canonicalResource(params.resource, origin);
  if (!resource) return fail("invalid_target", `The only resource on this server is ${oauthUrls(origin).resource}.`);

  return {
    kind: "ok",
    client,
    request: { clientId, redirectUri, state, codeChallenge: params.code_challenge!, resource, scope: OAUTH_SCOPE },
  };
}

/* ───────────────────────── Sign-in and approval ───────────────────────── */

async function loadEmployee(uid: string, deps: OAuthDeps): Promise<EmployeeRecord | null> {
  try {
    return await deps.findEmployee(uid);
  } catch (err) {
    if (err instanceof McpAuthError) throw new OAuthError(err.status, "access_denied", err.message);
    if (isServerConfigError(err)) throw serverNotConfigured();
    throw new OAuthError(503, "temporarily_unavailable", "Could not load your employee record. Try again.");
  }
}

export interface ConnectingEmployee {
  uid: string;
  companyID: string;
  name: string;
  email: string;
  authTime: number;
}

/** The same checks the Inventory app makes at sign-in: a real account, an employee record, and not deactivated. */
export async function signedInEmployee(idToken: string, deps: OAuthDeps): Promise<ConnectingEmployee> {
  let account: SignedInAccount;
  try {
    account = await deps.verifyIdToken(idToken);
  } catch (err) {
    if (isServerConfigError(err)) throw serverNotConfigured();
    throw new OAuthError(401, "invalid_sign_in", "Your sign-in could not be verified. Sign in again.");
  }
  if (deps.now() - account.authTime > SIGN_IN_MAX_AGE_S * 1000) {
    throw new OAuthError(401, "sign_in_expired", "Your sign-in timed out. Sign in again.");
  }

  const record = await loadEmployee(account.uid, deps);
  if (!record) throw new OAuthError(403, "not_an_employee", "Account not found in any company. Contact your administrator.");
  if (record.data.isActive === false) {
    throw new OAuthError(403, "account_deactivated", "This account has been deactivated. Contact your administrator.");
  }
  const caller = activeCallerFromEmployee(account.uid, account.email, record);
  return { uid: account.uid, companyID: caller.companyID, name: caller.name, email: caller.email, authTime: account.authTime };
}

/** Allow: issue a single-use authorization code bound to the client, redirect URI, PKCE challenge and employee. */
export async function approveAuthorization(request: AuthorizeRequest, idToken: string, origin: string, deps: OAuthDeps): Promise<string> {
  const who = await signedInEmployee(idToken, deps);
  const code = randomToken(TOKEN_PREFIX.code);
  await deps.store.putCode(keyedHash(deps.key, code), {
    clientId: request.clientId,
    redirectUri: request.redirectUri,
    codeChallenge: request.codeChallenge,
    resource: request.resource,
    scope: request.scope,
    uid: who.uid,
    companyID: who.companyID,
    authTime: who.authTime,
    expiresAt: deps.now() + CODE_TTL_S * 1000,
    usedAt: null,
    grantId: null,
  });
  return redirectWith(request.redirectUri, { code, state: request.state, iss: origin });
}

/** Cancel: tell the bot the person said no. Nothing is issued. */
export function denyAuthorization(request: AuthorizeRequest, origin: string): string {
  return redirectWith(request.redirectUri, {
    error: "access_denied",
    error_description: "The person cancelled the connection.",
    state: request.state,
    iss: origin,
  });
}

/* ───────────────────────── Token endpoint ───────────────────────── */

async function authenticateClient(form: URLSearchParams, authorization: string | null, deps: OAuthDeps) {
  let clientId = form.get("client_id");
  let secret = form.get("client_secret");
  const basic = /^Basic\s+(\S+)\s*$/i.exec(authorization ?? "");
  if (basic) {
    const decoded = Buffer.from(basic[1], "base64").toString("utf-8");
    const colon = decoded.indexOf(":");
    if (colon < 0) throw invalidClient();
    const id = decodeURIComponent(decoded.slice(0, colon));
    if (clientId && clientId !== id) throw invalidClient();
    clientId = id;
    secret = decodeURIComponent(decoded.slice(colon + 1));
  }
  if (!clientId) throw invalidClient();
  const client = await deps.store.getClient(clientId);
  if (!client) throw invalidClient();
  if (client.authMethod !== "none") {
    if (!secret || !client.secretHash || !safeEqual(keyedHash(deps.key, secret), client.secretHash)) throw invalidClient();
  }
  return { clientId, client };
}

/**
 * The employee behind a grant, as they are right now. The Firebase account
 * must still exist, be enabled and not have had its sessions revoked since
 * the person signed in to connect; the employee must still be active in the
 * same company. Permissions are read fresh every time.
 */
export async function grantCaller(grant: Pick<StoredGrant, "uid" | "companyID" | "authTime">, deps: OAuthDeps): Promise<McpCaller> {
  let status: AccountStatus | null;
  try {
    status = await deps.accountStatus(grant.uid);
  } catch {
    throw new McpAuthError(503, "Could not check the account. Try again.");
  }
  if (!status || status.disabled || (status.validSince !== null && status.validSince > grant.authTime)) {
    throw new McpAuthError(401, "This connection was signed out. Connect the bot again.");
  }
  let record: EmployeeRecord | null;
  try {
    record = await deps.findEmployee(grant.uid);
  } catch (err) {
    if (err instanceof McpAuthError) throw err;
    throw new McpAuthError(503, "Could not load the employee record.");
  }
  const caller = activeCallerFromEmployee(grant.uid, undefined, record);
  if (caller.companyID !== grant.companyID) throw new McpAuthError(403, "This account now belongs to a different company. Connect the bot again.");
  return caller;
}

/** New token values and the records to store for them; nothing is written here. */
function newTokens(grantId: string, grant: StoredGrant, deps: OAuthDeps) {
  const now = deps.now();
  const accessToken = randomToken(TOKEN_PREFIX.access);
  const refreshToken = randomToken(TOKEN_PREFIX.refresh);
  const issue: TokenIssue = {
    grantId,
    accessTokenId: keyedHash(deps.key, accessToken),
    accessToken: {
      grantId,
      clientId: grant.clientId,
      uid: grant.uid,
      companyID: grant.companyID,
      scope: grant.scope,
      resource: grant.resource,
      expiresAt: now + ACCESS_TOKEN_TTL_S * 1000,
    },
    refreshTokenId: keyedHash(deps.key, refreshToken),
    refreshToken: { grantId, clientId: grant.clientId, expiresAt: now + REFRESH_TOKEN_TTL_S * 1000, usedAt: null },
  };
  const response = { access_token: accessToken, token_type: "Bearer", expires_in: ACCESS_TOKEN_TTL_S, refresh_token: refreshToken, scope: grant.scope };
  return { issue, response };
}

/**
 * Runs before anything is consumed, so a temporary failure (503) leaves the
 * code or refresh token usable for a retry. A grant that no longer holds
 * becomes invalid_grant and, when it already exists, is revoked.
 */
async function requireStillAllowed(grant: StoredGrant, deps: OAuthDeps, existingGrantId: string | null) {
  try {
    await grantCaller(grant, deps);
  } catch (err) {
    if (err instanceof McpAuthError && err.status === 503) throw new OAuthError(503, "temporarily_unavailable", err.message);
    if (existingGrantId) await deps.store.revokeGrant(existingGrantId, deps.now());
    throw invalidGrant(err instanceof McpAuthError ? err.message : "This connection is no longer allowed.");
  }
}

function checkResourceParam(form: URLSearchParams, expected: string, origin: string) {
  const requested = form.get("resource");
  if (requested && canonicalResource(requested, origin) !== expected) {
    throw new OAuthError(400, "invalid_target", "The token was not issued for that resource.");
  }
}

const codeReplayed = async (code: StoredCode, deps: OAuthDeps) => {
  // RFC 6749 §4.1.2: a replayed code revokes what it already issued.
  if (code.grantId) await deps.store.revokeGrant(code.grantId, deps.now());
  return invalidGrant("The authorization code was already used.");
};

async function exchangeCode(form: URLSearchParams, clientId: string, origin: string, deps: OAuthDeps) {
  const code = form.get("code");
  const verifier = form.get("code_verifier");
  if (!code) throw invalidRequest("code is required.");
  if (!verifier) throw invalidRequest("code_verifier is required (PKCE).");

  const now = deps.now();
  const codeId = keyedHash(deps.key, code);
  const stored = await deps.store.getCode(codeId);
  if (!stored) throw invalidGrant("The authorization code is not valid.");
  if (stored.usedAt !== null) throw await codeReplayed(stored, deps);
  if (stored.clientId !== clientId) throw invalidGrant("The authorization code was issued to another client.");
  if (stored.expiresAt <= now) throw invalidGrant("The authorization code has expired. Connect again.");
  const redirectUri = form.get("redirect_uri");
  if (redirectUri !== null && redirectUri !== stored.redirectUri) throw invalidGrant("redirect_uri does not match the authorization request.");
  if (!verifyPkce(verifier, stored.codeChallenge)) throw invalidGrant("code_verifier does not match the code_challenge.");
  checkResourceParam(form, stored.resource, origin);

  const grant: StoredGrant = {
    clientId,
    uid: stored.uid,
    companyID: stored.companyID,
    scope: stored.scope,
    resource: stored.resource,
    authTime: stored.authTime,
    createdAt: now,
    revokedAt: null,
  };
  await requireStillAllowed(grant, deps, null);

  const grantId = randomBytes(16).toString("base64url");
  const tokens = newTokens(grantId, grant, deps);
  const claim = await deps.store.redeemCode(codeId, now, grant, tokens.issue);
  if (!claim) throw invalidGrant("The authorization code is not valid.");
  if (!claim.issued) throw await codeReplayed(claim.previous, deps);
  return tokens.response;
}

/**
 * Refresh tokens rotate: each one works once, and presenting a used one ends
 * the whole connection. Every check runs before the token is consumed, and it
 * is consumed in the same transaction that stores its replacement.
 */
async function refresh(form: URLSearchParams, clientId: string, origin: string, deps: OAuthDeps) {
  const token = form.get("refresh_token");
  if (!token) throw invalidRequest("refresh_token is required.");
  const now = deps.now();
  const tokenId = keyedHash(deps.key, token);
  const current = await deps.store.getRefreshToken(tokenId);
  if (!current) throw invalidGrant("The refresh token is not valid.");
  const reused = async () => {
    await deps.store.revokeGrant(current.grantId, deps.now());
    return invalidGrant("The refresh token was already used. Connect the bot again.");
  };
  if (current.usedAt !== null || current.clientId !== clientId) throw await reused();
  if (current.expiresAt <= now) throw invalidGrant("The connection expired. Connect the bot again.");
  const grant = await deps.store.getGrant(current.grantId);
  if (!grant || grant.revokedAt !== null) throw invalidGrant("This connection was ended. Connect the bot again.");
  checkResourceParam(form, grant.resource, origin);
  await requireStillAllowed(grant, deps, current.grantId);

  const tokens = newTokens(current.grantId, grant, deps);
  const claim = await deps.store.rotateRefreshToken(tokenId, now, tokens.issue);
  if (!claim) throw invalidGrant("The refresh token is not valid.");
  if (!claim.issued) {
    if (claim.previous.usedAt !== null) throw await reused();
    throw invalidGrant("This connection was ended. Connect the bot again.");
  }
  return tokens.response;
}

export async function tokenRequest(form: URLSearchParams, authorization: string | null, origin: string, deps: OAuthDeps) {
  const grantType = form.get("grant_type");
  if (grantType !== "authorization_code" && grantType !== "refresh_token") {
    throw new OAuthError(400, "unsupported_grant_type", "grant_type must be authorization_code or refresh_token.");
  }
  const { clientId } = await authenticateClient(form, authorization, deps);
  return grantType === "authorization_code" ? exchangeCode(form, clientId, origin, deps) : refresh(form, clientId, origin, deps);
}

/** RFC 7009. Revoking either token ends the connection it belongs to. Unknown tokens are not an error. */
export async function revokeRequest(form: URLSearchParams, authorization: string | null, deps: OAuthDeps): Promise<void> {
  const { clientId } = await authenticateClient(form, authorization, deps);
  const token = form.get("token");
  if (!token) throw invalidRequest("token is required.");
  const id = keyedHash(deps.key, token);
  const record = token.startsWith(TOKEN_PREFIX.refresh)
    ? await deps.store.getRefreshToken(id)
    : token.startsWith(TOKEN_PREFIX.access)
      ? await deps.store.getAccessToken(id)
      : null;
  if (record && record.clientId === clientId) await deps.store.revokeGrant(record.grantId, deps.now());
}

/* ───────────────────────── Resource server (/api/mcp) ───────────────────────── */

export function isOAuthAccessToken(token: string | null): token is string {
  return token !== null && token.startsWith(TOKEN_PREFIX.access);
}

/** Validates an access token issued here for this MCP endpoint and returns the employee it acts as. */
export async function authenticateOAuthCaller(token: string, origin: string, deps: OAuthDeps): Promise<McpCaller> {
  const invalid = new McpAuthError(401, "Invalid or expired access token. Refresh it or connect the bot again.");
  const stored = await deps.store.getAccessToken(keyedHash(deps.key, token));
  if (!stored || stored.expiresAt <= deps.now()) throw invalid;
  if (stored.resource !== oauthUrls(origin).resource) throw invalid;
  const grant = await deps.store.getGrant(stored.grantId);
  if (!grant || grant.revokedAt !== null || grant.uid !== stored.uid || grant.companyID !== stored.companyID) throw invalid;
  return grantCaller(grant, deps);
}
