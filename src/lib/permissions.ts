/**
 * Role and permission model, matching the iOS app (ContentView,
 * EditEmployeeView, ViewEmployeeDetails). This module has no Firebase or React
 * dependencies so the web UI, the route guard and the MCP server all share the
 * exact same checks.
 */

export const PERMISSION_GROUPS = [
  "Admin Actions",
  "Fleet & Equipment",
  "Inventory Actions",
  "Dashboard",
  "Purchase Orders",
  "Reports",
  "FieldRoutes",
  "Delete Permissions",
] as const;

export type PermissionGroup = (typeof PERMISSION_GROUPS)[number];

/** Manager permission keys, in the order and wording of the iOS Manage Permissions sheet. */
export const MANAGE_PERMISSIONS = [
  { key: "manageEmployees", label: "Manage Employees", group: "Admin Actions" },
  { key: "manageCategories", label: "Manage Categories", group: "Admin Actions" },
  { key: "manageUnitTypes", label: "Manage Unit Types", group: "Admin Actions" },
  { key: "manageProductDetailFields", label: "Manage Product Detail Fields", group: "Admin Actions" },
  { key: "manageWarehouses", label: "Manage Warehouses", group: "Admin Actions" },
  { key: "manageProducts", label: "Manage Products", group: "Admin Actions" },
  { key: "manageEquipment", label: "Manage Equipment", group: "Fleet & Equipment" },
  { key: "manageEquipmentRepairs", label: "Manage Equipment Repairs", group: "Fleet & Equipment" },
  { key: "manageFleet", label: "Manage Fleet", group: "Fleet & Equipment" },
  { key: "bulkEditInventory", label: "Bulk Edit Inventory", group: "Inventory Actions" },
  { key: "viewPendingRequests", label: "View Pending Requests", group: "Inventory Actions" },
  { key: "viewDashboard", label: "View Dashboard", group: "Dashboard" },
  { key: "createPurchaseOrders", label: "Create Purchase Orders", group: "Purchase Orders" },
  { key: "receivePurchaseOrders", label: "Receive Purchase Orders", group: "Purchase Orders" },
  { key: "viewPurchaseOrders", label: "View Purchase Orders", group: "Purchase Orders" },
  { key: "reportInventoryRequestHistory", label: "Inventory Request History", group: "Reports" },
  { key: "reportBulkEditHistory", label: "Bulk Edit History", group: "Reports" },
  { key: "reportInventoryEvents", label: "All Inventory History", group: "Reports" },
  { key: "inventoryValuation", label: "Inventory Valuation", group: "Reports" },
  { key: "fieldRoutesAudit", label: "Inventory Audit", group: "FieldRoutes" },
  { key: "fieldRoutesSyncStatus", label: "Sync Status", group: "FieldRoutes" },
  { key: "deleteProducts", label: "Delete Products", group: "Delete Permissions" },
  { key: "deleteEquipment", label: "Delete Equipment", group: "Delete Permissions" },
  { key: "deleteFleet", label: "Delete Fleet Vehicles", group: "Delete Permissions" },
  { key: "deleteEmployees", label: "Delete Employees", group: "Delete Permissions" },
] as const satisfies readonly { key: string; label: string; group: PermissionGroup }[];

export type ManagePermission = (typeof MANAGE_PERMISSIONS)[number]["key"];

const KNOWN_KEYS: ReadonlySet<string> = new Set(MANAGE_PERMISSIONS.map((p) => p.key));

export function isManagePermission(key: string): key is ManagePermission {
  return KNOWN_KEYS.has(key);
}

/** Pre-rename purchase order keys that iOS still honours. */
export const LEGACY_PERMISSION_ALIASES: Readonly<Record<string, ManagePermission>> = {
  logPurchaseOrder: "createPurchaseOrders",
  viewPlacedPurchaseOrders: "receivePurchaseOrders",
  viewPurchaseOrderHistory: "viewPurchaseOrders",
};

function trimmedStrings(values: unknown[]): string[] {
  return values
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim())
    .filter(Boolean);
}

/**
 * Reads `managePermissions` (falling back to `managerPermissions`) in every
 * shape iOS accepts: a string array, a mixed array, a map of index → key, or a
 * map of key → true/1. Legacy purchase order keys gain their new names; unknown
 * keys are kept so a save never silently drops them.
 */
