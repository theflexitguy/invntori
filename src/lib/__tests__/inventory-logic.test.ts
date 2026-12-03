import { describe, expect, it } from "vitest";
import {
  applyBulkAction,
  assignUnitCosts,
  purchaseOrderTotal,
  autoMatchChemical,
  computeValuation,
  isOpenPO,
  normalizePOStatus,
  planBulkEdit,
  planReceipt,
  planRequestCompletion,
  planRequestSubmission,
  receiveAllQuantities,
  wasPreDeducted,
  type POLine,
} from "@/lib/inventory-logic";
import { linkedFieldRoutesIDs, runFieldRoutesAudit } from "@/lib/fieldroutes-audit";

describe("planRequestSubmission", () => {
  it("clamps to stock on hand, drops empty lines and pre-deducts", () => {
    const plan = planRequestSubmission(
      "wh1",
      [
        { productID: "a", productName: "A", unit: "oz", quantity: 5 },
        { productID: "b", productName: "B", quantity: 10 },
        { productID: "c", productName: "C", quantity: 0 },
      ],
      { a: 8, b: 3, c: 4 }
    );
    expect(plan.items).toEqual([
      { productID: "a", productName: "A", quantity: 5, unit: "oz", warehouseID: "wh1" },
      { productID: "b", productName: "B", quantity: 3, unit: "", warehouseID: "wh1" },
    ]);
    expect(plan.newQuantities).toEqual([
      { productID: "a", quantity: 3 },
      { productID: "b", quantity: 0 },
    ]);
  });

  it("merges a product listed twice: two lines of 8 with 10 on hand request 8 and leave 2", () => {
    const plan = planRequestSubmission(
      "wh1",
      [
        { productID: "a", productName: "A", quantity: 8 },
        { productID: "a", productName: "A", quantity: 8 },
      ],
      { a: 10 }
    );
    expect(plan.items).toEqual([{ productID: "a", productName: "A", quantity: 10, unit: "", warehouseID: "wh1" }]);
    expect(plan.newQuantities).toEqual([{ productID: "a", quantity: 0 }]);
  });

  it("merges duplicates when stock covers the total", () => {
    const plan = planRequestSubmission(
      "wh1",
      [
        { productID: "a", productName: "A", quantity: 3 },
        { productID: "b", productName: "B", quantity: 1 },
        { productID: "a", productName: "A", quantity: 4 },
      ],
      { a: 10, b: 5 }
    );
    expect(plan.items.map((i) => [i.productID, i.quantity])).toEqual([["a", 7], ["b", 1]]);
    expect(plan.newQuantities).toEqual([{ productID: "a", quantity: 3 }, { productID: "b", quantity: 4 }]);
  });

  it("recorded quantity always equals the stock removed", () => {
    const plan = planRequestSubmission(
      "wh1",
      [{ productID: "a", productName: "A", quantity: 8 }, { productID: "a", productName: "A", quantity: 8 }],
      { a: 10 }
    );
    const requested = plan.items.reduce((n, i) => n + i.quantity, 0);
    expect(10 - plan.newQuantities[0].quantity).toBe(requested);
  });
});

