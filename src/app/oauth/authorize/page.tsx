import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AuthNotice, AuthScreen, authCardClass } from "@/components/auth/AuthScreen";
import { adminOAuthDeps } from "@/lib/oauth/admin";
import { OAuthNotConfiguredError, requestOrigin } from "@/lib/oauth/config";
import { checkAuthorizeRequest, type AuthorizeCheck, type AuthorizeParams } from "@/lib/oauth/server";
import ConnectFlow from "./ConnectFlow";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Connect your bot · invntori",
  robots: { index: false, follow: false },
};

function Problem({ title, message }: { title: string; message: string }) {
  return (
    <AuthScreen>
      <div className={authCardClass}>
        <AuthNotice title={title}>{message}</AuthNotice>
      </div>
    </AuthScreen>
  );
}

type Load = AuthorizeCheck | { kind: "not-configured" } | { kind: "error" };

async function load(params: AuthorizeParams): Promise<Load> {
  try {
    return await checkAuthorizeRequest(params, requestOrigin(await headers()), adminOAuthDeps());
  } catch (err) {
    if (err instanceof OAuthNotConfiguredError) return { kind: "not-configured" };
    console.error("[oauth] authorize page failed:", err instanceof Error ? err.name : "unknown error");
    return { kind: "error" };
  }
}

export default async function AuthorizePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params: AuthorizeParams = {};
  // A parameter sent twice is invalid (RFC 6749 §3.1), so only single values are kept.
  for (const [k, v] of Object.entries(await searchParams)) if (typeof v === "string") params[k] = v;

  const result = await load(params);
  switch (result.kind) {
    case "ok":
      return <ConnectFlow params={params} />;
    case "redirect":
      redirect(result.redirect);
    case "invalid":
      return <Problem title="This link can't connect a bot" message={result.message} />;
    case "not-configured":
      return (
        <Problem
          title="Bot connections aren't set up yet"
          message="This Inventory server isn't configured to connect bots. Contact your company administrator."
        />
      );
    case "error":
      return <Problem title="Something went wrong" message="Inventory couldn't load this connection request. Go back to your bot and try again." />;
    default: {
      const unreachable: never = result;
      return unreachable;
    }
  }
}
