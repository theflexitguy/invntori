import {
  approveAuthorization,
  checkAuthorizeRequest,
  denyAuthorization,
  OAuthError,
  signedInEmployee,
  type AuthorizeParams,
  type OAuthDeps,
} from "@/lib/oauth/server";

export type ConnectAction = "session" | "allow" | "deny";

export type ConnectResult = { redirect: string } | { name: string; email: string };

/**
 * One step of the Connect page. Every step re-validates the whole
 * authorization request, so nothing the browser holds between steps is trusted.
 */
export async function connectDecision(
  action: ConnectAction,
  params: AuthorizeParams,
  idToken: string | null,
  origin: string,
  deps: OAuthDeps
): Promise<ConnectResult> {
  const check = await checkAuthorizeRequest(params, origin, deps);
  if (check.kind === "invalid") throw new OAuthError(400, "invalid_request", check.message);
  if (check.kind === "redirect") return { redirect: check.redirect };

  const needSignIn = () => {
    if (!idToken) throw new OAuthError(401, "invalid_sign_in", "Sign in first.");
    return idToken;
  };
  switch (action) {
    case "session": {
      const who = await signedInEmployee(needSignIn(), deps);
      return { name: who.name, email: who.email };
    }
    case "allow":
      return { redirect: await approveAuthorization(check.request, needSignIn(), origin, deps) };
    case "deny":
      return { redirect: denyAuthorization(check.request, origin) };
    default: {
      const unreachable: never = action;
      throw new OAuthError(400, "invalid_request", `Unknown action ${String(unreachable)}.`);
    }
  }
}
