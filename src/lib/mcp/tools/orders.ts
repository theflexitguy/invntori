import { FieldValue, Timestamp, type DocumentSnapshot } from "firebase-admin/firestore";
import {
  isOpenPO,
  normalizePOStatus,
  PO_STATUSES,
  planReceipt,
  aggregateWanted,
  planRequestCompletion,
  planRequestSubmission,
  receiveAllQuantities,
  type POLine,
} from "@/lib/inventory-logic";
import { limitArg, optArray, optBool, optNumber, optRecord, optString, reqString, schema } from "@/lib/mcp/args";
import { ToolError, type McpTool, type ToolContext } from "@/lib/mcp/types";
import { docOut, requireDoc, requireWarehouse } from "@/lib/mcp/tools/shared";

const MAX_LINES = 200;

function poOut(d: DocumentSnapshot) {
  const out = docOut(d);
  return { ...out, status: normalizePOStatus(out.status) };
}

async function poLines(po: DocumentSnapshot): Promise<POLine[]> {
  const snap = await po.ref.collection("lines").get();
  return snap.docs.map((d) => ({
    id: d.id,
    productID: String(d.get("productID") ?? ""),
    productName: String(d.get("productName") ?? ""),
    unit: String(d.get("unit") ?? ""),
    qtyOrdered: Math.trunc(Number(d.get("qtyOrdered") ?? 0)),
    qtyReceived: Math.trunc(Number(d.get("qtyReceived") ?? 0)),
  }));
}

function inventoryRef(ctx: ToolContext, warehouseID: string, productID: string) {
  return ctx.company.collection("warehouses").doc(warehouseID).collection("inventory").doc(productID);
}

function requestOut(d: DocumentSnapshot) {
  return docOut(d);
}