describe("planRequestCompletion", () => {
  const request = {
    warehouseID: "wh1",
    items: [
      { productID: "a", productName: "A", quantity: 5, unit: "oz" },
      { productID: "b", productName: "B", quantity: 2, unit: "gal", warehouseID: "wh2" },
    ],
  };

  it("adds returns back for iOS-style pre-deducted requests", () => {
    const plan = planRequestCompletion({ ...request, inventoryPreDeducted: true }, { a: 2, b: 9 });
    expect(plan.returnedItems).toEqual([
      { productID: "a", productName: "A", unit: "oz", warehouseID: "wh1", quantityReturned: 2 },
      { productID: "b", productName: "B", unit: "gal", warehouseID: "wh2", quantityReturned: 2 },
    ]);
    expect(plan.notReturnedItems).toEqual([
      { productID: "a", productName: "A", unit: "oz", warehouseID: "wh1", quantityNotReturned: 3 },
    ]);
    expect(plan.deltas).toEqual([
      { warehouseID: "wh1", productID: "a", delta: 2 },
      { warehouseID: "wh2", productID: "b", delta: 2 },
    ]);
  });

  it("treats a missing inventoryPreDeducted field (older web requests) as never deducted", () => {
    const none = planRequestCompletion(request, {});
    expect(none.deltas).toEqual([
      { warehouseID: "wh1", productID: "a", delta: -5 },
      { warehouseID: "wh2", productID: "b", delta: -2 },
    ]);
    const withReturn = planRequestCompletion(request, { a: 5, b: 2 });
    expect(withReturn.deltas).toEqual([]);
    expect(wasPreDeducted({ ...request, inventoryPreDeducted: undefined })).toBe(false);
    expect(wasPreDeducted({ inventoryPreDeducted: true })).toBe(true);
  });

  it("credits a return once when an older request lists a product twice", () => {
    const dup = {
      warehouseID: "wh1",
      inventoryPreDeducted: true,
      items: [
        { productID: "a", productName: "A", quantity: 8 },
        { productID: "a", productName: "A", quantity: 8 },
      ],
    };
    const plan = planRequestCompletion(dup, { a: 16 });
    expect(plan.deltas).toEqual([{ warehouseID: "wh1", productID: "a", delta: 16 }]);
    expect(plan.returnedItems).toHaveLength(1);
    expect(planRequestCompletion(dup, { a: 100 }).deltas).toEqual([{ warehouseID: "wh1", productID: "a", delta: 16 }]);
  });

  it("takes out only what was kept for legacy web requests that never deducted", () => {
    const plan = planRequestCompletion({ ...request, inventoryPreDeducted: false }, { a: 2 });
    expect(plan.deltas).toEqual([
      { warehouseID: "wh1", productID: "a", delta: -3 },
      { warehouseID: "wh2", productID: "b", delta: -2 },
    ]);
  });
});

describe("purchase orders", () => {
  const lines: POLine[] = [
    { id: "l1", productID: "a", productName: "A", unit: "oz", qtyOrdered: 10, qtyReceived: 4 },
    { id: "l2", productID: "b", productName: "B", unit: "gal", qtyOrdered: 3, qtyReceived: 0 },
  ];

  it("normalises legacy statuses", () => {
    expect(normalizePOStatus("Closed")).toBe("Completed");
    expect(normalizePOStatus("Partial")).toBe("PartiallyReceived");
    expect(normalizePOStatus(undefined)).toBe("Pending");
    expect(isOpenPO("PartiallyReceived")).toBe(true);
    expect(isOpenPO("Cancelled")).toBe(false);
  });

  it("receives a partial shipment into the order's warehouse", () => {
    const plan = planReceipt("wh1", lines, { l1: 99, l2: 1 });
    expect(plan.statusAfter).toBe("PartiallyReceived");
    expect(plan.lineIncrements).toEqual([
      { lineID: "l1", qty: 6 },
      { lineID: "l2", qty: 1 },
    ]);
    expect(plan.receipt).toMatchObject({ type: "Partial", statusAfter: "PartiallyReceived", lines: { l1: 6, l2: 1 } });
    expect(plan.deltas).toEqual([
      { warehouseID: "wh1", productID: "a", delta: 6 },
      { warehouseID: "wh1", productID: "b", delta: 1 },
    ]);
  });

  it("completes when everything remaining arrives", () => {
    const plan = planReceipt("wh1", lines, receiveAllQuantities(lines));
    expect(plan.statusAfter).toBe("Completed");
    expect(plan.receipt.type).toBe("Completed");
  });

  it("reports when there is nothing to receive", () => {
    expect(planReceipt("wh1", lines, {}).hasChanges).toBe(false);
  });
});

describe("bulk edit", () => {
  it("applies Add, Subtract and Set without clamping", () => {
    expect(applyBulkAction(5, "Add", 3)).toBe(8);
    expect(applyBulkAction(5, "Subtract", 8)).toBe(-3);
    expect(applyBulkAction(5, "Set", 2)).toBe(2);
  });

  it("logs the iOS change shape", () => {
    const plan = planBulkEdit([
      { productID: "a", name: "A", unit: "oz", category: "Chem", originalQuantity: 5, action: "Subtract", amount: 2 },
    ]);
    expect(plan.writes).toEqual([{ productID: "a", data: { name: "A", quantity: 3, unit: "oz", category: "Chem" } }]);
    expect(plan.changes.a).toEqual({
      productID: "a",
      name: "A",
      unit: "oz",
      originalQuantity: 5,
      newQuantity: 3,
      changeAmount: -2,
      action: "Subtract",
    });
  });
});

