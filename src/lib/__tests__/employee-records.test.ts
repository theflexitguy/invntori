import { describe, expect, it } from "vitest";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  employeeUpdate,
  newEmployeeDoc,
  readNotificationPreferences,
  sessionFromEmployee,
  type EmployeeForm,
} from "@/lib/employee-records";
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
