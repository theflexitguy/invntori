"use client";

import { useAuth } from "@/context/AuthContext";
import { adminSectionsFor } from "@/components/layout/nav";
import { MenuSections } from "@/components/layout/MenuSections";
import { AccountBar } from "@/components/layout/AccountBar";

/** The iOS Admin tab. The layout's route guard keeps non-admins out. */
export default function AdminPage() {
  const { user } = useAuth();
  if (!user) return null;

  return (
    <div className="px-4 sm:px-6 xl:px-8 pt-1 pb-6 w-full">
      <AccountBar />
      <MenuSections sections={adminSectionsFor(user)} />
    </div>
  );
}
