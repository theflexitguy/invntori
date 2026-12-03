import { createHash, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Firestore } from "firebase-admin/firestore";
import { NextRequest } from "next/server";
import { AdminNotConfiguredError } from "@/lib/firebase-admin";
import { authenticateMcpCaller, McpAuthError, type EmployeeRecord, type McpCaller } from "@/lib/mcp/auth";
import { callableInvoker, callTool, handleRpc, toolsFor } from "@/lib/mcp/server";
import type { ToolContext } from "@/lib/mcp/types";
import { bearerChallenge, oauthKey, OAuthNotConfiguredError, requestOrigin } from "@/lib/oauth/config";
import { connectDecision } from "@/lib/oauth/connect";
import {
  authenticateOAuthCaller,
  isOAuthAccessToken,
  OAuthError,
  registerClient,
  revokeRequest,
  tokenRequest,
  type AccountStatus,
  type AuthorizeParams,
  type OAuthDeps,
} from "@/lib/oauth/server";
import { firestoreOAuthStore, OAUTH_COLLECTIONS } from "@/lib/oauth/store";
import { POST as mcpPOST } from "@/app/api/mcp/route";
import { GET as resourceMetadataRoot } from "@/app/.well-known/oauth-protected-resource/route";
import { GET as resourceMetadataMcp } from "@/app/.well-known/oauth-protected-resource/api/mcp/route";
import { GET as authServerMetadata } from "@/app/.well-known/oauth-authorization-server/route";
import { POST as registerPOST } from "@/app/api/oauth/register/route";
import { POST as tokenPOST } from "@/app/api/oauth/token/route";
import { POST as authorizePOST } from "@/app/api/oauth/authorize/route";
import { FakeFirestore } from "./helpers/fake-firestore";
import { manager } from "./fixtures";

const ORIGIN = "https://www.invntori.app";
const MCP_URL = `${ORIGIN}/api/mcp`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const KEY = Buffer.alloc(32, 7);
const HOUR = 60 * 60 * 1000;

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

function harness() {
  const fs = new FakeFirestore();
  const clock = { t: Date.UTC(2026, 11, 3, 22, 0, 0) };
  const employees: Record<string, EmployeeRecord | null> = {
    "u-emp": { companyID: "co-1", docID: "u-emp", data: { name: "Erin Employee", email: "erin@co.test" } },
    "u-mgr": { companyID: "co-1", docID: "u-mgr", data: { name: "Mia Manager", email: "mia@co.test", isManager: true, managePermissions: manager.managePermissions } },
    "u-off": { companyID: "co-1", docID: "u-off", data: { name: "Otto", email: "otto@co.test", isActive: false, isAdmin: true } },
  };
  const accounts: Record<string, AccountStatus | null> = {
    "u-emp": { disabled: false, validSince: clock.t - 30 * 24 * HOUR },
    "u-mgr": { disabled: false, validSince: null },
    "u-off": { disabled: false, validSince: null },
  };
  const signIns = new Map<string, { uid: string; authTime: number }>();
  const deps: OAuthDeps = {
    store: firestoreOAuthStore(fs.asFirestore(), KEY),
    key: KEY,
    now: () => clock.t,
    verifyIdToken: async (token) => {
      const s = signIns.get(token);
      if (!s) throw new Error("invalid token");
      return { uid: s.uid, email: `${s.uid}@co.test`, authTime: s.authTime };
    },
    findEmployee: async (uid) => employees[uid] ?? null,
    accountStatus: async (uid) => accounts[uid] ?? null,
  };
  /** What the Connect page gets from Firebase after the person types their password. */
  const signIn = (uid: string) => {
    const token = `firebase-id-token-${signIns.size}`;
    signIns.set(token, { uid, authTime: clock.t });
    return token;
  };
  return { fs, clock, employees, accounts, deps, signIn };
}
type Harness = ReturnType<typeof harness>;

