import { describe, it, expect } from "vitest";
import {
  importedEmployeeDoc,
  inventoryImportFingerprint,
  inventoryImportWrites,
  packBatches,
  planInventoryImport,
  randomPassword,
  readImportIDs,
  resolveInventoryImportRun,
  validateEmployeeRows,
  type EmployeeImportRow,
  type InventoryImportRow,
  type PlannedWrite,
} from "@/lib/bulk-import";

const admin = { uid: "a", isAdmin: true, isManager: false, managePermissions: [] };
const manager = { uid: "m", isAdmin: false, isManager: true, managePermissions: [] };

const emp = (over: Partial<EmployeeImportRow> = {}): EmployeeImportRow => ({
  name: "Ann", email: "ann@x.com", role: "employee", customFields: {}, ...over,
});

describe("employee import", () => {
  it("persists the auth uid on the imported record", () => {
    const data = importedEmployeeDoc(emp({ role: "manager" }), admin, { uid: "uid-1", companyID: "co" }, "ts");
    expect(data.uid).toBe("uid-1");
    expect(data.companyID).toBe("co");
    expect(data.isManager).toBe(true);
    expect(data.inviteStatus).toBe("pending");
    expect(data.email).toBe("ann@x.com");
  });

  it("does not let a non-admin import admins", () => {
    const [row] = validateEmployeeRows([emp({ role: "admin" })], manager, []);
    expect(row.error).toMatch(/admins/);
  });

  it("flags existing and repeated emails", () => {
    const rows = validateEmployeeRows(
      [emp({ email: "A@x.com" }), emp({ email: "b@x.com" }), emp({ email: "B@x.com" })],
      admin,
      ["a@x.com"]
    );
    expect(rows.map((r) => r.error)).toEqual([
      "an employee with this email already exists",
      undefined,
      "email appears more than once in this file",
    ]);
  });

  it("generates long random passwords from the supplied bytes", () => {
    const pw = randomPassword((n) => Uint8Array.from({ length: n }, (_, i) => i * 7));
    expect(pw).toHaveLength(24);
  });
});

const inv = (over: Partial<InventoryImportRow> = {}): InventoryImportRow => ({
  name: "Widget", category: "Parts", quantity: 5, unit: "ea", reorderThreshold: 2, customFields: {}, ...over,
});

describe("inventory import", () => {
  const ids = () => { let n = 0; return () => `new-${++n}`; };

  it("creates a catalog product and keys the stock by its id", () => {
    const plan = planInventoryImport([inv()], [], ids());
    expect(plan.newProducts).toHaveLength(1);
    expect(plan.newProducts[0].id).toBe("new-1");
    expect(plan.newProducts[0].data).toMatchObject({ name: "Widget", reorderThreshold: 2, isRetired: false });
    expect(plan.stock).toEqual([
      { productID: "new-1", name: "Widget", category: "Parts", unit: "ea", quantity: 5, details: {} },
    ]);
  });

  it("reuses an existing product by case-insensitive name", () => {
    const plan = planInventoryImport([inv({ name: " widget " })], [{ id: "p9", name: "Widget" }], ids());
    expect(plan.newProducts).toEqual([]);
    expect(plan.stock[0]).toMatchObject({ productID: "p9", name: "Widget", quantity: 5 });
  });

  it("sums rows for the same product and skips invalid rows", () => {
    const plan = planInventoryImport(
      [inv({ quantity: 3 }), inv({ name: "WIDGET", quantity: 4 }), inv({ name: "Bad", error: "x" })],
      [],
      ids()
    );
    expect(plan.newProducts).toHaveLength(1);
    expect(plan.stock).toHaveLength(1);
    expect(plan.stock[0].quantity).toBe(7);
  });
});

