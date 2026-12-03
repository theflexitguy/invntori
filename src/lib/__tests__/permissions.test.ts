import { describe, expect, it } from "vitest";
import {
  CAPABILITIES,
  MANAGE_PERMISSIONS,
  can,
  canModifyEmployee,
  canSeeEquipment,
  canSeeWarehouse,
  parseManagePermissions,
  roleFor,
  type Capability,
  type PermissionSubject,
} from "@/lib/permissions";
import { admin, employee, manager } from "./fixtures";

const EVERYONE: Capability[] = [
  "inventory.view",
  "requests.submit",
  "requests.viewOwn",
  "equipment.viewHeld",
  "equipment.reportRepair",
  "notifications.editOwn",
  "assistant.use",
];

/** What the fixture manager (manageProducts, bulkEditInventory, receivePurchaseOrders, reportBulkEditHistory) gets. */
const MANAGER_ALLOWED: Capability[] = [
  ...EVERYONE,
  "tab.manage",
  "products.manage",
  "inventory.bulkEdit",
  "purchaseOrders.receive",
  "purchaseOrders.cancel",
  "reports.bulkEditHistory",
];

describe("permission matrix", () => {
  it("admins can do everything", () => {
    for (const cap of CAPABILITIES) {
      if (cap === "tab.manage") continue;
      expect(can(admin, cap), cap).toBe(true);
    }
  });

  it("a manager gets exactly the capabilities their keys grant", () => {
    for (const cap of CAPABILITIES) {
      expect(can(manager, cap), cap).toBe(MANAGER_ALLOWED.includes(cap));
    }
  });

  it("a regular employee only gets the shared screens", () => {
    for (const cap of CAPABILITIES) {
      expect(can(employee, cap), cap).toBe(EVERYONE.includes(cap));
    }
  });

  it("denies everything when nobody is signed in", () => {
    for (const cap of CAPABILITIES) expect(can(null, cap)).toBe(false);
  });
});

describe("tab gating", () => {
  it("shows Dashboard as a tab only to admins", () => {
    expect(can(admin, "tab.dashboard")).toBe(true);
    expect(can({ ...manager, managePermissions: ["viewDashboard"] }, "tab.dashboard")).toBe(false);
    expect(can(employee, "tab.dashboard")).toBe(false);
  });

  it("opens the Dashboard screen to managers holding viewDashboard", () => {
    expect(can({ ...manager, managePermissions: ["viewDashboard"] }, "dashboard.view")).toBe(true);
    expect(can(manager, "dashboard.view")).toBe(false);
  });

  it("shows Manage for managers with no permissions and for non-managers with leftover keys", () => {
    expect(can({ ...manager, managePermissions: [] }, "tab.manage")).toBe(true);
    expect(can({ ...employee, managePermissions: ["viewPendingRequests"] }, "tab.manage")).toBe(true);
    expect(can(admin, "tab.manage")).toBe(false);
  });
});

describe("rules that differ from a plain key check", () => {
  const withKeys = (...keys: string[]): PermissionSubject => ({ ...employee, isManager: true, managePermissions: keys });

  it("requires manage access before a delete key counts for products and employees", () => {
    expect(can(withKeys("deleteProducts"), "products.delete")).toBe(false);
    expect(can(withKeys("manageProducts", "deleteProducts"), "products.delete")).toBe(true);
    expect(can(withKeys("deleteEmployees"), "employees.delete")).toBe(false);
    expect(can(withKeys("manageEmployees", "deleteEmployees"), "employees.delete")).toBe(true);
  });

  it("puts the Equipment tab into management mode for either equipment key", () => {
    expect(can(withKeys("manageEquipment"), "equipment.manage")).toBe(true);
    expect(can(withKeys("manageEquipmentRepairs"), "equipment.manage")).toBe(true);
    expect(can(withKeys("manageEquipment"), "equipment.delete")).toBe(true);
    expect(can(withKeys("deleteEquipment"), "equipment.delete")).toBe(true);
    expect(can(withKeys("deleteEquipment"), "equipment.manage")).toBe(false);
  });

  it("ties fleet delete to fleet access, so deleteFleet alone does nothing", () => {
    expect(can(withKeys("manageFleet"), "fleet.delete")).toBe(true);
    expect(can(withKeys("deleteFleet"), "fleet.delete")).toBe(false);
    expect(can(withKeys("deleteFleet"), "fleet.manage")).toBe(false);
  });

  it("lets View Purchase Orders create, edit and cancel, and Receive cancel", () => {
    const viewer = withKeys("viewPurchaseOrders");
    expect(can(viewer, "purchaseOrders.create")).toBe(true);
    expect(can(viewer, "purchaseOrders.edit")).toBe(true);
    expect(can(viewer, "purchaseOrders.cancel")).toBe(true);
    expect(can(viewer, "purchaseOrders.receive")).toBe(false);
    const creator = withKeys("createPurchaseOrders");
    expect(can(creator, "purchaseOrders.create")).toBe(true);
    expect(can(creator, "purchaseOrders.view")).toBe(false);
  });

  it("keeps admin-only screens away from managers holding every key", () => {
    const everything = withKeys(...MANAGE_PERMISSIONS.map((p) => p.key));
    for (const cap of [
      "offices.manage",
      "fieldRoutes.linkChemicals",
      "company.settings",
      "company.bulkUpload",
      "employees.grantAdmin",
      "warehouses.create",
      "tab.admin",
      "tab.dashboard",
    ] as const) {
      expect(can(everything, cap), cap).toBe(false);
    }
  });
});

