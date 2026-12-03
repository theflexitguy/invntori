import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { can, canModifyEmployee, MANAGE_PERMISSIONS, isManagePermission } from "@/lib/permissions";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  employeeUpdate,
  isOwnRecord,
  newEmployeeDoc,
  readNotificationPreferences,
  selfEditViolation,
  sessionFromEmployee,
  type EmployeeForm,
} from "@/lib/employee-records";
import { provisionEmployee, recordsFailureMessage } from "@/lib/employee-provisioning";
import { optBool, optInt, optRecord, optString, optStringArray, reqString, schema, toPlain } from "@/lib/mcp/args";
import { ToolError, type McpTool, type ToolArgs, type ToolContext } from "@/lib/mcp/types";

const NOTIFICATION_KEYS = Object.keys(DEFAULT_NOTIFICATION_PREFERENCES) as (keyof typeof DEFAULT_NOTIFICATION_PREFERENCES)[];

function employeeOut(id: string, data: Record<string, unknown>): { id: string } & Record<string, unknown> {
  const { fcmToken: _token, ...rest } = data;
  return { id, ...(toPlain(rest) as Record<string, unknown>) };
}

function permissionArg(args: ToolArgs): string[] | undefined {
  const keys = optStringArray(args, "managePermissions");
  if (!keys) return undefined;
  const unknown = keys.filter((k) => !isManagePermission(k));
  if (unknown.length > 0) throw new ToolError(`Unknown permission keys: ${unknown.join(", ")}`);
  return keys;
}

async function requireOffices(ctx: ToolContext, officeIDs: string[]) {
  for (const id of officeIDs) {
    const snap = await ctx.company.collection("offices").doc(id).get();
    if (!snap.exists) throw new ToolError(`Office ${id} not found.`);
  }
}

function checkRoleArgs(args: ToolArgs, ctx: ToolContext) {
  if ("isAdmin" in args && !can(ctx.caller, "employees.grantAdmin")) throw new ToolError("Only admins can change admin access.");
  if ("fieldroutesEmployeeID" in args && !can(ctx.caller, "employees.linkFieldRoutes")) {
    throw new ToolError("Only admins can link FieldRoutes employees.");
  }
}

const employeeProps = {
  name: schema.string("Full name"),
  email: schema.string("Email address"),
  isAdmin: schema.boolean("Admin (admins only)"),
  isManager: schema.boolean("Manager"),
  managePermissions: {
    type: "array",
    items: schema.enumOf(MANAGE_PERMISSIONS.map((p) => p.key), "Permission key"),
    description: "Manage permissions (managers only)",
  },
  officeIDs: { type: "array", items: { type: "string" }, description: "Offices" },
  customFields: { type: "object", additionalProperties: { type: "string" }, description: "Custom fields" },
  fieldroutesEmployeeID: { type: ["integer", "null"], description: "FieldRoutes employee ID (admins only)" },
};

