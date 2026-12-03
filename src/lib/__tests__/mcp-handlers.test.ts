import { describe, it, expect, vi } from "vitest";
import { assetTools } from "@/lib/mcp/tools/assets";
import { inventoryTools } from "@/lib/mcp/tools/inventory";
import { orderTools } from "@/lib/mcp/tools/orders";
import { peopleTools } from "@/lib/mcp/tools/people";
import { ToolError, type McpTool, type ToolContext } from "@/lib/mcp/types";
import { FakeFirestore } from "@/lib/__tests__/helpers/fake-firestore";

const CO = "companies/co";

function setup(seed: Record<string, Record<string, unknown>>, over: { caller?: Partial<ToolContext["caller"]>; auth?: ToolContext["auth"] } = {}) {
  const fake = new FakeFirestore(seed);
  const db = fake.asFirestore();
  const ctx: ToolContext = {
    db,
    caller: {
      uid: "u1", isAdmin: true, isManager: false, managePermissions: [],
      companyID: "co", employeeDocID: "u1", name: "Ada", email: "a@x.com", idToken: "t",
      ...over.caller,
    },
    company: db.collection("companies").doc("co"),
    auth: over.auth ?? (() => { throw new Error("unused"); }),
    callFunction: async () => ({}),
  };
  const run = (tools: McpTool[], name: string, args: Record<string, unknown>) => {
    const tool = tools.find((t) => t.name === name);
    if (!tool) throw new Error(`no tool ${name}`);
    return tool.handler(args, ctx);
  };
  return { fake, run };
}

describe("submit_inventory_request", () => {
  it("merges duplicate lines so the recorded quantity matches the stock removed", async () => {
    const { fake, run } = setup({
      [`${CO}/warehouses/wh1`]: { name: "Main" },
      [`${CO}/warehouses/wh1/inventory/p1`]: { name: "Widget", unit: "ea", quantity: 10 },
    });
    const result = (await run(orderTools, "submit_inventory_request", {
      warehouseID: "wh1",
      items: [{ productID: "p1", quantity: 8 }, { productID: "p1", quantity: 8 }],
    })) as { items: { productID: string; quantity: number }[] };

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ productID: "p1", quantity: 10 });
    expect(fake.read(`${CO}/warehouses/wh1/inventory/p1`)?.quantity).toBe(0);
  });
});

describe("complete_inventory_request", () => {
  it("does not inflate stock when an older web request (no inventoryPreDeducted) is returned", async () => {
    const { fake, run } = setup({
      [`${CO}/warehouses/wh1/inventory/p1`]: { quantity: 5 },
      [`${CO}/inventoryRequests/r1`]: {
        status: "Pending",
        items: [{ productID: "p1", productName: "Widget", quantity: 5, unit: "ea", warehouseID: "wh1" }],
      },
    });
    await run(orderTools, "complete_inventory_request", { requestID: "r1", returned: { p1: 5 } });
    expect(fake.read(`${CO}/warehouses/wh1/inventory/p1`)?.quantity).toBe(5);
  });

  it("still credits returns for a request that was pre-deducted", async () => {
    const { fake, run } = setup({
      [`${CO}/warehouses/wh1/inventory/p1`]: { quantity: 0 },
      [`${CO}/inventoryRequests/r1`]: {
        status: "Pending",
        inventoryPreDeducted: true,
        items: [{ productID: "p1", productName: "Widget", quantity: 5, unit: "ea", warehouseID: "wh1" }],
      },
    });
    await run(orderTools, "complete_inventory_request", { requestID: "r1", returned: { p1: 5 } });
    expect(fake.read(`${CO}/warehouses/wh1/inventory/p1`)?.quantity).toBe(5);
  });
});

