"use client";

import { useAuth } from "@/context/AuthContext";
import { manageSectionsFor } from "@/components/layout/nav";
import { MenuSections } from "@/components/layout/MenuSections";
import { AccountBar } from "@/components/layout/AccountBar";
import { InfoCard, LargeTitle } from "@/components/ui/ios";

/** The iOS Manage tab: one row per permission the manager holds. */
export default function ManagePage() {
  const { user } = useAuth();
  if (!user) return null;
  const sections = manageSectionsFor(user);

  return (
    <div className="px-4 sm:px-6 xl:px-8 pt-1 pb-6 w-full">
      <LargeTitle title="Manage" />
      <AccountBar />
      {sections.length === 0 ? (
        <div className="mt-6">
          <InfoCard title="No access configured">
            Ask an admin to enable permissions for your Manager role in Edit Employee → Manager Permissions.
          </InfoCard>
        </div>
      ) : (
        <MenuSections sections={sections} />
      )}
    </div>
  );
}
