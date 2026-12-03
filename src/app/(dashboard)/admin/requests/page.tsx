"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  collection,
  doc,
  getDocs,
  increment,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  where,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/permissions";
import { planRequestCompletion } from "@/lib/inventory-logic";
import { formatDateTime } from "@/lib/dates";
import { Spinner } from "@/components/ui/Spinner";
import { Sheet, SheetActions, PrimaryButton } from "@/components/ui/Sheet";
import { LargeTitle, PlainRow, TextAction, InfoCard } from "@/components/ui/ios";
import { SyncIcon } from "@/components/layout/nav";
import type { InventoryRequest, Warehouse } from "@/lib/types";

/** iOS PendingRequestsView → RequestDetailView "Mark as Completed". */
export default function PendingRequestsPage() {
  const { user } = useAuth();
  const router = useRouter();
  const allowed = can(user, "requests.viewPending");

  const [requests, setRequests] = useState<InventoryRequest[]>([]);
  const [warehouses, setWarehouses] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<InventoryRequest | null>(null);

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
    const cid = user.companyID;
    setRefreshing(true);
    try {
      const [reqSnap, whSnap] = await Promise.all([
        getDocs(
          query(collection(db, "companies", cid, "inventoryRequests"), where("status", "==", "Pending"), orderBy("timestamp", "desc"))
        ),
        getDocs(collection(db, "companies", cid, "warehouses")),
      ]);
      setRequests(reqSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<InventoryRequest, "id">) })));
      const names: Record<string, string> = {};
      whSnap.docs.forEach((d) => (names[d.id] = String((d.data() as Warehouse).name ?? "")));
      setWarehouses(names);
    } finally {
      setRefreshing(false);
      setLoading(false);
    }
  }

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
      <LargeTitle
        title="Pending Requests"
        subtitle={`${requests.length} waiting`}
        action={
          <TextAction onClick={load} icon={<SyncIcon className={`w-[16px] h-[16px] ${refreshing ? "animate-spin" : ""}`} />}>
            Refresh
          </TextAction>
        }
      />

      {requests.length === 0 ? (
        <InfoCard title="All caught up">There are no pending inventory requests.</InfoCard>
      ) : (
        <div>
          {requests.map((r, i) => (
            <PlainRow key={r.id} onClick={() => setSelected(r)} last={i === requests.length - 1}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[17px] text-white truncate">{r.submittedBy}</p>
                  <p className="text-[15px] text-[rgba(235,235,245,0.6)] truncate">
                    {r.warehouseID ? (warehouses[r.warehouseID] ?? "Unknown warehouse") : "No warehouse"}
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-[13px] text-[rgba(235,235,245,0.6)]">{formatDateTime(r.timestamp)}</p>
                  <p className="text-[13px] text-[rgba(235,235,245,0.3)] mt-1">
                    {r.items?.length ?? 0} item{(r.items?.length ?? 0) === 1 ? "" : "s"}
                  </p>
                </div>
              </div>
            </PlainRow>
          ))}
        </div>
      )}

      {selected && (
        <CompleteRequestSheet
          request={selected}
          warehouseName={selected.warehouseID ? warehouses[selected.warehouseID] : undefined}
          onClose={() => setSelected(null)}
          onCompleted={(id) => {
            setRequests((prev) => prev.filter((r) => r.id !== id));
            setSelected(null);
          }}
        />
      )}
    </div>
  );
}

