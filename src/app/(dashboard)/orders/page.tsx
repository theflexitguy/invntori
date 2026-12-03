"use client";

import { useEffect, useState, useMemo } from "react";
import {
  collection, getDocs, query, orderBy, doc, serverTimestamp,
  writeBatch, increment,
} from "firebase/firestore";
import Link from "next/link";
import { PencilIcon } from "@/components/layout/nav";
import { db } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { Spinner } from "@/components/ui/Spinner";
import { PlusIcon } from "@/components/ui/PageHeader";
import { NavBarRight } from "@/components/layout/NavBarSlot";
import {
  LargeTitle,
  SearchField,
  SegmentedControl,
  Pill,
  NavCircleButton,
  type Tint,
} from "@/components/ui/ios";
import { ChevronRightIcon } from "@/components/layout/nav";

// ── Types ──────────────────────────────────────────────────────────────────

interface PurchaseOrderItem {
  productID?: string;
  productName: string;
  quantity: number;
  qtyReceived?: number;
  unit?: string;
  unitCost?: number;
}

interface PurchaseOrder {
  id: string;
  vendorName: string;
  status: string;
  vendorRef?: string;
  notes?: string;
  warehouseName?: string;
  createdAt?: Date;
  expectedDate?: Date;
  totalCost?: number;
  warehouseID?: string;
  items: PurchaseOrderItem[];
}

interface ReceiveLine {
  id: string;         // Firestore subcollection doc ID
  productID: string;
  productName: string;
  unit: string;
  qtyOrdered: number;
  qtyReceived: number;
  warehouseID: string;
}

function parseDate(val: unknown): Date | undefined {
  if (!val) return undefined;
  if (typeof val === "object" && val !== null && "toDate" in val) return (val as { toDate: () => Date }).toDate();
  if (typeof val === "object" && val !== null && "seconds" in val) return new Date((val as { seconds: number }).seconds * 1000);
  if (typeof val === "string") { const d = new Date(val); return isNaN(d.getTime()) ? undefined : d; }
  return undefined;
}