describe("inventory import reruns", () => {
  type Doc = Record<string, unknown>;
  const sentinels = {
    increment: (n: number) => ({ $inc: n }),
    addImportID: (id: string) => ({ $union: id }),
    now: () => "now",
  };

  /** Applies planned writes the way Firestore set / set-merge with increment and arrayUnion would. */
  function apply(store: Map<string, Doc>, writes: PlannedWrite[]) {
    for (const w of writes) {
      const key = w.path.join("/");
      const next: Doc = w.merge ? { ...(store.get(key) ?? {}) } : {};
      for (const [field, value] of Object.entries(w.data)) {
        const v = value as { $inc?: number; $union?: string };
        if (v && typeof v === "object" && "$inc" in v) next[field] = Number(next[field] ?? 0) + v.$inc!;
        else if (v && typeof v === "object" && "$union" in v) {
          const prev = Array.isArray(next[field]) ? (next[field] as string[]) : [];
          next[field] = prev.includes(v.$union!) ? prev : [...prev, v.$union!];
        } else next[field] = value;
      }
      store.set(key, next);
    }
  }

  const WH = "wh1";
  const rows = [
    inv({ name: "Widget", quantity: 5 }),
    inv({ name: "Gadget", quantity: 3 }),
    inv({ name: "Sprocket", quantity: 7 }),
    inv({ name: "Gizmo", quantity: 2 }),
  ];

  /** One upload attempt against `store`; `failAfter` batches commit before the next one throws. */
  async function upload(store: Map<string, Doc>, opts: { again?: boolean; failAfter?: number } = {}) {
    let n = 0;
    const catalog = [...store.entries()]
      .filter(([k]) => /^products\/[^/]+$/.test(k))
      .map(([k, d]) => ({ id: k.split("/")[1], name: String(d.name) }));
    const plan = planInventoryImport(rows, catalog, () => `new-${store.size}-${++n}`);
    const applied = new Map(
      [...store.entries()]
        .filter(([k]) => k.startsWith(`warehouses/${WH}/inventory/`))
        .map(([k, d]) => [k.split("/")[3], readImportIDs(d)])
    );
    const run = resolveInventoryImportRun(await inventoryImportFingerprint(WH, rows), plan, applied, opts.again);
    const batches = packBatches(inventoryImportWrites(plan, run, { warehouseID: WH, allWarehouseIDs: [WH, "wh2"] }, sentinels), 3);
    for (const [i, batch] of batches.entries()) {
      if (opts.failAfter !== undefined && i >= opts.failAfter) throw Object.assign(new Error("network"), { run });
      apply(store, batch);
    }
    return run;
  }

  const stockByName = (store: Map<string, Doc>) =>
    Object.fromEntries(
      [...store.entries()].filter(([k]) => k.startsWith(`warehouses/${WH}/inventory/`)).map(([, d]) => [d.name, d.quantity])
    );

  const seeded = () =>
    new Map<string, Doc>([
      ["products/p1", { name: "Widget" }],
      [`warehouses/${WH}/inventory/p1`, { name: "Widget", quantity: 10 }],
    ]);

  it("a rerun after a mid-import failure adds each row exactly once", async () => {
    const store = seeded();
    await expect(upload(store, { failAfter: 1 })).rejects.toThrow("network");
    const partial = stockByName(store);
    expect(Object.keys(partial).length).toBeLessThan(4);

    const rerun = await upload(store);
    expect(rerun.skipped.length).toBeGreaterThan(0);
    expect(stockByName(store)).toEqual({ Widget: 15, Gadget: 3, Sprocket: 7, Gizmo: 2 });
    expect([...store.keys()].filter((k) => /^products\//.test(k))).toHaveLength(4);
  });

  it("keeps later adjustments: skipped rows are not overwritten with the CSV quantity", async () => {
    const store = seeded();
    await upload(store);
    store.get(`warehouses/${WH}/inventory/p1`)!.quantity = 1;
    const again = await upload(store);
    expect(again.pending).toEqual([]);
    expect(stockByName(store).Widget).toBe(1);
  });

  it("stocks a new product in every other warehouse in the same batch as the product", async () => {
    const groups = inventoryImportWrites(
      planInventoryImport([inv({ name: "Gadget" })], [], () => "g1"),
      { importID: "imp-x", pending: [{ productID: "g1", name: "Gadget", category: "Parts", unit: "ea", quantity: 5, details: {} }], skipped: [] },
      { warehouseID: WH, allWarehouseIDs: [WH, "wh2", "wh3"] },
      sentinels
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].map((w) => w.path.join("/"))).toEqual([
      "products/g1",
      "warehouses/wh2/inventory/g1",
      "warehouses/wh3/inventory/g1",
      `warehouses/${WH}/inventory/g1`,
    ]);
    expect(packBatches([groups[0], [groups[0][0]]], 4)).toHaveLength(2);
  });

  it("'import again' adds everything once more, and a failed repeat resumes instead of starting a third copy", async () => {
    const store = seeded();
    const first = await upload(store);
    await expect(upload(store, { again: true, failAfter: 1 })).rejects.toThrow("network");
    const resumed = await upload(store);
    expect(resumed.importID).toBe(`${first.importID}.2`);
    expect(stockByName(store)).toEqual({ Widget: 20, Gadget: 6, Sprocket: 14, Gizmo: 4 });
    expect((await upload(store)).pending).toEqual([]);
  });

  it("fingerprints by content and warehouse, not row order", async () => {
    const a = await inventoryImportFingerprint(WH, rows);
    expect(await inventoryImportFingerprint(WH, [...rows].reverse())).toBe(a);
    expect(await inventoryImportFingerprint("wh2", rows)).not.toBe(a);
    expect(await inventoryImportFingerprint(WH, [...rows.slice(1), inv({ name: "Widget", quantity: 6 })])).not.toBe(a);
    expect(await inventoryImportFingerprint(WH, [...rows, inv({ name: "Bad", error: "x" })])).toBe(a);
  });
});