export const orderTools: McpTool[] = [
  {
    name: "list_purchase_orders",
    description: "List purchase orders, newest first.",
    inputSchema: {
      type: "object",
      properties: { status: schema.enumOf(PO_STATUSES, "Filter by status"), limit: schema.integer("Max results (default 100)") },
    },
    capability: "purchaseOrders.view",
    handler: async (args, ctx) => {
      const status = optString(args, "status");
      const snap = await ctx.company.collection("purchaseOrders").orderBy("createdAt", "desc").limit(limitArg(args, 100, 500)).get();
      return { purchaseOrders: snap.docs.map(poOut).filter((po) => !status || po.status === status) };
    },
  },
  {
    name: "get_purchase_order",
    description: "Get a purchase order with its lines and receipt history.",
    inputSchema: { type: "object", properties: { purchaseOrderID: schema.string("Purchase order ID") }, required: ["purchaseOrderID"] },
    capability: "purchaseOrders.view",
    handler: async (args, ctx) => {
      const po = await requireDoc(ctx, "purchaseOrders", reqString(args, "purchaseOrderID"), "Purchase order");
      const receipts = await po.ref.collection("receipts").orderBy("createdAt", "desc").get();
      return { ...poOut(po), lines: await poLines(po), receipts: receipts.docs.map(docOut) };
    },
  },
  {
    name: "list_orders_to_receive",
    description: "List open purchase orders (Pending or Partially Received) with what is left to receive on each line.",
    inputSchema: { type: "object", properties: {} },
    capability: "purchaseOrders.receive",
    handler: async (_args, ctx) => {
      const snap = await ctx.company.collection("purchaseOrders").where("status", "in", ["Pending", "PartiallyReceived"]).get();
      const orders = [];
      for (const po of snap.docs) {
        const lines = await poLines(po);
        orders.push({
          ...poOut(po),
          lines: lines.map((l) => ({ ...l, remaining: Math.max(0, l.qtyOrdered - l.qtyReceived) })),
        });
      }
      return { purchaseOrders: orders };
    },
  },
  {
    name: "create_purchase_order",
    description: "Create a purchase order for one warehouse.",
    inputSchema: {
      type: "object",
      properties: {
        vendorName: schema.string("Vendor"),
        vendorRef: schema.string("Vendor reference / PO number"),
        warehouseID: schema.string("Receiving warehouse"),
        expectedDate: schema.string("Expected delivery date (YYYY-MM-DD)"),
        notes: schema.string("Notes"),
        lines: {
          type: "array",
          items: {
            type: "object",
            properties: { productID: schema.string("Product ID"), qtyOrdered: schema.integer("Quantity") },
            required: ["productID", "qtyOrdered"],
          },
        },
      },
      required: ["vendorName", "warehouseID", "lines"],
    },
    capability: "purchaseOrders.create",
    handler: async (args, ctx) => {
      const wh = await requireWarehouse(ctx, reqString(args, "warehouseID"));
      const rawLines = optArray(args, "lines") ?? [];
      if (rawLines.length === 0) throw new ToolError("Add at least one line.");
      if (rawLines.length > MAX_LINES) throw new ToolError(`At most ${MAX_LINES} lines.`);
      const lines = [];
      for (const raw of rawLines) {
        const l = (raw ?? {}) as Record<string, unknown>;
        const qty = Math.trunc(optNumber(l, "qtyOrdered") ?? 0);
        if (qty <= 0) continue;
        const product = await requireDoc(ctx, "products", reqString(l, "productID"), "Product");
        lines.push({ productID: product.id, productName: String(product.get("name") ?? ""), unit: String(product.get("unit") ?? ""), qty });
      }
      if (lines.length === 0) throw new ToolError("Every line has a quantity of 0.");

      const header: Record<string, unknown> = {
        vendorName: reqString(args, "vendorName"),
        vendorRef: optString(args, "vendorRef") ?? "",
        warehouseID: wh.id,
        createdAt: FieldValue.serverTimestamp(),
        createdByUID: ctx.caller.uid,
        createdByName: ctx.caller.name,
        status: "Pending",
        notes: optString(args, "notes") ?? "",
      };
      const expected = optString(args, "expectedDate");
      if (expected) {
        const date = new Date(`${expected}T12:00:00Z`);
        if (Number.isNaN(date.getTime())) throw new ToolError('"expectedDate" must be YYYY-MM-DD.');
        header.expectedDate = Timestamp.fromDate(date);
      }
      const poRef = ctx.company.collection("purchaseOrders").doc();
      const batch = ctx.db.batch();
      batch.set(poRef, header);
      for (const l of lines) {
        batch.set(poRef.collection("lines").doc(), {
          productID: l.productID,
          productName: l.productName,
          unit: l.unit,
          warehouseID: wh.id,
          qtyOrdered: l.qty,
          qtyReceived: 0,
        });
      }
      await batch.commit();
      return { purchaseOrderID: poRef.id, status: "Pending", lines: lines.length };
    },
  },
  {
    name: "receive_purchase_order",
    description:
      "Receive stock against an open purchase order into its warehouse. Pass per-line quantities, or receiveAll to take everything remaining.",
    inputSchema: {
      type: "object",
      properties: {
        purchaseOrderID: schema.string("Purchase order ID"),
        quantities: { type: "object", additionalProperties: { type: "integer" }, description: "lineID → quantity received now" },
        receiveAll: schema.boolean("Receive every remaining unit"),
      },
      required: ["purchaseOrderID"],
    },
    capability: "purchaseOrders.receive",
    handler: async (args, ctx) => {
      const poRef = ctx.company.collection("purchaseOrders").doc(reqString(args, "purchaseOrderID"));
      return ctx.db.runTransaction(async (tx) => {
        const po = await tx.get(poRef);
        if (!po.exists) throw new ToolError("Purchase order not found.");
        if (!isOpenPO(po.get("status"))) throw new ToolError(`This order is ${normalizePOStatus(po.get("status"))}.`);
        const warehouseID = String(po.get("warehouseID") ?? "");
        if (!warehouseID) throw new ToolError("This order has no warehouse.");
        const lineSnap = await tx.get(poRef.collection("lines"));
        const lines: POLine[] = lineSnap.docs.map((d) => ({
          id: d.id,
          productID: String(d.get("productID") ?? ""),
          productName: String(d.get("productName") ?? ""),
          unit: String(d.get("unit") ?? ""),
          qtyOrdered: Math.trunc(Number(d.get("qtyOrdered") ?? 0)),
          qtyReceived: Math.trunc(Number(d.get("qtyReceived") ?? 0)),
        }));
        const quantities =
          optBool(args, "receiveAll") === true
            ? receiveAllQuantities(lines)
            : Object.fromEntries(Object.entries(optRecord(args, "quantities") ?? {}).map(([k, v]) => [k, Number(v)]));
        const plan = planReceipt(warehouseID, lines, quantities);
        if (!plan.hasChanges) throw new ToolError("Nothing to receive. Give quantities for lines with stock remaining.");

        for (const inc of plan.lineIncrements) tx.update(poRef.collection("lines").doc(inc.lineID), { qtyReceived: FieldValue.increment(inc.qty) });
        for (const item of plan.receipt.items) {
          tx.set(
            inventoryRef(ctx, warehouseID, item.productID),
            { productID: item.productID, name: item.productName, unit: item.unit, quantity: FieldValue.increment(item.quantity) },
            { merge: true }
          );
        }
        const receiptRef = poRef.collection("receipts").doc();
        tx.set(receiptRef, {
          createdAt: FieldValue.serverTimestamp(),
          actorUID: ctx.caller.uid,
          actorName: ctx.caller.name,
          companyID: ctx.caller.companyID,
          ...plan.receipt,
        });
        const update: Record<string, unknown> = {
          lastFulfilledAt: FieldValue.serverTimestamp(),
          lastFulfilledByUID: ctx.caller.uid,
          lastFulfilledByName: ctx.caller.name,
          status: plan.statusAfter,
        };
        if (plan.statusAfter === "Completed") {
          update.completedAt = FieldValue.serverTimestamp();
          update.completedByUID = ctx.caller.uid;
          update.completedByName = ctx.caller.name;
        }
        tx.update(poRef, update);
        return { purchaseOrderID: poRef.id, receiptID: receiptRef.id, status: plan.statusAfter, received: plan.receipt.lines };
      });
    },
  },
  {
    name: "cancel_purchase_order",
    description: "Cancel an open purchase order. A reason is required and is kept in the order's history.",
    inputSchema: {
      type: "object",
      properties: { purchaseOrderID: schema.string("Purchase order ID"), reason: schema.string("Why it is cancelled") },
      required: ["purchaseOrderID", "reason"],
    },
    capability: "purchaseOrders.cancel",
    handler: async (args, ctx) => {
      const purchaseOrderID = reqString(args, "purchaseOrderID");
      const reason = optString(args, "reason");
      if (!reason) throw new ToolError("A cancellation reason is required.");
      const poRef = ctx.company.collection("purchaseOrders").doc(purchaseOrderID);
      // The open check and the writes share a transaction so a receipt that completes the order first wins.
      await ctx.db.runTransaction(async (tx) => {
        const po = await tx.get(poRef);
        if (!po.exists) throw new ToolError("Purchase order not found.");
        if (!isOpenPO(po.get("status"))) throw new ToolError(`This order is ${normalizePOStatus(po.get("status"))}.`);
        tx.set(poRef.collection("receipts").doc(), {
          createdAt: FieldValue.serverTimestamp(),
          actorUID: ctx.caller.uid,
          actorName: ctx.caller.name,
          type: "Cancelled",
          statusAfter: "Cancelled",
          reason,
          companyID: ctx.caller.companyID,
          lines: {},
        });
        tx.update(poRef, {
          status: "Cancelled",
          cancelledAt: FieldValue.serverTimestamp(),
          cancelledByUID: ctx.caller.uid,
          cancelledByName: ctx.caller.name,
          cancelledReason: reason,
        });
      });
      return { purchaseOrderID, status: "Cancelled" };
    },
  },

  {
    name: "list_my_requests",
    description: "List inventory requests you submitted, newest first.",
    inputSchema: { type: "object", properties: { limit: schema.integer("Max results (default 50)") } },
    capability: "requests.viewOwn",
    handler: async (args, ctx) => {
      const snap = await ctx.company
        .collection("inventoryRequests")
        .where("submittedByUID", "==", ctx.caller.uid)
        .orderBy("timestamp", "desc")
        .limit(limitArg(args, 50, 200))
        .get();
      return { requests: snap.docs.map(requestOut) };
    },
  },
  {
    name: "submit_inventory_request",
    description:
      "Request stock from a warehouse. Quantities are capped at what is on hand and deducted immediately, as in the iOS app.",
    inputSchema: {
      type: "object",
      properties: {
        warehouseID: schema.string("Warehouse ID"),
        items: {
          type: "array",
          items: {
            type: "object",
            properties: { productID: schema.string("Product ID"), quantity: schema.integer("Quantity") },
            required: ["productID", "quantity"],
          },
        },
      },
      required: ["warehouseID", "items"],
    },
    capability: "requests.submit",
    handler: async (args, ctx) => {
      const wh = await requireWarehouse(ctx, reqString(args, "warehouseID"));
      const raw = optArray(args, "items") ?? [];
      if (raw.length === 0 || raw.length > MAX_LINES) throw new ToolError(`Give between 1 and ${MAX_LINES} items.`);
      const wanted = aggregateWanted(
        raw.map((r) => {
          const item = (r ?? {}) as Record<string, unknown>;
          return { productID: reqString(item, "productID"), quantity: Math.trunc(optNumber(item, "quantity") ?? 0) };
        })
      );
      const retired = new Set(
        (await ctx.company.collection("products").where("isRetired", "==", true).get()).docs.map((d) => d.id)
      );

      return ctx.db.runTransaction(async (tx) => {
        const refs = wanted.map((w) => wh.ref.collection("inventory").doc(w.productID));
        const snaps = await tx.getAll(...refs);
        const available: Record<string, number> = {};
        const lines = [];
        for (const [i, snap] of snaps.entries()) {
          const w = wanted[i];
          if (!snap.exists || retired.has(w.productID)) throw new ToolError(`Product ${w.productID} is not available in this warehouse.`);
          available[w.productID] = Math.trunc(Number(snap.get("quantity") ?? 0));
          lines.push({ productID: w.productID, productName: String(snap.get("name") ?? ""), unit: String(snap.get("unit") ?? ""), quantity: w.quantity });
        }
        const plan = planRequestSubmission(wh.id, lines, available);
        if (plan.items.length === 0) throw new ToolError("None of the requested items are in stock.");
        const requestRef = ctx.company.collection("inventoryRequests").doc();
        tx.set(requestRef, {
          submittedBy: ctx.caller.name,
          submittedByUID: ctx.caller.uid,
          companyID: ctx.caller.companyID,
          warehouseID: wh.id,
          items: plan.items,
          timestamp: FieldValue.serverTimestamp(),
          status: "Pending",
          inventoryPreDeducted: true,
        });
        for (const q of plan.newQuantities) tx.update(wh.ref.collection("inventory").doc(q.productID), { quantity: q.quantity });
        return { requestID: requestRef.id, status: "Pending", items: plan.items };
      });
    },
  },
  {
    name: "list_pending_requests",
    description: "List inventory requests waiting to be completed.",
    inputSchema: { type: "object", properties: {} },
    capability: "requests.viewPending",
    handler: async (_args, ctx) => {
      const snap = await ctx.company.collection("inventoryRequests").where("status", "==", "Pending").orderBy("timestamp", "desc").get();
      return { requests: snap.docs.map(requestOut) };
    },
  },
  {
    name: "complete_inventory_request",
    description:
      "Complete (approve) a pending request, recording how much of each product came back. Returned stock goes back into its warehouse. iOS has no deny step; requests are only ever completed.",
    inputSchema: {
      type: "object",
      properties: {
        requestID: schema.string("Request ID"),
        returned: { type: "object", additionalProperties: { type: "integer" }, description: "productID → quantity returned (default 0)" },
      },
      required: ["requestID"],
    },
    capability: "requests.viewPending",
    handler: async (args, ctx) => {
      const ref = ctx.company.collection("inventoryRequests").doc(reqString(args, "requestID"));
      const returned = Object.fromEntries(Object.entries(optRecord(args, "returned") ?? {}).map(([k, v]) => [k, Number(v)]));
      return ctx.db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) throw new ToolError("Request not found.");
        if (snap.get("status") !== "Pending") throw new ToolError(`This request is already ${snap.get("status")}.`);
        const plan = planRequestCompletion(snap.data() ?? {}, returned);
        for (const d of plan.deltas) {
          tx.set(inventoryRef(ctx, d.warehouseID, d.productID), { quantity: FieldValue.increment(d.delta) }, { merge: true });
        }
        tx.update(ref, {
          status: "Completed",
          completedAt: FieldValue.serverTimestamp(),
          completedBy: ctx.caller.uid,
          completedByName: ctx.caller.name,
          returnedItems: plan.returnedItems,
          notReturnedItems: plan.notReturnedItems,
        });
        return { requestID: ref.id, status: "Completed", returnedItems: plan.returnedItems, notReturnedItems: plan.notReturnedItems };
      });
    },
  },
];
