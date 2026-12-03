import { randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { can } from "@/lib/permissions";
import { planBulkEdit, type BulkAction } from "@/lib/inventory-logic";
import { optArray, optBool, optNumber, optRecord, optString, reqString, schema } from "@/lib/mcp/args";
import { ToolError, type McpTool, type ToolContext } from "@/lib/mcp/types";
import { docOut, requireDoc, requireWarehouse, visibleWarehouses } from "@/lib/mcp/tools/shared";

const BULK_ACTIONS: readonly BulkAction[] = ["Add", "Subtract", "Set"];
const MAX_BULK_CHANGES = 400;

export function isLowStock(quantity: number, reorderThreshold: number): boolean {
  return reorderThreshold > 0 && quantity <= reorderThreshold;
}

/** Reorder thresholds live on catalog products (as the web inventory page and iOS read them), not on stock docs. */
async function productCatalog(ctx: ToolContext): Promise<{ retired: Set<string>; thresholds: Map<string, number> }> {
  const snap = await ctx.company.collection("products").get();
  const retired = new Set<string>();
  const thresholds = new Map<string, number>();
  for (const d of snap.docs) {
    if (d.get("isRetired") === true) retired.add(d.id);
    else {
      const t = d.get("reorderThreshold");
      thresholds.set(d.id, typeof t === "number" ? t : 0);
    }
  }
  return { retired, thresholds };
}

async function addProductToAllWarehouses(ctx: ToolContext, productID: string, product: Record<string, unknown>) {
  const warehouses = await ctx.company.collection("warehouses").get();
  const batch = ctx.db.batch();
  for (const wh of warehouses.docs) {
    batch.set(
      wh.ref.collection("inventory").doc(productID),
      {
        productID,
        name: product.name,
        category: product.category,
        unit: product.unit,
        companyID: ctx.caller.companyID,
        details: product.details ?? {},
        quantity: 0,
      },
      { merge: true }
    );
  }
  await batch.commit();
}

export const inventoryTools: McpTool[] = [
  {
    name: "list_warehouses",
    description: "List the warehouses you can see (filtered by your offices unless you are an admin).",
    inputSchema: { type: "object", properties: {} },
    capability: "inventory.view",
    handler: async (_args, ctx) => ({ warehouses: (await visibleWarehouses(ctx)).map(docOut) }),
  },
  {
    name: "list_inventory",
    description: "List stock in one warehouse, or every warehouse you can see. Retired products are hidden.",
    inputSchema: {
      type: "object",
      properties: {
        warehouseID: schema.string("Warehouse ID; omit for all visible warehouses"),
        lowStockOnly: schema.boolean("Only items at or below their reorder threshold"),
      },
    },
    capability: "inventory.view",
    handler: async (args, ctx) => {
      const warehouseID = optString(args, "warehouseID");
      const warehouses = warehouseID ? [await requireWarehouse(ctx, warehouseID)] : await visibleWarehouses(ctx);
      const { retired, thresholds } = await productCatalog(ctx);
      const lowOnly = optBool(args, "lowStockOnly") === true;
      const out = [];
      for (const wh of warehouses) {
        const inv = await wh.ref.collection("inventory").get();
        const items = inv.docs
          .filter((d) => !retired.has(d.id))
          .map((d) => ({ item: { ...docOut(d), reorderThreshold: thresholds.get(d.id) ?? 0 }, quantity: Number(d.get("quantity") ?? 0) }))
          .filter(({ item, quantity }) => !lowOnly || isLowStock(quantity, item.reorderThreshold))
          .map(({ item }) => item);
        out.push({ warehouseID: wh.id, warehouseName: wh.get("name") ?? "", items });
      }
      return { warehouses: out };
    },
  },
  {
    name: "create_warehouse",
    description: "Create a warehouse and stock every product in it at quantity 0 (admins only, as in iOS).",
    inputSchema: {
      type: "object",
      properties: {
        name: schema.string("Warehouse name"),
        location: schema.string("Location / address"),
        officeID: schema.string("Office this warehouse belongs to"),
      },
      required: ["name"],
    },
    capability: "warehouses.create",
    handler: async (args, ctx) => {
      const data: Record<string, unknown> = { name: reqString(args, "name"), location: optString(args, "location") ?? "" };
      const officeID = optString(args, "officeID");
      if (officeID) {
        await requireDoc(ctx, "offices", officeID, "Office");
        data.officeID = officeID;
      }
      const ref = await ctx.company.collection("warehouses").add(data);
      const products = await ctx.company.collection("products").get();
      for (let i = 0; i < products.docs.length; i += 400) {
        const batch = ctx.db.batch();
        for (const p of products.docs.slice(i, i + 400)) {
          const pd = p.data();
          batch.set(ref.collection("inventory").doc(p.id), {
            productID: p.id,
            name: pd.name ?? "",
            category: pd.category ?? "",
            unit: pd.unit ?? "",
            details: pd.details ?? {},
            reorderThreshold: pd.reorderThreshold ?? 0,
            quantity: 0,
          });
        }
        await batch.commit();
      }
      return { id: ref.id, ...data, productsStocked: products.size };
    },
  },
  {
    name: "update_warehouse",
    description: "Rename a warehouse or change its location.",
    inputSchema: {
      type: "object",
      properties: { warehouseID: schema.string("Warehouse ID"), name: schema.string("New name"), location: schema.string("New location") },
      required: ["warehouseID"],
    },
    capability: "warehouses.manage",
    handler: async (args, ctx) => {
      const wh = await requireWarehouse(ctx, reqString(args, "warehouseID"));
      const update: Record<string, unknown> = {};
      const name = optString(args, "name");
      if (name) update.name = name;
      if (args.location !== undefined) update.location = optString(args, "location") ?? "";
      if (Object.keys(update).length === 0) throw new ToolError("Nothing to update.");
      await wh.ref.update(update);
      return { id: wh.id, ...update };
    },
  },
  {
    name: "list_products",
    description: "List the product catalog. Retired products are only included for product managers who ask.",
    inputSchema: { type: "object", properties: { includeRetired: schema.boolean("Include retired products") } },
    capability: "inventory.view",
    handler: async (args, ctx) => {
      const snap = await ctx.company.collection("products").get();
      const includeRetired = optBool(args, "includeRetired") === true && can(ctx.caller, "products.manage");
      return {
        products: snap.docs
          .filter((d) => includeRetired || d.get("isRetired") !== true)
          .map(docOut)
          .sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? ""))),
      };
    },
  },
  {
    name: "create_product",
    description: "Add a product to the catalog and to every warehouse at quantity 0.",
    inputSchema: {
      type: "object",
      properties: {
        name: schema.string("Product name"),
        category: schema.string("Category name"),
        unit: schema.string("Unit type name"),
        unitCost: schema.number("Cost per unit"),
        reorderThreshold: schema.integer("Low-stock threshold"),
        details: { type: "object", description: "Product detail field values", additionalProperties: { type: "string" } },
      },
      required: ["name", "unit"],
    },
    capability: "products.manage",
    handler: async (args, ctx) => {
      const name = reqString(args, "name");
      const dupe = await ctx.company.collection("products").where("name", "==", name).limit(1).get();
      if (!dupe.empty) throw new ToolError(`A product named "${name}" already exists (${dupe.docs[0].id}). Use update_product.`);
      const product: Record<string, unknown> = {
        name,
        category: optString(args, "category") ?? "Uncategorized",
        unit: reqString(args, "unit"),
        details: optRecord(args, "details") ?? {},
        isRetired: false,
        reorderThreshold: Math.max(0, Math.trunc(optNumber(args, "reorderThreshold") ?? 0)),
      };
      const unitCost = optNumber(args, "unitCost");
      if (unitCost != null) product.unitCost = unitCost;
      const ref = ctx.company.collection("products").doc(randomUUID().toUpperCase());
      await ref.set(product);
      await addProductToAllWarehouses(ctx, ref.id, product);
      return { id: ref.id, ...product };
    },
  },
  {
    name: "update_product",
    description: "Edit a product. Name, unit and category changes are copied to every warehouse's stock record.",
    inputSchema: {
      type: "object",
      properties: {
        productID: schema.string("Product ID"),
        name: schema.string("Name"),
        category: schema.string("Category name"),
        unit: schema.string("Unit type name"),
        unitCost: schema.number("Cost per unit"),
        reorderThreshold: schema.integer("Low-stock threshold"),
        details: { type: "object", description: "Detail field values to merge", additionalProperties: { type: "string" } },
        fieldroutesChemicalID: { type: ["integer", "null"], description: "FieldRoutes chemical ID (admins only); null to unlink" },
      },
      required: ["productID"],
    },
    capability: "products.manage",
    handler: async (args, ctx) => {
      const product = await requireDoc(ctx, "products", reqString(args, "productID"), "Product");
      const update: Record<string, unknown> = {};
      for (const key of ["name", "category", "unit"] as const) {
        const v = optString(args, key);
        if (v) update[key] = v;
      }
      const unitCost = optNumber(args, "unitCost");
      if (unitCost != null) update.unitCost = unitCost;
      const threshold = optNumber(args, "reorderThreshold");
      if (threshold != null) update.reorderThreshold = Math.max(0, Math.trunc(threshold));
      const details = optRecord(args, "details");
      if (details) update.details = { ...(product.get("details") ?? {}), ...details };
      if ("fieldroutesChemicalID" in args) {
        if (!can(ctx.caller, "products.linkFieldRoutesChemical")) throw new ToolError("Only admins can link FieldRoutes chemicals.");
        const raw = args.fieldroutesChemicalID;
        if (raw === null) update.fieldroutesChemicalID = FieldValue.delete();
        else if (typeof raw === "number" && Number.isInteger(raw)) update.fieldroutesChemicalID = raw;
        else throw new ToolError('"fieldroutesChemicalID" must be an integer or null.');
      }
      if (Object.keys(update).length === 0) throw new ToolError("Nothing to update.");
      await product.ref.set(update, { merge: true });

      const mirrored = Object.fromEntries(
        Object.entries(update).filter(([k]) => k === "name" || k === "category" || k === "unit" || k === "details")
      );
      if (Object.keys(mirrored).length > 0) {
        const warehouses = await ctx.company.collection("warehouses").get();
        const batch = ctx.db.batch();
        for (const wh of warehouses.docs) batch.set(wh.ref.collection("inventory").doc(product.id), mirrored, { merge: true });
        await batch.commit();
      }
      return { id: product.id, updated: Object.keys(update) };
    },
  },
  {
    name: "set_product_retired",
    description: "Retire or reactivate a product. Retired products are hidden from inventory and requests.",
    inputSchema: {
      type: "object",
      properties: { productID: schema.string("Product ID"), retired: schema.boolean("true to retire, false to reactivate") },
      required: ["productID", "retired"],
    },
    capability: "products.manage",
    handler: async (args, ctx) => {
      const product = await requireDoc(ctx, "products", reqString(args, "productID"), "Product");
      const retired = optBool(args, "retired");
      if (retired == null) throw new ToolError('"retired" is required.');
      await product.ref.set({ isRetired: retired, retiredAt: retired ? FieldValue.serverTimestamp() : FieldValue.delete() }, { merge: true });
      return { id: product.id, isRetired: retired };
    },
  },
  {
    name: "delete_product",
    description: "Permanently delete a product and its stock record in every warehouse.",
    inputSchema: { type: "object", properties: { productID: schema.string("Product ID") }, required: ["productID"] },
    capability: "products.delete",
    handler: async (args, ctx) => {
      const product = await requireDoc(ctx, "products", reqString(args, "productID"), "Product");
      const warehouses = await ctx.company.collection("warehouses").get();
      const batch = ctx.db.batch();
      for (const wh of warehouses.docs) batch.delete(wh.ref.collection("inventory").doc(product.id));
      batch.delete(product.ref);
      await batch.commit();
      return { deleted: product.id };
    },
  },
  {
    name: "list_categories",
    description: "List product categories.",
    inputSchema: { type: "object", properties: {} },
    capability: "inventory.view",
    handler: async (_args, ctx) => ({ categories: (await ctx.company.collection("categories").get()).docs.map(docOut) }),
  },
  {
    name: "create_category",
    description: "Add a product category.",
    inputSchema: { type: "object", properties: { name: schema.string("Category name") }, required: ["name"] },
    capability: "categories.manage",
    handler: async (args, ctx) => {
      const ref = ctx.company.collection("categories").doc();
      const data = { categoryID: ref.id, categoryname: reqString(args, "name") };
      await ref.set(data);
      return { id: ref.id, ...data };
    },
  },
  {
    name: "delete_category",
    description: "Delete a product category.",
    inputSchema: { type: "object", properties: { categoryID: schema.string("Category ID") }, required: ["categoryID"] },
    capability: "categories.manage",
    handler: async (args, ctx) => {
      const cat = await requireDoc(ctx, "categories", reqString(args, "categoryID"), "Category");
      await cat.ref.delete();
      return { deleted: cat.id };
    },
  },
  {
    name: "list_unit_types",
    description: "List unit types (oz, gal, …).",
    inputSchema: { type: "object", properties: {} },
    capability: "inventory.view",
    handler: async (_args, ctx) => ({ unitTypes: (await ctx.company.collection("unittypes").get()).docs.map(docOut) }),
  },
  {
    name: "create_unit_type",
    description: "Add a unit type.",
    inputSchema: { type: "object", properties: { name: schema.string("Unit name") }, required: ["name"] },
    capability: "unitTypes.manage",
    handler: async (args, ctx) => {
      const data = { unitname: reqString(args, "name") };
      const ref = await ctx.company.collection("unittypes").add(data);
      return { id: ref.id, ...data };
    },
  },
  {
    name: "delete_unit_type",
    description: "Delete a unit type.",
    inputSchema: { type: "object", properties: { unitTypeID: schema.string("Unit type ID") }, required: ["unitTypeID"] },
    capability: "unitTypes.manage",
    handler: async (args, ctx) => {
      const unit = await requireDoc(ctx, "unittypes", reqString(args, "unitTypeID"), "Unit type");
      await unit.ref.delete();
      return { deleted: unit.id };
    },
  },
  {
    name: "bulk_edit_inventory",
    description:
      "Adjust stock in one warehouse (Add, Subtract or Set per product) and log it to the bulk edit history, like the iOS Bulk Edit Inventory screen.",
    inputSchema: {
      type: "object",
      properties: {
        warehouseID: schema.string("Warehouse ID"),
        notes: schema.string("Reason for the adjustment"),
        changes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              productID: schema.string("Product ID"),
              action: schema.enumOf(BULK_ACTIONS, "Add, Subtract or Set"),
              amount: schema.integer("Amount"),
            },
            required: ["productID", "action", "amount"],
          },
        },
      },
      required: ["warehouseID", "changes"],
    },
    capability: "inventory.bulkEdit",
    handler: async (args, ctx) => {
      const wh = await requireWarehouse(ctx, reqString(args, "warehouseID"));
      const raw = optArray(args, "changes") ?? [];
      if (raw.length === 0) throw new ToolError("No changes given.");
      if (raw.length > MAX_BULK_CHANGES) throw new ToolError(`At most ${MAX_BULK_CHANGES} changes per edit.`);

      const inputs = [];
      for (const entry of raw) {
        const c = (entry ?? {}) as Record<string, unknown>;
        const productID = reqString(c, "productID");
        const action = c.action as BulkAction;
        if (!BULK_ACTIONS.includes(action)) throw new ToolError(`Invalid action for ${productID}.`);
        const amount = optNumber(c, "amount");
        if (amount == null) throw new ToolError(`"amount" is required for ${productID}.`);
        const inv = await wh.ref.collection("inventory").doc(productID).get();
        if (!inv.exists) throw new ToolError(`Product ${productID} is not stocked in this warehouse.`);
        const d = inv.data() ?? {};
        inputs.push({
          productID,
          name: String(d.name ?? ""),
          unit: String(d.unit ?? ""),
          category: String(d.category ?? ""),
          originalQuantity: Math.trunc(Number(d.quantity ?? 0)),
          action,
          amount,
        });
      }

      const plan = planBulkEdit(inputs);
      const batch = ctx.db.batch();
      for (const w of plan.writes) batch.set(wh.ref.collection("inventory").doc(w.productID), w.data, { merge: true });
      const logRef = ctx.company.collection("bulkInventoryEdits").doc();
      batch.set(logRef, {
        createdAt: FieldValue.serverTimestamp(),
        createdByUID: ctx.caller.uid,
        createdByName: ctx.caller.name,
        warehouseID: wh.id,
        warehouseName: wh.get("name") ?? "Unknown",
        companyID: ctx.caller.companyID,
        notes: optString(args, "notes") ?? "",
        submittedBy: ctx.caller.uid,
        submittedByName: ctx.caller.name,
        changes: plan.changes,
      });
      await batch.commit();
      return { logID: logRef.id, changes: plan.changes };
    },
  },
];
