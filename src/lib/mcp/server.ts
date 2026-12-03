import { can } from "@/lib/permissions";
import { SERVER_INFO, serverInfoFor } from "@/lib/mcp/identity";
import type { McpCaller } from "@/lib/mcp/auth";
import { ToolError, type McpTool, type ToolArgs, type ToolContext } from "@/lib/mcp/types";
import { inventoryTools } from "@/lib/mcp/tools/inventory";
import { peopleTools } from "@/lib/mcp/tools/people";
import { assetTools } from "@/lib/mcp/tools/assets";
import { orderTools } from "@/lib/mcp/tools/orders";
import { reportTools } from "@/lib/mcp/tools/reports";

export { SERVER_INFO };
export const PROTOCOL_VERSION = "2024-11-05";

export const ALL_TOOLS: readonly McpTool[] = [...peopleTools, ...inventoryTools, ...orderTools, ...assetTools, ...reportTools];

const TOOLS_BY_NAME = new Map(ALL_TOOLS.map((t) => [t.name, t]));

/** Only the tools this caller is allowed to run. */
export function toolsFor(caller: McpCaller) {
  return ALL_TOOLS.filter((t) => can(caller, t.capability)).map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
}

function textResult(value: unknown, isError = false) {
  return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }], ...(isError ? { isError } : {}) };
}

export async function callTool(name: string, args: ToolArgs, ctx: ToolContext) {
  const tool = TOOLS_BY_NAME.get(name);
  if (!tool) return textResult(`Unknown tool: ${name}`, true);
  if (!can(ctx.caller, tool.capability)) return textResult(`You do not have permission to use ${name}.`, true);
  try {
    return textResult(await tool.handler(args, ctx));
  } catch (err) {
    if (err instanceof ToolError) return textResult(err.message, true);
    console.error(`[mcp] ${name} failed for ${ctx.caller.uid}@${ctx.caller.companyID}`, err);
    return textResult(`${name} failed. Try again or check the server logs.`, true);
  }
}

export interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export type RpcResponse = { jsonrpc: "2.0"; id: unknown; result?: unknown; error?: { code: number; message: string } } | null;

/** Handles one JSON-RPC message for an already-authenticated caller. `null` means no response (notification). */
export async function handleRpc(msg: RpcRequest, ctx: ToolContext): Promise<RpcResponse> {
  const id = msg.id ?? null;
  const ok = (result: unknown): RpcResponse => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string): RpcResponse => ({ jsonrpc: "2.0", id, error: { code, message } });

  if (!msg || typeof msg !== "object" || typeof msg.method !== "string") return fail(-32600, "Invalid request");
  if (msg.method.startsWith("notifications/")) return null;

  switch (msg.method) {
    case "initialize":
      return ok({
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: serverInfoFor(ctx.origin),
        instructions: `Signed in as ${ctx.caller.name} (${ctx.caller.email}). Every tool acts as this user, inside their company, with their app permissions.`,
      });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: toolsFor(ctx.caller) });
    case "tools/call": {
      const name = msg.params?.name;
      const args = msg.params?.arguments ?? {};
      if (typeof name !== "string") return fail(-32602, "params.name is required");
      if (typeof args !== "object" || Array.isArray(args)) return fail(-32602, "params.arguments must be an object");
      return ok(await callTool(name, args as ToolArgs, ctx));
    }
    default:
      return fail(-32601, `Method not found: ${msg.method}`);
  }
}

/**
 * Calls an HTTPS callable Cloud Function with the caller's own ID token, so
 * the function sees the same user (and applies its own checks).
 */
export function callableInvoker(
  projectId: string | undefined,
  idToken: string | (() => Promise<string>),
  fetchImpl: typeof fetch = fetch
) {
  return async (name: string, data: Record<string, unknown>) => {
    if (!projectId) throw new ToolError("Cloud Functions are not configured on this server.");
    const region = process.env.FIREBASE_FUNCTIONS_REGION ?? "us-central1";
    const token = typeof idToken === "string" ? idToken : await idToken();
    const res = await fetchImpl(`https://${region}-${projectId}.cloudfunctions.net/${name}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ data }),
    });
    const body = (await res.json().catch(() => ({}))) as { result?: unknown; error?: { message?: string } };
    if (!res.ok || body.error) throw new ToolError(`${name}: ${body.error?.message ?? `HTTP ${res.status}`}`);
    return body.result;
  };
}
