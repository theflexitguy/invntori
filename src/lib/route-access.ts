import { can, type Capability, type PermissionSubject } from "@/lib/permissions";

type Rule = { pattern: RegExp; capability: Capability };

/**
 * First match wins. Screens every employee can open are listed with a
 * capability that is always true so the table stays explicit; anything not
 * listed falls through to the admin-only default.
 */
const RULES: Rule[] = [
  { pattern: /^\/inventory(\/|$)/, capability: "inventory.view" },
  { pattern: /^\/equipment(\/|$)/, capability: "equipment.viewHeld" },
  { pattern: /^\/requests(\/|$)/, capability: "requests.viewOwn" },
  { pattern: /^\/chat(\/|$)/, capability: "assistant.use" },
  { pattern: /^\/account(\/|$)/, capability: "notifications.editOwn" },
  { pattern: /^\/settings\/notifications(\/|$)/, capability: "notifications.editOwn" },

  { pattern: /^\/dashboard(\/|$)/, capability: "dashboard.view" },
  { pattern: /^\/manage(\/|$)/, capability: "tab.manage" },
  { pattern: /^\/employees(\/|$)/, capability: "employees.manage" },

  { pattern: /^\/orders\/new(\/|$)/, capability: "purchaseOrders.create" },
  { pattern: /^\/orders\/receive(\/|$)/, capability: "purchaseOrders.receive" },
  { pattern: /^\/orders\/[^/]+\/edit(\/|$)/, capability: "purchaseOrders.edit" },
  { pattern: /^\/orders(\/|$)/, capability: "purchaseOrders.view" },

  { pattern: /^\/fleet(\/|$)/, capability: "fleet.manage" },

  { pattern: /^\/admin$/, capability: "tab.admin" },
  { pattern: /^\/admin\/offices(\/|$)/, capability: "offices.manage" },
  { pattern: /^\/admin\/categories(\/|$)/, capability: "categories.manage" },
  { pattern: /^\/admin\/unit-types(\/|$)/, capability: "unitTypes.manage" },
  { pattern: /^\/admin\/detail-fields(\/|$)/, capability: "detailFields.manage" },
  { pattern: /^\/admin\/warehouses(\/|$)/, capability: "warehouses.manage" },
  { pattern: /^\/admin\/products(\/|$)/, capability: "products.manage" },
  { pattern: /^\/admin\/bulk-edit-history(\/|$)/, capability: "reports.bulkEditHistory" },
  { pattern: /^\/admin\/bulk-edit(\/|$)/, capability: "inventory.bulkEdit" },
  { pattern: /^\/admin\/requests(\/|$)/, capability: "requests.viewPending" },
  { pattern: /^\/admin\/equipment-repairs(\/|$)/, capability: "equipmentRepairs.manage" },
  { pattern: /^\/admin\/request-history(\/|$)/, capability: "reports.requestHistory" },
  { pattern: /^\/admin\/inventory-events(\/|$)/, capability: "reports.inventoryEvents" },
  { pattern: /^\/admin\/valuation(\/|$)/, capability: "reports.valuation" },
  { pattern: /^\/admin\/fieldroutes\/audit(\/|$)/, capability: "fieldRoutes.audit" },
  { pattern: /^\/admin\/fieldroutes\/sync(\/|$)/, capability: "fieldRoutes.syncStatus" },
  { pattern: /^\/admin\/fieldroutes\/chemicals(\/|$)/, capability: "fieldRoutes.linkChemicals" },
  { pattern: /^\/admin\/settings(\/|$)/, capability: "company.settings" },
  { pattern: /^\/admin\/bulk-upload(\/|$)/, capability: "company.bulkUpload" },
];

export function capabilityForRoute(pathname: string): Capability {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return RULES.find((r) => r.pattern.test(path))?.capability ?? "tab.admin";
}

export function canAccessRoute(subject: PermissionSubject | null | undefined, pathname: string): boolean {
  return can(subject, capabilityForRoute(pathname));
}
