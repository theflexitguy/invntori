import { describe, expect, it } from "vitest";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  employeeUpdate,
  isOwnRecord,
  LEGACY_PERMISSIONS_FIELD,
  newEmployeeDoc,
  readNotificationPreferences,
  selfEditViolation,
  sessionFromEmployee,
  type EmployeeForm,
} from "@/lib/employee-records";
import { can, parseManagePermissions } from "@/lib/permissions";
import { admin, manager } from "./fixtures";

const hrManager = { ...manager, managePermissions: ["manageEmployees"] };

const form = (overrides: Partial<EmployeeForm> = {}): EmployeeForm => ({
  name: "  Dana Field ",
  email: " Dana@Example.com ",
  isAdmin: false,
  isManager: true,
  managePermissions: ["viewPendingRequests", "viewPendingRequests"],
  officeIDs: ["office-a"],
  customFields: { " Truck ": " 12 ", "": "ignored" },
  fieldroutesEmployeeID: 42,
  ...overrides,
});

describe("newEmployeeDoc", () => {
  it("writes the same shape as iOS AddEmployeeView", () => {
    expect(newEmployeeDoc(form(), admin, { uid: "u1", companyID: "c1" })).toEqual({
      name: "Dana Field",
      email: "dana@example.com",
      isAdmin: false,
      isManager: true,
      companyID: "c1",
      fcmToken: "",
      uid: "u1",
      notificationPreferences: DEFAULT_NOTIFICATION_PREFERENCES,
      role: "manager",
      managePermissions: ["viewPendingRequests"],
      officeIDs: ["office-a"],
      customFields: { Truck: "12" },
      fieldroutesEmployeeID: 42,
    });
  });

  it("drops permissions for non-managers and the FieldRoutes link for non-admin editors", () => {
    const doc = newEmployeeDoc(form({ isManager: false }), hrManager, { uid: "u1", companyID: "c1" });
    expect(doc).not.toHaveProperty("managePermissions");
    expect(doc).not.toHaveProperty("fieldroutesEmployeeID");
    expect(doc.role).toBe("employee");
  });

  it("does not let a manager create an admin", () => {
    const doc = newEmployeeDoc(form({ isAdmin: true }), hrManager, { uid: "u1", companyID: "c1" });
    expect(doc.isAdmin).toBe(false);
  });
});

describe("employeeUpdate", () => {
  it("removes managePermissions when the employee is no longer a manager", () => {
    const { data, remove } = employeeUpdate(form({ isManager: false }), admin, { isAdmin: false });
    expect(data).not.toHaveProperty("managePermissions");
    expect(remove).toContain("managePermissions");
  });

  it("demoting a legacy manager clears managerPermissions too, so access is actually revoked", () => {
    const stored: Record<string, unknown> = { isManager: true, managerPermissions: ["manageEmployees", "bulkEditInventory"] };
    expect(parseManagePermissions(stored)).toContain("manageEmployees");

    const { data, remove } = employeeUpdate(form({ isManager: false }), admin, { isAdmin: false });
    expect(remove).toEqual(expect.arrayContaining(["managePermissions", LEGACY_PERMISSIONS_FIELD]));

    const after: Record<string, unknown> = { ...stored, ...data };
    for (const field of remove) delete after[field];
    expect(parseManagePermissions(after)).toEqual([]);
    const subject = { ...manager, isManager: after.isManager === true, managePermissions: parseManagePermissions(after) };
    expect(can(subject, "employees.manage")).toBe(false);
    expect(can(subject, "inventory.bulkEdit")).toBe(false);
    expect(can(subject, "tab.manage")).toBe(false);
  });

  it("does not delete the legacy field while the employee stays a manager", () => {
    const { remove } = employeeUpdate(form({ isManager: true, managePermissions: ["manageEmployees"] }), admin, { isAdmin: false });
    expect(remove).not.toContain(LEGACY_PERMISSIONS_FIELD);
  });

  it("keeps the current admin flag when a manager edits", () => {
    expect(employeeUpdate(form({ isAdmin: true }), hrManager, { isAdmin: false }).data.isAdmin).toBe(false);
    expect(employeeUpdate(form({ isAdmin: false }), hrManager, { isAdmin: true }).data.isAdmin).toBe(true);
  });

  it("makes Admin and Manager exclusive", () => {
    const { data, remove } = employeeUpdate(form({ isAdmin: true, isManager: true }), admin, { isAdmin: false });
    expect(data).toMatchObject({ isAdmin: true, isManager: false, role: "admin" });
    expect(remove).toContain("managePermissions");
  });

  it("only admins touch the FieldRoutes link", () => {
    expect(employeeUpdate(form({ fieldroutesEmployeeID: null }), admin, {}).remove).toContain("fieldroutesEmployeeID");
    const byManager = employeeUpdate(form({ fieldroutesEmployeeID: null }), hrManager, {});
    expect(byManager.remove).not.toContain("fieldroutesEmployeeID");
    expect(byManager.data).not.toHaveProperty("fieldroutesEmployeeID");
  });
});

