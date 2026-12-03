"use client";

import { useEffect, useState } from "react";
import { collection, documentId, getDocs, query, where } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { useRouter } from "next/navigation";
import { db, functions } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/permissions";
import { daysAgo, formatDateTime, localDateKey, toDate } from "@/lib/dates";
import { Spinner } from "@/components/ui/Spinner";
import { ActionRow, Group, LargeTitle, SectionHeader, TextAction, fieldCls } from "@/components/ui/ios";
import { CheckCircleIcon, CircleIcon, FlaskIcon, SyncIcon, UploadIcon, XCircleIcon } from "@/components/layout/nav";

type DayStatus = "success" | "error" | "missing";

interface SyncDay {
  key: string;
  date: Date;
  status: DayStatus;
  appointmentCount?: number;
  chemicalUseCount?: number;
  errorMessage?: string;
  ranAt?: Date | null;
}

const STATUS_LABEL: Record<DayStatus, { label: string; color: string }> = {
  success: { label: "Synced", color: "text-[#30D158]" },
  error: { label: "Error", color: "text-[#FF453A]" },
  missing: { label: "Missing", color: "text-[rgba(235,235,245,0.6)]" },
};

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** iOS FieldRoutesSyncStatusView: last 30 days of syncLog plus the backfill and reference-sync callables. */
export default function FieldRoutesSyncPage() {
  const { user } = useAuth();
  const router = useRouter();
  const allowed = can(user, "fieldRoutes.syncStatus");

  const [days, setDays] = useState<SyncDay[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<"backfill" | "reference" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rangeStart, setRangeStart] = useState(localDateKey(daysAgo(7)));
  const [rangeEnd, setRangeEnd] = useState(localDateKey(new Date()));

  useEffect(() => {
    if (user && !allowed) router.replace("/inventory");
  }, [user, allowed, router]);

  useEffect(() => {
    if (!user?.companyID || !allowed) return;
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  async function load() {
    if (!user?.companyID) return;
    setLoading(true);
    setError(null);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const base: SyncDay[] = Array.from({ length: 30 }, (_, i) => {
      const date = daysAgo(i, today);
      return { key: localDateKey(date), date, status: "missing" };
    });
    try {
      const snap = await getDocs(
        query(collection(db, "fieldroutes", user.companyID, "syncLog"), where(documentId(), ">=", base[base.length - 1].key))
      );
      const logs = new Map(snap.docs.map((d) => [d.id, d.data()]));
      setDays(
        base.map((day) => {
          const log = logs.get(day.key);
          if (!log) return day;
          return {
            ...day,
            status: log.status === "success" ? "success" : "error",
            appointmentCount: typeof log.appointmentCount === "number" ? log.appointmentCount : undefined,
            chemicalUseCount: typeof log.chemicalUseCount === "number" ? log.chemicalUseCount : undefined,
            errorMessage: typeof log.errorMessage === "string" ? log.errorMessage : undefined,
            ranAt: toDate(log.ranAt),
          };
        })
      );
    } catch (err) {
      setDays(base);
      setError(`Failed to load sync log: ${errorText(err)}`);
    } finally {
      setLoading(false);
    }
  }

  async function backfill(startDate: string, endDate: string, force = false) {
    setBusy("backfill");
    setMessage(null);
    setError(null);
    try {
      const result = await httpsCallable<{ startDate: string; endDate: string; force: boolean }, { datesProcessed?: number }>(
        functions,
        "backfillFieldroutesData"
      )({ startDate, endDate, force });
      const processed = result.data?.datesProcessed;
      setMessage(typeof processed === "number" ? `Backfill complete: ${plural(processed, "date")} processed.` : "Backfill complete.");
      await load();
    } catch (err) {
      setError(`Backfill failed: ${errorText(err)}`);
    } finally {
      setBusy(null);
    }
  }

  async function syncReferenceData() {
    setBusy("reference");
    setMessage(null);
    setError(null);
    try {
      const result = await httpsCallable<Record<string, never>, { chemicalCount?: number; serviceTypeCount?: number }>(
        functions,
        "syncReferenceDataManual"
      )({});
      const { chemicalCount, serviceTypeCount } = result.data ?? {};
      setMessage(
        typeof chemicalCount === "number" && typeof serviceTypeCount === "number"
          ? `Reference data synced: ${chemicalCount} chemicals, ${serviceTypeCount} service types.`
          : "Reference data synced."
      );
    } catch (err) {
      setError(`Reference sync failed: ${errorText(err)}`);
    } finally {
      setBusy(null);
    }
  }

  function backfillMissing() {
    const pending = days.filter((d) => d.status !== "success");
    if (pending.length === 0) {
      setMessage("All dates are already synced.");
      return;
    }
    const keys = pending.map((d) => d.key).sort();
    backfill(keys[0], keys[keys.length - 1]);
  }

  function forceAll() {
    const keys = days.map((d) => d.key).sort();
    if (keys.length) backfill(keys[0], keys[keys.length - 1], true);
  }

  if (!allowed) return null;

  const disabled = busy !== null || loading;
  const rangeValid = rangeStart <= rangeEnd && rangeEnd <= localDateKey(new Date());

  return (
    <div className="px-4 sm:px-6 xl:px-8 pt-1 pb-6 w-full max-w-3xl">
      <LargeTitle title="FR Sync Status" />

      <div className="flex items-center gap-2 -mx-2 mb-3">
        <TextAction onClick={() => load()} icon={<SyncIcon className={`w-[16px] h-[16px] ${loading ? "animate-spin" : ""}`} />}>
          Refresh
        </TextAction>
      </div>

      {message && <p className="text-[15px] text-[#30D158] mb-3">{message}</p>}
      {error && <p className="text-[15px] text-[#FF453A] mb-3">{error}</p>}
      {busy === "backfill" && (
        <p className="flex items-center gap-2 text-[15px] text-[rgba(235,235,245,0.6)] mb-3">
          <Spinner size={16} /> Running backfill…
        </p>
      )}

      <SectionHeader tone="secondary">Actions</SectionHeader>
      <Group className="mb-1">
        <ActionRow
          Icon={FlaskIcon}
          label={busy === "reference" ? "Syncing Chemicals & Service Types…" : "Sync Chemicals & Service Types"}
          onClick={syncReferenceData}
          disabled={disabled}
        />
        <ActionRow Icon={UploadIcon} label="Backfill Missing Dates" onClick={backfillMissing} disabled={disabled} />
        <ActionRow
          Icon={SyncIcon}
          label="Force Re-sync Today"
          onClick={() => backfill(localDateKey(new Date()), localDateKey(new Date()), true)}
          disabled={disabled}
        />
        <ActionRow Icon={SyncIcon} label="Force Re-sync Last 30 Days" onClick={forceAll} disabled={disabled} last />
      </Group>
      <p className="text-[13px] text-[rgba(235,235,245,0.6)] px-4 mb-6">
        Backfill pulls FieldRoutes data for any missing or errored dates in the last 30 days.
      </p>

      <SectionHeader tone="secondary">Custom Date Range</SectionHeader>
      <Group className="p-4 mb-6 space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="text-[13px] text-[rgba(235,235,245,0.6)]">From</span>
            <input type="date" value={rangeStart} max={rangeEnd} onChange={(e) => setRangeStart(e.target.value)} className={fieldCls} />
          </label>
          <label className="block">
            <span className="text-[13px] text-[rgba(235,235,245,0.6)]">To</span>
            <input
              type="date"
              value={rangeEnd}
              min={rangeStart}
              max={localDateKey(new Date())}
              onChange={(e) => setRangeEnd(e.target.value)}
              className={fieldCls}
            />
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => backfill(rangeStart, rangeEnd)}
            disabled={disabled || !rangeValid}
            className="px-4 py-2 rounded-[10px] text-[15px] font-medium bg-[#0A84FF]/15 text-[#0A84FF] disabled:opacity-40"
          >
            Sync Missing in Range
          </button>
          <button
            onClick={() => backfill(rangeStart, rangeEnd, true)}
            disabled={disabled || !rangeValid}
            className="px-4 py-2 rounded-[10px] text-[15px] font-medium bg-[#FF9F0A]/15 text-[#FF9F0A] disabled:opacity-40"
          >
            Force Re-sync Range
          </button>
        </div>
      </Group>

      <SectionHeader tone="secondary">Last 30 Days</SectionHeader>
      {loading && days.length === 0 ? (
        <div className="flex justify-center py-10">
          <Spinner size={24} />
        </div>
      ) : (
        <Group>
          {days.map((day, i) => {
            const s = STATUS_LABEL[day.status];
            const Icon = day.status === "success" ? CheckCircleIcon : day.status === "error" ? XCircleIcon : CircleIcon;
            return (
              <div key={day.key} className="pl-4">
                <div className={`pr-4 py-3 flex items-center gap-3 ${i === days.length - 1 ? "" : "border-b border-[#38383A]/70"}`}>
                  <Icon className={`w-[22px] h-[22px] shrink-0 ${s.color}`} />
                  <div className="min-w-0 flex-1">
                    <p className="text-[15px] font-medium text-white">
                      {day.date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                    </p>
                    {day.status === "success" && (
                      <p className="text-[13px] text-[rgba(235,235,245,0.6)]">
                        {plural(day.appointmentCount ?? 0, "appointment")}, {plural(day.chemicalUseCount ?? 0, "chemical use record")}
                      </p>
                    )}
                    {day.status === "error" && day.errorMessage && (
                      <p className="text-[13px] text-[#FF453A] line-clamp-2">{day.errorMessage}</p>
                    )}
                    {day.ranAt && <p className="text-[12px] text-[rgba(235,235,245,0.3)]">Ran {formatDateTime(day.ranAt)}</p>}
                  </div>
                  <span className={`text-[13px] font-semibold shrink-0 ${s.color}`}>{s.label}</span>
                </div>
              </div>
            );
          })}
        </Group>
      )}
    </div>
  );
}
