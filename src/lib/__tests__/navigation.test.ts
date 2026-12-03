import { describe, expect, it } from "vitest";
import { ADMIN_MENU, MANAGE_MENU, adminMenuFor, homeRouteFor, mainTabsFor, manageMenuFor } from "@/lib/menus";
import { canAccessRoute, capabilityForRoute } from "@/lib/route-access";
import { can } from "@/lib/permissions";
import { admin, employee, manager } from "./fixtures";

describe("main tabs", () => {
  it("matches iOS for each role", () => {
    expect(mainTabsFor(admin)).toEqual(["dashboard", "inventory", "equipment", "requests", "admin"]);
    expect(mainTabsFor(manager)).toEqual(["inventory", "equipment", "requests", "manage"]);
    expect(mainTabsFor(employee)).toEqual(["inventory", "equipment", "requests", "account"]);
    expect(mainTabsFor({ ...admin, isManager: true })).toContain("manage");
  });

  it("sends admins to the dashboard and everyone else to inventory", () => {
    expect(homeRouteFor(admin)).toBe("/dashboard");
    expect(homeRouteFor(manager)).toBe("/inventory");
    expect(homeRouteFor(employee)).toBe("/inventory");
    expect(homeRouteFor(null)).toBe("/inventory");
  });
});

describe("Manage tab", () => {
  it("lists only the rows the manager's keys unlock", () => {
    const menu = manageMenuFor(manager);
    expect(menu.map((s) => s.label)).toEqual(["Admin Actions", "Inventory Actions", "Purchase Orders", "Reports"]);
    expect(menu.flatMap((s) => s.items.map((i) => i.label))).toEqual([
      "Manage Products",
      "Bulk Edit Inventory",
      "Receive Purchase Orders",
      "Manual Adjustment History",
    ]);
  });

  it("is empty for a manager with no keys, so the page shows No access configured", () => {
    expect(manageMenuFor({ ...manager, managePermissions: [] })).toEqual([]);
  });

  it("never links to a route the same user cannot open", () => {
    const everyKey = { ...manager, managePermissions: MANAGE_MENU.flatMap((s) => s.items.map((i) => i.permission)) };
    for (const item of manageMenuFor(everyKey).flatMap((s) => s.items)) {
      expect(canAccessRoute(everyKey, item.href), item.href).toBe(true);
    }
  });
});

describe("Admin tab", () => {
  it("shows every iOS section to admins and nothing to others", () => {
    expect(adminMenuFor(admin).map((s) => s.label)).toEqual([
      "Admin Actions",
      "Inventory Actions",
      "Purchase Orders",
      "Fleet & Equipment",
      "Reports",
      "FieldRoutes",
      "Settings",
    ]);
    expect(adminMenuFor(manager)).toEqual([]);
    expect(adminMenuFor(employee)).toEqual([]);
  });

  it("links only to routes an admin can open", () => {
    for (const item of ADMIN_MENU.flatMap((s) => s.items)) {
      expect(canAccessRoute(admin, item.href), item.href).toBe(true);
      expect(can(admin, item.capability)).toBe(true);
    }
  });
});

describe("route guard", () => {
  const cases: [string, boolean, boolean, boolean][] = [
    // path, admin, manager, employee
    ["/inventory", true, true, true],
    ["/equipment", true, true, true],
    ["/equipment/abc", true, true, true],
    ["/requests", true, true, true],
    ["/chat", true, true, true],
    ["/settings/notifications", true, true, true],
    ["/dashboard", true, false, false],
    ["/manage", false, true, false],
    ["/admin", true, false, false],
    ["/admin/products", true, true, false],
    ["/admin/bulk-edit", true, true, false],
    ["/admin/bulk-edit-history", true, true, false],
    ["/admin/requests", true, false, false],
    ["/orders", true, false, false],
    ["/orders/new", true, false, false],
    ["/orders/receive", true, true, false],
    ["/orders/receive/po-1", true, true, false],
    ["/orders/po-1", true, false, false],
    ["/orders/po-1/edit", true, false, false],
    ["/employees", true, false, false],
    ["/fleet", true, false, false],
    ["/admin/offices", true, false, false],
    ["/admin/fieldroutes/chemicals", true, false, false],
    ["/admin/settings", true, false, false],
    ["/admin/bulk-upload", true, false, false],
    ["/admin/something-new", true, false, false],
    ["/totally-unknown", true, false, false],
  ];

  it.each(cases)("%s → admin %s, manager %s, employee %s", (path, a, m, e) => {
    expect(canAccessRoute(admin, path)).toBe(a);
    expect(canAccessRoute(manager, path)).toBe(m);
    expect(canAccessRoute(employee, path)).toBe(e);
  });

  it("ignores trailing slashes", () => {
    expect(capabilityForRoute("/admin/")).toBe("tab.admin");
    expect(capabilityForRoute("/orders/receive/")).toBe("purchaseOrders.receive");
  });
});
