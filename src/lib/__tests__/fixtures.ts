import type { PermissionSubject } from "@/lib/permissions";

export const admin: PermissionSubject = {
  uid: "admin-1",
  isAdmin: true,
  isManager: false,
  managePermissions: [],
  officeIDs: ["office-a"],
};

/** A manager trusted with inventory and receiving, nothing else. */
export const manager: PermissionSubject = {
  uid: "manager-1",
  isAdmin: false,
  isManager: true,
  managePermissions: ["manageProducts", "bulkEditInventory", "receivePurchaseOrders", "reportBulkEditHistory"],
  officeIDs: ["office-a"],
};

export const employee: PermissionSubject = {
  uid: "employee-1",
  isAdmin: false,
  isManager: false,
  managePermissions: [],
  officeIDs: ["office-b"],
};
