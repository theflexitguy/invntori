import { adminDb } from "@/lib/firebase-admin";
import { FieldValue } from "firebase-admin/firestore";

// ── Types ──────────────────────────────────────────────────────────────────

export interface McpTool {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}

type ToolResult = { content: Array<{ type: "text"; text: string }> };

function ok(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function cid(companyID: string) {
  return adminDb.collection("companies").doc(companyID);
}

// ── Tool definitions ───────────────────────────────────────────────────────

export const TOOLS: McpTool[] = [
  // ── Inventory ────────────────────────────────────────────────────────────
  {
    name: "list_inventory",
    description: "List all inventory items across all warehouses. Optionally filter by warehouse ID or category.",
    inputSchema: {
      type: "object",
      properties: {
        warehouse_id: { type: "string", description: "Filter to a specific warehouse ID" },
        category: { type: "string", description: "Filter by category name" },
        low_stock_only: { type: "boolean", description: "Only return items at or below reorder threshold" },
      },
    },
  },
  {
    name: "update_inventory_quantity",
    description: "Set the quantity of an inventory item in a specific warehouse.",
    inputSchema: {
      type: "object",
      properties: {
        warehouse_id: { type: "string", description: "The warehouse ID" },
        item_id: { type: "string", description: "The inventory item ID" },
        quantity: { type: "number", description: "New quantity (must be >= 0)" },
      },
      required: ["warehouse_id", "item_id", "quantity"],
    },
  },
  {
    name: "create_inventory_item",
    description: "Add a new inventory item (product) to a specific warehouse.",
    inputSchema: {
      type: "object",
      properties: {
        warehouse_id: { type: "string", description: "Destination warehouse ID" },
        name: { type: "string", description: "Item name" },
        quantity: { type: "number", description: "Starting quantity" },
        unit: { type: "string", description: "Unit of measure (e.g. oz, gallon)" },
        category: { type: "string", description: "Category name" },
        reorder_threshold: { type: "number", description: "Low-stock reorder threshold" },
      },
      required: ["warehouse_id", "name", "quantity"],
    },
  },
  // ── Warehouses ────────────────────────────────────────────────────────────
  {
    name: "list_warehouses",
    description: "List all warehouses for the company.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "create_warehouse",
    description: "Create a new warehouse.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Warehouse name" },
        location: { type: "string", description: "Physical address or description" },
      },
      required: ["name"],
    },
  },
  {
    name: "update_warehouse",
    description: "Update a warehouse's name or location.",
    inputSchema: {
      type: "object",
      properties: {
        warehouse_id: { type: "string" },
        name: { type: "string" },
        location: { type: "string" },
      },
      required: ["warehouse_id"],
    },
  },
  // ── Products ──────────────────────────────────────────────────────────────
  {
    name: "list_products",
    description: "List all products (product catalog, not warehouse inventory).",
    inputSchema: {
      type: "object",
      properties: {
        include_retired: { type: "boolean", description: "Include retired products" },
      },
    },
  },
  {
    name: "create_product",
    description: "Add a new product to the catalog. It will be seeded at 0 quantity in all existing warehouses.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        category: { type: "string" },
        unit: { type: "string" },
        reorder_threshold: { type: "number" },
        unit_cost: { type: "number" },
      },
      required: ["name"],
    },
  },
  {
    name: "update_product",
    description: "Update an existing product.",
    inputSchema: {
      type: "object",
      properties: {
        product_id: { type: "string" },
        name: { type: "string" },
        category: { type: "string" },
        unit: { type: "string" },
        reorder_threshold: { type: "number" },
        unit_cost: { type: "number" },
        is_retired: { type: "boolean" },
      },
      required: ["product_id"],
    },
  },
  // ── Categories & Unit Types ───────────────────────────────────────────────
  {
    name: "list_categories",
    description: "List all inventory categories.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "create_category",
    description: "Create a new inventory category.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"],
    },
  },
  {
    name: "list_unit_types",
    description: "List all unit types (oz, gallon, bottle, etc.).",
    inputSchema: { type: "object", properties: {} },
  },
  // ── Employees ─────────────────────────────────────────────────────────────
  {
    name: "list_employees",
    description: "List all employees. Optionally filter by active status.",
    inputSchema: {
      type: "object",
      properties: {
        active_only: { type: "boolean", description: "Only return active employees" },
      },
    },
  },
  {
    name: "get_employee",
    description: "Get details for a specific employee by ID.",
    inputSchema: {
      type: "object",
      properties: { employee_id: { type: "string" } },
      required: ["employee_id"],
    },
  },
  {
    name: "create_employee",
    description: "Create a new employee.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        email: { type: "string" },
        role: { type: "string" },
        is_admin: { type: "boolean" },
        is_manager: { type: "boolean" },
        warehouse_id: { type: "string" },
      },
      required: ["name"],
    },
  },
  {
    name: "update_employee",
    description: "Update an existing employee.",
    inputSchema: {
      type: "object",
      properties: {
        employee_id: { type: "string" },
        name: { type: "string" },
        email: { type: "string" },
        role: { type: "string" },
        is_admin: { type: "boolean" },
        is_manager: { type: "boolean" },
        is_active: { type: "boolean" },
        warehouse_id: { type: "string" },
      },
      required: ["employee_id"],
    },
  },
  // ── Equipment ─────────────────────────────────────────────────────────────
  {
    name: "list_equipment",
    description: "List all equipment. Optionally filter by status.",
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["available", "checkedOut", "inRepair", "retired"],
          description: "Filter by equipment status",
        },
      },
    },
  },
  {
    name: "create_equipment",
    description: "Add new equipment to the inventory.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        category: { type: "string" },
        serial_number: { type: "string" },
        notes: { type: "string" },
      },
      required: ["name"],
    },
  },
  {
    name: "checkout_equipment",
    description: "Check out equipment to an employee.",
    inputSchema: {
      type: "object",
      properties: {
        equipment_id: { type: "string" },
        employee_uid: { type: "string" },
        employee_name: { type: "string" },
        notes: { type: "string" },
      },
      required: ["equipment_id", "employee_uid", "employee_name"],
    },
  },
  {
    name: "return_equipment",
    description: "Return equipment from an employee, marking it available.",
    inputSchema: {
      type: "object",
      properties: {
        equipment_id: { type: "string" },
        notes: { type: "string" },
      },
      required: ["equipment_id"],
    },
  },
  {
    name: "report_equipment_repair",
    description: "Report that a piece of equipment needs repair.",
    inputSchema: {
      type: "object",
      properties: {
        equipment_id: { type: "string" },
        equipment_name: { type: "string" },
        reported_by_uid: { type: "string" },
        reported_by_name: { type: "string" },
        description: { type: "string" },
      },
      required: ["equipment_id", "equipment_name", "reported_by_uid", "reported_by_name", "description"],
    },
  },
  // ── Fleet / Vehicles ──────────────────────────────────────────────────────
  {
    name: "list_vehicles",
    description: "List all fleet vehicles.",
    inputSchema: {
      type: "object",
      properties: {
        include_retired: { type: "boolean" },
      },
    },
  },
  {
    name: "create_vehicle",
    description: "Add a new vehicle to the fleet.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Display name / nickname" },
        make: { type: "string" },
        model: { type: "string" },
        year: { type: "number" },
        vin: { type: "string" },
        license_plate: { type: "string" },
        color: { type: "string" },
        condition: { type: "string", enum: ["excellent", "good", "fair", "poor"] },
        notes: { type: "string" },
      },
      required: ["name"],
    },
  },
  {
    name: "assign_vehicle",
    description: "Assign a vehicle to a driver.",
    inputSchema: {
      type: "object",
      properties: {
        vehicle_id: { type: "string" },
        employee_uid: { type: "string" },
        employee_name: { type: "string" },
        notes: { type: "string" },
      },
      required: ["vehicle_id", "employee_uid", "employee_name"],
    },
  },
  {
    name: "unassign_vehicle",
    description: "Unassign a vehicle from its current driver.",
    inputSchema: {
      type: "object",
      properties: {
        vehicle_id: { type: "string" },
        notes: { type: "string" },
      },
      required: ["vehicle_id"],
    },
  },
  // ── Purchase Orders ───────────────────────────────────────────────────────
  {
    name: "list_purchase_orders",
    description: "List purchase orders. Optionally filter by status.",
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["draft", "submitted", "approved", "received", "cancelled"],
        },
      },
    },
  },
  {
    name: "create_purchase_order",
    description: "Create a new purchase order.",
    inputSchema: {
      type: "object",
      properties: {
        vendor_name: { type: "string" },
        notes: { type: "string" },
        warehouse_id: { type: "string" },
        items: {
          type: "array",
          description: "Line items",
          items: {
            type: "object",
            properties: {
              product_name: { type: "string" },
              quantity: { type: "number" },
              unit: { type: "string" },
              unit_cost: { type: "number" },
            },
            required: ["product_name", "quantity", "unit"],
          },
        },
      },
      required: ["vendor_name", "items"],
    },
  },
  {
    name: "update_purchase_order_status",
    description: "Update the status of a purchase order.",
    inputSchema: {
      type: "object",
      properties: {
        order_id: { type: "string" },
        status: {
          type: "string",
          enum: ["draft", "submitted", "approved", "received", "cancelled"],
        },
        notes: { type: "string" },
      },
      required: ["order_id", "status"],
    },
  },
  // ── Inventory Requests ────────────────────────────────────────────────────
  {
    name: "list_inventory_requests",
    description: "List inventory requests. Optionally filter by status.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["Pending", "Completed", "Returned"] },
      },
    },
  },
  {
    name: "create_inventory_request",
    description: "Submit an inventory request on behalf of an employee.",
    inputSchema: {
      type: "object",
      properties: {
        submitted_by: { type: "string", description: "Employee name" },
        submitted_by_uid: { type: "string", description: "Employee UID" },
        warehouse_id: { type: "string" },
        notes: { type: "string" },
        items: {
          type: "array",
          items: {
            type: "object",
            properties: {
              product_name: { type: "string" },
              quantity: { type: "number" },
              unit: { type: "string" },
              warehouse_id: { type: "string" },
            },
            required: ["product_name", "quantity"],
          },
        },
      },
      required: ["submitted_by", "submitted_by_uid", "items"],
    },
  },
  {
    name: "complete_inventory_request",
    description: "Mark an inventory request as completed.",
    inputSchema: {
      type: "object",
      properties: {
        request_id: { type: "string" },
        completed_by_uid: { type: "string" },
        completed_by_name: { type: "string" },
        notes: { type: "string" },
      },
      required: ["request_id", "completed_by_uid", "completed_by_name"],
    },
  },
];

