"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { signInWithEmailAndPassword } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { findEmployeeRecord } from "@/lib/employee-lookup";
import { sessionFromEmployee } from "@/lib/employee-records";
import { homeRouteFor } from "@/lib/menus";
import { AuthError, AuthScreen, authCardClass, authInputClass, authLabelClass, primaryButtonClass } from "@/components/auth/AuthScreen";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      const cred = await signInWithEmailAndPassword(auth, email, password);
      const uid = cred.user.uid;

      const record = await findEmployeeRecord(uid, localStorage.getItem("companyID"));
      if (!record) {
        setError("Account not found in any company. Contact your administrator.");
        await auth.signOut();
        setLoading(false);
        return;
      }
      const session = sessionFromEmployee(uid, record.data, cred.user);
      if (!session.isActive) {
        setError("This account has been deactivated. Contact your administrator.");
        await auth.signOut();
        setLoading(false);
        return;
      }

      localStorage.setItem("companyID", (record.data.companyID as string | undefined) || record.companyID);
      setLoading(false);
      router.replace(homeRouteFor(session));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Login failed";
      if (msg.includes("invalid-credential") || msg.includes("wrong-password")) {
        setError("Incorrect email or password.");
      } else if (msg.includes("user-not-found")) {
        setError("No account found with this email.");
      } else {
        setError(msg);
      }
      setLoading(false);
    }
  }

  return (
    <AuthScreen>
      <form onSubmit={handleLogin} className={`${authCardClass} space-y-5`}>
        <div>
          <label className={authLabelClass}>Email</label>
          <input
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
          <label className={authLabelClass}>Password</label>
          <input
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

        <button type="submit" disabled={loading} className={primaryButtonClass}>
          {loading ? "Signing in…" : "Sign In"}
        </button>
      </form>
    </AuthScreen>
  );
}