async function registerPublicClient(h: Harness, extra: Record<string, unknown> = {}) {
  return registerClient({ client_name: "Claude", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", ...extra }, h.deps);
}

function authorizeParams(clientId: string, challenge: string, extra: AuthorizeParams = {}): AuthorizeParams {
  return {
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "state-123",
    resource: MCP_URL,
    scope: "mcp",
    ...extra,
  };
}

/** Register, sign in as `uid`, press Allow, and come back with a code. */
async function connect(h: Harness, uid = "u-emp") {
  const client = await registerPublicClient(h);
  const { verifier, challenge } = pkce();
  const params = authorizeParams(client.client_id, challenge);
  const idToken = h.signIn(uid);
  const session = await connectDecision("session", params, idToken, ORIGIN, h.deps);
  const result = await connectDecision("allow", params, idToken, ORIGIN, h.deps);
  if (!("redirect" in result)) throw new Error("expected a redirect");
  const url = new URL(result.redirect);
  return { client, verifier, session, url, code: url.searchParams.get("code")! };
}

const form = (values: Record<string, string>) => new URLSearchParams(values);

async function exchange(h: Harness, c: Awaited<ReturnType<typeof connect>>, overrides: Record<string, string> = {}) {
  return tokenRequest(
    form({ grant_type: "authorization_code", code: c.code, redirect_uri: REDIRECT, client_id: c.client.client_id, code_verifier: c.verifier, resource: MCP_URL, ...overrides }),
    null,
    ORIGIN,
    h.deps
  );
}

async function oauthError(promise: Promise<unknown>): Promise<OAuthError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(OAuthError);
    return err as OAuthError;
  }
  throw new Error("expected an OAuth error");
}

async function authError(promise: Promise<unknown>): Promise<McpAuthError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(McpAuthError);
    return err as McpAuthError;
  }
  throw new Error("expected an MCP auth error");
}

function untouchableContext(caller: McpCaller): ToolContext {
  const boom = new Proxy({}, { get: () => () => { throw new Error("Firestore must not be touched"); } });
  return {
    db: boom as Firestore,
    caller,
    company: boom as ToolContext["company"],
    auth: () => { throw new Error("Auth must not be touched"); },
    callFunction: () => { throw new Error("Functions must not be called"); },
  };
}

const savedEnv = { ...process.env };
beforeEach(() => {
  delete process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  delete process.env.FIREBASE_PROJECT_ID;
  delete process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
});
afterEach(() => {
  process.env = { ...savedEnv };
});

describe("OAuth discovery", () => {
  const get = (path: string, headers: Record<string, string> = {}) => new NextRequest(`${ORIGIN}${path}`, { headers });

  it("publishes protected resource metadata at the root and at the path-inserted location for /api/mcp", async () => {
    for (const res of [resourceMetadataRoot(get("/.well-known/oauth-protected-resource")), resourceMetadataMcp(get("/.well-known/oauth-protected-resource/api/mcp"))]) {
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      expect(await res.json()).toEqual({
        resource: MCP_URL,
        authorization_servers: [ORIGIN],
        scopes_supported: ["mcp"],
        bearer_methods_supported: ["header"],
        resource_name: "invntori",
      });
    }
  });

  it("publishes authorization server metadata with PKCE S256, registration and refresh", async () => {
    const meta = await authServerMetadata(get("/.well-known/oauth-authorization-server")).json();
    expect(meta).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/oauth/authorize`,
      token_endpoint: `${ORIGIN}/api/oauth/token`,
      registration_endpoint: `${ORIGIN}/api/oauth/register`,
      revocation_endpoint: `${ORIGIN}/api/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
    });
    expect(meta.token_endpoint_auth_methods_supported).toContain("none");
  });

  it("uses the public host the proxy forwarded", async () => {
    const meta = await authServerMetadata(
      new NextRequest("http://internal:3000/.well-known/oauth-authorization-server", { headers: { "x-forwarded-host": "www.invntori.app", "x-forwarded-proto": "https" } })
    ).json();
    expect(meta.issuer).toBe(ORIGIN);
    expect(requestOrigin(new Headers({ host: "localhost:3000" }), "http://localhost:3000/x")).toBe("http://localhost:3000");
  });
});

describe("POST /api/mcp without credentials", () => {
  const rpc = (headers: Record<string, string> = {}) =>
    new NextRequest(MCP_URL, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });

  it("answers 401 with a challenge that points at the protected resource metadata", async () => {
    const res = await mcpPOST(rpc());
    expect(res.status).toBe(401);
    const challenge = res.headers.get("www-authenticate")!;
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/mcp"`);
    expect(challenge).toContain('scope="mcp"');
    expect(challenge).not.toContain("error=");
  });

  it("marks a rejected token as invalid_token so clients refresh or reconnect", () => {
    expect(bearerChallenge(ORIGIN, "invalid_token")).toContain('error="invalid_token"');
  });

  it("gives a clear 503 for an OAuth token when the server has no service account key", async () => {
    const res = await mcpPOST(rpc({ authorization: "Bearer invntori_at_whatever" }));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/not configured.*FIREBASE_SERVICE_ACCOUNT_KEY/);
  });
});