describe("self-edit by non-admins", () => {
  const stored = { isManager: true, managePermissions: ["manageEmployees"] };
  const self = { ...hrManager, uid: "m1" };

  it("recognises the editor's own record by doc ID, uid field or session doc ID", () => {
    expect(isOwnRecord(self, "m1", {})).toBe(true);
    expect(isOwnRecord(self, "legacy-doc", { uid: "m1" })).toBe(true);
    expect(isOwnRecord({ uid: "m1", employeeDocID: "legacy-doc" }, "legacy-doc", {})).toBe(true);
    expect(isOwnRecord(self, "other", { uid: "other" })).toBe(false);
  });

  it("refuses a manager granting themselves a permission", () => {
    const grant = form({ isManager: true, managePermissions: ["manageEmployees", "deleteEmployees"] });
    expect(selfEditViolation(self, stored, grant, true)).toMatch(/your own permissions/);
  });

  it("refuses a manager dropping or swapping their own permissions or role", () => {
    expect(selfEditViolation(self, stored, form({ isManager: true, managePermissions: [] }), true)).toMatch(/permissions/);
    expect(selfEditViolation(self, stored, form({ isManager: false, managePermissions: [] }), true)).toMatch(/Manager role/);
  });

  it("reads legacy managerPermissions when comparing", () => {
    const legacy = { isManager: true, managerPermissions: ["manageEmployees"] };
    expect(selfEditViolation(self, legacy, form({ isManager: true, managePermissions: ["manageEmployees"] }), true)).toBeNull();
  });

  it("allows an unchanged role, an edit of someone else, and any admin edit", () => {
    const same = form({ isManager: true, managePermissions: ["manageEmployees"] });
    expect(selfEditViolation(self, stored, same, true)).toBeNull();
    expect(selfEditViolation(self, stored, form({ isManager: true, managePermissions: ["manageFleet"] }), false)).toBeNull();
    expect(selfEditViolation(admin, { isAdmin: true }, form({ isAdmin: true }), true)).toBeNull();
  });

  it("leaves role and permission fields untouched when a non-admin saves their own record", () => {
    const { data, remove } = employeeUpdate(form({ name: "New Name", isManager: false }), self, { isAdmin: false }, { ownRecord: true });
    expect(data.name).toBe("New Name");
    for (const field of ["isAdmin", "isManager", "role", "managePermissions"]) expect(data).not.toHaveProperty(field);
    expect(remove).not.toContain("managePermissions");
    expect(remove).not.toContain(LEGACY_PERMISSIONS_FIELD);
  });

  it("still lets an admin edit their own role fields", () => {
    const { data } = employeeUpdate(form({ isAdmin: true }), admin, { isAdmin: true }, { ownRecord: true });
    expect(data).toMatchObject({ isAdmin: true, role: "admin" });
  });
});

describe("sessionFromEmployee", () => {
  it("reads role, permissions, offices and active state", () => {
    const s = sessionFromEmployee("u1", {
      Name: "Legacy Name",
      isAdmin: false,
      isManager: true,
      isActive: false,
      managePermissions: { manageFleet: true },
      officeIDs: ["a", 3],
    });
    expect(s).toMatchObject({
      uid: "u1",
      name: "Legacy Name",
      isManager: true,
      isActive: false,
      managePermissions: ["manageFleet"],
      officeIDs: ["a"],
    });
  });

  it("treats a missing isActive as active", () => {
    expect(sessionFromEmployee("u1", {}).isActive).toBe(true);
  });
});

describe("readNotificationPreferences", () => {
  it("defaults every toggle to on and honours stored booleans", () => {
    expect(readNotificationPreferences(undefined)).toEqual(DEFAULT_NOTIFICATION_PREFERENCES);
    expect(readNotificationPreferences({ lowStock: false, purchaseOrders: "no" })).toMatchObject({
      lowStock: false,
      purchaseOrders: true,
    });
  });
});
