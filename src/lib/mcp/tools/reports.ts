import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { computeValuation } from "@/lib/inventory-logic";
import { linkedFieldRoutesIDs, runFieldRoutesAudit } from "@/lib/fieldroutes-audit";
import { limitArg, optBool, optDateKey, optInt, optString, reqInt, schema, toPlain } from "@/lib/mcp/args";
import { ToolError, type McpTool, type ToolArgs, type ToolContext } from "@/lib/mcp/types";
import { docOut } from "@/lib/mcp/tools/shared";

const DAY_MS = 86_400_000;
const MAX_RANGE_DAYS = 366;

function dateKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** startDate/endDate as YYYY-MM-DD (UTC), defaulting to the last 30 days, inclusive. */
function dateRange(args: ToolArgs) {
  const today = new Date();
  const endKey = optDateKey(args, "endDate") ?? dateKey(today);
  const startKey = optDateKey(args, "startDate") ?? dateKey(new Date(Date.parse(`${endKey}T00:00:00Z`) - 29 * DAY_MS));
  const start = new Date(`${startKey}T00:00:00Z`);
  const endExclusive = new Date(Date.parse(`${endKey}T00:00:00Z`) + DAY_MS);
  if (start >= endExclusive) throw new ToolError("startDate must be on or before endDate.");
  if ((endExclusive.getTime() - start.getTime()) / DAY_MS > MAX_RANGE_DAYS) throw new ToolError(`Ranges are limited to ${MAX_RANGE_DAYS} days.`);
  return { startKey, endKey, start: Timestamp.fromDate(start), end: Timestamp.fromDate(endExclusive) };
}

const rangeProps = {
  startDate: schema.string("First day, YYYY-MM-DD (UTC). Default: 30 days ago"),
  endDate: schema.string("Last day, YYYY-MM-DD (UTC). Default: today"),
};

function fieldroutes(ctx: ToolContext) {
  return ctx.db.collection("fieldroutes").doc(ctx.caller.companyID);
}

