import { can, parseManagePermissions, roleFor, type PermissionSubject } from "@/lib/permissions";

export interface EmployeeSession extends PermissionSubject {
  name: string;
  email: string | null;
  isActive: boolean;
  officeIDs: string[];
}

/** Role, permissions and offices as iOS LoginView/ContentView read them. */
export function sessionFromEmployee(
  uid: string,
  data: Record<string, unknown>,
  fallback: { email?: string | null; displayName?: string | null } = {}
): EmployeeSession {
  const pickString = (...values: unknown[]) => values.find((v): v is string => typeof v === "string" && v.length > 0);
  return {
    uid,
    name: pickString(data.name, data.Name, data.displayName, fallback.displayName) ?? "",
    email: pickString(data.email, fallback.email) ?? null,
    isAdmin: data.isAdmin === true,
    isManager: data.isManager === true,
    isActive: data.isActive !== false,
    managePermissions: parseManagePermissions(data),
    officeIDs: Array.isArray(data.officeIDs) ? data.officeIDs.filter((v): v is string => typeof v === "string") : [],
  };
}

/** Everything the Add/Edit Employee screens collect. */
export interface EmployeeForm {
  name: string;
  email: string;
  isAdmin: boolean;
  isManager: boolean;
  managePermissions: string[];
  officeIDs: string[];
  customFields: Record<string, string>;
  /** Admin-only field; ignored for other editors. */
  fieldroutesEmployeeID?: number | null;
}

export const DEFAULT_NOTIFICATION_PREFERENCES = {
  lowStock: true,
  reorderReminders: true,
  purchaseOrders: true,
  inventoryRequests: true,
  repairRequests: true,
  repairUpdates: true,
  assetAssignments: true,
} as const;

export type NotificationPreferences = Record<keyof typeof DEFAULT_NOTIFICATION_PREFERENCES, boolean>;

export function readNotificationPreferences(raw: unknown): NotificationPreferences {
  const prefs = { ...DEFAULT_NOTIFICATION_PREFERENCES } as NotificationPreferences;
  if (raw && typeof raw === "object") {
    for (const key of Object.keys(prefs) as (keyof NotificationPreferences)[]) {
      const v = (raw as Record<string, unknown>)[key];
      if (typeof v === "boolean") prefs[key] = v;
    }
  }
  return prefs;
}

/** Field older clients wrote; parseManagePermissions still falls back to it. */
export const LEGACY_PERMISSIONS_FIELD = "managerPermissions";

/** Admin and Manager are exclusive on the form; a non-admin editor can never grant admin. */
function resolveRole(form: EmployeeForm, editor: PermissionSubject, currentIsAdmin: boolean) {
  const isAdmin = can(editor, "employees.grantAdmin") ? form.isAdmin : currentIsAdmin;
  const isManager = isAdmin ? false : form.isManager;
  return { isAdmin, isManager };
}

function cleanCustomFields(fields: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (k.trim()) out[k.trim()] = v.trim();
  }
  return out;
}

/** The document iOS AddEmployeeView writes to companies/{cid}/Employees/{uid}. */
export function newEmployeeDoc(
  form: EmployeeForm,
  editor: PermissionSubject,
  ids: { uid: string; companyID: string }
): Record<string, unknown> {
  const { isAdmin, isManager } = resolveRole(form, editor, false);
  const data: Record<string, unknown> = {
    name: form.name.trim(),
    email: form.email.trim().toLowerCase(),
    isAdmin,
    isManager,
    companyID: ids.companyID,
    fcmToken: "",
    uid: ids.uid,
    notificationPreferences: { ...DEFAULT_NOTIFICATION_PREFERENCES },
    role: roleFor({ isAdmin, isManager }),
  };
  if (isManager) data.managePermissions = [...new Set(form.managePermissions)];
  if (form.officeIDs.length > 0) data.officeIDs = [...new Set(form.officeIDs)];
  const custom = cleanCustomFields(form.customFields);
  if (Object.keys(custom).length > 0) data.customFields = custom;
  if (can(editor, "employees.linkFieldRoutes") && form.fieldroutesEmployeeID != null) {
    data.fieldroutesEmployeeID = form.fieldroutesEmployeeID;
  }
  return data;
}

/**
 * The update iOS EditEmployeeView writes. Fields in `remove` must be deleted
 * (FieldValue.delete / deleteField) by the caller.
 */
export function employeeUpdate(
  form: EmployeeForm,
  editor: PermissionSubject,
  current: { isAdmin?: boolean }
): { data: Record<string, unknown>; remove: string[] } {
  const { isAdmin, isManager } = resolveRole(form, editor, current.isAdmin === true);
  const data: Record<string, unknown> = {
    name: form.name.trim(),
    email: form.email.trim().toLowerCase(),
    isAdmin,
    isManager,
    role: roleFor({ isAdmin, isManager }),
    officeIDs: [...new Set(form.officeIDs)],
    customFields: cleanCustomFields(form.customFields),
  };
  const remove: string[] = [];
  if (isManager) data.managePermissions = [...new Set(form.managePermissions)];
  else remove.push("managePermissions", LEGACY_PERMISSIONS_FIELD);
  if (can(editor, "employees.linkFieldRoutes")) {
    if (form.fieldroutesEmployeeID != null) data.fieldroutesEmployeeID = form.fieldroutesEmployeeID;
    else remove.push("fieldroutesEmployeeID");
  }
  return { data, remove };
}
