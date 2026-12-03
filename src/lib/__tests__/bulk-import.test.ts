import { describe, it, expect } from "vitest";
import {
  importedEmployeeDoc,
  planInventoryImport,
  randomPassword,
  validateEmployeeRows,
  type EmployeeImportRow,
  type InventoryImportRow,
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
