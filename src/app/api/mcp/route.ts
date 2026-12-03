import { NextRequest, NextResponse } from "next/server";
import { adminProjectId, getAdminAuth, getAdminDb } from "@/lib/firebase-admin";
import { adminAuthDeps, authenticateMcpCaller, McpAuthError } from "@/lib/mcp/auth";
import { callableInvoker, handleRpc, PROTOCOL_VERSION, SERVER_INFO, type RpcRequest } from "@/lib/mcp/server";
import type { ToolContext } from "@/lib/mcp/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  return NextResponse.json({
    ...SERVER_INFO,
    protocolVersion: PROTOCOL_VERSION,
    transport: "http",
    auth: "Authorization: Bearer <Firebase ID token of an active inventory employee>",
  });
}

export async function POST(req: NextRequest) {
  let caller;
  try {
    caller = await authenticateMcpCaller(req.headers.get("authorization"), adminAuthDeps());
  } catch (err) {
    if (err instanceof McpAuthError) {
      return NextResponse.json(
        { error: err.message },
        { status: err.status, headers: err.status === 401 ? { "WWW-Authenticate": 'Bearer realm="invntori"' } : undefined }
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
    callFunction: callableInvoker(adminProjectId(), caller.idToken),
  };

  if (Array.isArray(body)) {
    const responses = (await Promise.all(body.map((m) => handleRpc(m as RpcRequest, ctx)))).filter((r) => r !== null);
    return responses.length > 0 ? NextResponse.json(responses) : new NextResponse(null, { status: 202 });
  }
  const response = await handleRpc(body as RpcRequest, ctx);
  return response ? NextResponse.json(response) : new NextResponse(null, { status: 202 });
}
