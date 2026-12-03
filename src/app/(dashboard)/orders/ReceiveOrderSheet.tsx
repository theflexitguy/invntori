"use client";

import { useEffect, useState } from "react";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  increment,
  runTransaction,
  serverTimestamp,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/permissions";
import { isOpenPO, normalizePOStatus, planReceipt, receiveAllQuantities, remainingOnLine, type POLine } from "@/lib/inventory-logic";
import { Spinner } from "@/components/ui/Spinner";
import { Sheet, SheetActions, PrimaryButton } from "@/components/ui/Sheet";
import { TextAction } from "@/components/ui/ios";

interface Header {
  vendorName: string;
  vendorRef?: string;
  warehouseID: string;
  status: string;
}

function readLine(id: string, d: Record<string, unknown>): POLine {
  return {
    id,
    productID: String(d.productID ?? ""),
    productName: String(d.productName ?? ""),
    unit: String(d.unit ?? ""),
    qtyOrdered: Math.trunc(Number(d.qtyOrdered ?? 0)),
    qtyReceived: Math.trunc(Number(d.qtyReceived ?? 0)),
  };
}

/** iOS ReceiveOrderDetailView: receive per line or everything, or cancel with a reason. */
export function ReceiveOrderSheet({ orderID, onClose, onDone }: { orderID: string; onClose: () => void; onDone: () => void }) {
  const { user } = useAuth();
  const canReceive = can(user, "purchaseOrders.receive");
  const canCancel = can(user, "purchaseOrders.cancel");
  const [header, setHeader] = useState<Header | null>(null);
  const [warehouseName, setWarehouseName] = useState("");
  const [lines, setLines] = useState<POLine[]>([]);
  const [qtys, setQtys] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [posting, setPosting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!user?.companyID) return;
    const cid = user.companyID;
    (async () => {
      const poRef = doc(db, "companies", cid, "purchaseOrders", orderID);
      const [po, lineSnap] = await Promise.all([getDoc(poRef), getDocs(collection(poRef, "lines"))]);
      const data = po.data() ?? {};
      const h: Header = {
        vendorName: String(data.vendorName ?? "Unknown Vendor"),
        vendorRef: data.vendorRef ? String(data.vendorRef) : undefined,
        warehouseID: String(data.warehouseID ?? ""),
        status: String(data.status ?? "Pending"),
      };
      setHeader(h);
      const loaded = lineSnap.docs.map((d) => readLine(d.id, d.data()));
      setLines(loaded);
      setQtys(receiveAllQuantities(loaded));
      if (h.warehouseID) {
        const wh = await getDoc(doc(db, "companies", cid, "warehouses", h.warehouseID));
        setWarehouseName(String(wh.data()?.name ?? ""));
      }
      setLoading(false);
    })();
  }, [user, orderID]);

  const actorName = user?.name || user?.displayName || user?.email || "Unknown User";

  async function post() {
    if (!user?.companyID) return;
    const cid = user.companyID;
    const poRef = doc(db, "companies", cid, "purchaseOrders", orderID);
    setPosting(true);
    setError("");
    try {
      await runTransaction(db, async (tx) => {
        const po = await tx.get(poRef);
        if (!po.exists() || !isOpenPO(po.data().status)) throw new Error(`This order is ${normalizePOStatus(po.data()?.status)}.`);
        const warehouseID = String(po.data().warehouseID ?? "");
        if (!warehouseID) throw new Error("This order has no warehouse.");
        const fresh: POLine[] = [];
        for (const l of lines) {
          const snap = await tx.get(doc(poRef, "lines", l.id));
          if (snap.exists()) fresh.push(readLine(snap.id, snap.data()));
        }
        const plan = planReceipt(warehouseID, fresh, qtys);
        if (!plan.hasChanges) throw new Error("Nothing to receive. Adjust quantities above.");
        for (const inc of plan.lineIncrements) tx.update(doc(poRef, "lines", inc.lineID), { qtyReceived: increment(inc.qty) });
        for (const item of plan.receipt.items) {
          tx.set(
            doc(db, "companies", cid, "warehouses", warehouseID, "inventory", item.productID),
            { productID: item.productID, name: item.productName, unit: item.unit, quantity: increment(item.quantity) },
            { merge: true }
          );
        }
        tx.set(doc(collection(poRef, "receipts")), {
          createdAt: serverTimestamp(),
          actorUID: user.uid,
          actorName,
          companyID: cid,
          ...plan.receipt,
        });
        tx.update(poRef, {
          lastFulfilledAt: serverTimestamp(),
          lastFulfilledByUID: user.uid,
          lastFulfilledByName: actorName,
          status: plan.statusAfter,
          ...(plan.statusAfter === "Completed"
            ? { completedAt: serverTimestamp(), completedByUID: user.uid, completedByName: actorName }
            : {}),
        });
      });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to post receipt.");
      setPosting(false);
    }
  }

  async function cancelOrder() {
    if (!user?.companyID || !reason.trim()) return;
    const cid = user.companyID;
    const poRef = doc(db, "companies", cid, "purchaseOrders", orderID);
    setPosting(true);
    setError("");
    try {
      await runTransaction(db, async (tx) => {
        const po = await tx.get(poRef);
        if (!po.exists() || !isOpenPO(po.data().status)) throw new Error(`This order is ${normalizePOStatus(po.data()?.status)}.`);
        tx.set(doc(collection(poRef, "receipts")), {
          createdAt: serverTimestamp(),
          actorUID: user.uid,
          actorName,
          type: "Cancelled",
          statusAfter: "Cancelled",
          reason: reason.trim(),
          companyID: cid,
          lines: {},
        });
        tx.update(poRef, {
          status: "Cancelled",
          cancelledAt: serverTimestamp(),
          cancelledByUID: user.uid,
          cancelledByName: actorName,
          cancelledReason: reason.trim(),
        });
      });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to cancel the order.");
      setPosting(false);
    }
  }

  const open = header ? isOpenPO(header.status) : false;
  const inputCls =
    "w-16 bg-[#2C2C2E] rounded-lg px-2 py-1.5 text-[17px] text-white text-center focus:outline-none focus:ring-1 focus:ring-[#30D158]";

  return (
    <Sheet
      title={cancelling ? "Cancel Order" : "Receive Order"}
      subtitle={header ? `${header.vendorName}${header.vendorRef ? ` · #${header.vendorRef}` : ""}${warehouseName ? ` · into ${warehouseName}` : ""}` : undefined}
      onClose={onClose}
      size="lg"
      footer={
        <SheetActions onCancel={cancelling ? () => setCancelling(false) : onClose} cancelLabel={cancelling ? "Back" : "Close"}>
          {cancelling ? (
            <PrimaryButton tone="red" onClick={cancelOrder} disabled={posting || !reason.trim()}>
              {posting ? "Cancelling…" : "Cancel Order"}
            </PrimaryButton>
          ) : (
            canReceive && (
              <PrimaryButton tone="green" onClick={post} disabled={posting || !open}>
                {posting ? "Posting…" : "Post Receipt"}
              </PrimaryButton>
            )
          )}
        </SheetActions>
      }
    >
      {loading || !header ? (
        <div className="flex justify-center py-8">
          <Spinner size={24} />
        </div>
      ) : cancelling ? (
        <div>
          <p className="text-[15px] text-[rgba(235,235,245,0.6)] mb-2">Tell your team why this order is being cancelled.</p>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="w-full bg-[#2C2C2E] rounded-lg px-3 py-2 text-[15px] text-white h-24 resize-none focus:outline-none"
            placeholder="Reason"
          />
        </div>
      ) : (
        <>
          {!open && <p className="text-[15px] text-[rgba(235,235,245,0.6)] mb-3">This order is {normalizePOStatus(header.status)}.</p>}
          {open && canReceive && (
            <div className="flex gap-2 mb-3">
              <TextAction onClick={() => setQtys(receiveAllQuantities(lines))}>Mark All Received</TextAction>
              <TextAction onClick={() => setQtys({})}>Clear</TextAction>
            </div>
          )}
          <div className="bg-[#1C1C1E] rounded-[12px] divide-y divide-[#38383A]/70">
            {lines.map((line) => {
              const remaining = remainingOnLine(line);
              const qty = Math.min(qtys[line.id] ?? 0, remaining);
              return (
                <div key={line.id} className="flex items-center gap-3 px-4 py-3">
                  <div className="flex-1 min-w-0">
                    <p className="text-[17px] text-white truncate">{line.productName}</p>
                    <p className="text-[13px] text-[rgba(235,235,245,0.6)] mt-0.5">
                      Ordered {line.qtyOrdered} · Received {line.qtyReceived} · Remaining {remaining}
                      {line.unit ? ` ${line.unit}` : ""}
                    </p>
                  </div>
                  {open && canReceive && (
                    <input
                      type="number"
                      min={0}
                      max={remaining}
                      value={qty}
                      disabled={remaining === 0}
                      aria-label={`Receive ${line.productName}`}
                      onChange={(e) =>
                        setQtys((prev) => ({ ...prev, [line.id]: Math.min(Math.max(parseInt(e.target.value) || 0, 0), remaining) }))
                      }
                      className={inputCls}
                    />
                  )}
                </div>
              );
            })}
          </div>
          {open && canCancel && (
            <div className="mt-4">
              <TextAction tone="red" onClick={() => setCancelling(true)}>
                Cancel Order…
              </TextAction>
            </div>
          )}
        </>
      )}
      {error && <p className="text-[15px] text-[#FF453A] mt-3">{error}</p>}
    </Sheet>
  );
}