export function parseManagePermissions(employee: object | null | undefined): string[] {
  const record = (employee ?? {}) as Record<string, unknown>;
  const raw = record.managePermissions ?? record.managerPermissions;
  let keys: string[] = [];

  if (Array.isArray(raw)) {
    keys = trimmedStrings(raw);
  } else if (raw && typeof raw === "object") {
    const entries = Object.entries(raw as Record<string, unknown>);
    const stringValues = trimmedStrings(entries.map(([, v]) => v));
    keys =
      stringValues.length > 0
        ? stringValues
        : entries.filter(([, v]) => v === true || v === 1).map(([k]) => k.trim());
  }

  const result = new Set(keys);
  for (const [legacy, current] of Object.entries(LEGACY_PERMISSION_ALIASES)) {
    if (result.has(legacy)) result.add(current);
  }
  return Array.from(result);
}

/** Who is asking. Built from the signed-in user's Employees document. */
export interface PermissionSubject {
  uid: string;
  isAdmin: boolean;
  isManager: boolean;
  managePermissions: readonly string[];
  officeIDs?: readonly string[];
}

export function hasPermission(subject: PermissionSubject, key: ManagePermission): boolean {
  return subject.managePermissions.includes(key);
}

/** Admins pass every check; everyone else needs the key itself. */
function adminOr(subject: PermissionSubject, ...keys: ManagePermission[]): boolean {
  return subject.isAdmin || keys.some((k) => hasPermission(subject, k));
}

/**
 * Everything the app gates. Each maps to the exact iOS condition in `can`.
 * Screens and MCP tools ask for a capability, never for a raw key.
 */
export const CAPABILITIES = [
  // Tabs
  "tab.dashboard",
  "tab.manage",
  "tab.admin",
  // Available to every signed-in employee
  "inventory.view",
  "requests.submit",
  "requests.viewOwn",
  "equipment.viewHeld",
  "equipment.reportRepair",
  "notifications.editOwn",
  "assistant.use",
  // Admin Actions
  "dashboard.view",
  "employees.manage",
  "employees.delete",
  "employees.grantAdmin",
  "employees.linkFieldRoutes",
  "offices.manage",
  "categories.manage",
  "unitTypes.manage",
  "detailFields.manage",
  "warehouses.manage",
  "warehouses.create",
  "products.manage",
  "products.delete",
  "products.linkFieldRoutesChemical",
  "inventory.allOffices",
  // Fleet & Equipment
  "equipment.manage",
  "equipment.delete",
  "equipmentRepairs.manage",
  "fleet.manage",
  "fleet.delete",
  // Inventory Actions
  "inventory.bulkEdit",
  "requests.viewPending",
  // Purchase Orders
  "purchaseOrders.create",
  "purchaseOrders.view",
  "purchaseOrders.edit",
  "purchaseOrders.cancel",
  "purchaseOrders.receive",
  // Reports
  "reports.requestHistory",
  "reports.bulkEditHistory",
  "reports.inventoryEvents",
  "reports.valuation",
  // FieldRoutes
  "fieldRoutes.audit",
  "fieldRoutes.syncStatus",
  "fieldRoutes.linkChemicals",
  // Settings
  "company.settings",
  "company.bulkUpload",
] as const;

export type Capability = (typeof CAPABILITIES)[number];