describe("computeValuation", () => {
  it("totals stock × unit cost across warehouses", () => {
    const v = computeValuation(
      [
        { id: "w1", name: "Main", inventory: [{ productID: "a", name: "A", quantity: 2 }, { productID: "b", name: "B", quantity: 1 }] },
        { id: "w2", name: "Truck", inventory: [{ productID: "a", name: "A", quantity: 3 }] },
      ],
      { a: 10 }
    );
    expect(v.totalValue).toBe(50);
    expect(v.totalQuantity).toBe(6);
    expect(v.unvaluedCount).toBe(1);
    expect(v.items[0]).toMatchObject({ productID: "a", totalQuantity: 5, totalValue: 50 });
  });
});

describe("autoMatchChemical", () => {
  const products = [
    { id: "1", name: "Bifenthrin 7.9%", linkedChemID: 5 },
    { id: "2", name: "Bifenthrin Granules" },
    { id: "3", name: "Termidor SC" },
  ];
  it("prefers unlinked products and falls back to word matches", () => {
    expect(autoMatchChemical("Termidor SC", products)?.id).toBe("3");
    expect(autoMatchChemical("bifenthrin", products)?.id).toBe("2");
    expect(autoMatchChemical("Generic Termidor", products)?.id).toBe("3");
    expect(autoMatchChemical("xyz", products)).toBeNull();
  });
});

describe("runFieldRoutesAudit", () => {
  const base = {
    appointments: [
      { appointmentID: 1, dateKey: "2026-01-01", serviceTypeID: 10, servicedBy: 100 },
      { appointmentID: 2, dateKey: "2026-01-01", serviceTypeID: 10, servicedBy: 200 },
    ],
    chemicalUse: [
      { appointmentID: 1, chemicalID: 7, amount: 4 },
      { appointmentID: 2, chemicalID: 7, amount: 2 },
    ],
    chemicals: [{ chemicalID: 7, name: "Bifen", inventoryUnit: "oz" }],
    serviceTypes: [{ serviceTypeID: 10, description: "Quarterly" }],
  };

  it("builds company-wide analytics", () => {
    const r = runFieldRoutesAudit({ ...base, employeeFRIDs: [] });
    expect(r.totalJobCount).toBe(2);
    expect(r.chemicalTotals).toEqual([{ chemicalID: 7, chemicalName: "Bifen", unit: "oz", totalUsed: 6, avgPerJob: 3 }]);
  });

  it("compares an employee's reported use with what they took from inventory", () => {
    const r = runFieldRoutesAudit({
      ...base,
      employeeFRIDs: [100],
      comparison: {
        employeeUID: "u1",
        products: [{ id: "p7", data: { fieldroutesChemicalID: 7 } }],
        requests: [{ submittedByUID: "u1", status: "Completed", items: [{ productID: "p7", quantity: 5 }] }],
        bulkEdits: [{ createdByUID: "u1", changes: { p7: { productID: "p7", changeAmount: -2 } } }],
      },
    });
    expect(r.totalJobCount).toBe(1);
    expect(r.comparison?.totals).toEqual([
      { chemicalID: 7, chemicalName: "Bifen", unit: "oz", totalReported: 4, totalTaken: 7, delta: 3 },
    ]);
    expect(r.comparison?.benchmark[0]).toMatchObject({ expectedUsed: 3, takenFromInventory: 7 });
  });

  it("reads linked FieldRoutes IDs", () => {
    expect(linkedFieldRoutesIDs({ fieldroutesEmployeeIDs: [1, 2] })).toEqual([1, 2]);
    expect(linkedFieldRoutesIDs({ fieldroutesEmployeeID: 9 })).toEqual([9]);
    expect(linkedFieldRoutesIDs({})).toEqual([]);
  });
});

describe("purchase order prices on edit", () => {
  it("loads saved unit costs from the header items onto matching lines", () => {
    const header = [
      { productID: "a", quantity: 2, unitCost: 3.5 },
      { productID: "b", quantity: 1 },
      { productID: "a", quantity: 1, unitCost: 4 },
    ];
    expect(assignUnitCosts(header, [{ productID: "a" }, { productID: "b" }, { productID: "a" }, { productID: "z" }])).toEqual([
      3.5,
      undefined,
      4,
      undefined,
    ]);
    expect(assignUnitCosts(undefined, [{ productID: "a" }])).toEqual([undefined]);
  });

  it("recomputes the header total from priced items", () => {
    expect(purchaseOrderTotal([{ quantity: 2, unitCost: 3.5 }, { quantity: 4 }, { quantity: 1, unitCost: 4 }])).toBe(11);
    expect(purchaseOrderTotal([{ quantity: 2 }])).toBe(0);
  });
});
