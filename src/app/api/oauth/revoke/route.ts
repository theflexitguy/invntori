import { NextRequest, NextResponse } from "next/server";
import { adminOAuthDeps } from "@/lib/oauth/admin";
import { OAUTH_CORS_HEADERS } from "@/lib/oauth/config";
import { oauthErrorResponse, oauthPreflight, readForm } from "@/lib/oauth/http";
import { revokeRequest } from "@/lib/oauth/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    await revokeRequest(await readForm(req), req.headers.get("authorization"), adminOAuthDeps());
    return new NextResponse(null, { status: 200, headers: { ...OAUTH_CORS_HEADERS, "Cache-Control": "no-store" } });
  } catch (err) {
    return oauthErrorResponse(err, "revoke");
  }
}

export const OPTIONS = oauthPreflight;
