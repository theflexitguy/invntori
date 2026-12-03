import { FieldValue, Timestamp, type DocumentReference, type WriteBatch } from "firebase-admin/firestore";
import { canSeeEquipment } from "@/lib/permissions";
import { optBool, optInt, optNumber, optRecord, optString, reqInt, reqString, schema } from "@/lib/mcp/args";
import { ToolError, type McpTool, type ToolArgs, type ToolContext } from "@/lib/mcp/types";
import { docOut, requireActiveEmployee, requireDoc } from "@/lib/mcp/tools/shared";

const EQUIPMENT_STATUSES = ["available", "checkedOut", "inRepair", "retired"] as const;
const VEHICLE_CONDITIONS = ["excellent", "good", "fair", "poor"] as const;
const MAINTENANCE_TYPES = ["oilChange", "tireRotation", "inspection", "brakes", "transmission", "other"] as const;
const CLOSED_REPAIR = new Set(["completed", "rejected"]);

const CLEAR_HOLDER = {
  currentHolderUID: FieldValue.delete(),
  currentHolderName: FieldValue.delete(),
  currentCheckedOutAt: FieldValue.delete(),
};
const CLEAR_DRIVER = {
  currentDriverUID: FieldValue.delete(),
  currentDriverName: FieldValue.delete(),
  currentAssignedAt: FieldValue.delete(),
};

/** Equipment the caller may see: managers see all, everyone else only what they hold. */
async function visibleEquipment(ctx: ToolContext, id: string) {
  const snap = await ctx.company.collection("equipment").doc(id).get();
  if (!snap.exists || !canSeeEquipment(ctx.caller, { currentHolderUID: snap.get("currentHolderUID") })) {
    throw new ToolError(`Equipment ${id} not found.`);
  }
  return snap;
}

async function closeOpen(ctx: ToolContext, batch: WriteBatch, collection: string, key: string, id: string, field: string, at: Timestamp) {
  const snap = await ctx.company.collection(collection).where(key, "==", id).get();
  for (const d of snap.docs) if (d.get(field) == null) batch.update(d.ref, { [field]: at });
}

function cleanCustomFields(raw: Record<string, unknown> | undefined): Record<string, string> | undefined {
  if (!raw) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) if (k.trim() && v != null && String(v).trim()) out[k.trim()] = String(v).trim();
  return out;
}

function optionalText(args: ToolArgs, key: string, target: Record<string, unknown>, removeIfEmpty: boolean) {
  if (!(key in args)) return;
  const v = optString(args, key);
  if (v) target[key] = v;
  else if (removeIfEmpty) target[key] = FieldValue.delete();
}

async function requireVehicle(ctx: ToolContext, id: string) {
  return requireDoc(ctx, "vehicles", id, "Vehicle");
}

function assertActiveVehicle(vehicle: { get(field: string): unknown }) {
  if (vehicle.get("isRetired") === true) throw new ToolError("That vehicle is retired.");
}

async function historyFor(ref: DocumentReference, ctx: ToolContext, collection: string, key: string) {
  const snap = await ctx.company.collection(collection).where(key, "==", ref.id).get();
  return snap.docs.map(docOut);
}

