import { can, hasPermission, type Capability, type ManagePermission, type PermissionSubject } from "@/lib/permissions";

/** Main tabs, in iOS ContentView order. */
export type MainTab = "dashboard" | "inventory" | "equipment" | "requests" | "manage" | "admin" | "account";

/**
 * Dashboard is a tab only for admins; Manage appears for managers or anyone
 * holding a permission; Admin for admins. The web adds Account for plain
 * employees so sign-out stays reachable without the iOS toolbar.
 */
export function mainTabsFor(subject: PermissionSubject): MainTab[] {
  const tabs: MainTab[] = [];
  if (can(subject, "tab.dashboard")) tabs.push("dashboard");
  tabs.push("inventory", "equipment", "requests");
  if (can(subject, "tab.manage")) tabs.push("manage");
  if (can(subject, "tab.admin")) tabs.push("admin");
  if (!can(subject, "tab.manage") && !can(subject, "tab.admin")) tabs.push("account");
  return tabs;
}

/** Where a user lands after sign-in: Dashboard for admins, Inventory for everyone else. */
export function homeRouteFor(subject: PermissionSubject | null | undefined): string {
  return subject && can(subject, "tab.dashboard") ? "/dashboard" : "/inventory";
}

export interface AdminMenuItem {
  href: string;
  label: string;
  capability: Capability;
}

/** The iOS Admin tab, section by section. */
export const ADMIN_MENU: { label: string; items: AdminMenuItem[] }[] = [
  {
    label: "Admin Actions",
    items: [
      { href: "/employees", label: "Manage Employees", capability: "employees.manage" },
      { href: "/admin/offices", label: "Manage Offices", capability: "offices.manage" },
      { href: "/admin/categories", label: "Manage Categories", capability: "categories.manage" },
      { href: "/admin/unit-types", label: "Manage Unit Types", capability: "unitTypes.manage" },
      { href: "/admin/detail-fields", label: "Manage Product Detail Fields", capability: "detailFields.manage" },
      { href: "/admin/warehouses", label: "Manage Warehouses", capability: "warehouses.manage" },
      { href: "/admin/products", label: "Manage Products", capability: "products.manage" },
    ],
  },
  {
    label: "Inventory Actions",
    items: [
      { href: "/admin/bulk-edit", label: "Manual Inventory Adjustment", capability: "inventory.bulkEdit" },
      { href: "/admin/requests", label: "View Pending Requests", capability: "requests.viewPending" },
    ],
  },
  {
    label: "Purchase Orders",
    items: [
      { href: "/orders/new", label: "Create Purchase Orders", capability: "purchaseOrders.create" },
      { href: "/orders/receive", label: "Receive Purchase Orders", capability: "purchaseOrders.receive" },
      { href: "/orders", label: "View Purchase Orders", capability: "purchaseOrders.view" },
    ],
  },
  {
    label: "Fleet & Equipment",
    items: [
      { href: "/equipment", label: "Equipment", capability: "equipment.manage" },
      { href: "/admin/equipment-repairs", label: "Equipment Repairs", capability: "equipmentRepairs.manage" },
      { href: "/fleet", label: "Fleet", capability: "fleet.manage" },
    ],
  },
  {
    label: "Reports",
    items: [
      { href: "/admin/request-history", label: "Inventory Request History", capability: "reports.requestHistory" },
      { href: "/admin/bulk-edit-history", label: "Manual Adjustment History", capability: "reports.bulkEditHistory" },
      { href: "/admin/inventory-events", label: "All Inventory History", capability: "reports.inventoryEvents" },
      { href: "/admin/valuation", label: "Inventory Valuation", capability: "reports.valuation" },
    ],
  },
  {
    label: "FieldRoutes",
    items: [
      { href: "/admin/fieldroutes/audit", label: "Inventory Audit", capability: "fieldRoutes.audit" },
      { href: "/admin/fieldroutes/sync", label: "Sync Status", capability: "fieldRoutes.syncStatus" },
      { href: "/admin/fieldroutes/chemicals", label: "Link Chemicals", capability: "fieldRoutes.linkChemicals" },
    ],
  },
  {
    label: "Settings",
    items: [
      { href: "/settings/notifications", label: "Notification Settings", capability: "notifications.editOwn" },
      { href: "/admin/settings", label: "Company Settings", capability: "company.settings" },
      { href: "/admin/bulk-upload", label: "Bulk Upload", capability: "company.bulkUpload" },
    ],
  },
];

