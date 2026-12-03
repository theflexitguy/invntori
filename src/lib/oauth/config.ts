import { createHash } from "node:crypto";
import { AdminNotConfiguredError, isAdminCredentialError } from "@/lib/firebase-admin";

export const OAUTH_SCOPE = "mcp";

export const ACCESS_TOKEN_TTL_S = 60 * 60;
export const REFRESH_TOKEN_TTL_S = 30 * 24 * 60 * 60;
export const CODE_TTL_S = 5 * 60;
/** How long after typing their password someone can still press Allow. */
export const SIGN_IN_MAX_AGE_S = 15 * 60;

export const TOKEN_PREFIX = {
  access: "invntori_at_",
  refresh: "invntori_rt_",
  code: "invntori_ac_",
  clientSecret: "invntori_cs_",
} as const;

export class OAuthNotConfiguredError extends Error {
  constructor() {
    super("Bot connections are not configured on this server. An administrator must add FIREBASE_SERVICE_ACCOUNT_KEY.");
    this.name = "OAuthNotConfiguredError";
  }
}

/** The server, not the person or the bot, is missing or misusing its Firebase credentials. */
export function isServerConfigError(err: unknown): boolean {
  return err instanceof OAuthNotConfiguredError || err instanceof AdminNotConfiguredError || isAdminCredentialError(err);
}

/**
 * Key for hashing and sealing everything the authorization server stores.
 * It is derived from the service account's private key so no new secret is
 * needed, and so anyone who can write to Firestore still cannot mint a token
 * or alter a stored grant. Rotating the service account key disconnects every
 * bot; people reconnect with the same sign-in.
 */
export function oauthKey(env: Record<string, string | undefined> = process.env): Buffer {
  const raw = env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (!raw) throw new OAuthNotConfiguredError();
  let privateKey: unknown;
  try {
    privateKey = JSON.parse(Buffer.from(raw, "base64").toString("utf-8")).private_key;
  } catch {
    throw new OAuthNotConfiguredError();
  }
  if (typeof privateKey !== "string" || !privateKey) throw new OAuthNotConfiguredError();
  return createHash("sha256").update("invntori-mcp-oauth-v1\0").update(privateKey).digest();
}

/** The public origin of this request, as the client sees it. */
export function requestOrigin(headers: Headers, fallbackUrl?: string): string {
  const first = (name: string) => headers.get(name)?.split(",")[0]?.trim() || null;
  const host = first("x-forwarded-host") ?? first("host");
  if (!host) return fallbackUrl ? new URL(fallbackUrl).origin : "http://localhost";
  const proto = first("x-forwarded-proto") ?? (fallbackUrl ? new URL(fallbackUrl).protocol.replace(":", "") : "https");
  return `${proto}://${host}`;
}

export function oauthUrls(origin: string) {
  return {
    issuer: origin,
    resource: `${origin}/api/mcp`,
    resourceMetadata: `${origin}/.well-known/oauth-protected-resource/api/mcp`,
    authorize: `${origin}/oauth/authorize`,
    token: `${origin}/api/oauth/token`,
    register: `${origin}/api/oauth/register`,
    revoke: `${origin}/api/oauth/revoke`,
  };
}

/** RFC 9728 protected resource metadata for /api/mcp. */
export function protectedResourceMetadata(origin: string) {
  const urls = oauthUrls(origin);
  return {
    resource: urls.resource,
    authorization_servers: [urls.issuer],
    scopes_supported: [OAUTH_SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "invntori",
  };
}

/** RFC 8414 authorization server metadata. */
export function authorizationServerMetadata(origin: string) {
  const urls = oauthUrls(origin);
  return {
    issuer: urls.issuer,
    authorization_endpoint: urls.authorize,
    token_endpoint: urls.token,
    registration_endpoint: urls.register,
    revocation_endpoint: urls.revoke,
    scopes_supported: [OAUTH_SCOPE],
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    revocation_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    authorization_response_iss_parameter_supported: true,
  };
}

/** The `WWW-Authenticate` challenge that sends MCP clients to OAuth discovery. */
export function bearerChallenge(origin: string, error?: "invalid_token"): string {
  const parts = [`realm="invntori"`, `resource_metadata="${oauthUrls(origin).resourceMetadata}"`, `scope="${OAUTH_SCOPE}"`];
  if (error) parts.push(`error="${error}"`);
  return `Bearer ${parts.join(", ")}`;
}

/** Discovery and token endpoints carry no cookies, so any origin may call them (browser-based MCP clients do). */
export const OAUTH_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};
