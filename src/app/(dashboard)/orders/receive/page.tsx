"use client";

import { useEffect, useState } from "react";
import { collection, getDocs, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { normalizePOStatus } from "@/lib/inventory-logic";
import { formatDate, toDate } from "@/lib/dates";
import { Spinner } from "@/components/ui/Spinner";
import { InfoCard, LargeTitle, Pill, PlainRow, SearchField } from "@/components/ui/ios";
import { ReceiveOrderSheet } from "../ReceiveOrderSheet";

interface OpenOrder {
  id: string;
  vendorName: string;
  vendorRef?: string;
  warehouseID: string;
  status: ReturnType<typeof normalizePOStatus>;
  createdAt?: Date | null;
  expectedDate?: Date | null;
}

/** iOS ReceivedOrderListView: open orders waiting to be received. */
export default function ReceiveOrdersPage() {
  const { user } = useAuth();
  const [orders, setOrders] = useState<OpenOrder[]>([]);
  const [warehouses, setWarehouses] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string | null>(null);

  async function load() {
    if (!user?.companyID) return;
    const cid = user.companyID;
    const [poSnap, whSnap] = await Promise.all([
      getDocs(query(collection(db, "companies", cid, "purchaseOrders"), where("status", "in", ["Pending", "PartiallyReceived"]))),
      getDocs(collection(db, "companies", cid, "warehouses")),
    ]);
    setOrders(
      poSnap.docs
        .map((d) => {
          const data = d.data();
          return {
            id: d.id,
            vendorName: String(data.vendorName ?? "Unknown Vendor"),
            vendorRef: data.vendorRef ? String(data.vendorRef) : undefined,
            warehouseID: String(data.warehouseID ?? ""),
            status: normalizePOStatus(data.status),
            createdAt: toDate(data.createdAt),
            expectedDate: toDate(data.expectedDate),
          };
        })
        .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0))
    );
    const names: Record<string, string> = {};
    whSnap.docs.forEach((d) => (names[d.id] = String(d.data().name ?? "")));
    setWarehouses(names);
    setLoading(false);
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Spinner size={32} />
      </div>
    );
  }

  const q = search.trim().toLowerCase();
  const visible = orders.filter(
    (o) => !q || o.vendorName.toLowerCase().includes(q) || (o.vendorRef?.toLowerCase().includes(q) ?? false)
  );

  return (
    <div className="px-4 sm:px-6 xl:px-8 pt-1 pb-6 w-full">
      <LargeTitle title="Receive Orders" subtitle={`${orders.length} open`} />
      <div className="mb-3">
        <SearchField value={search} onChange={setSearch} placeholder="Search by vendor or order #" shape="pill" />
      </div>
      {visible.length === 0 ? (
        <InfoCard title="Nothing to receive">There are no open purchase orders.</InfoCard>
      ) : (
        visible.map((o, i) => {
          const overdue = o.expectedDate && o.expectedDate < new Date();
          return (
            <PlainRow key={o.id} onClick={() => setSelected(o.id)} last={i === visible.length - 1}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[17px] font-semibold text-white break-words">{o.vendorName}</p>
                  <div className="flex items-center gap-1.5 mt-1.5">
                    <Pill tint={o.status === "PartiallyReceived" ? "blue" : "orange"}>
                      {o.status === "PartiallyReceived" ? "Partial" : "Pending"}
                    </Pill>
                    {overdue && <Pill tint="red">Overdue</Pill>}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-[15px] text-white">{o.vendorRef ? `Order #${o.vendorRef}` : "No order #"}</p>
                  <p className="text-[13px] text-[rgba(235,235,245,0.6)] mt-1">{warehouses[o.warehouseID] ?? "Unknown warehouse"}</p>
                  <p className="text-[13px] text-[rgba(235,235,245,0.6)]">{formatDate(o.createdAt)}</p>
                </div>
              </div>
            </PlainRow>
          );
        })
      )}
      {selected && (
        <ReceiveOrderSheet
          orderID={selected}
          onClose={() => setSelected(null)}
          onDone={() => {
            setSelected(null);
            load();
          }}
        />
      )}
    </div>
  );
}
