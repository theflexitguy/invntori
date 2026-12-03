"use client";

import { useEffect, useMemo, useState } from "react";
import { collection, getDocs, orderBy, query, Timestamp, where } from "firebase/firestore";
import { useRouter } from "next/navigation";
import { db } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/permissions";
import { formatDateTime, toDate } from "@/lib/dates";
import { Spinner } from "@/components/ui/Spinner";
import { LargeTitle, SelectRow, TextAction } from "@/components/ui/ios";
import { BuildingIcon, ChevronDownIcon, ClockIcon, PencilSquareIcon, PersonIcon, SyncIcon } from "@/components/layout/nav";

interface ChangeRow {
  productID: string;
  name: string;
  unit: string;
  originalQuantity: number;
  newQuantity: number;
  changeAmount: number;
  action: string;
}

interface BulkEditLog {
  id: string;
  at: Date | null;
  submittedByName: string;
  warehouseID: string;
  warehouseName: string;
  notes: string;
  changes: ChangeRow[];
}

const PRESETS = [
  { key: "today", label: "Today" },
  { key: "7", label: "Last 7 Days" },
  { key: "30", label: "Last 30 Days" },
  { key: "90", label: "Last Quarter" },
  { key: "ytd", label: "Year to Date" },
  { key: "365", label: "Last Year" },
] as const;
type Preset = (typeof PRESETS)[number]["key"];

