"use client";

import { useState } from "react";
import { signInWithEmailAndPassword, signOut } from "firebase/auth";
import {
  AuthError,
  AuthNotice,
  AuthScreen,
  authCardClass,
  authInputClass,
  authLabelClass,
  primaryButtonClass,
  secondaryButtonClass,
} from "@/components/auth/AuthScreen";
import { connectAuth } from "@/lib/firebase";
import type { ConnectAction, ConnectResult } from "@/lib/oauth/connect";
import type { AuthorizeParams } from "@/lib/oauth/server";

class StepError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}

const NOT_CONFIGURED = "Bot connections aren't set up on this server yet. Contact your company administrator.";
const SIGN_IN_AGAIN = new Set(["invalid_sign_in", "sign_in_expired"]);

async function step(action: ConnectAction, params: AuthorizeParams, idToken?: string): Promise<ConnectResult> {
  let res: Response;
  try {
    res = await fetch("/api/oauth/authorize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, params, idToken }),
    });
  } catch {
    throw new StepError("network", "Couldn't reach Inventory. Check your connection and try again.");
  }
  const body = (await res.json().catch(() => ({}))) as { error?: string; error_description?: string } & Partial<ConnectResult>;
  if (!res.ok) {
    const code = body.error ?? "server_error";
    throw new StepError(code, code === "server_not_configured" ? NOT_CONFIGURED : body.error_description ?? "Something went wrong. Try again.");
  }
  return body as ConnectResult;
}

/** Same messages as the Inventory login screen. */
function signInMessage(err: unknown): string {
  if (err instanceof StepError) return err.message;
  const msg = err instanceof Error ? err.message : "Login failed";
  if (msg.includes("invalid-credential") || msg.includes("wrong-password")) return "Incorrect email or password.";
  if (msg.includes("user-not-found")) return "No account found with this email.";
  return msg;
}

export default function ConnectFlow({ params }: { params: AuthorizeParams }) {
  const [who, setWho] = useState<{ name: string; email: string } | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"signin" | "allow" | "cancel" | null>(null);

  function leave(redirect: string) {
    void signOut(connectAuth()).catch(() => {});
    window.location.assign(redirect);
  }

  async function handleSignIn(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setBusy("signin");
    const auth = connectAuth();
    try {
      const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
      const result = await step("session", params, await cred.user.getIdToken());
      if ("redirect" in result) return leave(result.redirect);
      setPassword("");
      setWho(result);
      setBusy(null);
    } catch (err) {
      await signOut(auth).catch(() => {});
      setError(signInMessage(err));
      setBusy(null);
    }
  }

  async function decide(action: "allow" | "cancel") {
    setError("");
    setBusy(action);
    try {
      const user = connectAuth().currentUser;
      if (action === "allow" && !user) throw new StepError("invalid_sign_in", "Your sign-in timed out. Sign in again.");
      const result = action === "allow" ? await step("allow", params, await user!.getIdToken()) : await step("deny", params);
      if ("redirect" in result) return leave(result.redirect);
      throw new StepError("server_error", "Something went wrong. Try again.");
    } catch (err) {
      setBusy(null);
      if (err instanceof StepError && SIGN_IN_AGAIN.has(err.code)) {
        await signOut(connectAuth()).catch(() => {});
        setWho(null);
      }
      setError(err instanceof StepError ? err.message : "Something went wrong. Try again.");
    }
  }

  if (!who) {
    return (
      <AuthScreen>
        <form onSubmit={handleSignIn} className={`${authCardClass} space-y-5`}>
          <AuthNotice title="Sign in to connect your bot">Use the same email and password as the Inventory app.</AuthNotice>

          <div>
            <label htmlFor="connect-email" className={authLabelClass}>Email</label>
            <input
              id="connect-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoComplete="email"
              inputMode="email"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className={authInputClass}
              placeholder="you@company.com"
            />
          </div>

          <div>
            <label htmlFor="connect-password" className={authLabelClass}>Password</label>
            <input
              id="connect-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              autoComplete="current-password"
              className={authInputClass}
              placeholder="••••••••"
            />
          </div>

          {error && <AuthError>{error}</AuthError>}

          <button type="submit" disabled={busy !== null} className={primaryButtonClass}>
            {busy === "signin" ? "Signing in…" : "Sign In"}
          </button>
        </form>
      </AuthScreen>
    );
  }

  return (
    <AuthScreen>
      <div className={authCardClass}>
        <h2 className="text-[22px] leading-7 font-bold text-white">Connect your bot?</h2>
        <p className="text-[15px] text-[rgba(235,235,245,0.6)] mt-2">Your bot is asking to use Inventory as you.</p>

        <div className="mt-5 bg-[#2C2C2E] rounded-[12px] px-4 py-3">
          <p className="text-[13px] font-semibold text-[rgba(235,235,245,0.6)] uppercase tracking-wide">Signed in as</p>
          <p className="text-[17px] text-white mt-0.5 break-words">{who.name}</p>
          {who.email && who.email !== who.name && (
            <p className="text-[15px] text-[rgba(235,235,245,0.6)] break-all">{who.email}</p>
          )}
        </div>

        <ul className="mt-4 border-t border-[#353538]">
          {["It can use the same tools you can use in the app.", "It stays connected as you, and it only gets your permissions."].map((line) => (
            <li key={line} className="flex gap-3 py-2.5 pl-1 border-b border-[#353538] last:border-b-0">
              <span aria-hidden className="mt-[7px] w-[7px] h-[7px] rounded-full bg-[#64D2C8] shrink-0" />
              <span className="text-[15px] leading-[21px] text-[rgba(235,235,245,0.85)]">{line}</span>
            </li>
          ))}
        </ul>

        {error && (
          <div className="mt-4">
            <AuthError>{error}</AuthError>
          </div>
        )}

        <div className="mt-6 flex flex-col-reverse sm:flex-row gap-3">
          <button type="button" onClick={() => decide("cancel")} disabled={busy !== null} className={secondaryButtonClass}>
            {busy === "cancel" ? "Cancelling…" : "Cancel"}
          </button>
          <button type="button" onClick={() => decide("allow")} disabled={busy !== null} className={primaryButtonClass}>
            {busy === "allow" ? "Connecting…" : "Allow"}
          </button>
        </div>
      </div>
    </AuthScreen>
  );
}
