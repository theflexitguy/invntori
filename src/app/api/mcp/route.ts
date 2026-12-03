import { NextRequest, NextResponse } from "next/server";
import { adminProjectId, getAdminAuth, getAdminDb } from "@/lib/firebase-admin";
import { adminAuthDeps, authenticateMcpCaller, bearerToken, McpAuthError, type McpCaller } from "@/lib/mcp/auth";
import { callableInvoker, handleRpc, PROTOCOL_VERSION, type RpcRequest } from "@/lib/mcp/server";
import { serverInfoFor } from "@/lib/mcp/identity";
import { renderLandingPage, wantsLandingPage } from "@/lib/mcp/landing";
import type { ToolContext } from "@/lib/mcp/types";
import { adminOAuthDeps, idTokenMinter } from "@/lib/oauth/admin";
import { bearerChallenge, isServerConfigError, requestOrigin } from "@/lib/oauth/config";
import { authenticateOAuthCaller, isOAuthAccessToken } from "@/lib/oauth/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Both responses depend on who is asking, so shared caches must keep them apart. */
const VARY = "Accept, User-Agent, Authorization, Sec-Fetch-Dest";

export async function GET(req: NextRequest) {
  const origin = requestOrigin(req.headers, req.url);
  if (wantsLandingPage(req.headers)) {
    return new NextResponse(renderLandingPage(origin), {
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", Vary: VARY },
    });
  }
  return NextResponse.json(
    {
      ...serverInfoFor(origin),
      protocolVersion: PROTOCOL_VERSION,
      transport: "http",
      auth: "OAuth 2.1 (add this URL to your bot as a custom connector and press Connect), or Authorization: Bearer <Firebase ID token of an active inventory employee>",
    },
    { headers: { Vary: VARY } }
  );
}

/** OAuth access tokens issued by /api/oauth/token; anything else is treated as a Firebase ID token, as before. */
async function authenticate(req: NextRequest, origin: string): Promise<McpCaller> {
  const authorization = req.headers.get("authorization");
  const token = bearerToken(authorization);
  if (!isOAuthAccessToken(token)) return authenticateMcpCaller(authorization, adminAuthDeps());
  let deps;
  try {
    deps = adminOAuthDeps();
  } catch (err) {
    if (isServerConfigError(err)) throw new McpAuthError(503, (err as Error).message);
    throw err;
  }
  return authenticateOAuthCaller(token, origin, deps);
}

export async function POST(req: NextRequest) {
  const origin = requestOrigin(req.headers, req.url);
  let caller: McpCaller;
  try {
    caller = await authenticate(req, origin);
  } catch (err) {
    if (err instanceof McpAuthError) {
      const challenge = bearerChallenge(origin, bearerToken(req.headers.get("authorization")) ? "invalid_token" : undefined);
      return NextResponse.json(
        { error: err.message },
        { status: err.status, headers: err.status === 401 ? { "WWW-Authenticate": challenge } : undefined }
      );
    }
    console.error("[mcp] authentication failed", err);
    return NextResponse.json({ error: "Authentication failed" }, { status: 503 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
  }

  const db = getAdminDb();
  const ctx: ToolContext = {
    db,
    caller,
    company: db.collection("companies").doc(caller.companyID),
    auth: getAdminAuth,
    callFunction: callableInvoker(adminProjectId(), caller.idToken ?? idTokenMinter(caller.uid)),
  };

  if (Array.isArray(body)) {
    const responses = (await Promise.all(body.map((m) => handleRpc(m as RpcRequest, ctx)))).filter((r) => r !== null);
    return responses.length > 0 ? NextResponse.json(responses) : new NextResponse(null, { status: 202 });
  }
  const response = await handleRpc(body as RpcRequest, ctx);
  return response ? NextResponse.json(response) : new NextResponse(null, { status: 202 });
}