function CompleteRequestSheet({
  request,
  warehouseName,
  onClose,
  onCompleted,
}: {
  request: InventoryRequest;
  warehouseName?: string;
  onClose: () => void;
  onCompleted: (id: string) => void;
}) {
  const { user } = useAuth();
  const items = request.items ?? [];
  const [returns, setReturns] = useState<Record<string, number>>({});
  const [bulk, setBulk] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const setReturn = (productID: string, value: number, max: number) =>
    setReturns((prev) => ({ ...prev, [productID]: Math.min(Math.max(0, Math.trunc(value) || 0), max) }));

  function applyToAll(value: (requested: number) => number) {
    const next: Record<string, number> = {};
    for (const item of items) if (item.productID) next[item.productID] = Math.min(Math.max(0, value(item.quantity)), item.quantity);
    setReturns(next);
  }

  async function complete() {
    if (!user?.companyID || !request.id) return;
    const cid = user.companyID;
    const ref = doc(db, "companies", cid, "inventoryRequests", request.id);
    setSaving(true);
    setError("");
    try {
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists() || snap.data().status !== "Pending") throw new Error("This request is no longer pending.");
        const plan = planRequestCompletion(snap.data(), returns);
        for (const d of plan.deltas) {
          tx.set(doc(db, "companies", cid, "warehouses", d.warehouseID, "inventory", d.productID), { quantity: increment(d.delta) }, { merge: true });
        }
        tx.update(ref, {
          status: "Completed",
          completedAt: serverTimestamp(),
          completedBy: user.uid,
          completedByName: user.name || user.displayName || user.email || "",
          returnedItems: plan.returnedItems,
          notReturnedItems: plan.notReturnedItems,
        });
      });
      onCompleted(request.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to complete the request.");
    } finally {
      setSaving(false);
    }
  }

  const inputCls =
    "w-20 bg-[#2C2C2E] border border-[#2C2C2E] rounded-lg px-2 py-1.5 text-right text-[15px] text-white focus:outline-none focus:border-[#0A84FF]";

  return (
    <Sheet
      title="Complete Request"
      subtitle={`${request.submittedBy} · ${warehouseName ?? "Unknown warehouse"} · ${formatDateTime(request.timestamp)}`}
      onClose={onClose}
      size="lg"
      footer={
        <SheetActions onCancel={onClose}>
          <PrimaryButton tone="green" onClick={complete} disabled={saving || items.length === 0}>
            {saving ? "Completing…" : "Mark as Completed"}
          </PrimaryButton>
        </SheetActions>
      }
    >
      <p className="text-[15px] text-[rgba(235,235,245,0.6)] mb-3">
        Enter how much of each item came back. Returned stock goes back into the warehouse; the rest is recorded as used.
      </p>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <TextAction onClick={() => applyToAll(() => 0)}>Clear All</TextAction>
        <TextAction onClick={() => applyToAll((q) => q)}>Return All</TextAction>
        <span className="flex items-center gap-2 ml-auto">
          <input
            value={bulk}
            onChange={(e) => setBulk(e.target.value)}
            inputMode="numeric"
            placeholder="Qty"
            aria-label="Return quantity for every item"
            className={inputCls}
          />
          <TextAction onClick={() => applyToAll(() => Math.trunc(Number(bulk)) || 0)}>Set All</TextAction>
        </span>
      </div>
      <div className="bg-[#1C1C1E] rounded-[12px] px-4">
        {items.map((item, idx) => (
          <div
            key={`${item.productID}-${idx}`}
            className={`flex items-center justify-between gap-3 py-3 ${idx === items.length - 1 ? "" : "border-b border-[#38383A]/70"}`}
          >
            <div className="min-w-0">
              <p className="text-[17px] text-white break-words">{item.productName}</p>
              <p className="text-[13px] text-[rgba(235,235,245,0.6)]">
                Requested {item.quantity}
                {item.unit ? ` ${item.unit}` : ""}
              </p>
            </div>
            <label className="flex items-center gap-2 shrink-0 text-[13px] text-[rgba(235,235,245,0.6)]">
              Returned
              <input
                type="number"
                min={0}
                max={item.quantity}
                inputMode="numeric"
                value={item.productID ? (returns[item.productID] ?? 0) : 0}
                disabled={!item.productID}
                onChange={(e) => item.productID && setReturn(item.productID, Number(e.target.value), item.quantity)}
                className={inputCls}
              />
            </label>
          </div>
        ))}
      </div>
      {request.notes && <p className="text-[13px] text-[rgba(235,235,245,0.6)] mt-3">Note: {request.notes}</p>}
      {error && <p className="text-[13px] text-[#FF453A] mt-3">{error}</p>}
    </Sheet>
  );
}
