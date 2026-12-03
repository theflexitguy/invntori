/**
 * Inventory rules shared by the web screens and the MCP server, ported from
 * the iOS views named on each function. Pure: callers do the Firestore writes.
 */

// ── Inventory requests ──────────────────────────────────────────────────────

export interface RequestLine {
  productID: string;
  productName: string;
  quantity: number;
  unit: string;
  warehouseID: string;
}

export interface InventoryDelta {
  warehouseID: string;
  productID: string;
  delta: number;
}

/**
 * SubmitInventoryRequestView: quantities are clamped to 0…available, empty
 * lines dropped, and stock is deducted at submission (inventoryPreDeducted).
 */
export function planRequestSubmission(
  warehouseID: string,
  wanted: { productID: string; productName: string; unit?: string; quantity: number }[],
  available: Record<string, number>
): { items: RequestLine[]; newQuantities: { productID: string; quantity: number }[] } {
  const items: RequestLine[] = [];
  for (const w of wanted) {
    const onHand = Math.max(0, Math.floor(available[w.productID] ?? 0));
    const qty = Math.min(Math.max(0, Math.floor(w.quantity)), onHand);
    if (qty <= 0) continue;
    items.push({ productID: w.productID, productName: w.productName, quantity: qty, unit: w.unit ?? "", warehouseID });
  }
  const newQuantities = items.map((i) => ({
    productID: i.productID,
    quantity: Math.max(0, Math.floor(available[i.productID] ?? 0) - i.quantity),
  }));
  return { items, newQuantities };
}

export interface StoredRequest {
  items?: { productID?: string; productName?: string; quantity?: number; unit?: string; warehouseID?: string }[];
  warehouseID?: string;
  inventoryPreDeducted?: boolean;
}

/**
 * RequestDetailView "Mark as Completed": each line's return is clamped to
 * 0…requested and added back to stock. Requests the old web form created
 * (inventoryPreDeducted === false) never took stock out, so the full
 * requested quantity comes out here instead.
 */
export function planRequestCompletion(request: StoredRequest, returnedByProduct: Record<string, number>) {
  const returnedItems: Record<string, unknown>[] = [];
  const notReturnedItems: Record<string, unknown>[] = [];
  const deltas: InventoryDelta[] = [];
  const takeOutNow = request.inventoryPreDeducted === false;

  for (const item of request.items ?? []) {
    const productID = item.productID ?? "";
    const warehouseID = item.warehouseID ?? request.warehouseID ?? "";
    const requested = Math.max(0, Math.floor(item.quantity ?? 0));
    if (!productID || !warehouseID) continue;
    const returned = Math.min(Math.max(0, Math.floor(returnedByProduct[productID] ?? 0)), requested);
    const kept = requested - returned;
    const base = { productID, productName: item.productName ?? "", unit: item.unit ?? "", warehouseID };
    if (returned > 0) returnedItems.push({ ...base, quantityReturned: returned });
    if (kept > 0) notReturnedItems.push({ ...base, quantityNotReturned: kept });
    const delta = takeOutNow ? -kept : returned;
    if (delta !== 0) deltas.push({ warehouseID, productID, delta });
  }
  return { returnedItems, notReturnedItems, deltas };
}

// ── Purchase orders ─────────────────────────────────────────────────────────

export const PO_STATUSES = ["Pending", "PartiallyReceived", "Completed", "Cancelled"] as const;
export type POStatus = (typeof PO_STATUSES)[number];

/** iOS shows legacy "Closed" orders as Completed. */
export function normalizePOStatus(raw: unknown): POStatus {
  if (raw === "Closed" || raw === "Completed") return "Completed";
  if (raw === "PartiallyReceived" || raw === "Partial") return "PartiallyReceived";
  if (raw === "Cancelled") return "Cancelled";
  return "Pending";
}

export function isOpenPO(status: unknown): boolean {
  const s = normalizePOStatus(status);
  return s === "Pending" || s === "PartiallyReceived";
}

export interface POLine {
  id: string;
  productID: string;
  productName: string;
  unit: string;
  qtyOrdered: number;
  qtyReceived: number;
}

export function remainingOnLine(line: Pick<POLine, "qtyOrdered" | "qtyReceived">): number {
  return Math.max(0, Math.floor(line.qtyOrdered) - Math.floor(line.qtyReceived));
}

/**
 * ReceiveOrderDetailView: receive up to each line's remaining quantity into
 * the order's warehouse. The order completes once every line is full.
 */
export function planReceipt(warehouseID: string, lines: POLine[], receiveNow: Record<string, number>) {
  const lineIncrements: { lineID: string; qty: number }[] = [];
  const items: RequestLine[] = [];
  const linesMap: Record<string, number> = {};
  let allFull = true;

  for (const line of lines) {
    const remaining = remainingOnLine(line);
    const qty = Math.min(Math.max(0, Math.floor(receiveNow[line.id] ?? 0)), remaining);
    if (qty !== remaining) allFull = false;
    if (qty <= 0) continue;
    lineIncrements.push({ lineID: line.id, qty });
    linesMap[line.id] = qty;
    items.push({ productID: line.productID, productName: line.productName, quantity: qty, unit: line.unit, warehouseID });
  }

  const statusAfter: POStatus = allFull ? "Completed" : "PartiallyReceived";
  return {
    lineIncrements,
    deltas: items.map((i) => ({ warehouseID, productID: i.productID, delta: i.quantity })),
    receipt: {
      type: allFull ? "Completed" : "Partial",
      statusAfter,
      lines: linesMap,
      items,
    },
    statusAfter,
    hasChanges: lineIncrements.length > 0,
  };
}

