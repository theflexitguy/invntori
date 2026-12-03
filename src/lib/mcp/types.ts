import type { Auth } from "firebase-admin/auth";
import type { DocumentReference, Firestore } from "firebase-admin/firestore";
import type { Capability } from "@/lib/permissions";
import type { McpCaller } from "@/lib/mcp/auth";

export type ToolArgs = Record<string, unknown>;

export interface ToolContext {
  db: Firestore;
  caller: McpCaller;
  /** companies/{caller.companyID}; tools never take a company from arguments. */
  company: DocumentReference;
  auth: () => Auth;
  /** Calls a Firebase callable function as the caller (their ID token). */
  callFunction: (name: string, data: Record<string, unknown>) => Promise<unknown>;
  /** Public origin of this request; icons in `serverInfo` are served from it. */
  origin?: string;
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  /** Checked before the tool is listed and again before it runs. */
  capability: Capability;
  handler: (args: ToolArgs, ctx: ToolContext) => Promise<unknown>;
}

/** An error whose message is safe to show the caller. */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolError";
  }
}
