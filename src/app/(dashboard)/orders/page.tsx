"use client";

import { useEffect, useState, useMemo } from "react";
import { collection, getDocs, query, orderBy } from "firebase/firestore";
import Link from "next/link";
import { PencilIcon } from "@/components/layout/nav";
import { db } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/permissions";
import { isOpenPO, normalizePOStatus, type POStatus } from "@/lib/inventory-logic";
import { ReceiveOrderSheet } from "./ReceiveOrderSheet";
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
  status: POStatus;
  vendorRef?: string;
  notes?: string;
  warehouseName?: string;
  createdAt?: Date;
  expectedDate?: Date;
  totalCost?: number;
  warehouseID?: string;
  items: PurchaseOrderItem[];
}

function parseDate(val: unknown): Date | undefined {
  if (!val) return undefined;
  if (typeof val === "object" && val !== null && "toDate" in val) return (val as { toDate: () => Date }).toDate();
  if (typeof val === "object" && val !== null && "seconds" in val) return new Date((val as { seconds: number }).seconds * 1000);
  if (typeof val === "string") { const d = new Date(val); return isNaN(d.getTime()) ? undefined : d; }
  return undefined;
}

function displayStatus(status: POStatus): string {
  return status === "PartiallyReceived" ? "Partial" : status;
}

const STATUS_TINT: Record<POStatus, Tint> = {
  Pending: "orange",
  PartiallyReceived: "blue",
  Completed: "green",
  Cancelled: "gray",
};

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
  const [receiving, setReceiving] = useState<string | null>(null);
  const canCreate = can(user, "purchaseOrders.create");
  const canEdit = can(user, "purchaseOrders.edit");
  const canReceive = can(user, "purchaseOrders.receive");
  const canCancel = can(user, "purchaseOrders.cancel");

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
        status: normalizePOStatus(raw.status),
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

  const filtered = useMemo(() => {
    const q = search.toLowerCase().trim();
    return orders.filter((o) => {
      if (tab === "Pending" && !isOpenPO(o.status)) return false;
      if (tab === "Completed" && o.status !== "Completed") return false;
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
        {canCreate && (
          <NavBarRight>
            <NavCircleButton href="/orders/new" label="Log purchase order">
              <PlusIcon className="w-[17px] h-[17px]" />
            </NavCircleButton>
          </NavBarRight>
        )}

        <LargeTitle
          title="Purchase Orders"
          action={
            canCreate ? (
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
              const isPending = isOpenPO(order.status);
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
                        <Pill tint={STATUS_TINT[order.status]}>{displayStatus(order.status)}</Pill>
                        {isOverdue && <Pill tint="red">Overdue</Pill>}
                        {canReceive && isPending && (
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

                      {isPending && (canEdit || canReceive || canCancel) && (
                        <div className="mt-3 flex gap-3">
                          {canEdit && (
                          <Link
                            href={`/orders/${order.id}/edit`}
                            className="flex-1 flex items-center justify-center gap-2 py-3 rounded-[14px] text-[17px] font-semibold bg-[#0A84FF]/15 text-[#0A84FF] hover:bg-[#0A84FF]/25 transition-colors"
                          >
                            <PencilIcon className="w-[17px] h-[17px]" />
                            Edit
                          </Link>
                          )}
                          {(canReceive || canCancel) && (
                            <button
                              onClick={() => setReceiving(order.id)}
                              className="flex-1 py-3 rounded-[14px] text-[17px] font-semibold bg-[#30D158]/15 text-[#30D158] active:bg-[#30D158]/25 transition-colors"
                            >
                              {canReceive ? "Receive" : "Cancel Order"}
                            </button>
                          )}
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

      {receiving && (
        <ReceiveOrderSheet
          orderID={receiving}
          onClose={() => setReceiving(null)}
          onDone={() => { setReceiving(null); load(); }}
        />
      )}
    </>
  );
}
