"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { AppShell } from "@/components/layout/AppShell";
import { Spinner } from "@/components/ui/Spinner";
import { canAccessRoute } from "@/lib/route-access";
import { homeRouteFor } from "@/lib/menus";

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const allowed = !!user && canAccessRoute(user, pathname);

  useEffect(() => {
    if (loading) return;
    if (!user) router.replace("/login");
    else if (!allowed) router.replace(homeRouteFor(user));
  }, [user, loading, allowed, router]);

  if (loading) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center bg-[#000000]">
        <Spinner size={32} />
      </div>
    );
  }

  if (!user || !allowed) return null;

  return <AppShell>{children}</AppShell>;
}
