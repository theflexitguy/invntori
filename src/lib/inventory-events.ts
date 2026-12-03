/**
 * Flattening rules from iOS InventoryEventsView: one row per product touched,
 * with a signed delta. Bulk edits carry before/after; receipts and request
 * grants only carry the movement.
 */

export type InventoryEventSource = "bulkEdit" | "purchaseOrder" | "inventoryRequest";

export interface InventoryEventRow {
  key: string;
  at: Date | null;
  source: InventoryEventSource;
  warehouseID: string;
  productID: string;
  productName: string;
  unit: string;
  beforeQty: number | null;
  afterQty: number | null;
  delta: number;
  actorName: string;
  reason: string;
  sourceID: string;
}

type Data = Record<string, unknown>;

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function int(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : null;
}

function firstStr(...values: unknown[]): string {
  for (const v of values) if (typeof v === "string" && v) return v;
  return "";
}

export function eventsFromBulkEdit(id: string, data: Data, at: Date | null): InventoryEventRow[] {
  const changes = (data.changes ?? {}) as Record<string, Data>;
  const actorName = firstStr(data.createdByName, data.submittedByName, data.actorName);
  return Object.entries(changes).map(([key, c]) => {
    const before = int(c.originalQuantity) ?? 0;
    const after = int(c.newQuantity) ?? before;
    return {
      key: `bulk-${id}-${key}`,
      at,
      source: "bulkEdit",
      warehouseID: str(data.warehouseID),
      productID: str(c.productID) || key,
      productName: firstStr(c.name, c.productName),
      unit: str(c.unit),
      beforeQty: before,
      afterQty: after,
      delta: int(c.changeAmount) ?? after - before,
      actorName,
      reason: str(data.notes),
      sourceID: id,
    };
  });
}

/** `lines` resolves receipts that only store `{lineID: qty}` (older iOS writes). */
export function eventsFromReceipt(
  id: string,
  purchaseOrderID: string,
  data: Data,
  at: Date | null,
  lines: Record<string, Data> = {}
): InventoryEventRow[] {
  let items = Array.isArray(data.items) ? (data.items as Data[]) : [];
  if (items.length === 0 && data.lines && typeof data.lines === "object") {
    items = Object.entries(data.lines as Record<string, unknown>).flatMap(([lineID, qty]) => {
      const line = lines[lineID];
      const n = int(qty);
      if (!line || n === null) return [];
      return [{ productID: line.productID, productName: line.productName, unit: line.unit, warehouseID: line.warehouseID, quantity: n }];
    });
  }
  const actorName = firstStr(data.actorName, data.createdByName);
  return items.map((it, i) => ({
    key: `po-${purchaseOrderID}-${id}-${i}`,
    at,
    source: "purchaseOrder",
    warehouseID: str(it.warehouseID),
    productID: str(it.productID),
    productName: str(it.productName),
    unit: str(it.unit),
    beforeQty: null,
    afterQty: null,
    delta: int(it.quantity) ?? int(it.qtyReceived) ?? 0,
    actorName,
    reason: "PO receipt",
    sourceID: purchaseOrderID,
  }));
}

export function eventsFromRequest(id: string, data: Data, at: Date | null): InventoryEventRow[] {
  const items = Array.isArray(data.items) && data.items.length > 0
    ? (data.items as Data[])
    : [...((data.notReturnedItems as Data[] | undefined) ?? []), ...((data.returnedItems as Data[] | undefined) ?? [])];
  const actorName = firstStr(data.completedByName, data.submittedBy);
  return items.map((it, i) => ({
    key: `req-${id}-${i}`,
    at,
    source: "inventoryRequest",
    warehouseID: str(it.warehouseID) || str(data.warehouseID),
    productID: str(it.productID),
    productName: str(it.productName),
    unit: str(it.unit),
    beforeQty: null,
    afterQty: null,
    delta: -(int(it.quantityNotReturned) ?? int(it.quantityReturned) ?? int(it.quantity) ?? 0),
    actorName,
    reason: "Employee request granted",
    sourceID: id,
  }));
}

export function sortEventsNewestFirst(rows: InventoryEventRow[]): InventoryEventRow[] {
  return [...rows].sort((a, b) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0));
}