describe("server not configured", () => {
  it("derives the key only from a service account with a private key", () => {
    expect(() => oauthKey({})).toThrow(OAuthNotConfiguredError);
    expect(() => oauthKey({ FIREBASE_SERVICE_ACCOUNT_KEY: "not base64 json" })).toThrow(OAuthNotConfiguredError);
    const sa = (pk: string) => Buffer.from(JSON.stringify({ project_id: "p", private_key: pk })).toString("base64");
    expect(oauthKey({ FIREBASE_SERVICE_ACCOUNT_KEY: sa("k1") })).toHaveLength(32);
    expect(oauthKey({ FIREBASE_SERVICE_ACCOUNT_KEY: sa("k1") }).equals(oauthKey({ FIREBASE_SERVICE_ACCOUNT_KEY: sa("k2") }))).toBe(false);
  });

  it("registration, token and the Connect page's sign-in step answer 503 server_not_configured", async () => {
    const json = (url: string, body: unknown) =>
      new NextRequest(`${ORIGIN}${url}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const responses = [
      await registerPOST(json("/api/oauth/register", { redirect_uris: [REDIRECT] })),
      await tokenPOST(new NextRequest(`${ORIGIN}/api/oauth/token`, { method: "POST", body: "grant_type=authorization_code&code=x" })),
      await authorizePOST(json("/api/oauth/authorize", { action: "session", idToken: "t", params: {} })),
    ];
    for (const res of responses) {
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ error: "server_not_configured" });
    }
  });
});

describe("dynamic client registration", () => {
  it("registers a public client without a secret", async () => {
    const h = harness();
    const client = await registerPublicClient(h);
    expect(client).toMatchObject({ client_name: "Claude", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" });
    expect(client).not.toHaveProperty("client_secret");
    expect(client.client_id).toMatch(/^mcpc_/);
  });

  it("issues a secret to confidential clients and stores only its hash", async () => {
    const h = harness();
    const client = await registerClient({ redirect_uris: [REDIRECT], token_endpoint_auth_method: "client_secret_post" }, h.deps);
    expect(client.client_secret).toMatch(/^invntori_cs_/);
    expect(JSON.stringify(h.fs.read(`${OAUTH_COLLECTIONS.clients}/${client.client_id}`))).not.toContain(client.client_secret!);
  });

  it("accepts https, loopback http and native app schemes, and rejects the rest", async () => {
    const h = harness();
    const ok = ["http://localhost:6274/oauth/callback", "http://127.0.0.1:33418/", "cursor://anysphere.cursor-mcp/oauth/callback"];
    expect((await registerClient({ redirect_uris: ok, token_endpoint_auth_method: "none" }, h.deps)).redirect_uris).toEqual(ok);
    for (const bad of ["http://evil.example/cb", "javascript:alert(1)", "https://x.example/cb#frag", "not a url"]) {
      expect((await oauthError(registerClient({ redirect_uris: [bad] }, h.deps))).code).toBe("invalid_redirect_uri");
    }
    expect((await oauthError(registerClient({ redirect_uris: [] }, h.deps))).code).toBe("invalid_redirect_uri");
    expect((await oauthError(registerClient({ redirect_uris: [REDIRECT], grant_types: ["client_credentials"] }, h.deps))).code).toBe("invalid_client_metadata");
  });
});

describe("authorization request", () => {
  it("refuses an unknown client or unregistered redirect without redirecting", async () => {
    const h = harness();
    const client = await registerPublicClient(h);
    const { challenge } = pkce();
    for (const params of [
      authorizeParams("mcpc_nope", challenge),
      authorizeParams(client.client_id, challenge, { redirect_uri: "https://evil.example/cb" }),
    ]) {
      await expect(connectDecision("deny", params, null, ORIGIN, h.deps)).rejects.toMatchObject({ status: 400, code: "invalid_request" });
    }
  });

  it("requires PKCE with S256 and a resource on this server, reporting errors back to the bot", async () => {
    const h = harness();
    const client = await registerPublicClient(h);
    const { challenge } = pkce();
    const cases: [AuthorizeParams, string][] = [
      [{ code_challenge: undefined }, "invalid_request"],
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ response_type: "token" }, "unsupported_response_type"],
      [{ resource: "https://other.example/mcp" }, "invalid_target"],
    ];
    for (const [extra, error] of cases) {
      const result = await connectDecision("session", authorizeParams(client.client_id, challenge, extra), h.signIn("u-emp"), ORIGIN, h.deps);
      expect("redirect" in result).toBe(true);
      const url = new URL((result as { redirect: string }).redirect);
      expect(url.origin + url.pathname).toBe(REDIRECT);
      expect(url.searchParams.get("error")).toBe(error);
      expect(url.searchParams.get("state")).toBe("state-123");
      expect(url.searchParams.get("code")).toBeNull();
    }
  });

  it("lets loopback redirects use any port", async () => {
    const h = harness();
    const client = await registerClient({ redirect_uris: ["http://127.0.0.1:1111/callback"], token_endpoint_auth_method: "none" }, h.deps);
    const { challenge } = pkce();
    const params = authorizeParams(client.client_id, challenge, { redirect_uri: "http://127.0.0.1:2222/callback" });
    const result = await connectDecision("allow", params, h.signIn("u-emp"), ORIGIN, h.deps);
    expect((result as { redirect: string }).redirect).toMatch(/^http:\/\/127\.0\.0\.1:2222\/callback\?code=/);
  });
});

describe("sign in and approve", () => {
  it("shows who is signed in, then Allow returns a code with the state and issuer", async () => {
    const h = harness();
    const c = await connect(h);
    expect(c.session).toEqual({ name: "Erin Employee", email: "erin@co.test" });
    expect(c.url.origin + c.url.pathname).toBe(REDIRECT);
    expect(c.url.searchParams.get("state")).toBe("state-123");
    expect(c.url.searchParams.get("iss")).toBe(ORIGIN);
    expect(c.code).toMatch(/^invntori_ac_/);
  });

  it("Cancel returns access_denied and issues nothing", async () => {
    const h = harness();
    const client = await registerPublicClient(h);
    const { challenge } = pkce();
    const result = await connectDecision("deny", authorizeParams(client.client_id, challenge), null, ORIGIN, h.deps);
    const url = new URL((result as { redirect: string }).redirect);
    expect(url.searchParams.get("error")).toBe("access_denied");
    expect(url.searchParams.get("state")).toBe("state-123");
    expect(url.searchParams.get("code")).toBeNull();
    expect(h.fs.paths(`${OAUTH_COLLECTIONS.codes}/`)).toEqual([]);
    expect(h.fs.paths(`${OAUTH_COLLECTIONS.accessTokens}/`)).toEqual([]);
  });

  it("blocks inactive employees and people who are not employees, and issues no code", async () => {
    const h = harness();
    const client = await registerPublicClient(h);
    const { challenge } = pkce();
    const params = authorizeParams(client.client_id, challenge);
    const off = h.signIn("u-off");
    for (const action of ["session", "allow"] as const) {
      expect(await oauthError(connectDecision(action, params, off, ORIGIN, h.deps))).toMatchObject({ status: 403, code: "account_deactivated" });
    }
    expect(await oauthError(connectDecision("session", params, h.signIn("u-stranger"), ORIGIN, h.deps))).toMatchObject({ status: 403, code: "not_an_employee" });
    expect(h.fs.paths(`${OAUTH_COLLECTIONS.codes}/`)).toEqual([]);
  });

  it("answers 503 server_not_configured, not a bad sign-in, when the server's Firebase credentials fail", async () => {
    const h = harness();
    const client = await registerPublicClient(h);
    const params = authorizeParams(client.client_id, pkce().challenge);
    for (const failure of [new AdminNotConfiguredError(), Object.assign(new Error("bad key"), { code: "app/invalid-credential" })]) {
      const deps = { ...h.deps, verifyIdToken: () => Promise.reject(failure) };
      expect(await oauthError(connectDecision("session", params, "any", ORIGIN, deps))).toMatchObject({ status: 503, code: "server_not_configured" });
    }
  });

  it("refuses a uid the shared employee lookup rejects as linked to two companies", async () => {
    const h = harness();
    const deps = { ...h.deps, findEmployee: () => Promise.reject(new McpAuthError(403, "This account is linked to more than one company.")) };
    const client = await registerPublicClient(h);
    const params = authorizeParams(client.client_id, pkce().challenge);
    expect(await oauthError(connectDecision("allow", params, h.signIn("u-two"), ORIGIN, deps))).toMatchObject({ status: 403 });
    expect(h.fs.paths(`${OAUTH_COLLECTIONS.codes}/`)).toEqual([]);
  });

  it("rejects a bad sign-in, a missing one, and one older than 15 minutes", async () => {
    const h = harness();
    const client = await registerPublicClient(h);
    const { challenge } = pkce();
    const params = authorizeParams(client.client_id, challenge);
    expect((await oauthError(connectDecision("allow", params, "forged", ORIGIN, h.deps))).code).toBe("invalid_sign_in");
    expect((await oauthError(connectDecision("allow", params, null, ORIGIN, h.deps))).code).toBe("invalid_sign_in");
    const idToken = h.signIn("u-emp");
    h.clock.t += 16 * 60 * 1000;
    expect((await oauthError(connectDecision("allow", params, idToken, ORIGIN, h.deps))).code).toBe("sign_in_expired");
  });
});

describe("token endpoint: authorization code + PKCE", () => {
  it("exchanges the code for a one-hour access token and a refresh token", async () => {
    const h = harness();
    const tokens = await exchange(h, await connect(h));
    expect(tokens).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "mcp" });
    expect(tokens.access_token).toMatch(/^invntori_at_/);
    expect(tokens.refresh_token).toMatch(/^invntori_rt_/);
  });

  it("rejects a wrong code_verifier, redirect_uri, client or resource", async () => {
    for (const overrides of [
      { code_verifier: pkce().verifier } as Record<string, string>,
      { redirect_uri: "https://claude.ai/other" },
      { resource: "https://other.example/mcp" },
    ]) {
      const h = harness();
      const err = await oauthError(exchange(h, await connect(h), overrides));
      expect(["invalid_grant", "invalid_target"]).toContain(err.code);
    }
    const h = harness();
    const c = await connect(h);
    const other = await registerPublicClient(h);
    expect((await oauthError(exchange(h, c, { client_id: other.client_id }))).code).toBe("invalid_grant");
  });

  it("expires codes after five minutes", async () => {
    const h = harness();
    const c = await connect(h);
    h.clock.t += 5 * 60 * 1000 + 1;
    expect((await oauthError(exchange(h, c))).code).toBe("invalid_grant");
  });

  it("a replayed code fails and revokes the tokens it already issued", async () => {
    const h = harness();
    const c = await connect(h);
    const tokens = await exchange(h, c);
    expect((await oauthError(exchange(h, c))).code).toBe("invalid_grant");
    expect((await authError(authenticateOAuthCaller(tokens.access_token, ORIGIN, h.deps))).status).toBe(401);
  });

  it("two exchanges of one code racing: one gets tokens, the other fails and revokes them", async () => {
    const h = harness();
    const c = await connect(h);
    const store = h.deps.store;
    let reads = 0;
    let release!: () => void;
    const bothRead = new Promise<void>((r) => (release = r));
    const racing: OAuthDeps = {
      ...h.deps,
      store: { ...store, getCode: async (id) => { const code = await store.getCode(id); if (++reads === 2) release(); await bothRead; return code; } },
    };
    const body = () =>
      form({ grant_type: "authorization_code", code: c.code, redirect_uri: REDIRECT, client_id: c.client.client_id, code_verifier: c.verifier });
    const results = await Promise.allSettled([tokenRequest(body(), null, ORIGIN, racing), tokenRequest(body(), null, ORIGIN, racing)]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const loser = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(loser.reason).toMatchObject({ code: "invalid_grant" });
    const winner = (results.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<{ access_token: string; refresh_token: string }>).value;
    expect((await authError(authenticateOAuthCaller(winner.access_token, ORIGIN, h.deps))).status).toBe(401);
    const refreshed = tokenRequest(form({ grant_type: "refresh_token", refresh_token: winner.refresh_token, client_id: c.client.client_id }), null, ORIGIN, h.deps);
    expect((await oauthError(refreshed)).code).toBe("invalid_grant");
    expect(h.fs.paths(`${OAUTH_COLLECTIONS.grants}/`)).toHaveLength(1);
  });

  it("writes the used code, its grant and its tokens in one commit", async () => {
    const h = harness();
    const c = await connect(h);
    h.fs.beforeCommit = () => {
      throw new Error("firestore unavailable");
    };
    await expect(exchange(h, c)).rejects.toThrow("firestore unavailable");
    expect(h.fs.paths(`${OAUTH_COLLECTIONS.grants}/`)).toEqual([]);
    expect(h.fs.paths(`${OAUTH_COLLECTIONS.accessTokens}/`)).toEqual([]);
    expect((await exchange(h, c)).access_token).toMatch(/^invntori_at_/);
  });

  it("a temporary failure while checking the employee leaves the code usable", async () => {
    const h = harness();
    const c = await connect(h);
    const flaky = { ...h.deps, accountStatus: () => Promise.reject(new Error("auth backend unavailable")) };
    const err = await oauthError(
      tokenRequest(form({ grant_type: "authorization_code", code: c.code, redirect_uri: REDIRECT, client_id: c.client.client_id, code_verifier: c.verifier }), null, ORIGIN, flaky)
    );
    expect(err).toMatchObject({ status: 503, code: "temporarily_unavailable" });
    expect((await exchange(h, c)).access_token).toMatch(/^invntori_at_/);
  });

  it("will not issue tokens if the employee was deactivated after pressing Allow", async () => {
    const h = harness();
    const c = await connect(h);
    h.employees["u-emp"]!.data.isActive = false;
    expect((await oauthError(exchange(h, c))).code).toBe("invalid_grant");
  });

  it("authenticates confidential clients with client_secret_basic", async () => {
    const h = harness();
    const client = await registerClient({ redirect_uris: [REDIRECT], token_endpoint_auth_method: "client_secret_basic" }, h.deps);
    const { verifier, challenge } = pkce();
    const result = await connectDecision("allow", authorizeParams(client.client_id, challenge), h.signIn("u-emp"), ORIGIN, h.deps);
    const code = new URL((result as { redirect: string }).redirect).searchParams.get("code")!;
    const body = form({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier });
    const basic = (secret: string) => `Basic ${Buffer.from(`${client.client_id}:${secret}`).toString("base64")}`;
    expect(await oauthError(tokenRequest(body, basic("wrong"), ORIGIN, h.deps))).toMatchObject({ status: 401, code: "invalid_client" });
    expect(await oauthError(tokenRequest(body, null, ORIGIN, h.deps))).toMatchObject({ status: 401, code: "invalid_client" });
    expect((await tokenRequest(body, basic(client.client_secret!), ORIGIN, h.deps)).access_token).toMatch(/^invntori_at_/);
  });

  it("stores no code, token or secret in the clear", async () => {
    const h = harness();
    const c = await connect(h);
    const tokens = await exchange(h, c);
    const everything = JSON.stringify(Object.values(OAUTH_COLLECTIONS).flatMap((col) => h.fs.paths(`${col}/`).map((p) => [p, h.fs.read(p)])));
    for (const secret of [c.code, tokens.access_token, tokens.refresh_token]) expect(everything).not.toContain(secret);
  });
});

describe("token endpoint: refresh", () => {
  async function connected(uid = "u-emp") {
    const h = harness();
    const c = await connect(h, uid);
    return { h, c, tokens: await exchange(h, c) };
  }
  const refresh = (h: Harness, clientId: string, refreshToken: string) =>
    tokenRequest(form({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId, resource: MCP_URL }), null, ORIGIN, h.deps);

  it("keeps the bot connected past the first hour", async () => {
    const { h, c, tokens } = await connected();
    h.clock.t += HOUR + 1;
    expect((await authError(authenticateOAuthCaller(tokens.access_token, ORIGIN, h.deps))).status).toBe(401);
    const next = await refresh(h, c.client.client_id, tokens.refresh_token);
    expect(next.access_token).not.toBe(tokens.access_token);
    expect(next.refresh_token).not.toBe(tokens.refresh_token);
    expect(await authenticateOAuthCaller(next.access_token, ORIGIN, h.deps)).toMatchObject({ uid: "u-emp", companyID: "co-1" });
    // And again a day later with the rotated token.
    h.clock.t += 24 * HOUR;
    expect((await refresh(h, c.client.client_id, next.refresh_token)).access_token).toMatch(/^invntori_at_/);
  });

  it("rotates: reusing a refresh token fails and ends the whole connection", async () => {
    const { h, c, tokens } = await connected();
    const next = await refresh(h, c.client.client_id, tokens.refresh_token);
    expect((await oauthError(refresh(h, c.client.client_id, tokens.refresh_token))).code).toBe("invalid_grant");
    expect((await authError(authenticateOAuthCaller(next.access_token, ORIGIN, h.deps))).status).toBe(401);
    expect((await oauthError(refresh(h, c.client.client_id, next.refresh_token))).code).toBe("invalid_grant");
  });

  it("stops refreshing once the employee is deactivated", async () => {
    const { h, c, tokens } = await connected();
    h.employees["u-emp"]!.data.isActive = false;
    expect((await oauthError(refresh(h, c.client.client_id, tokens.refresh_token))).code).toBe("invalid_grant");
    // The connection stays ended even if they are reactivated; they connect again.
    h.employees["u-emp"]!.data.isActive = true;
    expect((await authError(authenticateOAuthCaller(tokens.access_token, ORIGIN, h.deps))).status).toBe(401);
  });

  it("stops refreshing when the Firebase account is disabled or its sessions were revoked", async () => {
    for (const status of [{ disabled: true, validSince: null }, { disabled: false, validSince: Date.UTC(2026, 11, 3, 23) }, null]) {
      const { h, c, tokens } = await connected();
      h.accounts["u-emp"] = status;
      expect((await oauthError(refresh(h, c.client.client_id, tokens.refresh_token))).code).toBe("invalid_grant");
    }
  });

  it("does not refresh for a different client", async () => {
    const { h, tokens } = await connected();
    const other = await registerPublicClient(h);
    expect((await oauthError(refresh(h, other.client_id, tokens.refresh_token))).code).toBe("invalid_grant");
  });

  it("a temporary failure while re-checking the employee does not consume the refresh token", async () => {
    const { h, c, tokens } = await connected();
    for (const flaky of [
      { ...h.deps, accountStatus: () => Promise.reject(new Error("auth backend unavailable")) },
      { ...h.deps, findEmployee: () => Promise.reject(new Error("firestore unavailable")) },
    ]) {
      const err = await oauthError(tokenRequest(form({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: c.client.client_id }), null, ORIGIN, flaky));
      expect(err).toMatchObject({ status: 503, code: "temporarily_unavailable" });
    }
    expect(await authenticateOAuthCaller(tokens.access_token, ORIGIN, h.deps)).toMatchObject({ uid: "u-emp" });
    const retried = await refresh(h, c.client.client_id, tokens.refresh_token);
    expect(await authenticateOAuthCaller(retried.access_token, ORIGIN, h.deps)).toMatchObject({ uid: "u-emp" });
  });

  it("a failed write while rotating leaves the old refresh token usable", async () => {
    const { h, c, tokens } = await connected();
    h.fs.beforeCommit = () => {
      throw new Error("firestore unavailable");
    };
    await expect(refresh(h, c.client.client_id, tokens.refresh_token)).rejects.toThrow("firestore unavailable");
    const retried = await refresh(h, c.client.client_id, tokens.refresh_token);
    expect(await authenticateOAuthCaller(retried.access_token, ORIGIN, h.deps)).toMatchObject({ uid: "u-emp" });
  });

  it("two refreshes racing with one token end the connection, like any reuse", async () => {
    const { h, c, tokens } = await connected();
    const store = h.deps.store;
    let reads = 0;
    let release!: () => void;
    const bothRead = new Promise<void>((r) => (release = r));
    const racing: OAuthDeps = {
      ...h.deps,
      store: { ...store, getRefreshToken: async (id) => { const t = await store.getRefreshToken(id); if (++reads === 2) release(); await bothRead; return t; } },
    };
    const body = () => form({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: c.client.client_id });
    const results = await Promise.allSettled([tokenRequest(body(), null, ORIGIN, racing), tokenRequest(body(), null, ORIGIN, racing)]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const winner = (results.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<{ access_token: string }>).value;
    expect((await authError(authenticateOAuthCaller(winner.access_token, ORIGIN, h.deps))).status).toBe(401);
  });

  it("revocation ends the connection", async () => {
    const { h, c, tokens } = await connected();
    await revokeRequest(form({ token: tokens.refresh_token, client_id: c.client.client_id }), null, h.deps);
    expect((await authError(authenticateOAuthCaller(tokens.access_token, ORIGIN, h.deps))).status).toBe(401);
    expect((await oauthError(refresh(h, c.client.client_id, tokens.refresh_token))).code).toBe("invalid_grant");
  });
});

describe("MCP calls with an OAuth access token", () => {
  async function callerFor(uid: string) {
    const h = harness();
    const tokens = await exchange(h, await connect(h, uid));
    return { h, tokens, caller: await authenticateOAuthCaller(tokens.access_token, ORIGIN, h.deps) };
  }

  it("identifies the employee who signed in, with no Firebase token to forward", async () => {
    const { caller } = await callerFor("u-emp");
    expect(caller).toMatchObject({ uid: "u-emp", companyID: "co-1", employeeDocID: "u-emp", name: "Erin Employee", isAdmin: false, isManager: false });
    expect(caller.idToken).toBeUndefined();
  });

  it("applies the employee's permissions exactly as the Firebase path does", async () => {
    const { caller } = await callerFor("u-mgr");
    const viaFirebase = await authenticateMcpCaller("Bearer fb", {
      verifyIdToken: async () => ({ uid: "u-mgr" }),
      findEmployee: async () => harness().employees["u-mgr"],
    });
    expect(toolsFor(caller)).toEqual(toolsFor(viaFirebase));
    const names = toolsFor(caller).map((t) => t.name);
    expect(names).toContain("receive_purchase_order");
    expect(names).not.toContain("create_employee");
    const refused = await callTool("create_employee", { name: "x", email: "x@y.z", password: "secret1" }, untouchableContext(caller));
    expect(refused).toMatchObject({ isError: true });
    const listed = await handleRpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, untouchableContext(caller));
    expect((listed?.result as { tools: unknown[] }).tools).toHaveLength(names.length);
  });

  it("reads permissions fresh on every call", async () => {
    const { h, tokens } = await callerFor("u-mgr");
    h.employees["u-mgr"]!.data.managePermissions = ["manageProducts"];
    const caller = await authenticateOAuthCaller(tokens.access_token, ORIGIN, h.deps);
    expect(toolsFor(caller).map((t) => t.name)).not.toContain("receive_purchase_order");
  });

  it("refuses a deactivated employee with 403 and a moved employee with 403", async () => {
    const { h, tokens } = await callerFor("u-emp");
    h.employees["u-emp"]!.data.isActive = false;
    expect((await authError(authenticateOAuthCaller(tokens.access_token, ORIGIN, h.deps))).status).toBe(403);
    h.employees["u-emp"] = { companyID: "co-2", docID: "u-emp", data: { name: "Erin" } };
    expect((await authError(authenticateOAuthCaller(tokens.access_token, ORIGIN, h.deps))).status).toBe(403);
  });

  it("refuses unknown tokens, tokens for another resource, and tampered records", async () => {
    const { h, tokens } = await callerFor("u-emp");
    expect((await authError(authenticateOAuthCaller("invntori_at_made-up", ORIGIN, h.deps))).status).toBe(401);
    expect((await authError(authenticateOAuthCaller(tokens.access_token, "https://evil.example", h.deps))).status).toBe(401);
    const [grantPath] = h.fs.paths(`${OAUTH_COLLECTIONS.grants}/`);
    h.fs.write(grantPath, { uid: "u-mgr" }, true);
    expect((await authError(authenticateOAuthCaller(tokens.access_token, ORIGIN, h.deps))).status).toBe(401);
  });

  it("refuses an account whose sessions were revoked after connecting", async () => {
    const { h, tokens } = await callerFor("u-emp");
    h.accounts["u-emp"] = { disabled: false, validSince: h.clock.t + 1000 };
    expect((await authError(authenticateOAuthCaller(tokens.access_token, ORIGIN, h.deps))).status).toBe(401);
  });
});

describe("existing Firebase ID token bearer", () => {
  it("is still routed to Firebase verification, not OAuth", () => {
    expect(isOAuthAccessToken("eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1MSJ9.sig")).toBe(false);
    expect(isOAuthAccessToken("invntori_at_abc")).toBe(true);
    expect(isOAuthAccessToken(null)).toBe(false);
  });

  it("still authenticates an active employee and keeps their token for Cloud Functions", async () => {
    const caller = await authenticateMcpCaller("Bearer eyJ.fake.jwt", {
      verifyIdToken: async () => ({ uid: "u1", email: "u1@x.test" }),
      findEmployee: async () => ({ companyID: "co-1", docID: "u1", data: { name: "Una", isManager: true, managePermissions: ["manageFleet"] } }),
    });
    expect(caller).toMatchObject({ uid: "u1", companyID: "co-1", isManager: true, managePermissions: ["manageFleet"], idToken: "eyJ.fake.jwt" });
  });

  it("POST /api/mcp still sends Firebase-looking tokens down the Firebase path (503 without Admin, as before)", async () => {
    const res = await mcpPOST(
      new NextRequest(MCP_URL, { method: "POST", headers: { authorization: "Bearer some.token.value" }, body: "{}" })
    );
    expect(res.status).toBe(503);
  });

  it("OAuth callers get a minted ID token for Cloud Functions instead of forwarding the OAuth token", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ result: 1 }), { status: 200 }));
    const mint = vi.fn(async () => "minted-id-token");
    await callableInvoker("proj", mint, fetchImpl as unknown as typeof fetch)("syncFieldroutesReferenceData", {});
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer minted-id-token");
  });
});