export interface ManageMenuItem {
  href: string;
  label: string;
  permission: ManagePermission;
}

/**
 * The iOS Manage tab. Rows are keyed on the raw permission, exactly like
 * ContentView, so an admin who is also a manager sees only what was granted.
 */
export const MANAGE_MENU: { label: string; items: ManageMenuItem[] }[] = [
  {
    label: "Dashboard",
    items: [{ href: "/dashboard", label: "Dashboard", permission: "viewDashboard" }],
  },
  {
    label: "Admin Actions",
    items: [
      { href: "/employees", label: "Manage Employees", permission: "manageEmployees" },
      { href: "/admin/categories", label: "Manage Categories", permission: "manageCategories" },
      { href: "/admin/unit-types", label: "Manage Unit Types", permission: "manageUnitTypes" },
      { href: "/admin/detail-fields", label: "Manage Product Detail Fields", permission: "manageProductDetailFields" },
      { href: "/admin/warehouses", label: "Manage Warehouses", permission: "manageWarehouses" },
      { href: "/admin/products", label: "Manage Products", permission: "manageProducts" },
      { href: "/equipment", label: "Manage Equipment", permission: "manageEquipment" },
      { href: "/admin/equipment-repairs", label: "Manage Equipment Repairs", permission: "manageEquipmentRepairs" },
      { href: "/fleet", label: "Manage Fleet", permission: "manageFleet" },
    ],
  },
  {
    label: "Inventory Actions",
    items: [
      { href: "/admin/bulk-edit", label: "Bulk Edit Inventory", permission: "bulkEditInventory" },
      { href: "/admin/requests", label: "View Pending Requests", permission: "viewPendingRequests" },
    ],
  },
  {
    label: "Purchase Orders",
    items: [
      { href: "/orders/new", label: "Create Purchase Orders", permission: "createPurchaseOrders" },
      { href: "/orders/receive", label: "Receive Purchase Orders", permission: "receivePurchaseOrders" },
      { href: "/orders", label: "View Purchase Orders", permission: "viewPurchaseOrders" },
    ],
  },
  {
    label: "Reports",
    items: [
      { href: "/admin/request-history", label: "Inventory Request History", permission: "reportInventoryRequestHistory" },
      { href: "/admin/bulk-edit-history", label: "Manual Adjustment History", permission: "reportBulkEditHistory" },
      { href: "/admin/inventory-events", label: "All Inventory History", permission: "reportInventoryEvents" },
      { href: "/admin/valuation", label: "Inventory Valuation", permission: "inventoryValuation" },
    ],
  },
  {
    label: "FieldRoutes",
    items: [
      { href: "/admin/fieldroutes/audit", label: "Inventory Audit", permission: "fieldRoutesAudit" },
      { href: "/admin/fieldroutes/sync", label: "Sync Status", permission: "fieldRoutesSyncStatus" },
    ],
  },
];

export function adminMenuFor(subject: PermissionSubject) {
  if (!can(subject, "tab.admin")) return [];
  return ADMIN_MENU.map((s) => ({ ...s, items: s.items.filter((i) => can(subject, i.capability)) })).filter(
    (s) => s.items.length > 0
  );
}

export function manageMenuFor(subject: PermissionSubject) {
  return MANAGE_MENU.map((s) => ({ ...s, items: s.items.filter((i) => hasPermission(subject, i.permission)) })).filter(
    (s) => s.items.length > 0
  );
}