export const reportTools: McpTool[] = [
  {
    name: "inventory_request_history",
    description: "Inventory requests submitted in a date range, newest first.",
    inputSchema: {
      type: "object",
      properties: { ...rangeProps, status: schema.enumOf(["Pending", "Completed", "Fulfilled"], "Filter by status"), limit: schema.integer("Max results (default 200)") },
    },
    capability: "reports.requestHistory",
    handler: async (args, ctx) => {
      const r = dateRange(args);
      const status = optString(args, "status");
      const snap = await ctx.company
        .collection("inventoryRequests")
        .where("timestamp", ">=", r.start)
        .where("timestamp", "<", r.end)
        .orderBy("timestamp", "desc")
        .limit(limitArg(args, 200, 1000))
        .get();
      return { startDate: r.startKey, endDate: r.endKey, requests: snap.docs.map(docOut).filter((d) => !status || d.status === status) };
    },
  },
  {
    name: "bulk_edit_history",
    description: "Bulk inventory edits in a date range, newest first.",
    inputSchema: { type: "object", properties: { ...rangeProps, warehouseID: schema.string("Only this warehouse"), limit: schema.integer("Max results (default 200)") } },
    capability: "reports.bulkEditHistory",
    handler: async (args, ctx) => {
      const r = dateRange(args);
      const warehouseID = optString(args, "warehouseID");
      const snap = await ctx.company
        .collection("bulkInventoryEdits")
        .where("createdAt", ">=", r.start)
        .where("createdAt", "<", r.end)
        .orderBy("createdAt", "desc")
        .limit(limitArg(args, 200, 1000))
        .get();
      return { startDate: r.startKey, endDate: r.endKey, edits: snap.docs.map(docOut).filter((d) => !warehouseID || d.warehouseID === warehouseID) };
    },
  },
  {
    name: "inventory_events",
    description: "Every stock movement in a date range: bulk edits, purchase order receipts and completed requests.",
    inputSchema: { type: "object", properties: rangeProps },
    capability: "reports.inventoryEvents",
    handler: async (args, ctx) => {
      const r = dateRange(args);
      const [edits, receipts, requests] = await Promise.all([
        ctx.company.collection("bulkInventoryEdits").where("createdAt", ">=", r.start).where("createdAt", "<", r.end).orderBy("createdAt", "desc").get(),
        ctx.db.collectionGroup("receipts").where("createdAt", ">=", r.start).where("createdAt", "<", r.end).orderBy("createdAt", "desc").get(),
        ctx.company
          .collection("inventoryRequests")
          .where("status", "in", ["Completed", "Fulfilled"])
          .where("completedAt", ">=", r.start)
          .where("completedAt", "<", r.end)
          .orderBy("completedAt", "desc")
          .get(),
      ]);
      const poPrefix = `${ctx.company.path}/purchaseOrders/`;
      const events = [
        ...edits.docs.map((d) => ({
          kind: "bulkEdit",
          id: d.id,
          at: toPlain(d.get("createdAt")),
          actorName: d.get("createdByName") ?? d.get("submittedByName") ?? "",
          warehouseID: d.get("warehouseID") ?? "",
          notes: d.get("notes") ?? "",
          changes: toPlain(d.get("changes") ?? {}),
        })),
        ...receipts.docs
          .filter((d) => d.ref.path.startsWith(poPrefix))
          .map((d) => ({
            kind: d.get("type") === "Cancelled" ? "purchaseOrderCancelled" : "purchaseOrderReceipt",
            id: d.id,
            purchaseOrderID: d.ref.parent.parent?.id ?? "",
            at: toPlain(d.get("createdAt")),
            actorName: d.get("actorName") ?? "",
            statusAfter: d.get("statusAfter") ?? "",
            items: toPlain(d.get("items") ?? []),
            reason: d.get("reason") ?? undefined,
          })),
        ...requests.docs.map((d) => ({
          kind: "requestCompleted",
          id: d.id,
          at: toPlain(d.get("completedAt")),
          actorName: d.get("completedByName") ?? "",
          submittedBy: d.get("submittedBy") ?? "",
          warehouseID: d.get("warehouseID") ?? "",
          returnedItems: toPlain(d.get("returnedItems") ?? []),
          notReturnedItems: toPlain(d.get("notReturnedItems") ?? []),
        })),
      ].sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? "")));
      return { startDate: r.startKey, endDate: r.endKey, events };
    },
  },
  {
    name: "inventory_valuation",
    description: "Stock on hand × product unit cost, per product with a per-warehouse breakdown.",
    inputSchema: { type: "object", properties: {} },
    capability: "reports.valuation",
    handler: async (_args, ctx) => {
      const [warehouses, products] = await Promise.all([ctx.company.collection("warehouses").get(), ctx.company.collection("products").get()]);
      const costs: Record<string, number | undefined> = {};
      for (const p of products.docs) {
        const c = p.get("unitCost");
        if (typeof c === "number" && Number.isFinite(c)) costs[p.id] = c;
      }
      const input = [];
      for (const wh of warehouses.docs) {
        const inv = await wh.ref.collection("inventory").get();
        input.push({
          id: wh.id,
          name: String(wh.get("name") ?? ""),
          inventory: inv.docs.map((d) => ({
            productID: d.id,
            name: d.get("name"),
            category: d.get("category"),
            unit: d.get("unit"),
            quantity: Number(d.get("quantity") ?? 0),
          })),
        });
      }
      return computeValuation(input, costs);
    },
  },
  {
    name: "fieldroutes_audit",
    description:
      "Chemical use reported in FieldRoutes per service type. With an employee, also compares what they reported using against what they took from inventory, and against the company average.",
    inputSchema: { type: "object", properties: { ...rangeProps, employeeID: schema.string("Employee uid to audit (must be linked to FieldRoutes)") } },
    capability: "fieldRoutes.audit",
    handler: async (args, ctx) => {
      const r = dateRange(args);
      const fr = fieldroutes(ctx);
      const byDate = (name: string) => fr.collection(name).where("dateKey", ">=", r.startKey).where("dateKey", "<=", r.endKey).get();
      const employeeID = optString(args, "employeeID");

      let employeeFRIDs: number[] = [];
      let comparison: Parameters<typeof runFieldRoutesAudit>[0]["comparison"];
      if (employeeID) {
        const emp = await ctx.company.collection("Employees").doc(employeeID).get();
        if (!emp.exists) throw new ToolError("Employee not found.");
        employeeFRIDs = linkedFieldRoutesIDs(emp.data() ?? {});
        if (employeeFRIDs.length === 0) throw new ToolError("That employee is not linked to a FieldRoutes employee.");
        const uid = String(emp.get("uid") ?? emp.id);
        const [products, requests, bulkEdits] = await Promise.all([
          ctx.company.collection("products").get(),
          ctx.company.collection("inventoryRequests").where("timestamp", ">=", r.start).where("timestamp", "<", r.end).get(),
          ctx.company.collection("bulkInventoryEdits").where("createdAt", ">=", r.start).where("createdAt", "<", r.end).get(),
        ]);
        comparison = {
          employeeUID: uid,
          products: products.docs.map((d) => ({ id: d.id, data: d.data() })),
          requests: requests.docs.map((d) => d.data()),
          bulkEdits: bulkEdits.docs.map((d) => d.data()),
        };
      }

      const [appointments, chemicalUse, chemicals, serviceTypes] = await Promise.all([
        byDate("appointments"),
        byDate("chemicalUse"),
        fr.collection("chemicals").get(),
        fr.collection("serviceTypes").get(),
      ]);
      const result = runFieldRoutesAudit({
        appointments: appointments.docs.map((d) => d.data()),
        chemicalUse: chemicalUse.docs.map((d) => d.data()),
        chemicals: chemicals.docs.map((d) => d.data()),
        serviceTypes: serviceTypes.docs.map((d) => d.data()),
        employeeFRIDs,
        comparison,
      });
      return { startDate: r.startKey, endDate: r.endKey, employeeID: employeeID ?? null, ...result };
    },
  },
  {
    name: "fieldroutes_sync_status",
    description: "Daily FieldRoutes sync results for recent days: success, error or missing.",
    inputSchema: { type: "object", properties: { days: schema.integer("How many days back (default 30, max 90)") } },
    capability: "fieldRoutes.syncStatus",
    handler: async (args, ctx) => {
      const days = Math.min(Math.max(optInt(args, "days") ?? 30, 1), 90);
      const today = Date.parse(`${dateKey(new Date())}T00:00:00Z`);
      const keys = Array.from({ length: days }, (_, i) => dateKey(new Date(today - i * DAY_MS)));
      const log = fieldroutes(ctx).collection("syncLog");
      const snaps = await ctx.db.getAll(...keys.map((k) => log.doc(k)));
      const entries = snaps.map((s, i) =>
        s.exists ? { date: keys[i], ...(toPlain(s.data()) as Record<string, unknown>) } : { date: keys[i], status: "missing" }
      );
      return {
        entries,
        missing: entries.filter((e) => e.status === "missing").map((e) => e.date),
        errors: entries.filter((e) => e.status === "error").map((e) => e.date),
      };
    },
  },
  {
    name: "fieldroutes_backfill",
    description: "Re-import FieldRoutes appointments and chemical use for a date range (runs the backfillFieldroutesData function as you).",
    inputSchema: { type: "object", properties: { ...rangeProps, force: schema.boolean("Re-sync days that already succeeded") }, required: ["startDate", "endDate"] },
    capability: "fieldRoutes.syncStatus",
    handler: async (args, ctx) => {
      const r = dateRange(args);
      const result = await ctx.callFunction("backfillFieldroutesData", { startDate: r.startKey, endDate: r.endKey, force: optBool(args, "force") === true });
      return { startDate: r.startKey, endDate: r.endKey, result };
    },
  },
  {
    name: "fieldroutes_sync_reference_data",
    description: "Refresh the FieldRoutes chemical and service-type lists (runs syncReferenceDataManual as you).",
    inputSchema: { type: "object", properties: {} },
    capability: "fieldRoutes.syncStatus",
    handler: async (_args, ctx) => ({ result: await ctx.callFunction("syncReferenceDataManual", {}) }),
  },
  {
    name: "list_fieldroutes_chemicals",
    description: "FieldRoutes chemicals and the inventory product each is linked to.",
    inputSchema: { type: "object", properties: {} },
    capability: "fieldRoutes.linkChemicals",
    handler: async (_args, ctx) => {
      const [chemicals, products] = await Promise.all([fieldroutes(ctx).collection("chemicals").get(), ctx.company.collection("products").get()]);
      const productByChem = new Map<number, { id: string; name: string }>();
      for (const p of products.docs) {
        const id = p.get("fieldroutesChemicalID");
        if (typeof id === "number") productByChem.set(id, { id: p.id, name: String(p.get("name") ?? "") });
      }
      return {
        chemicals: chemicals.docs
          .map((d) => {
            const chemicalID = Number(d.get("chemicalID"));
            return {
              chemicalID,
              name: d.get("name") ?? "",
              inventoryUnit: d.get("inventoryUnit") ?? "",
              inventoryNoMatch: d.get("inventoryNoMatch") === true,
              linkedProduct: productByChem.get(chemicalID) ?? null,
            };
          })
          .sort((a, b) => String(a.name).localeCompare(String(b.name))),
      };
    },
  },
  {
    name: "link_fieldroutes_chemical",
    description: "Link a FieldRoutes chemical to an inventory product, unlink it, or mark it as having no inventory match.",
    inputSchema: {
      type: "object",
      properties: {
        chemicalID: schema.integer("FieldRoutes chemical ID"),
        productID: { type: ["string", "null"], description: "Product to link; null to unlink" },
        noMatch: schema.boolean("Mark as intentionally not tracked in inventory"),
      },
      required: ["chemicalID"],
    },
    capability: "fieldRoutes.linkChemicals",
    handler: async (args, ctx) => {
      const chemicalID = reqInt(args, "chemicalID");
      const chemSnap = await fieldroutes(ctx).collection("chemicals").where("chemicalID", "==", chemicalID).limit(1).get();
      if (chemSnap.empty) throw new ToolError(`FieldRoutes chemical ${chemicalID} not found.`);
      const batch = ctx.db.batch();
      if ("productID" in args) {
        const linked = await ctx.company.collection("products").where("fieldroutesChemicalID", "==", chemicalID).get();
        for (const p of linked.docs) batch.update(p.ref, { fieldroutesChemicalID: FieldValue.delete() });
        const productID = args.productID === null ? null : optString(args, "productID");
        if (productID) {
          const product = await ctx.company.collection("products").doc(productID).get();
          if (!product.exists) throw new ToolError("Product not found.");
          batch.set(product.ref, { fieldroutesChemicalID: chemicalID }, { merge: true });
        }
      }
      const noMatch = optBool(args, "noMatch");
      if (noMatch != null) batch.update(chemSnap.docs[0].ref, { inventoryNoMatch: noMatch });
      await batch.commit();
      return { chemicalID, productID: "productID" in args ? (args.productID ?? null) : undefined, noMatch };
    },
  },
];
