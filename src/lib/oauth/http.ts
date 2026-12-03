import { NextResponse } from "next/server";
import { isServerConfigError, OAUTH_CORS_HEADERS } from "@/lib/oauth/config";
import { OAuthError } from "@/lib/oauth/server";

export function oauthJson(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return NextResponse.json(body, {
    status,
    headers: { ...OAUTH_CORS_HEADERS, "Cache-Control": "no-store", Pragma: "no-cache", ...headers },
  });
}

export function oauthPreflight() {
  return new NextResponse(null, { status: 204, headers: OAUTH_CORS_HEADERS });
}

/** Never includes request bodies in logs: they carry codes, tokens and secrets. */
export function oauthErrorResponse(err: unknown, where: string) {
  if (err instanceof OAuthError) {
    return oauthJson(err.body(), err.status, err.code === "invalid_client" ? { "WWW-Authenticate": 'Basic realm="invntori"' } : {});
  }
  if (isServerConfigError(err)) {
    const description = err instanceof Error ? err.message : "This server is not configured for bot connections.";
    return oauthJson({ error: "server_not_configured", error_description: description }, 503);
  }
  console.error(`[oauth] ${where} failed:`, err instanceof Error ? err.name : "unknown error");
  return oauthJson({ error: "server_error", error_description: "Something went wrong. Try again." }, 500);
}

/** Token and revocation requests are form-encoded (RFC 6749); JSON is accepted too. */
export async function readForm(req: Request): Promise<URLSearchParams> {
  const type = req.headers.get("content-type") ?? "";
  const text = await req.text();
  if (!type.includes("application/json")) return new URLSearchParams(text);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new OAuthError(400, "invalid_request", "The request body is not valid JSON.");
  }
  const form = new URLSearchParams();
  if (body && typeof body === "object") {
    for (const [k, v] of Object.entries(body)) if (typeof v === "string") form.set(k, v);
  }
  return form;
}