describe("parseManagePermissions", () => {
  it("reads a string array", () => {
    expect(parseManagePermissions({ managePermissions: [" manageProducts ", "viewDashboard"] })).toEqual([
      "manageProducts",
      "viewDashboard",
    ]);
  });

  it("reads index maps and flag maps", () => {
    expect(parseManagePermissions({ managePermissions: { 0: "manageFleet", 1: "manageEquipment" } }).sort()).toEqual([
      "manageEquipment",
      "manageFleet",
    ]);
    expect(
      parseManagePermissions({ managePermissions: { manageFleet: true, manageEquipment: 1, deleteFleet: false } }).sort()
    ).toEqual(["manageEquipment", "manageFleet"]);
  });

  it("falls back to managerPermissions and maps legacy purchase order keys", () => {
    const parsed = parseManagePermissions({
      managerPermissions: ["logPurchaseOrder", "viewPlacedPurchaseOrders", "viewPurchaseOrderHistory"],
    });
    expect(parsed).toEqual(
      expect.arrayContaining(["createPurchaseOrders", "receivePurchaseOrders", "viewPurchaseOrders"])
    );
  });

  it("returns nothing for missing or malformed data", () => {
    expect(parseManagePermissions(undefined)).toEqual([]);
    expect(parseManagePermissions({ managePermissions: "manageFleet" })).toEqual([]);
    expect(parseManagePermissions({ managePermissions: [1, null, ""] })).toEqual([]);
  });
});

describe("visibility", () => {
  it("scopes warehouses to the employee's offices like iOS InventoryService", () => {
    expect(canSeeWarehouse(employee, { officeID: "office-b" })).toBe(true);
    expect(canSeeWarehouse(employee, { officeID: "office-a" })).toBe(false);
    expect(canSeeWarehouse(employee, {})).toBe(true);
    expect(canSeeWarehouse({ ...employee, officeIDs: [] }, { officeID: "office-a" })).toBe(true);
    expect(canSeeWarehouse(admin, { officeID: "office-z" })).toBe(true);
  });

  it("only shows held equipment to non-managers", () => {
    expect(canSeeEquipment(employee, { currentHolderUID: employee.uid })).toBe(true);
    expect(canSeeEquipment(employee, { currentHolderUID: "someone-else" })).toBe(false);
    expect(canSeeEquipment({ ...manager, managePermissions: ["manageEquipment"] }, {})).toBe(true);
  });

  it("derives the role string iOS writes", () => {
    expect(roleFor({ isAdmin: true, isManager: true })).toBe("admin");
    expect(roleFor({ isAdmin: false, isManager: true })).toBe("manager");
    expect(roleFor({ isAdmin: false, isManager: false })).toBe("employee");
  });
});

describe("canModifyEmployee", () => {
  const hr: PermissionSubject = { uid: "hr", isAdmin: false, isManager: true, managePermissions: ["manageEmployees"] };
  it("lets employee managers edit non-admins but not admins", () => {
    expect(canModifyEmployee(hr, { isAdmin: false })).toBe(true);
    expect(canModifyEmployee(hr, { isAdmin: true })).toBe(false);
    expect(canModifyEmployee(admin, { isAdmin: true })).toBe(true);
    expect(canModifyEmployee(employee, { isAdmin: false })).toBe(false);
  });
});
