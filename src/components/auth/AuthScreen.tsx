import Image from "next/image";
import type { ReactNode } from "react";

/** The Inventory sign-in frame: logo, name, tagline, then the card, then the admin footer. */
export function AuthScreen({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-[100dvh] bg-[#000000] flex items-center justify-center px-4 py-8 pt-[calc(2rem+var(--safe-top))] pb-[calc(2rem+var(--safe-bottom))]">
      <div className="w-full max-w-md">
        <div className="text-center mb-8 sm:mb-10">
          <div className="flex justify-center mb-4">
            <Image src="/logo.png" alt="" width={64} height={64} className="rounded-2xl w-14 h-14 sm:w-16 sm:h-16" priority />
          </div>
          <h1 className="text-[34px] sm:text-[40px] font-bold text-white tracking-tight">invntori</h1>
          <p className="text-[15px] text-[rgba(235,235,245,0.6)] mt-2">Inventory management for your team</p>
        </div>

        {children}

        <p className="text-center text-[13px] text-[rgba(235,235,245,0.3)] mt-6">
          Access is managed by your company administrator.
        </p>
      </div>
    </div>
  );
}

export const authCardClass = "bg-[#1C1C1E] rounded-[18px] p-6 sm:p-8";
export const authLabelClass = "block text-[13px] font-semibold text-[rgba(235,235,245,0.6)] uppercase tracking-wide mb-2";
export const authInputClass =
  "w-full bg-[#2C2C2E] rounded-[12px] px-4 py-3.5 text-[17px] text-white placeholder-[rgba(235,235,245,0.4)] focus:outline-none focus:ring-1 focus:ring-[#0A84FF] transition";
export const primaryButtonClass =
  "w-full bg-[#0A84FF] active:bg-[#0071E3] disabled:opacity-50 text-white text-[17px] font-semibold rounded-[14px] py-3.5 transition-colors";
export const secondaryButtonClass =
  "w-full bg-[#2C2C2E] active:bg-[#3A3A3C] disabled:opacity-50 text-white text-[17px] font-semibold rounded-[14px] py-3.5 transition-colors";

export function AuthError({ children }: { children: ReactNode }) {
  return <p role="alert" className="text-[#FF453A] text-[15px] bg-[#FF453A]/10 rounded-[12px] px-4 py-3">{children}</p>;
}

/** The grey notice that sits at the top of a card. */
export function AuthNotice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="bg-[#2C2C2E] rounded-[12px] px-3.5 py-3">
      <p className="text-[15px] font-semibold text-white">{title}</p>
      <p className="text-[13px] text-[rgba(235,235,245,0.6)] mt-1 leading-snug">{children}</p>
    </div>
  );
}
