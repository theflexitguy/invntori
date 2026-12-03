import { NextRequest } from "next/server";
import { adminOAuthDeps } from "@/lib/oauth/admin";
import { requestOrigin } from "@/lib/oauth/config";
import { oauthErrorResponse, oauthJson } from "@/lib/oauth/http";
import { connectDecision, type ConnectAction } from "@/lib/oauth/connect";
import { OAuthError, type AuthorizeParams } from "@/lib/oauth/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const ACTIONS: readonly ConnectAction[] = ["session", "allow", "deny"];

/**
 * Called by the /oauth/authorize page. The person's Firebase ID token comes in
 * the body (never a cookie), so another site cannot submit this on their behalf.
 */
export async function POST(req: NextRequest) {
  try {
    let body: { action?: unknown; idToken?: unknown; params?: unknown };
    try {
      body = await req.json();
    } catch {
      throw new OAuthError(400, "invalid_request", "Send JSON.");
    }
    const action = ACTIONS.find((a) => a === body.action);
    if (!action) throw new OAuthError(400, "invalid_request", "Unknown action.");
    const params: AuthorizeParams = {};
    if (body.params && typeof body.params === "object") {
      for (const [k, v] of Object.entries(body.params)) if (typeof v === "string") params[k] = v;
    }
    const idToken = typeof body.idToken === "string" ? body.idToken : null;
    const result = await connectDecision(action, params, idToken, requestOrigin(req.headers, req.url), adminOAuthDeps());
    return oauthJson(result);
  } catch (err) {
    return oauthErrorResponse(err, "authorize");
  }
}