describe("list_inventory lowStockOnly", () => {
  it("uses the reorder threshold stored on the catalog product", async () => {
    const { run } = setup({
      [`${CO}/warehouses/wh1`]: { name: "Main" },
      [`${CO}/products/low`]: { name: "Low", reorderThreshold: 10 },
      [`${CO}/products/fine`]: { name: "Fine", reorderThreshold: 2 },
      [`${CO}/products/none`]: { name: "None" },
      [`${CO}/products/retired`]: { name: "Old", reorderThreshold: 10, isRetired: true },
      [`${CO}/warehouses/wh1/inventory/low`]: { name: "Low", quantity: 4 },
      [`${CO}/warehouses/wh1/inventory/fine`]: { name: "Fine", quantity: 50 },
      [`${CO}/warehouses/wh1/inventory/none`]: { name: "None", quantity: 0 },
      [`${CO}/warehouses/wh1/inventory/retired`]: { name: "Old", quantity: 0 },
    });
    const out = (await run(inventoryTools, "list_inventory", { lowStockOnly: true })) as {
      warehouses: { items: { id: string; reorderThreshold: number }[] }[];
    };
    expect(out.warehouses[0].items.map((i) => i.id)).toEqual(["low"]);
    expect(out.warehouses[0].items[0].reorderThreshold).toBe(10);
  });
});

describe("reject_equipment_repair", () => {
  const seed = (status: string) => ({
    [`${CO}/equipmentRepairs/r1`]: { status, equipmentID: "e1" },
    [`${CO}/equipment/e1`]: { status: "inRepair" },
  });

  it("refuses to reject an approved repair, leaving the equipment in repair", async () => {
    const { fake, run } = setup(seed("approved"));
    await expect(run(assetTools, "reject_equipment_repair", { repairID: "r1", note: "no" })).rejects.toBeInstanceOf(ToolError);
    expect(fake.read(`${CO}/equipmentRepairs/r1`)?.status).toBe("approved");
    expect(fake.read(`${CO}/equipment/e1`)?.status).toBe("inRepair");
  });

  it("refuses an in-progress repair", async () => {
    const { run } = setup(seed("inProgress"));
    await expect(run(assetTools, "reject_equipment_repair", { repairID: "r1", note: "no" })).rejects.toThrow(/Only reported/);
  });

  it("rejects a reported repair", async () => {
    const { fake, run } = setup(seed("reported"));
    await run(assetTools, "reject_equipment_repair", { repairID: "r1", note: "not needed" });
    expect(fake.read(`${CO}/equipmentRepairs/r1`)).toMatchObject({ status: "rejected", responseNote: "not needed" });
  });
});

describe("cancel_purchase_order", () => {
  it("refuses a completed order and writes nothing", async () => {
    const { fake, run } = setup({ [`${CO}/purchaseOrders/po1`]: { status: "Completed" } });
    await expect(run(orderTools, "cancel_purchase_order", { purchaseOrderID: "po1", reason: "oops" })).rejects.toThrow(/Completed/);
    expect(fake.read(`${CO}/purchaseOrders/po1`)?.status).toBe("Completed");
    expect(fake.paths(`${CO}/purchaseOrders/po1/receipts`)).toEqual([]);
  });

  it("does not overwrite an order completed while the cancel is in flight", async () => {
    const { fake, run } = setup({ [`${CO}/purchaseOrders/po1`]: { status: "Pending" } });
    fake.beforeCommit = () => fake.write(`${CO}/purchaseOrders/po1`, { status: "Completed" }, true);
    await expect(run(orderTools, "cancel_purchase_order", { purchaseOrderID: "po1", reason: "late" })).rejects.toThrow(/Completed/);
    expect(fake.read(`${CO}/purchaseOrders/po1`)?.status).toBe("Completed");
    expect(fake.paths(`${CO}/purchaseOrders/po1/receipts`)).toEqual([]);
    expect(fake.transactionRuns).toBe(2);
  });

  it("cancels an open order with a receipt entry", async () => {
    const { fake, run } = setup({ [`${CO}/purchaseOrders/po1`]: { status: "Pending" } });
    await run(orderTools, "cancel_purchase_order", { purchaseOrderID: "po1", reason: "wrong vendor" });
    expect(fake.read(`${CO}/purchaseOrders/po1`)).toMatchObject({ status: "Cancelled", cancelledReason: "wrong vendor" });
    expect(fake.paths(`${CO}/purchaseOrders/po1/receipts`)).toHaveLength(1);
  });
});

