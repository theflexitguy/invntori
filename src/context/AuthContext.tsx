"use client";

import { createContext, useContext, useEffect, useState, ReactNode } from "react";
import { onAuthStateChanged, signOut as firebaseSignOut, User } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { findEmployeeRecord, rememberCompany } from "@/lib/employee-lookup";
import { sessionFromEmployee } from "@/lib/employee-records";
import type { AppUser } from "@/lib/types";

export type AuthIssue = "deactivated" | "no-employee" | null;

interface AuthContextValue {
  user: AppUser | null;
  firebaseUser: User | null;
  loading: boolean;
  /** Why the last sign-in was rejected, for the login screen. */
  issue: AuthIssue;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  firebaseUser: null,
  loading: true,
  issue: null,
  signOut: async () => {},
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [user, setUser] = useState<AppUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [issue, setIssue] = useState<AuthIssue>(null);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      setFirebaseUser(fbUser);

      if (!fbUser) {
        setUser(null);
        setLoading(false);
        return;
      }

      const cachedCompanyID = localStorage.getItem("companyID");
      try {
        const record = await findEmployeeRecord(fbUser.uid, cachedCompanyID);
        if (!record) {
          setIssue("no-employee");
          localStorage.removeItem("companyID");
          await firebaseSignOut(auth);
          return;
        }
        const session = sessionFromEmployee(fbUser.uid, record.data, fbUser);
        // iOS signs deactivated employees straight back out.
        if (!session.isActive) {
          setIssue("deactivated");
          localStorage.removeItem("companyID");
          await firebaseSignOut(auth);
          return;
        }
        const companyID = (typeof record.data.companyID === "string" && record.data.companyID) || record.companyID;
        localStorage.setItem("companyID", companyID);
        void rememberCompany(fbUser.uid, companyID);
        setIssue(null);
        setUser({
          ...session,
          displayName: session.name || fbUser.displayName,
          email: session.email ?? fbUser.email,
          companyID,
          employeeDocID: record.id,
        });
      } catch {
        // Firestore unreachable: keep the session but grant no permissions.
        setUser({
          uid: fbUser.uid,
          name: fbUser.displayName ?? "",
          email: fbUser.email,
          displayName: fbUser.displayName,
          companyID: cachedCompanyID ?? "",
          employeeDocID: fbUser.uid,
          isAdmin: false,
          isManager: false,
          isActive: true,
          managePermissions: [],
          officeIDs: [],
        });
      } finally {
        setLoading(false);
      }
    });

    return unsub;
  }, []);

  const signOut = async () => {
    localStorage.removeItem("companyID");
    await firebaseSignOut(auth);
    setUser(null);
  };

  return (
    <AuthContext.Provider value={{ user, firebaseUser, loading, issue, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