/** Receive every remaining unit ("Mark everything received"). */
export function receiveAllQuantities(lines: POLine[]): Record<string, number> {
  return Object.fromEntries(lines.map((l) => [l.id, remainingOnLine(l)]));
}

// ── Bulk edit ───────────────────────────────────────────────────────────────

export type BulkAction = "Add" | "Subtract" | "Set";

/** BulkInventoryEditorView applies the action as-is; quantities may go negative. */
export function applyBulkAction(original: number, action: BulkAction, amount: number): number {
  switch (action) {
    case "Add":
      return original + amount;
    case "Subtract":
      return original - amount;
    case "Set":
      return amount;
    default: {
      const exhaustive: never = action;
      throw new Error(`Unknown bulk action: ${String(exhaustive)}`);
    }
  }
}

export interface BulkChangeInput {
  productID: string;
  name: string;
  unit: string;
  category: string;
  originalQuantity: number;
  action: BulkAction;
  amount: number;
}

/** The per-item `changes` map iOS logs to bulkInventoryEdits. */
export function planBulkEdit(changes: BulkChangeInput[]) {
  const log: Record<string, Record<string, unknown>> = {};
  const writes: { productID: string; data: { name: string; quantity: number; unit: string; category: string } }[] = [];
  for (const c of changes) {
    if (!Number.isFinite(c.amount)) continue;
    const amount = Math.floor(c.amount);
    const newQuantity = applyBulkAction(c.originalQuantity, c.action, amount);
    writes.push({ productID: c.productID, data: { name: c.name, quantity: newQuantity, unit: c.unit, category: c.category } });
    log[c.productID] = {
      productID: c.productID,
      name: c.name,
      unit: c.unit,
      originalQuantity: c.originalQuantity,
      newQuantity,
      changeAmount: newQuantity - c.originalQuantity,
      action: c.action,
    };
  }
  return { writes, changes: log };
}

// ── Valuation ───────────────────────────────────────────────────────────────

export interface ValuationRow {
  productID: string;
  name: string;
  category: string;
  unit: string;
  totalQuantity: number;
  unitCost: number | null;
  totalValue: number;
  warehouses: { warehouseID: string; name: string; quantity: number }[];
}

/** Stubs+SettingsAndValuation InventoryValuationView: stock × product unitCost, per product. */
export function computeValuation(
  warehouses: { id: string; name: string; inventory: { productID: string; name?: string; category?: string; unit?: string; quantity?: number }[] }[],
  unitCostByProduct: Record<string, number | undefined>
) {
  const rows = new Map<string, ValuationRow>();
  for (const wh of warehouses) {
    for (const inv of wh.inventory) {
      const qty = Math.floor(inv.quantity ?? 0);
      const existing = rows.get(inv.productID);
      if (existing) {
        existing.totalQuantity += qty;
        existing.warehouses.push({ warehouseID: wh.id, name: wh.name, quantity: qty });
      } else {
        rows.set(inv.productID, {
          productID: inv.productID,
          name: inv.name ?? "Unknown",
          category: (inv.category ?? "").trim(),
          unit: inv.unit ?? "",
          totalQuantity: qty,
          unitCost: unitCostByProduct[inv.productID] ?? null,
          totalValue: 0,
          warehouses: [{ warehouseID: wh.id, name: wh.name, quantity: qty }],
        });
      }
    }
  }
  const items = Array.from(rows.values())
    .map((r) => ({ ...r, totalValue: (r.unitCost ?? 0) * r.totalQuantity }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  return {
    items,
    totalValue: items.reduce((s, r) => s + r.totalValue, 0),
    totalQuantity: items.reduce((s, r) => s + r.totalQuantity, 0),
    unvaluedCount: items.filter((r) => r.unitCost == null).length,
  };
}

// ── FieldRoutes chemical linking ────────────────────────────────────────────

/**
 * FieldRoutesChemicalLinkerView.autoMatch: exact name, then containment,
 * then any word of 4+ letters — preferring products not already linked.
 */
export function autoMatchChemical<P extends { id: string; name: string; linkedChemID?: number | null }>(
  chemName: string,
  products: P[]
): P | null {
  const lower = chemName.toLowerCase();
  const search = (pool: P[]): P | null => {
    const exact = pool.find((p) => p.name.toLowerCase() === lower);
    if (exact) return exact;
    const contains = pool.find((p) => {
      const n = p.name.toLowerCase();
      return n.includes(lower) || lower.includes(n);
    });
    if (contains) return contains;
    for (const word of lower.split(" ")) {
      if (word.length < 4) continue;
      const hit = pool.find((p) => p.name.toLowerCase().includes(word));
      if (hit) return hit;
    }
    return null;
  };
  return search(products.filter((p) => p.linkedChemID == null)) ?? search(products);
}
