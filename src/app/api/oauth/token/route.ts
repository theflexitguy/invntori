import { NextRequest } from "next/server";
import { adminOAuthDeps } from "@/lib/oauth/admin";
import { requestOrigin } from "@/lib/oauth/config";
import { oauthErrorResponse, oauthJson, oauthPreflight, readForm } from "@/lib/oauth/http";
import { tokenRequest } from "@/lib/oauth/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    const form = await readForm(req);
    const deps = adminOAuthDeps();
    return oauthJson(await tokenRequest(form, req.headers.get("authorization"), requestOrigin(req.headers, req.url), deps));
  } catch (err) {
    return oauthErrorResponse(err, "token");
  }
}

export const OPTIONS = oauthPreflight;
