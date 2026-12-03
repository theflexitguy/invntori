"use client";

import { useEffect, useMemo, useState } from "react";
import { collection, collectionGroup, getDocs, orderBy, query, Timestamp, where } from "firebase/firestore";
import { useRouter } from "next/navigation";
import { db } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/permissions";
import { formatDateTime, toDate } from "@/lib/dates";
import {
  eventsFromBulkEdit,
  eventsFromReceipt,
  eventsFromRequest,
  sortEventsNewestFirst,
  type InventoryEventRow,
  type InventoryEventSource,
} from "@/lib/inventory-events";
import { Spinner } from "@/components/ui/Spinner";
import { LargeTitle, Pill, SearchField, SegmentedControl, SelectRow, TextAction, type Tint } from "@/components/ui/ios";
import { ChevronDownIcon, SyncIcon } from "@/components/layout/nav";

const RANGES = [
  { key: "today", label: "Today" },
  { key: "7", label: "Last 7 Days" },
  { key: "30", label: "Last 30 Days" },
  { key: "90", label: "Last 90 Days" },
  { key: "all", label: "All Time" },
] as const;
type Range = (typeof RANGES)[number]["key"];

type SourceFilter = "All" | "Manual" | "Requests" | "Fulfilled Orders";
const SOURCE_FOR: Record<Exclude<SourceFilter, "All">, InventoryEventSource> = {
  Manual: "bulkEdit",
  Requests: "inventoryRequest",
  "Fulfilled Orders": "purchaseOrder",
};

const SOURCE_LABEL: Record<InventoryEventSource, { label: string; tint: Tint }> = {
  bulkEdit: { label: "Manual", tint: "blue" },
  inventoryRequest: { label: "Request", tint: "orange" },
  purchaseOrder: { label: "Fulfilled", tint: "green" },
};

function rangeStart(range: Range): Date {
  const now = new Date();
  if (range === "today") return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (range === "all") return new Date(0);
  return new Date(now.getTime() - Number(range) * 86_400_000);
}

