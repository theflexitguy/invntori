import { NextRequest } from "next/server";
import { protectedResourceMetadata, requestOrigin } from "@/lib/oauth/config";
import { oauthJson, oauthPreflight } from "@/lib/oauth/http";

export const dynamic = "force-dynamic";

/** RFC 9728 path-inserted location for the /api/mcp resource; the challenge on /api/mcp points here. */
export function GET(req: NextRequest) {
  return oauthJson(protectedResourceMetadata(requestOrigin(req.headers, req.url)));
}

export const OPTIONS = oauthPreflight;