describe("create_employee", () => {
  const fakeAuth = () => {
    const users = new Set<string>();
    const api = {
      createUser: vi.fn(async () => (users.add("new-uid"), { uid: "new-uid" })),
      deleteUser: vi.fn(async (uid: string) => void users.delete(uid)),
    };
    return { users, api, auth: (() => api) as unknown as ToolContext["auth"] };
  };

  it("deletes the new sign-in account when the employee records fail to save", async () => {
    const { users, api, auth } = fakeAuth();
    const { fake, run } = setup({}, { auth });
    fake.failNextBatch = new Error("permission-denied");
    await expect(run(peopleTools, "create_employee", { name: "Bo", email: "bo@x.com", password: "secret1" })).rejects.toThrow(
      /permission-denied.*sign-in account was removed/
    );
    expect(api.deleteUser).toHaveBeenCalledWith("new-uid");
    expect(users.size).toBe(0);
    expect(fake.paths(`${CO}/Employees`)).toEqual([]);
    expect(fake.paths("userCompanyIndex")).toEqual([]);
  });

  it("writes the employee and index together on success", async () => {
    const { api, auth } = fakeAuth();
    const { fake, run } = setup({}, { auth });
    await run(peopleTools, "create_employee", { name: "Bo", email: "bo@x.com", password: "secret1" });
    expect(api.deleteUser).not.toHaveBeenCalled();
    expect(fake.read(`${CO}/Employees/new-uid`)).toMatchObject({ uid: "new-uid", companyID: "co", name: "Bo" });
    expect(fake.read("userCompanyIndex/new-uid")).toMatchObject({ companyID: "co" });
  });
});

describe("update_employee self-escalation", () => {
  const hr = { uid: "m1", employeeDocID: "m1", isAdmin: false, isManager: true, managePermissions: ["manageEmployees"] };
  const seed = {
    [`${CO}/Employees/m1`]: { uid: "m1", name: "Mo", email: "mo@x.com", isManager: true, managePermissions: ["manageEmployees"] },
    [`${CO}/Employees/e2`]: { uid: "e2", name: "Eve", email: "eve@x.com", isManager: true, managePermissions: [] },
  };

  it("refuses a manager granting themselves permissions and writes nothing", async () => {
    const { fake, run } = setup(seed, { caller: hr });
    await expect(
      run(peopleTools, "update_employee", { employeeID: "m1", managePermissions: ["manageEmployees", "deleteEmployees", "viewDashboard"] })
    ).rejects.toThrow(/your own permissions/);
    expect(fake.read(`${CO}/Employees/m1`)?.managePermissions).toEqual(["manageEmployees"]);
  });

  it("refuses a manager changing their own Manager flag", async () => {
    const { run } = setup(seed, { caller: hr });
    await expect(run(peopleTools, "update_employee", { employeeID: "m1", isManager: false })).rejects.toThrow(/Manager role/);
  });

  it("catches the caller's own record stored under a different doc ID", async () => {
    const { run } = setup(
      { [`${CO}/Employees/legacy`]: { uid: "m1", name: "Mo", isManager: true, managePermissions: ["manageEmployees"] } },
      { caller: { ...hr, employeeDocID: "legacy" } }
    );
    await expect(run(peopleTools, "update_employee", { employeeID: "legacy", managePermissions: ["manageEmployees", "manageFleet"] })).rejects.toThrow(
      /your own permissions/
    );
  });

  it("lets a manager edit their own name without touching their permissions", async () => {
    const { fake, run } = setup(seed, { caller: hr });
    await run(peopleTools, "update_employee", { employeeID: "m1", name: "Morgan" });
    expect(fake.read(`${CO}/Employees/m1`)).toMatchObject({ name: "Morgan", isManager: true, managePermissions: ["manageEmployees"] });
  });

  it("still lets a manager edit someone else's permissions", async () => {
    const { fake, run } = setup(seed, { caller: hr });
    await run(peopleTools, "update_employee", { employeeID: "e2", managePermissions: ["manageEmployees"] });
    expect(fake.read(`${CO}/Employees/e2`)?.managePermissions).toEqual(["manageEmployees"]);
  });

  it("lets an admin change a manager's permissions", async () => {
    const { fake, run } = setup(seed);
    await run(peopleTools, "update_employee", { employeeID: "m1", managePermissions: ["manageEmployees", "deleteEmployees"] });
    expect(fake.read(`${CO}/Employees/m1`)?.managePermissions).toEqual(["manageEmployees", "deleteEmployees"]);
  });
});
