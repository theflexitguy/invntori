import { NextRequest } from "next/server";
import { authorizationServerMetadata, requestOrigin } from "@/lib/oauth/config";
import { oauthJson, oauthPreflight } from "@/lib/oauth/http";

export const dynamic = "force-dynamic";

export function GET(req: NextRequest) {
  return oauthJson(authorizationServerMetadata(requestOrigin(req.headers, req.url)));
}

export const OPTIONS = oauthPreflight;
