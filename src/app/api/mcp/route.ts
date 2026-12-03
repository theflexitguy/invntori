import { NextRequest, NextResponse } from "next/server";
import { TOOLS, callTool } from "@/lib/mcp-tools";

const API_KEY = process.env.MCP_API_KEY;
const COMPANY_ID = process.env.MCP_COMPANY_ID ?? "";

function rpcOk(id: unknown, result: unknown) {
  return NextResponse.json({ jsonrpc: "2.0", id, result });
}

function rpcError(id: unknown, code: number, message: string) {
  return NextResponse.json({ jsonrpc: "2.0", id, error: { code, message } });
}

function checkAuth(req: NextRequest): boolean {
  if (!API_KEY) return true;
  const auth = req.headers.get("authorization") ?? req.headers.get("x-api-key") ?? "";
  const token = auth.replace(/^Bearer\s+/i, "").trim();
  return token === API_KEY;
}

export async function GET() {
  return NextResponse.json({
    name: "invntori",
    version: "1.0.0",
    description: "MCP server for the Invntori inventory management platform",
    transport: "http",
  });
}

export async function POST(req: NextRequest) {
  if (!checkAuth(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!COMPANY_ID) {
    return NextResponse.json({ error: "MCP_COMPANY_ID not configured" }, { status: 500 });
  }

  let body: { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> };
  try {
    body = await req.json();
  } catch {
    return rpcError(null, -32700, "Parse error");
  }

  const { id, method, params } = body;

  switch (method) {
    case "initialize":
      return rpcOk(id, {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "invntori", version: "1.0.0" },
      });

    case "notifications/initialized":
      return new NextResponse(null, { status: 204 });

    case "ping":
      return rpcOk(id, {});

    case "tools/list":
      return rpcOk(id, { tools: TOOLS });

    case "tools/call": {
      const toolName = (params?.name ?? "") as string;
      const toolArgs = (params?.arguments ?? {}) as Record<string, unknown>;
      try {
        const result = await callTool(toolName, toolArgs, COMPANY_ID);
        return rpcOk(id, result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Tool execution failed";
        return rpcError(id, -32603, msg);
      }
    }

    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}
