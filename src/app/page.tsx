"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { homeRouteFor } from "@/lib/menus";

export default function Root() {
  const { user, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!loading) {
      router.replace(user ? homeRouteFor(user) : "/login");
    }
  }, [user, loading, router]);

  return (
    <div className="min-h-[100dvh] flex items-center justify-center bg-[#000000]">
      <div className="w-8 h-8 border-2 border-[#0A84FF] border-t-transparent rounded-full animate-spin" />
    </div>
  );
}