export const peopleTools: McpTool[] = [
  {
    name: "whoami",
    description: "Show who you are signed in as, your company, role and permissions.",
    inputSchema: { type: "object", properties: {} },
    capability: "inventory.view",
    handler: async (_args, { caller }) => ({
      uid: caller.uid,
      name: caller.name,
      email: caller.email,
      companyID: caller.companyID,
      isAdmin: caller.isAdmin,
      isManager: caller.isManager,
      managePermissions: caller.managePermissions,
      officeIDs: caller.officeIDs,
    }),
  },
  {
    name: "get_notification_settings",
    description: "Read your push notification preferences.",
    inputSchema: { type: "object", properties: {} },
    capability: "notifications.editOwn",
    handler: async (_args, ctx) => {
      const snap = await ctx.company.collection("Employees").doc(ctx.caller.employeeDocID).get();
      return { notificationPreferences: readNotificationPreferences(snap.get("notificationPreferences")) };
    },
  },
  {
    name: "update_notification_settings",
    description: "Turn your push notification categories on or off.",
    inputSchema: {
      type: "object",
      properties: Object.fromEntries(NOTIFICATION_KEYS.map((k) => [k, schema.boolean(`${k} notifications`)])),
    },
    capability: "notifications.editOwn",
    handler: async (args, ctx) => {
      const ref = ctx.company.collection("Employees").doc(ctx.caller.employeeDocID);
      const prefs = readNotificationPreferences((await ref.get()).get("notificationPreferences"));
      for (const key of NOTIFICATION_KEYS) {
        const v = optBool(args, key);
        if (v != null) prefs[key] = v;
      }
      await ref.set({ notificationPreferences: prefs }, { merge: true });
      return { notificationPreferences: prefs };
    },
  },
  {
    name: "list_employees",
    description: "List employees in your company.",
    inputSchema: { type: "object", properties: { includeInactive: schema.boolean("Include deactivated employees") } },
    capability: "employees.manage",
    handler: async (args, ctx) => {
      const snap = await ctx.company.collection("Employees").get();
      const includeInactive = optBool(args, "includeInactive") === true;
      return {
        employees: snap.docs
          .filter((d) => includeInactive || d.get("isActive") !== false)
          .map((d) => employeeOut(d.id, d.data()))
          .sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? ""))),
      };
    },
  },
  {
    name: "get_employee",
    description: "Get one employee's record.",
    inputSchema: { type: "object", properties: { employeeID: schema.string("Employee document ID / uid") }, required: ["employeeID"] },
    capability: "employees.manage",
    handler: async (args, ctx) => {
      const snap = await ctx.company.collection("Employees").doc(reqString(args, "employeeID")).get();
      if (!snap.exists) throw new ToolError("Employee not found.");
      return employeeOut(snap.id, snap.data() ?? {});
    },
  },
  {
    name: "create_employee",
    description: "Create a sign-in account and employee record, as iOS Add Employee does.",
    inputSchema: {
      type: "object",
      properties: { ...employeeProps, password: schema.string("Initial password (6+ characters)") },
      required: ["name", "email", "password"],
    },
    capability: "employees.manage",
    handler: async (args, ctx) => {
      checkRoleArgs(args, ctx);
      const password = reqString(args, "password");
      if (password.length < 6) throw new ToolError("Password must be at least 6 characters.");
      const officeIDs = optStringArray(args, "officeIDs") ?? [];
      await requireOffices(ctx, officeIDs);
      const form: EmployeeForm = {
        name: reqString(args, "name"),
        email: reqString(args, "email"),
        isAdmin: optBool(args, "isAdmin") ?? false,
        isManager: optBool(args, "isManager") ?? false,
        managePermissions: permissionArg(args) ?? [],
        officeIDs,
        customFields: (optRecord(args, "customFields") ?? {}) as Record<string, string>,
        fieldroutesEmployeeID: optInt(args, "fieldroutesEmployeeID") ?? null,
      };

      let data: Record<string, unknown> = {};
      const result = await provisionEmployee({
        createAccount: async () => {
          const { uid } = await ctx.auth().createUser({ email: form.email.toLowerCase(), password, displayName: form.name });
          return { uid, remove: () => ctx.auth().deleteUser(uid) };
        },
        writeRecords: async (uid) => {
          data = newEmployeeDoc(form, ctx.caller, { uid, companyID: ctx.caller.companyID });
          const batch = ctx.db.batch();
          batch.set(ctx.company.collection("Employees").doc(uid), data);
          batch.set(ctx.db.collection("userCompanyIndex").doc(uid), { companyID: ctx.caller.companyID, updatedAt: Timestamp.now() }, { merge: true });
          await batch.commit();
        },
      });
      if (!result.ok) {
        if (result.stage === "records") throw new ToolError(`Employee not created: ${recordsFailureMessage(result)}.`);
        const code = (result.error as { code?: string } | null)?.code ?? "";
        if (code === "auth/email-already-exists") throw new ToolError("An account with that email already exists.");
        if (code === "auth/invalid-email") throw new ToolError("That email address is invalid.");
        if (code === "auth/invalid-password") throw new ToolError("That password is too weak.");
        throw result.error;
      }
      return employeeOut(result.uid, data);
    },
  },
  {
    name: "update_employee",
    description:
      "Edit an employee's name, email, role, permissions, offices or custom fields. Omitted fields are unchanged. Only admins can change their own role or permissions.",
    inputSchema: { type: "object", properties: { employeeID: schema.string("Employee document ID / uid"), ...employeeProps }, required: ["employeeID"] },
    capability: "employees.manage",
    handler: async (args, ctx) => {
      checkRoleArgs(args, ctx);
      const ref = ctx.company.collection("Employees").doc(reqString(args, "employeeID"));
      const snap = await ref.get();
      if (!snap.exists) throw new ToolError("Employee not found.");
      const current = snap.data() ?? {};
      if (!canModifyEmployee(ctx.caller, current)) throw new ToolError("Only admins can edit an admin's record.");
      const session = sessionFromEmployee(snap.id, current);
      const officeIDs = optStringArray(args, "officeIDs");
      if (officeIDs) await requireOffices(ctx, officeIDs);
      const frRaw = args.fieldroutesEmployeeID;
      const form: EmployeeForm = {
        name: optString(args, "name") ?? session.name,
        email: optString(args, "email") ?? session.email ?? "",
        isAdmin: optBool(args, "isAdmin") ?? session.isAdmin,
        isManager: optBool(args, "isManager") ?? session.isManager,
        managePermissions: permissionArg(args) ?? [...session.managePermissions],
        officeIDs: officeIDs ?? session.officeIDs,
        customFields: (optRecord(args, "customFields") ?? (current.customFields as Record<string, string>) ?? {}) as Record<string, string>,
        fieldroutesEmployeeID:
          "fieldroutesEmployeeID" in args
            ? frRaw === null
              ? null
              : (optInt(args, "fieldroutesEmployeeID") ?? null)
            : typeof current.fieldroutesEmployeeID === "number"
              ? current.fieldroutesEmployeeID
              : null,
      };
      const ownRecord = isOwnRecord(ctx.caller, snap.id, current);
      const violation = selfEditViolation(ctx.caller, current, form, ownRecord);
      if (violation) throw new ToolError(violation);
      const { data, remove } = employeeUpdate(form, ctx.caller, { isAdmin: current.isAdmin === true }, { ownRecord });
      if (!form.name) throw new ToolError("Name is required.");
      await ref.update({ ...data, ...Object.fromEntries(remove.map((k) => [k, FieldValue.delete()])) });
      return { id: ref.id, ...data, removed: remove };
    },
  },
  {
    name: "set_employee_active",
    description: "Deactivate or reactivate an employee. Deactivated employees cannot sign in or use this server.",
    inputSchema: {
      type: "object",
      properties: { employeeID: schema.string("Employee document ID / uid"), isActive: schema.boolean("Active") },
      required: ["employeeID", "isActive"],
    },
    capability: "employees.manage",
    handler: async (args, ctx) => {
      const id = reqString(args, "employeeID");
      const isActive = optBool(args, "isActive");
      if (isActive == null) throw new ToolError('"isActive" is required.');
      if (id === ctx.caller.employeeDocID && !isActive) throw new ToolError("You cannot deactivate yourself.");
      const ref = ctx.company.collection("Employees").doc(id);
      const snap = await ref.get();
      if (!snap.exists) throw new ToolError("Employee not found.");
      if (!canModifyEmployee(ctx.caller, snap.data() ?? {})) throw new ToolError("Only admins can change an admin's access.");
      await ref.update({ isActive });
      return { id, isActive };
    },
  },
  {
    name: "delete_employee",
    description: "Delete an employee record (their sign-in account is left in place, as in iOS).",
    inputSchema: { type: "object", properties: { employeeID: schema.string("Employee document ID / uid") }, required: ["employeeID"] },
    capability: "employees.delete",
    handler: async (args, ctx) => {
      const id = reqString(args, "employeeID");
      if (id === ctx.caller.employeeDocID) throw new ToolError("You cannot delete yourself.");
      const ref = ctx.company.collection("Employees").doc(id);
      const snap = await ref.get();
      if (!snap.exists) throw new ToolError("Employee not found.");
      if (!canModifyEmployee(ctx.caller, snap.data() ?? {})) throw new ToolError("Only admins can delete an admin.");
      await ref.delete();
      return { deleted: id };
    },
  },
];