export const assetTools: McpTool[] = [
  {
    name: "list_equipment",
    description: "List equipment. Equipment managers see everything; everyone else sees what is checked out to them.",
    inputSchema: {
      type: "object",
      properties: {
        status: schema.enumOf(EQUIPMENT_STATUSES, "Filter by status"),
        category: schema.string("Filter by category"),
      },
    },
    capability: "equipment.viewHeld",
    handler: async (args, ctx) => {
      const status = optString(args, "status");
      const category = optString(args, "category")?.toLowerCase();
      const snap = await ctx.company.collection("equipment").get();
      return {
        equipment: snap.docs
          .filter((d) => canSeeEquipment(ctx.caller, { currentHolderUID: d.get("currentHolderUID") }))
          .filter((d) => !status || d.get("status") === status)
          .filter((d) => !category || String(d.get("category") ?? "").toLowerCase() === category)
          .map(docOut),
      };
    },
  },
  {
    name: "get_equipment",
    description: "Get one piece of equipment with its checkout and repair history.",
    inputSchema: { type: "object", properties: { equipmentID: schema.string("Equipment ID") }, required: ["equipmentID"] },
    capability: "equipment.viewHeld",
    handler: async (args, ctx) => {
      const eq = await visibleEquipment(ctx, reqString(args, "equipmentID"));
      return {
        ...docOut(eq),
        checkouts: await historyFor(eq.ref, ctx, "equipmentCheckouts", "equipmentID"),
        repairs: await historyFor(eq.ref, ctx, "equipmentRepairs", "equipmentID"),
      };
    },
  },
  {
    name: "create_equipment",
    description: "Add a piece of equipment.",
    inputSchema: {
      type: "object",
      properties: {
        name: schema.string("Name"),
        category: schema.string("Category"),
        serialNumber: schema.string("Serial number"),
        notes: schema.string("Notes"),
        customFields: { type: "object", additionalProperties: { type: "string" } },
      },
      required: ["name", "category"],
    },
    capability: "equipment.manage",
    handler: async (args, ctx) => {
      const data: Record<string, unknown> = {
        name: reqString(args, "name"),
        category: reqString(args, "category"),
        status: "available",
        createdAt: Timestamp.now(),
      };
      optionalText(args, "serialNumber", data, false);
      optionalText(args, "notes", data, false);
      const custom = cleanCustomFields(optRecord(args, "customFields"));
      if (custom && Object.keys(custom).length > 0) data.customFields = custom;
      const ref = await ctx.company.collection("equipment").add(data);
      return { id: ref.id, ...data, createdAt: (data.createdAt as Timestamp).toDate().toISOString() };
    },
  },
  {
    name: "update_equipment",
    description: "Edit equipment name, category, serial number or notes.",
    inputSchema: {
      type: "object",
      properties: {
        equipmentID: schema.string("Equipment ID"),
        name: schema.string("Name"),
        category: schema.string("Category"),
        serialNumber: schema.string("Serial number (empty to clear)"),
        notes: schema.string("Notes (empty to clear)"),
      },
      required: ["equipmentID"],
    },
    capability: "equipment.manage",
    handler: async (args, ctx) => {
      const eq = await requireDoc(ctx, "equipment", reqString(args, "equipmentID"), "Equipment");
      const update: Record<string, unknown> = {};
      const name = optString(args, "name");
      const category = optString(args, "category");
      if (name) update.name = name;
      if (category) update.category = category;
      optionalText(args, "serialNumber", update, true);
      optionalText(args, "notes", update, true);
      if (Object.keys(update).length === 0) throw new ToolError("Nothing to update.");
      await eq.ref.update(update);
      return { id: eq.id, updated: Object.keys(update) };
    },
  },
  {
    name: "checkout_equipment",
    description: "Check equipment out to an employee (closes any open checkout first).",
    inputSchema: {
      type: "object",
      properties: { equipmentID: schema.string("Equipment ID"), employeeUID: schema.string("Employee uid"), notes: schema.string("Notes") },
      required: ["equipmentID", "employeeUID"],
    },
    capability: "equipment.manage",
    handler: async (args, ctx) => {
      const eq = await requireDoc(ctx, "equipment", reqString(args, "equipmentID"), "Equipment");
      const status = eq.get("status");
      if (status === "inRepair" || status === "retired") throw new ToolError(`Equipment is ${status}.`);
      const employee = await requireActiveEmployee(ctx, reqString(args, "employeeUID"));
      const now = Timestamp.now();
      const batch = ctx.db.batch();
      await closeOpen(ctx, batch, "equipmentCheckouts", "equipmentID", eq.id, "returnedAt", now);
      const checkoutRef = ctx.company.collection("equipmentCheckouts").doc();
      const checkout: Record<string, unknown> = {
        equipmentID: eq.id,
        equipmentName: eq.get("name") ?? "",
        employeeUID: employee.uid,
        employeeName: employee.name,
        checkedOutAt: now,
      };
      const notes = optString(args, "notes");
      if (notes) checkout.notes = notes;
      batch.set(checkoutRef, checkout);
      batch.update(eq.ref, {
        status: "checkedOut",
        currentHolderUID: employee.uid,
        currentHolderName: employee.name,
        currentCheckedOutAt: now,
      });
      await batch.commit();
      return { checkoutID: checkoutRef.id, equipmentID: eq.id, employeeUID: employee.uid, employeeName: employee.name };
    },
  },
  {
    name: "return_equipment",
    description: "Return checked-out equipment. You can return your own; equipment managers can return anyone's.",
    inputSchema: { type: "object", properties: { equipmentID: schema.string("Equipment ID") }, required: ["equipmentID"] },
    capability: "equipment.viewHeld",
    handler: async (args, ctx) => {
      const eq = await visibleEquipment(ctx, reqString(args, "equipmentID"));
      if (eq.get("status") !== "checkedOut") throw new ToolError("That equipment is not checked out.");
      const now = Timestamp.now();
      const batch = ctx.db.batch();
      await closeOpen(ctx, batch, "equipmentCheckouts", "equipmentID", eq.id, "returnedAt", now);
      batch.update(eq.ref, { status: "available", ...CLEAR_HOLDER });
      await batch.commit();
      return { equipmentID: eq.id, status: "available" };
    },
  },
  {
    name: "report_equipment_repair",
    description: "Report a problem with equipment you hold (or any equipment, for managers).",
    inputSchema: {
      type: "object",
      properties: { equipmentID: schema.string("Equipment ID"), description: schema.string("What is wrong") },
      required: ["equipmentID", "description"],
    },
    capability: "equipment.reportRepair",
    handler: async (args, ctx) => {
      const eq = await visibleEquipment(ctx, reqString(args, "equipmentID"));
      const status = eq.get("status");
      if (status === "inRepair" || status === "retired") throw new ToolError(`Equipment is ${status}.`);
      const existing = await ctx.company.collection("equipmentRepairs").where("equipmentID", "==", eq.id).get();
      if (existing.docs.some((d) => !CLOSED_REPAIR.has(String(d.get("status"))))) {
        throw new ToolError("There is already an open repair request for this equipment.");
      }
      const data = {
        equipmentID: eq.id,
        equipmentName: eq.get("name") ?? "",
        reportedByUID: ctx.caller.uid,
        reportedByName: ctx.caller.name,
        description: reqString(args, "description"),
        status: "reported",
        reportedAt: Timestamp.now(),
      };
      const ref = await ctx.company.collection("equipmentRepairs").add(data);
      return { repairID: ref.id, status: "reported" };
    },
  },
  {
    name: "list_equipment_repairs",
    description: "List repair requests (open ones by default).",
    inputSchema: { type: "object", properties: { includeClosed: schema.boolean("Include completed and rejected repairs") } },
    capability: "equipmentRepairs.manage",
    handler: async (args, ctx) => {
      const snap = await ctx.company.collection("equipmentRepairs").get();
      const all = optBool(args, "includeClosed") === true;
      return { repairs: snap.docs.filter((d) => all || !CLOSED_REPAIR.has(String(d.get("status")))).map(docOut) };
    },
  },
  {
    name: "approve_equipment_repair",
    description:
      "Approve a reported repair: the equipment goes into repair, and an optional available replacement in the same category is checked out to the reporter.",
    inputSchema: {
      type: "object",
      properties: {
        repairID: schema.string("Repair ID"),
        note: schema.string("Response note"),
        replacementEquipmentID: schema.string("Replacement equipment ID"),
      },
      required: ["repairID"],
    },
    capability: "equipmentRepairs.manage",
    handler: async (args, ctx) => {
      const repair = await requireDoc(ctx, "equipmentRepairs", reqString(args, "repairID"), "Repair");
      if (repair.get("status") !== "reported") throw new ToolError(`Repair is already ${repair.get("status")}.`);
      const equipmentID = String(repair.get("equipmentID") ?? "");
      const original = await requireDoc(ctx, "equipment", equipmentID, "Equipment");
      const now = Timestamp.now();
      const update: Record<string, unknown> = {
        status: "approved",
        reviewedAt: now,
        reviewedByName: ctx.caller.name,
        responseNote: optString(args, "note") ?? "",
      };

      const replacementID = optString(args, "replacementEquipmentID");
      let replacement: Awaited<ReturnType<typeof requireDoc>> | null = null;
      if (replacementID) {
        replacement = await requireDoc(ctx, "equipment", replacementID, "Replacement equipment");
        const sameCategory =
          String(replacement.get("category") ?? "").toLowerCase() === String(original.get("category") ?? "").toLowerCase();
        if (replacement.id === equipmentID || !sameCategory || replacement.get("status") !== "available") {
          throw new ToolError("The replacement must be a different, available item in the same category.");
        }
        update.replacementEquipmentID = replacement.id;
        update.replacementEquipmentName = replacement.get("name") ?? "";
      }

      const batch = ctx.db.batch();
      batch.update(repair.ref, update);
      await closeOpen(ctx, batch, "equipmentCheckouts", "equipmentID", equipmentID, "returnedAt", now);
      batch.update(original.ref, { status: "inRepair", ...CLEAR_HOLDER });
      if (replacement) {
        const reporterUID = String(repair.get("reportedByUID") ?? "");
        const reporterName = String(repair.get("reportedByName") ?? "");
        batch.set(ctx.company.collection("equipmentCheckouts").doc(), {
          equipmentID: replacement.id,
          equipmentName: replacement.get("name") ?? "",
          employeeUID: reporterUID,
          employeeName: reporterName,
          checkedOutAt: now,
          notes: `Replacement for ${repair.get("equipmentName") ?? ""}`,
        });
        batch.update(replacement.ref, {
          status: "checkedOut",
          currentHolderUID: reporterUID,
          currentHolderName: reporterName,
          currentCheckedOutAt: now,
        });
      }
      await batch.commit();
      return { repairID: repair.id, status: "approved", replacementEquipmentID: replacement?.id ?? null };
    },
  },
  {
    name: "reject_equipment_repair",
    description: "Deny a reported repair. A response note is required.",
    inputSchema: {
      type: "object",
      properties: { repairID: schema.string("Repair ID"), note: schema.string("Why it was denied") },
      required: ["repairID", "note"],
    },
    capability: "equipmentRepairs.manage",
    handler: async (args, ctx) => {
      const repairID = reqString(args, "repairID");
      const note = optString(args, "note");
      if (!note) throw new ToolError("A response note is required to deny a repair request.");
      const ref = ctx.company.collection("equipmentRepairs").doc(repairID);
      await ctx.db.runTransaction(async (tx) => {
        const repair = await tx.get(ref);
        if (!repair.exists) throw new ToolError("Repair not found.");
        const status = String(repair.get("status"));
        // Approval already set the equipment to inRepair, so only a reported repair can be denied here.
        if (status !== "reported") throw new ToolError(`Only reported repairs can be denied (this one is ${status}).`);
        const now = Timestamp.now();
        tx.update(ref, { status: "rejected", reviewedAt: now, reviewedByName: ctx.caller.name, responseNote: note, resolvedAt: now });
      });
      return { repairID, status: "rejected" };
    },
  },
  {
    name: "complete_equipment_repair",
    description: "Mark an approved repair complete; the equipment becomes available again.",
    inputSchema: { type: "object", properties: { repairID: schema.string("Repair ID") }, required: ["repairID"] },
    capability: "equipmentRepairs.manage",
    handler: async (args, ctx) => {
      const repair = await requireDoc(ctx, "equipmentRepairs", reqString(args, "repairID"), "Repair");
      const status = String(repair.get("status"));
      if (status !== "approved" && status !== "inProgress") throw new ToolError(`Only approved repairs can be completed (this one is ${status}).`);
      const equipmentID = String(repair.get("equipmentID") ?? "");
      const eq = await requireDoc(ctx, "equipment", equipmentID, "Equipment");
      const batch = ctx.db.batch();
      batch.update(repair.ref, { status: "completed", resolvedAt: Timestamp.now() });
      batch.update(eq.ref, { status: "available", ...CLEAR_HOLDER });
      await batch.commit();
      return { repairID: repair.id, status: "completed" };
    },
  },
  {
    name: "retire_equipment",
    description: "Retire equipment (closes any open checkout).",
    inputSchema: { type: "object", properties: { equipmentID: schema.string("Equipment ID") }, required: ["equipmentID"] },
    capability: "equipment.manage",
    handler: async (args, ctx) => {
      const eq = await requireDoc(ctx, "equipment", reqString(args, "equipmentID"), "Equipment");
      const now = Timestamp.now();
      const batch = ctx.db.batch();
      await closeOpen(ctx, batch, "equipmentCheckouts", "equipmentID", eq.id, "returnedAt", now);
      batch.update(eq.ref, { status: "retired", ...CLEAR_HOLDER });
      await batch.commit();
      return { equipmentID: eq.id, status: "retired" };
    },
  },
  {
    name: "delete_equipment",
    description: "Permanently delete equipment.",
    inputSchema: { type: "object", properties: { equipmentID: schema.string("Equipment ID") }, required: ["equipmentID"] },
    capability: "equipment.delete",
    handler: async (args, ctx) => {
      const eq = await visibleEquipment(ctx, reqString(args, "equipmentID"));
      await eq.ref.delete();
      return { deleted: eq.id };
    },
  },

  {
    name: "list_vehicles",
    description: "List fleet vehicles.",
    inputSchema: { type: "object", properties: { includeRetired: schema.boolean("Include retired vehicles") } },
    capability: "fleet.manage",
    handler: async (args, ctx) => {
      const snap = await ctx.company.collection("vehicles").get();
      const all = optBool(args, "includeRetired") === true;
      return { vehicles: snap.docs.filter((d) => all || d.get("isRetired") !== true).map(docOut) };
    },
  },
  {
    name: "get_vehicle",
    description: "Get one vehicle with its driver assignments and maintenance log.",
    inputSchema: { type: "object", properties: { vehicleID: schema.string("Vehicle ID") }, required: ["vehicleID"] },
    capability: "fleet.manage",
    handler: async (args, ctx) => {
      const v = await requireVehicle(ctx, reqString(args, "vehicleID"));
      return {
        ...docOut(v),
        assignments: await historyFor(v.ref, ctx, "vehicleAssignments", "vehicleID"),
        maintenance: await historyFor(v.ref, ctx, "vehicleMaintenance", "vehicleID"),
      };
    },
  },
  {
    name: "create_vehicle",
    description: "Add a vehicle to the fleet.",
    inputSchema: {
      type: "object",
      properties: {
        name: schema.string("Display name"),
        make: schema.string("Make"),
        model: schema.string("Model"),
        year: schema.integer("Year"),
        condition: schema.enumOf(VEHICLE_CONDITIONS, "Condition"),
        vin: schema.string("VIN"),
        licensePlate: schema.string("License plate"),
        color: schema.string("Color"),
        notes: schema.string("Notes"),
      },
      required: ["name", "make", "model", "year"],
    },
    capability: "fleet.manage",
    handler: async (args, ctx) => {
      const condition = optString(args, "condition") ?? "good";
      if (!(VEHICLE_CONDITIONS as readonly string[]).includes(condition)) throw new ToolError("Invalid condition.");
      const data: Record<string, unknown> = {
        name: reqString(args, "name"),
        make: reqString(args, "make"),
        model: reqString(args, "model"),
        year: reqInt(args, "year"),
        condition,
        createdAt: Timestamp.now(),
      };
      for (const key of ["vin", "licensePlate", "color", "notes"]) optionalText(args, key, data, false);
      const ref = await ctx.company.collection("vehicles").add(data);
      return { id: ref.id, name: data.name };
    },
  },
  {
    name: "update_vehicle",
    description: "Edit vehicle details or condition.",
    inputSchema: {
      type: "object",
      properties: {
        vehicleID: schema.string("Vehicle ID"),
        name: schema.string("Display name"),
        make: schema.string("Make"),
        model: schema.string("Model"),
        year: schema.integer("Year"),
        condition: schema.enumOf(VEHICLE_CONDITIONS, "Condition"),
        vin: schema.string("VIN (empty to clear)"),
        licensePlate: schema.string("License plate (empty to clear)"),
        color: schema.string("Color (empty to clear)"),
        notes: schema.string("Notes (empty to clear)"),
      },
      required: ["vehicleID"],
    },
    capability: "fleet.manage",
    handler: async (args, ctx) => {
      const v = await requireVehicle(ctx, reqString(args, "vehicleID"));
      const update: Record<string, unknown> = {};
      for (const key of ["name", "make", "model"]) {
        const val = optString(args, key);
        if (val) update[key] = val;
      }
      const year = optInt(args, "year");
      if (year != null) update.year = year;
      const condition = optString(args, "condition");
      if (condition) {
        if (!(VEHICLE_CONDITIONS as readonly string[]).includes(condition)) throw new ToolError("Invalid condition.");
        update.condition = condition;
      }
      for (const key of ["vin", "licensePlate", "color", "notes"]) optionalText(args, key, update, true);
      if (Object.keys(update).length === 0) throw new ToolError("Nothing to update.");
      await v.ref.update(update);
      return { id: v.id, updated: Object.keys(update) };
    },
  },
  {
    name: "assign_vehicle",
    description: "Assign a driver to a vehicle (ends the current assignment first).",
    inputSchema: {
      type: "object",
      properties: { vehicleID: schema.string("Vehicle ID"), employeeUID: schema.string("Employee uid"), notes: schema.string("Notes") },
      required: ["vehicleID", "employeeUID"],
    },
    capability: "fleet.manage",
    handler: async (args, ctx) => {
      const v = await requireVehicle(ctx, reqString(args, "vehicleID"));
      assertActiveVehicle(v);
      const employee = await requireActiveEmployee(ctx, reqString(args, "employeeUID"));
      const now = Timestamp.now();
      const batch = ctx.db.batch();
      await closeOpen(ctx, batch, "vehicleAssignments", "vehicleID", v.id, "unassignedAt", now);
      const assignment: Record<string, unknown> = {
        vehicleID: v.id,
        vehicleName: v.get("name") ?? "",
        employeeUID: employee.uid,
        employeeName: employee.name,
        assignedAt: now,
      };
      const notes = optString(args, "notes");
      if (notes) assignment.notes = notes;
      const ref = ctx.company.collection("vehicleAssignments").doc();
      batch.set(ref, assignment);
      batch.update(v.ref, { currentDriverUID: employee.uid, currentDriverName: employee.name, currentAssignedAt: now });
      await batch.commit();
      return { assignmentID: ref.id, vehicleID: v.id, employeeUID: employee.uid };
    },
  },
  {
    name: "unassign_vehicle",
    description: "Remove the current driver from a vehicle.",
    inputSchema: { type: "object", properties: { vehicleID: schema.string("Vehicle ID") }, required: ["vehicleID"] },
    capability: "fleet.manage",
    handler: async (args, ctx) => {
      const v = await requireVehicle(ctx, reqString(args, "vehicleID"));
      const batch = ctx.db.batch();
      await closeOpen(ctx, batch, "vehicleAssignments", "vehicleID", v.id, "unassignedAt", Timestamp.now());
      batch.update(v.ref, CLEAR_DRIVER);
      await batch.commit();
      return { vehicleID: v.id, unassigned: true };
    },
  },
  {
    name: "log_vehicle_maintenance",
    description: "Record maintenance performed on a vehicle.",
    inputSchema: {
      type: "object",
      properties: {
        vehicleID: schema.string("Vehicle ID"),
        type: schema.enumOf(MAINTENANCE_TYPES, "Maintenance type"),
        description: schema.string("What was done"),
        mileage: schema.integer("Odometer reading"),
        cost: schema.number("Cost"),
        performedByName: schema.string("Who did the work"),
        notes: schema.string("Notes"),
      },
      required: ["vehicleID", "type", "description"],
    },
    capability: "fleet.manage",
    handler: async (args, ctx) => {
      const v = await requireVehicle(ctx, reqString(args, "vehicleID"));
      const type = reqString(args, "type");
      if (!(MAINTENANCE_TYPES as readonly string[]).includes(type)) throw new ToolError("Invalid maintenance type.");
      const data: Record<string, unknown> = {
        vehicleID: v.id,
        vehicleName: v.get("name") ?? "",
        type,
        description: reqString(args, "description"),
        performedAt: Timestamp.now(),
      };
      const mileage = optInt(args, "mileage");
      const cost = optNumber(args, "cost");
      if (mileage != null) data.mileage = mileage;
      if (cost != null) data.cost = cost;
      optionalText(args, "performedByName", data, false);
      optionalText(args, "notes", data, false);
      const ref = await ctx.company.collection("vehicleMaintenance").add(data);
      return { maintenanceID: ref.id };
    },
  },
  {
    name: "set_vehicle_retired",
    description: "Retire a vehicle (ends its assignment) or reactivate it.",
    inputSchema: {
      type: "object",
      properties: { vehicleID: schema.string("Vehicle ID"), retired: schema.boolean("true to retire, false to reactivate") },
      required: ["vehicleID", "retired"],
    },
    capability: "fleet.manage",
    handler: async (args, ctx) => {
      const v = await requireVehicle(ctx, reqString(args, "vehicleID"));
      const retired = optBool(args, "retired");
      if (retired == null) throw new ToolError('"retired" is required.');
      if (!retired) {
        await v.ref.update({ isRetired: FieldValue.delete() });
        return { vehicleID: v.id, isRetired: false };
      }
      const batch = ctx.db.batch();
      await closeOpen(ctx, batch, "vehicleAssignments", "vehicleID", v.id, "unassignedAt", Timestamp.now());
      batch.update(v.ref, { isRetired: true, ...CLEAR_DRIVER });
      await batch.commit();
      return { vehicleID: v.id, isRetired: true };
    },
  },
  {
    name: "delete_vehicle",
    description: "Permanently delete a vehicle.",
    inputSchema: { type: "object", properties: { vehicleID: schema.string("Vehicle ID") }, required: ["vehicleID"] },
    capability: "fleet.delete",
    handler: async (args, ctx) => {
      const v = await requireVehicle(ctx, reqString(args, "vehicleID"));
      await v.ref.delete();
      return { deleted: v.id };
    },
  },
];