// ── Tool handlers ──────────────────────────────────────────────────────────

export async function callTool(
  name: string,
  args: Record<string, unknown>,
  companyID: string
): Promise<ToolResult> {
  const company = cid(companyID);

  switch (name) {
    // ── Inventory ────────────────────────────────────────────────────────────
    case "list_inventory": {
      const whSnap = await company.collection("warehouses").get();
      const results: unknown[] = [];
      await Promise.all(
        whSnap.docs.map(async (wh) => {
          if (args.warehouse_id && wh.id !== args.warehouse_id) return;
          const invSnap = await wh.ref.collection("inventory").get();
          invSnap.docs.forEach((d) => {
            const item = { id: d.id, warehouseID: wh.id, warehouseName: wh.data().name, ...d.data() };
            if (args.category && (item as Record<string, unknown>).category !== args.category) return;
            if (args.low_stock_only) {
              const qty = (item as Record<string, unknown>).quantity as number ?? 0;
              const thresh = (item as Record<string, unknown>).reorderThreshold as number ?? 0;
              if (thresh === 0 || qty > thresh) return;
            }
            results.push(item);
          });
        })
      );
      results.sort((a, b) =>
        ((a as Record<string, unknown>).name as string ?? "").localeCompare(
          (b as Record<string, unknown>).name as string ?? ""
        )
      );
      return ok(results);
    }

    case "update_inventory_quantity": {
      const { warehouse_id, item_id, quantity } = args as { warehouse_id: string; item_id: string; quantity: number };
      await company
        .collection("warehouses")
        .doc(warehouse_id)
        .collection("inventory")
        .doc(item_id)
        .update({ quantity });
      return ok({ success: true, item_id, quantity });
    }

    case "create_inventory_item": {
      const { warehouse_id, name, quantity = 0, unit, category, reorder_threshold } = args as Record<string, unknown>;
      const data: Record<string, unknown> = { name, quantity };
      if (unit) data.unit = unit;
      if (category) data.category = category;
      if (reorder_threshold != null) data.reorderThreshold = reorder_threshold;
      const ref = await company
        .collection("warehouses")
        .doc(warehouse_id as string)
        .collection("inventory")
        .add(data);
      return ok({ id: ref.id, ...data });
    }

    // ── Warehouses ────────────────────────────────────────────────────────────
    case "list_warehouses": {
      const snap = await company.collection("warehouses").get();
      return ok(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    }

    case "create_warehouse": {
      const data: Record<string, unknown> = { name: args.name };
      if (args.location) data.location = args.location;
      const ref = await company.collection("warehouses").add(data);
      return ok({ id: ref.id, ...data });
    }

    case "update_warehouse": {
      const { warehouse_id, ...fields } = args as Record<string, unknown>;
      const update: Record<string, unknown> = {};
      if (fields.name) update.name = fields.name;
      if (fields.location) update.location = fields.location;
      await company.collection("warehouses").doc(warehouse_id as string).update(update);
      return ok({ success: true, warehouse_id });
    }

    // ── Products ──────────────────────────────────────────────────────────────
    case "list_products": {
      const snap = await company.collection("products").get();
      const products = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (!args.include_retired) {
        return ok(products.filter((p) => !(p as Record<string, unknown>).isRetired));
      }
      return ok(products);
    }

    case "create_product": {
      const whSnap = await company.collection("warehouses").get();
      const data: Record<string, unknown> = { name: args.name };
      if (args.category) data.category = args.category;
      if (args.unit) data.unit = args.unit;
      if (args.reorder_threshold != null) data.reorderThreshold = args.reorder_threshold;
      if (args.unit_cost != null) data.unitCost = args.unit_cost;
      const ref = await company.collection("products").add(data);
      if (whSnap.docs.length > 0) {
        const batch = adminDb.batch();
        const invData = { name: data.name, category: data.category ?? "", unit: data.unit ?? "", reorderThreshold: data.reorderThreshold ?? 0, quantity: 0 };
        for (const wh of whSnap.docs) {
          batch.set(wh.ref.collection("inventory").doc(ref.id), invData);
        }
        await batch.commit();
      }
      return ok({ id: ref.id, ...data });
    }

    case "update_product": {
      const { product_id, ...rest } = args as Record<string, unknown>;
      const update: Record<string, unknown> = {};
      if (rest.name != null) update.name = rest.name;
      if (rest.category != null) update.category = rest.category;
      if (rest.unit != null) update.unit = rest.unit;
      if (rest.reorder_threshold != null) update.reorderThreshold = rest.reorder_threshold;
      if (rest.unit_cost != null) update.unitCost = rest.unit_cost;
      if (rest.is_retired != null) update.isRetired = rest.is_retired;
      await company.collection("products").doc(product_id as string).update(update);
      return ok({ success: true, product_id });
    }

    // ── Categories & Unit Types ───────────────────────────────────────────────
    case "list_categories": {
      const snap = await company.collection("categories").get();
      return ok(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    }

    case "create_category": {
      const ref = await company.collection("categories").add({ categoryname: args.name });
      return ok({ id: ref.id, categoryname: args.name });
    }

    case "list_unit_types": {
      const snap = await company.collection("unitTypes").get();
      return ok(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    }

    // ── Employees ─────────────────────────────────────────────────────────────
    case "list_employees": {
      const snap = await company.collection("Employees").get();
      let employees = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (args.active_only) {
        employees = employees.filter((e) => (e as Record<string, unknown>).isActive !== false);
      }
      return ok(employees.sort((a, b) =>
        ((a as Record<string, unknown>).name as string ?? "").localeCompare(
          (b as Record<string, unknown>).name as string ?? ""
        )
      ));
    }

    case "get_employee": {
      const doc = await company.collection("Employees").doc(args.employee_id as string).get();
      if (!doc.exists) throw new Error(`Employee ${args.employee_id} not found`);
      return ok({ id: doc.id, ...doc.data() });
    }

    case "create_employee": {
      const data: Record<string, unknown> = { name: args.name, isActive: true };
      if (args.email) data.email = args.email;
      if (args.role) data.role = args.role;
      if (args.is_admin != null) data.isAdmin = args.is_admin;
      if (args.is_manager != null) data.isManager = args.is_manager;
      if (args.warehouse_id) data.warehouseID = args.warehouse_id;
      data.createdAt = FieldValue.serverTimestamp();
      const ref = await company.collection("Employees").add(data);
      return ok({ id: ref.id, ...data });
    }

    case "update_employee": {
      const { employee_id, ...rest } = args as Record<string, unknown>;
      const update: Record<string, unknown> = {};
      if (rest.name != null) update.name = rest.name;
      if (rest.email != null) update.email = rest.email;
      if (rest.role != null) update.role = rest.role;
      if (rest.is_admin != null) update.isAdmin = rest.is_admin;
      if (rest.is_manager != null) update.isManager = rest.is_manager;
      if (rest.is_active != null) update.isActive = rest.is_active;
      if (rest.warehouse_id != null) update.warehouseID = rest.warehouse_id;
      await company.collection("Employees").doc(employee_id as string).update(update);
      return ok({ success: true, employee_id });
    }

    // ── Equipment ─────────────────────────────────────────────────────────────
    case "list_equipment": {
      const snap = await company.collection("equipment").get();
      let items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (args.status) {
        items = items.filter((e) => (e as Record<string, unknown>).status === args.status);
      }
      return ok(items);
    }

    case "create_equipment": {
      const data: Record<string, unknown> = { name: args.name, status: "available" };
      if (args.category) data.category = args.category;
      if (args.serial_number) data.serialNumber = args.serial_number;
      if (args.notes) data.notes = args.notes;
      data.createdAt = FieldValue.serverTimestamp();
      const ref = await company.collection("equipment").add(data);
      return ok({ id: ref.id, ...data });
    }

    case "checkout_equipment": {
      const { equipment_id, employee_uid, employee_name, notes } = args as Record<string, unknown>;
      const now = FieldValue.serverTimestamp();
      await company.collection("equipment").doc(equipment_id as string).update({
        status: "checkedOut",
        currentHolderUID: employee_uid,
        currentHolderName: employee_name,
        currentCheckedOutAt: now,
      });
      await company.collection("equipment").doc(equipment_id as string).collection("checkouts").add({
        equipmentID: equipment_id,
        employeeUID: employee_uid,
        employeeName: employee_name,
        checkedOutAt: now,
        ...(notes ? { notes } : {}),
      });
      return ok({ success: true, equipment_id, checkedOutTo: employee_name });
    }

    case "return_equipment": {
      const { equipment_id, notes } = args as Record<string, unknown>;
      const now = FieldValue.serverTimestamp();
      await company.collection("equipment").doc(equipment_id as string).update({
        status: "available",
        currentHolderUID: FieldValue.delete(),
        currentHolderName: FieldValue.delete(),
        currentCheckedOutAt: FieldValue.delete(),
      });
      // Mark the open checkout as returned
      const checkoutsSnap = await company
        .collection("equipment")
        .doc(equipment_id as string)
        .collection("checkouts")
        .where("returnedAt", "==", null)
        .get();
      const batch = adminDb.batch();
      checkoutsSnap.docs.forEach((d) => {
        batch.update(d.ref, { returnedAt: now, ...(notes ? { notes } : {}) });
      });
      await batch.commit();
      return ok({ success: true, equipment_id });
    }

    case "report_equipment_repair": {
      const { equipment_id, equipment_name, reported_by_uid, reported_by_name, description } = args as Record<string, unknown>;
      const now = FieldValue.serverTimestamp();
      await company.collection("equipment").doc(equipment_id as string).update({ status: "inRepair" });
      const ref = await company.collection("equipment").doc(equipment_id as string).collection("repairs").add({
        equipmentID: equipment_id,
        equipmentName: equipment_name,
        reportedByUID: reported_by_uid,
        reportedByName: reported_by_name,
        description,
        status: "reported",
        reportedAt: now,
      });
      return ok({ id: ref.id, success: true });
    }

    // ── Fleet / Vehicles ──────────────────────────────────────────────────────
    case "list_vehicles": {
      const snap = await company.collection("vehicles").get();
      let vehicles = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (!args.include_retired) {
        vehicles = vehicles.filter((v) => !(v as Record<string, unknown>).isRetired);
      }
      return ok(vehicles);
    }

    case "create_vehicle": {
      const data: Record<string, unknown> = { name: args.name };
      (["make", "model", "vin", "color", "notes"] as const).forEach((k) => {
        if (args[k]) data[k] = args[k];
      });
      if (args.year) data.year = args.year;
      if (args.license_plate) data.licensePlate = args.license_plate;
      if (args.condition) data.condition = args.condition;
      data.createdAt = FieldValue.serverTimestamp();
      const ref = await company.collection("vehicles").add(data);
      return ok({ id: ref.id, ...data });
    }

    case "assign_vehicle": {
      const { vehicle_id, employee_uid, employee_name, notes } = args as Record<string, unknown>;
      const now = FieldValue.serverTimestamp();
      await company.collection("vehicles").doc(vehicle_id as string).update({
        currentDriverUID: employee_uid,
        currentDriverName: employee_name,
        currentAssignedAt: now,
      });
      await company.collection("vehicles").doc(vehicle_id as string).collection("assignments").add({
        vehicleID: vehicle_id,
        employeeUID: employee_uid,
        employeeName: employee_name,
        assignedAt: now,
        ...(notes ? { notes } : {}),
      });
      return ok({ success: true, vehicle_id, assignedTo: employee_name });
    }

    case "unassign_vehicle": {
      const { vehicle_id, notes } = args as Record<string, unknown>;
      const now = FieldValue.serverTimestamp();
      await company.collection("vehicles").doc(vehicle_id as string).update({
        currentDriverUID: FieldValue.delete(),
        currentDriverName: FieldValue.delete(),
        currentAssignedAt: FieldValue.delete(),
      });
      const asnSnap = await company
        .collection("vehicles")
        .doc(vehicle_id as string)
        .collection("assignments")
        .where("unassignedAt", "==", null)
        .get();
      const batch = adminDb.batch();
      asnSnap.docs.forEach((d) => {
        batch.update(d.ref, { unassignedAt: now, ...(notes ? { notes } : {}) });
      });
      await batch.commit();
      return ok({ success: true, vehicle_id });
    }

    // ── Purchase Orders ───────────────────────────────────────────────────────
    case "list_purchase_orders": {
      const snap = await company.collection("purchaseOrders").orderBy("createdAt", "desc").get();
      let orders = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (args.status) {
        orders = orders.filter((o) => (o as Record<string, unknown>).status === args.status);
      }
      return ok(orders);
    }

    case "create_purchase_order": {
      const { vendor_name, notes, warehouse_id, items } = args as Record<string, unknown>;
      const data: Record<string, unknown> = {
        vendorName: vendor_name,
        status: "draft",
        items,
        createdAt: FieldValue.serverTimestamp(),
      };
      if (notes) data.notes = notes;
      if (warehouse_id) data.warehouseID = warehouse_id;
      const ref = await company.collection("purchaseOrders").add(data);
      return ok({ id: ref.id, ...data });
    }

    case "update_purchase_order_status": {
      const { order_id, status, notes } = args as Record<string, unknown>;
      const update: Record<string, unknown> = { status };
      if (notes) update.notes = notes;
      await company.collection("purchaseOrders").doc(order_id as string).update(update);
      return ok({ success: true, order_id, status });
    }

    // ── Inventory Requests ────────────────────────────────────────────────────
    case "list_inventory_requests": {
      const snap = await company.collection("inventoryRequests").orderBy("timestamp", "desc").get();
      let requests = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (args.status) {
        requests = requests.filter((r) => (r as Record<string, unknown>).status === args.status);
      }
      return ok(requests);
    }

    case "create_inventory_request": {
      const { submitted_by, submitted_by_uid, warehouse_id, notes, items } = args as Record<string, unknown>;
      const data: Record<string, unknown> = {
        submittedBy: submitted_by,
        submittedByUID: submitted_by_uid,
        status: "Pending",
        items,
        timestamp: FieldValue.serverTimestamp(),
        companyID: companyID,
      };
      if (warehouse_id) data.warehouseID = warehouse_id;
      if (notes) data.notes = notes;
      const ref = await company.collection("inventoryRequests").add(data);
      return ok({ id: ref.id, ...data });
    }

    case "complete_inventory_request": {
      const { request_id, completed_by_uid, completed_by_name, notes } = args as Record<string, unknown>;

      const requestRef = company.collection("inventoryRequests").doc(request_id as string);
      const requestSnap = await requestRef.get();
      if (!requestSnap.exists) throw new Error(`Request ${request_id} not found`);
      const requestDoc = requestSnap.data()!;

      const batch = adminDb.batch();

      // Only deduct inventory if it was not already deducted at submission time (iOS pre-deducts)
      if (requestDoc.inventoryPreDeducted === false) {
        const items: Array<Record<string, unknown>> = requestDoc.items ?? [];
        for (const item of items) {
          const whID = (item.warehouseID ?? requestDoc.warehouseID) as string | undefined;
          const prodID = item.productID as string | undefined;
          const qty = (item.quantity as number | undefined) ?? 0;
          if (!whID || !prodID || qty <= 0) continue;
          const invRef = company
            .collection("warehouses").doc(whID)
            .collection("inventory").doc(prodID);
          batch.update(invRef, { quantity: FieldValue.increment(-qty) });
        }
      }

      const update: Record<string, unknown> = {
        status: "Completed",
        completedAt: FieldValue.serverTimestamp(),
        completedBy: completed_by_uid,
        completedByName: completed_by_name,
      };
      if (notes) update.notes = notes;
      batch.update(requestRef, update);

      await batch.commit();
      return ok({ success: true, request_id });
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}
