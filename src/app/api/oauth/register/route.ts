import { NextRequest } from "next/server";
import { adminOAuthDeps } from "@/lib/oauth/admin";
import { oauthErrorResponse, oauthJson, oauthPreflight } from "@/lib/oauth/http";
import { OAuthError, registerClient } from "@/lib/oauth/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      throw new OAuthError(400, "invalid_client_metadata", "Send the client metadata as JSON.");
    }
    return oauthJson(await registerClient(body, adminOAuthDeps()), 201);
  } catch (err) {
    return oauthErrorResponse(err, "register");
  }
}

export const OPTIONS = oauthPreflight;
