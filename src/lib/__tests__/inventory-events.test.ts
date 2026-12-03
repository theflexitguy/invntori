import { describe, expect, it } from "vitest";
import { eventsFromBulkEdit, eventsFromReceipt, eventsFromRequest, sortEventsNewestFirst } from "@/lib/inventory-events";

const at = new Date("2026-11-01T12:00:00Z");

describe("inventory events", () => {
  it("flattens a bulk edit into one row per product with signed deltas", () => {
    const rows = eventsFromBulkEdit(
      "e1",
      {
        warehouseID: "w1",
        createdByName: "Jalen",
        notes: "Cycle count",
        changes: {
          p1: { productID: "p1", name: "Bait", unit: "box", originalQuantity: 10, newQuantity: 4, changeAmount: -6, action: "Subtract" },
          p2: { productID: "p2", name: "Gel", unit: "tube", originalQuantity: 2, newQuantity: 5 },
        },
      },
      at
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ source: "bulkEdit", productID: "p1", delta: -6, beforeQty: 10, afterQty: 4, actorName: "Jalen", reason: "Cycle count" });
    expect(rows[1]).toMatchObject({ productID: "p2", delta: 3 });
  });

  it("uses receipt items, or resolves legacy line maps through the PO lines", () => {
    const withItems = eventsFromReceipt("r1", "po1", { actorName: "Sam", items: [{ productID: "p1", productName: "Bait", quantity: 7, warehouseID: "w1" }] }, at);
    expect(withItems[0]).toMatchObject({ source: "purchaseOrder", delta: 7, warehouseID: "w1", sourceID: "po1", reason: "PO receipt" });

    const legacy = eventsFromReceipt("r2", "po1", { lines: { L1: 3, L2: 1 } }, at, {
      L1: { productID: "p1", productName: "Bait", unit: "box", warehouseID: "w1" },
    });
    expect(legacy).toHaveLength(1);
    expect(legacy[0]).toMatchObject({ productID: "p1", delta: 3 });

    expect(eventsFromReceipt("r3", "po1", { type: "Cancelled", lines: {}, items: [] }, at)).toEqual([]);
  });

  it("treats granted requests as stock removed", () => {
    const rows = eventsFromRequest("q1", { warehouseID: "w1", completedByName: "Ana", items: [{ productID: "p1", productName: "Bait", quantity: 2 }] }, at);
    expect(rows[0]).toMatchObject({ source: "inventoryRequest", delta: -2, warehouseID: "w1", actorName: "Ana" });
  });

  it("sorts newest first", () => {
    const older = eventsFromRequest("a", { items: [{ quantity: 1 }] }, new Date("2026-01-01"));
    const newer = eventsFromRequest("b", { items: [{ quantity: 1 }] }, new Date("2026-02-01"));
    expect(sortEventsNewestFirst([...older, ...newer]).map((r) => r.sourceID)).toEqual(["b", "a"]);
  });
});