/** iOS InventoryEventsView ("All Inventory History"). */
export default function InventoryEventsPage() {
  const { user } = useAuth();
  const router = useRouter();
  const allowed = can(user, "reports.inventoryEvents");

  const [events, setEvents] = useState<InventoryEventRow[]>([]);
  const [warehouseNames, setWarehouseNames] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [range, setRange] = useState<Range>("30");
  const [source, setSource] = useState<SourceFilter>("All");
  const [warehouseFilter, setWarehouseFilter] = useState("All");
  const [employeeFilter, setEmployeeFilter] = useState("All");
  const [productFilter, setProductFilter] = useState("All");
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (user && !allowed) router.replace("/inventory");
  }, [user, allowed, router]);

  useEffect(() => {
    if (!user?.companyID || !allowed) return;
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, range]);

  async function load() {
    if (!user?.companyID) return;
    const cid = user.companyID;
    const start = Timestamp.fromDate(rangeStart(range));
    const end = Timestamp.fromDate(new Date(Date.now() + 60_000));
    setRefreshing(true);
    setError(null);
    try {
      const [edits, receipts, requests, warehouses] = await Promise.all([
        getDocs(
          query(
            collection(db, "companies", cid, "bulkInventoryEdits"),
            where("createdAt", ">=", start),
            where("createdAt", "<", end),
            orderBy("createdAt", "desc")
          )
        ),
        getDocs(
          query(collectionGroup(db, "receipts"), where("createdAt", ">=", start), where("createdAt", "<", end), orderBy("createdAt", "desc"))
        ),
        getDocs(
          query(
            collection(db, "companies", cid, "inventoryRequests"),
            where("status", "in", ["Completed", "Fulfilled"]),
            where("completedAt", ">=", start),
            where("completedAt", "<", end),
            orderBy("completedAt", "desc")
          )
        ),
        getDocs(collection(db, "companies", cid, "warehouses")),
      ]);

      const rows: InventoryEventRow[] = [];
      edits.docs.forEach((d) => rows.push(...eventsFromBulkEdit(d.id, d.data(), toDate(d.data().createdAt))));

      // The iOS collection-group query is not company-scoped; keep only this company's purchase orders.
      const poPrefix = `companies/${cid}/purchaseOrders/`;
      const ownReceipts = receipts.docs.filter((d) => d.ref.path.startsWith(poPrefix));
      const receiptRows = await Promise.all(
        ownReceipts.map(async (d) => {
          const data = d.data();
          const poRef = d.ref.parent.parent;
          const needsLines = (!Array.isArray(data.items) || data.items.length === 0) && data.lines && Object.keys(data.lines).length > 0;
          const lines: Record<string, Record<string, unknown>> = {};
          if (needsLines && poRef) {
            const lineSnap = await getDocs(collection(poRef, "lines"));
            lineSnap.docs.forEach((l) => (lines[l.id] = l.data()));
          }
          return eventsFromReceipt(d.id, poRef?.id ?? "", data, toDate(data.createdAt), lines);
        })
      );
      receiptRows.forEach((r) => rows.push(...r));
      requests.docs.forEach((d) => rows.push(...eventsFromRequest(d.id, d.data(), toDate(d.data().completedAt))));

      const names: Record<string, string> = {};
      warehouses.docs.forEach((w) => (names[w.id] = String(w.data().name ?? "")));
      setWarehouseNames(names);
      setEvents(sortEventsNewestFirst(rows));
    } catch {
      setError("Failed to load inventory history.");
    } finally {
      setRefreshing(false);
      setLoading(false);
    }
  }

  const options = useMemo(
    () => ({
      warehouses: [...new Set(events.map((e) => e.warehouseID).filter(Boolean))].sort((a, b) =>
        (warehouseNames[a] ?? a).localeCompare(warehouseNames[b] ?? b)
      ),
      employees: [...new Set(events.map((e) => e.actorName).filter(Boolean))].sort(),
      products: [...new Set(events.map((e) => e.productName).filter(Boolean))].sort(),
    }),
    [events, warehouseNames]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return events.filter(
      (e) =>
        (source === "All" || e.source === SOURCE_FOR[source]) &&
        (warehouseFilter === "All" || e.warehouseID === warehouseFilter) &&
        (employeeFilter === "All" || e.actorName === employeeFilter) &&
        (productFilter === "All" || e.productName === productFilter) &&
        (!q || e.productName.toLowerCase().includes(q) || e.actorName.toLowerCase().includes(q) || e.reason.toLowerCase().includes(q))
    );
  }, [events, source, warehouseFilter, employeeFilter, productFilter, search]);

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
      <LargeTitle title="All Inventory History" subtitle={`${filtered.length} events`} />

      <div className="mb-3">
        <SegmentedControl
          value={source}
          onChange={setSource}
          options={(["All", "Manual", "Requests", "Fulfilled Orders"] as const).map((s) => ({ value: s, label: s }))}
        />
      </div>
      <div className="mb-3">
        <SearchField value={search} onChange={setSearch} placeholder="Search product, employee or reason" />
      </div>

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
            label="Date"
            value={range}
            onChange={(v) => setRange(v as Range)}
            options={RANGES.map((r) => ({ value: r.key, label: r.label }))}
          />
          <SelectRow
            label="Warehouse"
            value={warehouseFilter}
            onChange={setWarehouseFilter}
            options={[{ value: "All", label: "All" }, ...options.warehouses.map((id) => ({ value: id, label: warehouseNames[id] || id }))]}
          />
          <SelectRow
            label="Employee"
            value={employeeFilter}
            onChange={setEmployeeFilter}
            options={[{ value: "All", label: "All" }, ...options.employees.map((e) => ({ value: e, label: e }))]}
          />
          <SelectRow
            label="Product"
            value={productFilter}
            onChange={setProductFilter}
            options={[{ value: "All", label: "All" }, ...options.products.map((p) => ({ value: p, label: p }))]}
          />
        </div>
      )}

      {error && <p className="text-[15px] text-[#FF453A] mb-3">{error}</p>}

      {filtered.length === 0 ? (
        <p className="text-[17px] text-[rgba(235,235,245,0.6)] py-16 text-center">No events found</p>
      ) : (
        <div className="bg-[#1C1C1E] rounded-[14px]">
          {filtered.map((e, i) => {
            const badge = SOURCE_LABEL[e.source];
            return (
              <div key={e.key} className="pl-4">
                <div className={`pr-4 py-3 flex items-start gap-3 ${i === filtered.length - 1 ? "" : "border-b border-[#38383A]/70"}`}>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[16px] font-semibold text-white break-words">{e.productName || "Unknown product"}</span>
                      <Pill tint={badge.tint}>{badge.label}</Pill>
                    </div>
                    <p className="text-[13px] text-[rgba(235,235,245,0.6)] mt-1">
                      {[formatDateTime(e.at), warehouseNames[e.warehouseID], e.actorName].filter(Boolean).join(" | ")}
                    </p>
                    {e.reason && <p className="text-[13px] text-[rgba(235,235,245,0.3)] mt-0.5 break-words">{e.reason}</p>}
                  </div>
                  <div className="text-right shrink-0">
                    <p className={`text-[17px] font-semibold ${e.delta >= 0 ? "text-[#30D158]" : "text-[#FF453A]"}`}>
                      {e.delta >= 0 ? "+" : ""}
                      {e.delta}
                    </p>
                    {e.beforeQty !== null && e.afterQty !== null && (
                      <p className="text-[12px] text-[rgba(235,235,245,0.6)]">
                        {e.beforeQty} → {e.afterQty}
                      </p>
                    )}
                    {e.unit && <p className="text-[12px] text-[rgba(235,235,245,0.3)]">{e.unit}</p>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