export function can(subject: PermissionSubject | null | undefined, capability: Capability): boolean {
  if (!subject) return false;
  const s = subject;
  switch (capability) {
    case "tab.dashboard":
      return s.isAdmin;
    case "tab.manage":
      return s.isManager || s.managePermissions.length > 0;
    case "tab.admin":
      return s.isAdmin;

    case "inventory.view":
    case "requests.submit":
    case "requests.viewOwn":
    case "equipment.viewHeld":
    case "equipment.reportRepair":
    case "notifications.editOwn":
    case "assistant.use":
      return true;

    case "dashboard.view":
      return adminOr(s, "viewDashboard");
    case "employees.manage":
      return adminOr(s, "manageEmployees");
    case "employees.delete":
      return s.isAdmin || (hasPermission(s, "manageEmployees") && hasPermission(s, "deleteEmployees"));
    // iOS lets anyone with manageEmployees flip isAdmin; the web and MCP keep
    // that to admins so a manager cannot escalate themselves.
    case "employees.grantAdmin":
      return s.isAdmin;
    case "employees.linkFieldRoutes":
      return s.isAdmin;
    case "offices.manage":
      return s.isAdmin;
    case "categories.manage":
      return adminOr(s, "manageCategories");
    case "unitTypes.manage":
      return adminOr(s, "manageUnitTypes");
    case "detailFields.manage":
      return adminOr(s, "manageProductDetailFields");
    case "warehouses.manage":
      return adminOr(s, "manageWarehouses");
    case "warehouses.create":
      return s.isAdmin;
    case "products.manage":
      return adminOr(s, "manageProducts");
    case "products.delete":
      return s.isAdmin || (hasPermission(s, "manageProducts") && hasPermission(s, "deleteProducts"));
    case "products.linkFieldRoutesChemical":
      return s.isAdmin;
    case "inventory.allOffices":
      return s.isAdmin;

    // The Equipment tab opens in management mode for either equipment key.
    case "equipment.manage":
    case "equipmentRepairs.manage":
      return adminOr(s, "manageEquipment", "manageEquipmentRepairs");
    // iOS: canDelete = isAdmin(param) || deleteEquipment, where the param is
    // already true in management mode. Non-managers holding deleteEquipment
    // can only reach equipment checked out to them.
    case "equipment.delete":
      return adminOr(s, "manageEquipment", "manageEquipmentRepairs", "deleteEquipment");
    // Fleet is only reachable from Admin/Manage, where iOS opens it with
    // isAdmin: true, so delete comes with access.
    case "fleet.manage":
    case "fleet.delete":
      return adminOr(s, "manageFleet");

    case "inventory.bulkEdit":
      return adminOr(s, "bulkEditInventory");
    case "requests.viewPending":
      return adminOr(s, "viewPendingRequests");

    // The View Purchase Orders list has its own "+" into the create form.
    case "purchaseOrders.create":
      return adminOr(s, "createPurchaseOrders", "viewPurchaseOrders");
    case "purchaseOrders.view":
    case "purchaseOrders.edit":
      return adminOr(s, "viewPurchaseOrders");
    case "purchaseOrders.cancel":
      return adminOr(s, "viewPurchaseOrders", "receivePurchaseOrders");
    case "purchaseOrders.receive":
      return adminOr(s, "receivePurchaseOrders");

    case "reports.requestHistory":
      return adminOr(s, "reportInventoryRequestHistory");
    case "reports.bulkEditHistory":
      return adminOr(s, "reportBulkEditHistory");
    case "reports.inventoryEvents":
      return adminOr(s, "reportInventoryEvents");
    case "reports.valuation":
      return adminOr(s, "inventoryValuation");

    case "fieldRoutes.audit":
      return adminOr(s, "fieldRoutesAudit");
    case "fieldRoutes.syncStatus":
      return adminOr(s, "fieldRoutesSyncStatus");
    case "fieldRoutes.linkChemicals":
      return s.isAdmin;

    case "company.settings":
    case "company.bulkUpload":
      return s.isAdmin;

    default: {
      const exhaustive: never = capability;
      throw new Error(`Unhandled capability: ${String(exhaustive)}`);
    }
  }
}

/**
 * Office scoping from iOS InventoryService: admins and employees without
 * offices see every warehouse; everyone else sees their offices' warehouses
 * plus warehouses that belong to no office.
 */
export function canSeeWarehouse(subject: PermissionSubject, warehouse: { officeID?: string | null }): boolean {
  if (can(subject, "inventory.allOffices")) return true;
  const offices = subject.officeIDs ?? [];
  if (offices.length === 0) return true;
  if (!warehouse.officeID) return true;
  return offices.includes(warehouse.officeID);
}

/** Non-managers only see equipment checked out to them (iOS EquipmentListView). */
export function canSeeEquipment(subject: PermissionSubject, equipment: { currentHolderUID?: string | null }): boolean {
  return can(subject, "equipment.manage") || equipment.currentHolderUID === subject.uid;
}

/**
 * iOS lets anyone with manageEmployees edit any record. Admin records are
 * kept to admins so a manager cannot demote, deactivate or delete them.
 */
export function canModifyEmployee(editor: PermissionSubject, target: { isAdmin?: unknown }): boolean {
  return can(editor, "employees.manage") && (editor.isAdmin || target.isAdmin !== true);
}

/** The `role` string iOS writes next to the isAdmin/isManager flags. */
export function roleFor(flags: { isAdmin: boolean; isManager: boolean }): "admin" | "manager" | "employee" {
  if (flags.isAdmin) return "admin";
  if (flags.isManager) return "manager";
  return "employee";
}