function presetStart(preset: Preset): Date {
  const now = new Date();
  if (preset === "today") return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (preset === "ytd") return new Date(now.getFullYear(), 0, 1);
  return new Date(now.getTime() - Number(preset) * 86_400_000);
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** iOS BulkEditLogView ("Manual Adjustment History"). */
export default function BulkEditHistoryPage() {
  const { user } = useAuth();
  const router = useRouter();
  const allowed = can(user, "reports.bulkEditHistory");

  const [logs, setLogs] = useState<BulkEditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(true);
  const [preset, setPreset] = useState<Preset>("30");
  const [warehouseFilter, setWarehouseFilter] = useState("All");
  const [productFilter, setProductFilter] = useState("All");
  const [employeeFilter, setEmployeeFilter] = useState("All");
  const [expanded, setExpanded] = useState<string | null>(null);

  useEffect(() => {
    if (user && !allowed) router.replace("/inventory");
  }, [user, allowed, router]);

  useEffect(() => {
    if (!user?.companyID || !allowed) return;
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, preset]);

  async function load() {
    if (!user?.companyID) return;
    setRefreshing(true);
    setError(null);
    try {
      const snap = await getDocs(
        query(
          collection(db, "companies", user.companyID, "bulkInventoryEdits"),
          where("createdAt", ">=", Timestamp.fromDate(presetStart(preset))),
          orderBy("createdAt", "desc")
        )
      );
      setLogs(
        snap.docs.map((d) => {
          const data = d.data();
          const changes = Object.entries((data.changes ?? {}) as Record<string, Record<string, unknown>>).map(([key, c]) => {
            const originalQuantity = num(c.originalQuantity);
            const newQuantity = typeof c.newQuantity === "number" ? c.newQuantity : originalQuantity;
            return {
              productID: String(c.productID ?? key),
              name: String(c.name ?? c.productName ?? ""),
              unit: String(c.unit ?? ""),
              originalQuantity,
              newQuantity,
              changeAmount: typeof c.changeAmount === "number" ? c.changeAmount : newQuantity - originalQuantity,
              action: String(c.action ?? ""),
            };
          });
          return {
            id: d.id,
            at: toDate(data.createdAt ?? data.timestamp),
            submittedByName: String(data.submittedByName ?? data.createdByName ?? "Unknown"),
            warehouseID: String(data.warehouseID ?? ""),
            warehouseName: String(data.warehouseName ?? data.warehouse ?? "Unknown"),
            notes: String(data.notes ?? ""),
            changes: changes.sort((a, b) => a.name.localeCompare(b.name)),
          };
        })
      );
    } catch {
      setError("Failed to load adjustment history.");
    } finally {
      setRefreshing(false);
      setLoading(false);
    }
  }

  const options = useMemo(() => {
    const warehouses = new Map<string, string>();
    const products = new Set<string>();
    const employees = new Set<string>();
    for (const log of logs) {
      if (log.warehouseID) warehouses.set(log.warehouseID, log.warehouseName);
      employees.add(log.submittedByName);
      log.changes.forEach((c) => c.name && products.add(c.name));
    }
    return {
      warehouses: [...warehouses].sort((a, b) => a[1].localeCompare(b[1])),
      products: [...products].sort(),
      employees: [...employees].sort(),
    };
  }, [logs]);

  const filtered = logs.filter(
    (log) =>
      (warehouseFilter === "All" || log.warehouseID === warehouseFilter) &&
      (employeeFilter === "All" || log.submittedByName === employeeFilter) &&
      (productFilter === "All" || log.changes.some((c) => c.name === productFilter))
  );

  if (!allowed) return null;
  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Spinner size={32} />
      </div>
    );
  }

  return (
    <div className="px-4 sm:px-6 xl:px-8 pt-1 pb-6 w-full">
      <LargeTitle title="Manual Adjustment History" subtitle={`${filtered.length} of ${logs.length} adjustments`} />

      <div className="flex items-center gap-2 -mx-2 mb-2">
        <TextAction
          onClick={() => setFiltersOpen((v) => !v)}
          icon={<ChevronDownIcon className={`w-[17px] h-[17px] transition-transform ${filtersOpen ? "rotate-180" : ""}`} />}
        >
          {filtersOpen ? "Hide Filters" : "Show Filters"}
        </TextAction>
        <TextAction onClick={() => load()} icon={<SyncIcon className={`w-[16px] h-[16px] ${refreshing ? "animate-spin" : ""}`} />}>
          Refresh
        </TextAction>
      </div>

      {filtersOpen && (
        <div className="space-y-2 mb-4">
          <SelectRow
            label="Warehouse"
            value={warehouseFilter}
            onChange={setWarehouseFilter}
            options={[{ value: "All", label: "All" }, ...options.warehouses.map(([id, name]) => ({ value: id, label: name }))]}
          />
          <SelectRow
            label="Product"
            value={productFilter}
            onChange={setProductFilter}
            options={[{ value: "All", label: "All" }, ...options.products.map((p) => ({ value: p, label: p }))]}
          />
          <SelectRow
            label="Employee"
            value={employeeFilter}
            onChange={setEmployeeFilter}
            options={[{ value: "All", label: "All" }, ...options.employees.map((e) => ({ value: e, label: e }))]}
          />
          <SelectRow
            label="Date Range"
            value={preset}
            onChange={(v) => setPreset(v as Preset)}
            options={PRESETS.map((p) => ({ value: p.key, label: p.label }))}
          />
        </div>
      )}

      {error && <p className="text-[15px] text-[#FF453A] mb-3">{error}</p>}

      {filtered.length === 0 ? (
        <p className="text-[17px] text-[rgba(235,235,245,0.6)] py-16 text-center">No adjustments found.</p>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((log) => {
            const open = expanded === log.id;
            const summary = log.changes.length === 1 ? log.changes[0].name || "1 item" : `${log.changes.length} items adjusted`;
            return (
              <div key={log.id} className="bg-[#1C1C1E] rounded-[14px]">
                <button
                  onClick={() => setExpanded(open ? null : log.id)}
                  className="w-full text-left px-4 py-3.5 flex items-start gap-3 active:bg-white/[0.04] rounded-[14px]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <PersonIcon className="w-[15px] h-[15px] text-[#0A84FF] shrink-0" />
                      <span className="text-[17px] font-semibold text-white truncate">{log.submittedByName}</span>
                    </div>
                    <div className="flex items-center gap-1.5 mt-1.5">
                      <BuildingIcon className="w-[14px] h-[14px] text-[#0A84FF] shrink-0" />
                      <span className="text-[15px] text-white truncate">{log.warehouseName}</span>
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="flex items-center justify-end gap-1.5">
                      <ClockIcon className="w-[13px] h-[13px] text-[rgba(235,235,245,0.6)]" />
                      <span className="text-[13px] text-[rgba(235,235,245,0.6)]">{formatDateTime(log.at)}</span>
                    </div>
                    <div className="flex items-center justify-end gap-1.5 mt-1.5">
                      <PencilSquareIcon className="w-[13px] h-[13px] text-[rgba(235,235,245,0.6)]" />
                      <span className="text-[13px] text-[rgba(235,235,245,0.6)] max-w-[180px] truncate">{summary}</span>
                    </div>
                  </div>
                </button>
                {open && (
                  <div className="px-4 pb-4">
                    {log.notes && <p className="text-[15px] text-[rgba(235,235,245,0.6)] mb-3 leading-snug">{log.notes}</p>}
                    <div className="bg-[#2C2C2E] rounded-[12px] px-4 py-1">
                      {log.changes.map((c, i) => (
                        <div
                          key={c.productID}
                          className={`flex items-center justify-between gap-3 py-2.5 ${i === log.changes.length - 1 ? "" : "border-b border-[#38383A]/70"}`}
                        >
                          <div className="min-w-0">
                            <p className="text-[16px] text-white break-words">{c.name}</p>
                            <p className="text-[13px] text-[rgba(235,235,245,0.6)]">
                              {c.action ? `${c.action} · ` : ""}
                              {c.originalQuantity} → {c.newQuantity} {c.unit}
                            </p>
                          </div>
                          <span className={`text-[15px] font-semibold shrink-0 ${c.changeAmount >= 0 ? "text-[#30D158]" : "text-[#FF453A]"}`}>
                            {c.changeAmount >= 0 ? "+" : ""}
                            {c.changeAmount}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