function displayStatus(status: string): string {
  if (status === "PartiallyReceived") return "Partial";
  if (status === "Closed" || status === "received") return "Completed";
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function statusTint(status: string): Tint {
  const s = status.toLowerCase();
  if (s === "completed" || s === "received" || s === "closed") return "green";
  if (s === "partiallyreceived") return "blue";
  if (s === "cancelled") return "gray";
  if (s === "approved") return "purple";
  return "orange";
}

function longDate(d?: Date): string {
  if (!d) return "";
  return d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

const STATUS_TABS = [
  { value: "Pending" as const, label: "Pending" },
  { value: "Completed" as const, label: "Completed" },
  { value: "All" as const, label: "All" },
];
type StatusTab = (typeof STATUS_TABS)[number]["value"];

const DONE = new Set(["completed", "received", "closed"]);

// ── Receive Modal ───────────────────────────────────────────────────────────

function ReceiveModal({
  order,
  lines,
  onClose,
  onPosted,
}: {
  order: PurchaseOrder;
  lines: ReceiveLine[];
  onClose: () => void;
  onPosted: () => void;
}) {
  const { user } = useAuth();
  const [qtys, setQtys] = useState<Record<string, number>>(() => {
    const init: Record<string, number> = {};
    for (const l of lines) init[l.id] = Math.max(0, l.qtyOrdered - l.qtyReceived);
    return init;
  });
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function setQty(id: string, val: number, max: number) {
    setQtys((prev) => ({ ...prev, [id]: Math.min(Math.max(val, 0), max) }));
  }

  async function postReceipt() {
    if (!user?.companyID) return;
    setPosting(true);
    setError(null);
    const cid = user.companyID;

    try {
      const batch = writeBatch(db);
      const poRef = doc(db, "companies", cid, "purchaseOrders", order.id);
      let anyDelta = false;
      const receiptLines: Record<string, number> = {};

      for (const line of lines) {
        const remaining = Math.max(0, line.qtyOrdered - line.qtyReceived);
        const qty = Math.min(Math.max(qtys[line.id] ?? 0, 0), remaining);
        if (qty <= 0) continue;
        anyDelta = true;
        receiptLines[line.id] = qty;

        batch.update(
          doc(db, "companies", cid, "purchaseOrders", order.id, "lines", line.id),
          { qtyReceived: increment(qty) }
        );

        const whID = line.warehouseID || order.warehouseID;
        if (whID && line.productID) {
          batch.update(
            doc(db, "companies", cid, "warehouses", whID, "inventory", line.productID),
            { quantity: increment(qty) }
          );
        }
      }

      if (!anyDelta) {
        setError("Nothing to receive. Adjust quantities above.");
        setPosting(false);
        return;
      }

      // "Closed" if every line is now fully received, otherwise "PartiallyReceived"
      const allFull = lines.every((l) => {
        const remaining = Math.max(0, l.qtyOrdered - l.qtyReceived);
        const qty = Math.min(Math.max(qtys[l.id] ?? 0, 0), remaining);
        return qty === remaining;
      });
      const newStatus = allFull ? "Closed" : "PartiallyReceived";

      batch.set(
        doc(collection(db, "companies", cid, "purchaseOrders", order.id, "receipts")),
        {
          createdAt: serverTimestamp(),
          actorUID: user.uid,
          actorName: user.displayName ?? user.email ?? "Unknown",
          type: allFull ? "Completed" : "Partial",
          statusAfter: newStatus,
          lines: receiptLines,
        }
      );

      batch.update(poRef, { status: newStatus });

      await batch.commit();
      onPosted();
    } catch (err) {
      console.error("Receive error:", err);
      setError("Failed to post receipt. Please try again.");
      setPosting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="w-full sm:max-w-lg bg-[#1C1C1E] rounded-t-[20px] sm:rounded-[20px] max-h-[85vh] flex flex-col shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between px-5 pt-5 pb-3 shrink-0">
          <button
            onClick={onClose}
            className="text-[17px] text-[#0A84FF] active:opacity-60 transition-opacity"
          >
            Cancel
          </button>
          <p className="text-[17px] font-semibold text-white">Receive Order</p>
          <button
            onClick={postReceipt}
            disabled={posting}
            className="text-[17px] font-semibold text-[#30D158] active:opacity-60 transition-opacity disabled:opacity-40"
          >
            {posting ? "Posting…" : "Post"}
          </button>
        </div>

        <p className="text-[13px] text-[rgba(235,235,245,0.6)] px-5 pb-3 shrink-0">
          {order.vendorName}{order.vendorRef ? ` · #${order.vendorRef}` : ""}
        </p>

        {/* Lines */}
        <div className="overflow-y-auto flex-1 px-4 pb-4">
          {lines.length === 0 ? (
            <p className="text-[15px] text-[rgba(235,235,245,0.6)] py-6 text-center">No line items found.</p>
          ) : (
            <div className="bg-[#2C2C2E] rounded-[12px] divide-y divide-[#38383A]/70">
              {lines.map((line) => {
                const remaining = Math.max(0, line.qtyOrdered - line.qtyReceived);
                const qty = qtys[line.id] ?? remaining;
                return (
                  <div key={line.id} className="flex items-center gap-3 px-4 py-3">
                    <div className="flex-1 min-w-0">
                      <p className="text-[17px] text-white truncate">{line.productName}</p>
                      <p className="text-[13px] text-[rgba(235,235,245,0.6)] mt-0.5">
                        Ordered: {line.qtyOrdered}
                        {line.qtyReceived > 0 ? ` · Received: ${line.qtyReceived}` : ""}
                        {" · "}Remaining: {remaining}
                        {line.unit ? ` ${line.unit}` : ""}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        onClick={() => setQty(line.id, qty - 1, remaining)}
                        disabled={qty <= 0}
                        className="w-8 h-8 rounded-full bg-[#48484A] text-white text-[20px] flex items-center justify-center active:opacity-60 disabled:opacity-30 transition-opacity"
                      >
                        −
                      </button>
                      <input
                        type="number"
                        min={0}
                        max={remaining}
                        value={qty}
                        onChange={(e) => setQty(line.id, parseInt(e.target.value) || 0, remaining)}
                        className="w-14 bg-[#48484A] rounded-lg px-2 py-1.5 text-[17px] text-white text-center focus:outline-none focus:ring-1 focus:ring-[#30D158]"
                      />
                      <button
                        onClick={() => setQty(line.id, qty + 1, remaining)}
                        disabled={qty >= remaining}
                        className="w-8 h-8 rounded-full bg-[#48484A] text-white text-[20px] flex items-center justify-center active:opacity-60 disabled:opacity-30 transition-opacity"
                      >
                        +
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {error && (
            <p className="text-[15px] text-[#FF453A] mt-3 px-1">{error}</p>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Page ────────────────────────────────────────────────────────────────────

export default function OrdersPage() {
  const { user } = useAuth();
  const [orders, setOrders] = useState<PurchaseOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<StatusTab>("Pending");
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  // Lazy-loaded lines for display (iOS-created POs with no items array)
  const [subcollectionLines, setSubcollectionLines] = useState<Record<string, PurchaseOrderItem[]>>({});
  // Receive modal
  const [receiveModal, setReceiveModal] = useState<{ order: PurchaseOrder; lines: ReceiveLine[] } | null>(null);
  const [loadingReceive, setLoadingReceive] = useState<string | null>(null);

  useEffect(() => {
    if (!user?.companyID) return;
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  async function load() {
    if (!user?.companyID) return;
    const cid = user.companyID;
    const snap = await getDocs(query(collection(db, "companies", cid, "purchaseOrders"), orderBy("createdAt", "desc")));
    const loaded: PurchaseOrder[] = snap.docs.map((d) => {
      const raw = d.data();
      return {
        id: d.id,
        vendorName: raw.vendorName ?? raw.vendor ?? "Unknown Vendor",
        status: raw.status ?? "Pending",
        vendorRef: raw.vendorRef ?? raw.orderNumber,
        notes: raw.notes,
        warehouseName: raw.warehouseName,
        createdAt: parseDate(raw.createdAt),
        expectedDate: parseDate(raw.expectedDate),
        totalCost: typeof raw.totalCost === "number" ? raw.totalCost : undefined,
        warehouseID: raw.warehouseID,
        items: Array.isArray(raw.items) ? raw.items : [],
      };
    });
    setOrders(loaded);
    setLoading(false);
  }

  async function handleExpand(orderId: string) {
    if (expanded === orderId) { setExpanded(null); return; }
    setExpanded(orderId);
    const order = orders.find((o) => o.id === orderId);
    if (order && order.items.length === 0 && !subcollectionLines[orderId] && user?.companyID) {
      const linesSnap = await getDocs(collection(db, "companies", user.companyID, "purchaseOrders", orderId, "lines"));
      const lines: PurchaseOrderItem[] = linesSnap.docs.map((d) => ({
        productID: d.data().productID as string | undefined,
        productName: (d.data().productName as string | undefined) ?? "",
        quantity: (d.data().qtyOrdered as number | undefined) ?? 0,
        qtyReceived: (d.data().qtyReceived as number | undefined) ?? 0,
        unit: d.data().unit as string | undefined,
      }));
      setSubcollectionLines((prev) => ({ ...prev, [orderId]: lines }));
    }
  }

  async function openReceiveModal(order: PurchaseOrder) {
    if (!user?.companyID) return;
    setLoadingReceive(order.id);
    const linesSnap = await getDocs(
      collection(db, "companies", user.companyID, "purchaseOrders", order.id, "lines")
    );
    const lines: ReceiveLine[] = linesSnap.docs.map((d) => ({
      id: d.id,
      productID: (d.data().productID as string) ?? "",
      productName: (d.data().productName as string) ?? "",
      unit: (d.data().unit as string) ?? "",
      qtyOrdered: (d.data().qtyOrdered as number) ?? 0,
      qtyReceived: (d.data().qtyReceived as number) ?? 0,
      warehouseID: (d.data().warehouseID as string) ?? order.warehouseID ?? "",
    }));
    setLoadingReceive(null);
    setReceiveModal({ order, lines });
  }

  const filtered = useMemo(() => {
    const q = search.toLowerCase().trim();
    return orders.filter((o) => {
      const s = o.status.toLowerCase();
      if (tab === "Pending" && (DONE.has(s) || s === "cancelled")) return false;
      if (tab === "Completed" && !DONE.has(s)) return false;
      if (!q) return true;
      const displayItems = subcollectionLines[o.id] ?? o.items;
      return (
        o.vendorName.toLowerCase().includes(q) ||
        (o.vendorRef?.toLowerCase().includes(q) ?? false) ||
        longDate(o.createdAt).toLowerCase().includes(q) ||
        displayItems.some((i) => i.productName.toLowerCase().includes(q))
      );
    });
  }, [orders, tab, search, subcollectionLines]);

  if (loading) return <div className="flex items-center justify-center h-64"><Spinner size={32} /></div>;

  return (
    <>
      <div className="px-4 sm:px-6 xl:px-8 pt-1 pb-6 w-full">
        {user?.isAdmin && (
          <NavBarRight>
            <NavCircleButton href="/orders/new" label="Log purchase order">
              <PlusIcon className="w-[17px] h-[17px]" />
            </NavCircleButton>
          </NavBarRight>
        )}

        <LargeTitle
          title="Purchase Orders"
          action={
            user?.isAdmin ? (
              <Link
                href="/orders/new"
                className="hidden lg:flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-medium bg-[#0A84FF]/15 text-[#0A84FF] border border-[#0A84FF]/20 hover:bg-[#0A84FF]/25 transition-colors shrink-0"
              >
                <PlusIcon className="w-4 h-4" />
                Log Order
              </Link>
            ) : undefined
          }
        />

        <div className="mb-3">
          <SearchField
            value={search}
            onChange={setSearch}
            placeholder="Search by vendor, order #, item, or date"
            shape="pill"
          />
        </div>

        <div className="mb-4">
          <SegmentedControl value={tab} onChange={setTab} options={STATUS_TABS} />
        </div>

        {filtered.length === 0 ? (
          <p className="text-[17px] text-[rgba(235,235,245,0.6)] py-16 text-center">No orders found.</p>
        ) : (
          <div>
            {filtered.map((order, i) => {
              const isExpanded = expanded === order.id;
              const s = order.status.toLowerCase();
              const isPending = !DONE.has(s) && s !== "cancelled";
              const isOverdue = order.expectedDate && order.expectedDate < new Date() && isPending;
              const displayItems = subcollectionLines[order.id] ?? order.items;

              return (
                <div
                  key={order.id}
                  className={i === filtered.length - 1 ? "" : "border-b border-[#38383A]/70"}
                >
                  <button
                    onClick={() => handleExpand(order.id)}
                    className="w-full text-left py-3.5 flex items-start gap-3 active:bg-white/[0.04] transition-colors"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-[17px] font-semibold text-white break-words">{order.vendorName}</p>
                      <div className="flex items-center gap-1.5 mt-1.5">
                        <Pill tint={statusTint(order.status)}>{displayStatus(order.status)}</Pill>
                        {isOverdue && <Pill tint="red">Overdue</Pill>}
                        {user?.isAdmin && isPending && (
                          <span className="text-[12px] text-[#30D158] font-medium">Tap to receive</span>
                        )}
                      </div>
                    </div>

                    <div className="shrink-0 text-right">
                      <p className="text-[15px] text-white">
                        {order.vendorRef ? `Order #${order.vendorRef}` : "No order #"}
                      </p>
                      <p className="text-[13px] text-[rgba(235,235,245,0.6)] mt-1.5">
                        {longDate(order.createdAt)}
                      </p>
                      <p className="text-[13px] text-[rgba(235,235,245,0.6)]">
                        {displayItems.length} item{displayItems.length !== 1 ? "s" : ""}
                      </p>
                    </div>

                    <ChevronRightIcon
                      className={`w-[14px] h-[14px] text-[rgba(235,235,245,0.3)] shrink-0 mt-1.5 transition-transform ${
                        isExpanded ? "rotate-90" : ""
                      }`}
                    />
                  </button>

                  {isExpanded && (
                    <div className="pb-4">
                      {displayItems.length > 0 ? (
                        <div className="bg-[#1C1C1E] rounded-[12px] px-4 py-1">
                          {displayItems.map((item, idx) => (
                            <div
                              key={idx}
                              className={`flex items-center justify-between gap-3 py-2.5 ${
                                idx === displayItems.length - 1 ? "" : "border-b border-[#38383A]/70"
                              }`}
                            >
                              <span className="text-[17px] text-white min-w-0 break-words">
                                {item.productName}
                              </span>
                              <span className="text-[15px] text-[rgba(235,235,245,0.6)] shrink-0">
                                {item.quantity}
                                {item.unit ? ` ${item.unit}` : ""}
                                {item.qtyReceived !== undefined && item.qtyReceived > 0
                                  ? ` · ${item.qtyReceived} rcvd`
                                  : ""}
                                {item.unitCost !== undefined
                                  ? ` · ${item.unitCost.toLocaleString("en-US", { style: "currency", currency: "USD" })}`
                                  : ""}
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-[15px] text-[rgba(235,235,245,0.6)] px-1">No line items.</p>
                      )}

                      <div className="flex flex-wrap gap-x-4 gap-y-1 mt-3 px-1 text-[13px] text-[rgba(235,235,245,0.6)]">
                        {order.warehouseName && <span>Into {order.warehouseName}</span>}
                        {order.expectedDate && <span>Expected {longDate(order.expectedDate)}</span>}
                        {order.totalCost !== undefined && (
                          <span>
                            Total{" "}
                            {order.totalCost.toLocaleString("en-US", { style: "currency", currency: "USD" })}
                          </span>
                        )}
                      </div>

                      {order.notes && (
                        <p className="text-[15px] text-[rgba(235,235,245,0.6)] mt-2 px-1 leading-snug">
                          {order.notes}
                        </p>
                      )}

                      {user?.isAdmin && isPending && (
                        <div className="mt-3 flex gap-3">
                          <Link
                            href={`/orders/${order.id}/edit`}
                            className="flex-1 flex items-center justify-center gap-2 py-3 rounded-[14px] text-[17px] font-semibold bg-[#0A84FF]/15 text-[#0A84FF] hover:bg-[#0A84FF]/25 transition-colors"
                          >
                            <PencilIcon className="w-[17px] h-[17px]" />
                            Edit
                          </Link>
                          <button
                            onClick={() => openReceiveModal(order)}
                            disabled={loadingReceive === order.id}
                            className="flex-1 py-3 rounded-[14px] text-[17px] font-semibold bg-[#30D158]/15 text-[#30D158] active:bg-[#30D158]/25 transition-colors disabled:opacity-50"
                          >
                            {loadingReceive === order.id ? "Loading…" : "Receive"}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {receiveModal && (
        <ReceiveModal
          order={receiveModal.order}
          lines={receiveModal.lines}
          onClose={() => setReceiveModal(null)}
          onPosted={() => { setReceiveModal(null); load(); }}
        />
      )}
    </>
  );
}
