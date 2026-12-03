import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Firestore } from "firebase-admin/firestore";
import { NextRequest } from "next/server";
import { CAPABILITIES } from "@/lib/permissions";
import { AdminNotConfiguredError } from "@/lib/firebase-admin";
import { authenticateMcpCaller, bearerToken, findEmployeeForUid, McpAuthError, type McpAuthDeps, type McpCaller } from "@/lib/mcp/auth";
import { ALL_TOOLS, callableInvoker, callTool, handleRpc, toolsFor } from "@/lib/mcp/server";
import type { ToolContext } from "@/lib/mcp/types";
import { POST } from "@/app/api/mcp/route";
import { admin, employee, manager } from "./fixtures";

const asCaller = (s: typeof admin): McpCaller => ({ ...s, companyID: "co-1", employeeDocID: s.uid, name: s.uid, email: `${s.uid}@x.test`, idToken: "tok" });

/** A context whose Firestore throws if a tool touches it. */
function untouchableContext(caller: McpCaller): ToolContext {
  const boom = new Proxy({}, { get: () => () => { throw new Error("Firestore must not be touched"); } });
  return {
    db: boom as Firestore,
    caller,
    company: boom as ToolContext["company"],
    auth: () => { throw new Error("Auth must not be touched"); },
    callFunction: () => { throw new Error("Functions must not be called"); },
  };
}

function deps(overrides: Partial<McpAuthDeps> = {}): McpAuthDeps {
  return {
    verifyIdToken: async (t) => (t === "good" ? { uid: "u1", email: "u1@x.test" } : Promise.reject(new Error("bad token"))),
    findEmployee: async () => ({ companyID: "co-1", docID: "u1", data: { name: "Una", isManager: true, managePermissions: ["manageFleet"] } }),
    ...overrides,
  };
}

async function authError(promise: Promise<unknown>): Promise<McpAuthError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(McpAuthError);
    return err as McpAuthError;
  }
  throw new Error("expected authentication to fail");
}

describe("MCP authentication", () => {
  it("parses bearer tokens strictly", () => {
    expect(bearerToken("Bearer abc")).toBe("abc");
    expect(bearerToken("bearer abc ")).toBe("abc");
    expect(bearerToken("abc")).toBeNull();
    expect(bearerToken("Bearer a b")).toBeNull();
    expect(bearerToken(null)).toBeNull();
  });

  it("rejects a missing token with 401 without verifying anything", async () => {
    const verify = vi.fn();
    expect((await authError(authenticateMcpCaller(null, deps({ verifyIdToken: verify })))).status).toBe(401);
    expect(verify).not.toHaveBeenCalled();
  });

  it("rejects an invalid or revoked token with 401", async () => {
    expect((await authError(authenticateMcpCaller("Bearer nope", deps()))).status).toBe(401);
  });

  it("returns 503 when Firebase Admin is not configured, never an open path", async () => {
    const err = await authError(
      authenticateMcpCaller("Bearer good", deps({ verifyIdToken: () => Promise.reject(new AdminNotConfiguredError()) }))
    );
    expect(err.status).toBe(503);
  });

  it("returns 503, not 401, when Google rejects the server's own credentials", async () => {
    const rejected = Object.assign(new Error("failed to fetch a valid Google OAuth2 access token"), { code: "app/invalid-credential" });
    const err = await authError(authenticateMcpCaller("Bearer good", deps({ verifyIdToken: () => Promise.reject(rejected) })));
    expect(err.status).toBe(503);
  });

  it("rejects users with no employee record and deactivated employees with 403", async () => {
    expect((await authError(authenticateMcpCaller("Bearer good", deps({ findEmployee: async () => null })))).status).toBe(403);
    const inactive = deps({ findEmployee: async () => ({ companyID: "co-1", docID: "u1", data: { isActive: false, isAdmin: true } }) });
    expect((await authError(authenticateMcpCaller("Bearer good", inactive))).status).toBe(403);
  });

  it("builds the caller from the token uid and the employee record's company and permissions", async () => {
    const caller = await authenticateMcpCaller("Bearer good", deps());
    expect(caller).toMatchObject({ uid: "u1", companyID: "co-1", name: "Una", isAdmin: false, isManager: true, managePermissions: ["manageFleet"], idToken: "good" });
  });

  it("treats admin and manager as exclusive, like iOS", async () => {
    const both = deps({ findEmployee: async () => ({ companyID: "co-1", docID: "u1", data: { isAdmin: true, isManager: true } }) });
    expect(await authenticateMcpCaller("Bearer good", both)).toMatchObject({ isAdmin: true, isManager: false });
  });
});

/** Just enough of Firestore for findEmployeeForUid. */
function fakeDb(docs: Record<string, Record<string, unknown>>): Firestore {
  const snap = (path: string) => ({
    id: path.split("/").pop()!,
    exists: path in docs,
    data: () => docs[path],
    ref: { path },
  });
  const query = (prefix: string, filter: (path: string) => boolean) => ({
    where: (field: string, _op: string, value: unknown) => {
      const matches = Object.keys(docs).filter((p) => filter(p) && docs[p][field] === value);
      const result = { empty: matches.length === 0, docs: matches.map(snap) };
      return { limit: () => ({ get: async () => result }), get: async () => result };
    },
    doc: (id: string) => ({ get: async () => snap(`${prefix}/${id}`), collection: (name: string) => collection(`${prefix}/${id}/${name}`) }),
  });
  const collection = (path: string) => query(path, (p) => p.startsWith(`${path}/`) && p.split("/").length === path.split("/").length + 1);
  return {
    collection,
    collectionGroup: (name: string) => query("", (p) => p.split("/").at(-2) === name),
  } as unknown as Firestore;
}

describe("findEmployeeForUid", () => {
  it("uses userCompanyIndex when the employee there belongs to the uid", async () => {
    const db = fakeDb({
      "userCompanyIndex/u1": { companyID: "co-1" },
      "companies/co-1/Employees/u1": { uid: "u1", name: "Una" },
    });
    expect(await findEmployeeForUid(db, "u1")).toMatchObject({ companyID: "co-1", docID: "u1" });
  });

  it("ignores an index entry pointing at a company where the uid is not an employee", async () => {
    const db = fakeDb({
      "userCompanyIndex/u1": { companyID: "victim-co" },
      "companies/victim-co/Employees/u1": { uid: "someone-else" },
      "companies/co-1/Employees/abc": { uid: "u1" },
    });
    expect(await findEmployeeForUid(db, "u1")).toMatchObject({ companyID: "co-1", docID: "abc" });
  });

  it("refuses to guess when the uid is an employee of two companies and no index exists", async () => {
    const db = fakeDb({
      "companies/a/Employees/x": { uid: "u1" },
      "companies/b/Employees/y": { uid: "u1" },
    });
    await expect(findEmployeeForUid(db, "u1")).rejects.toBeInstanceOf(McpAuthError);
  });

  it("returns 403 for a uid in two companies even when userCompanyIndex names one of them", async () => {
    const db = fakeDb({
      "userCompanyIndex/u1": { companyID: "a" },
      "companies/a/Employees/u1": { uid: "u1", isAdmin: true },
      "companies/b/Employees/y": { uid: "u1" },
    });
    const err = await authError(findEmployeeForUid(db, "u1"));
    expect(err.status).toBe(403);
  });

  it("counts a uid-less Employees/{uid} doc in the indexed company toward the multi-company check", async () => {
    const db = fakeDb({
      "userCompanyIndex/u1": { companyID: "a" },
      "companies/a/Employees/u1": { name: "legacy, no uid field" },
      "companies/b/Employees/y": { uid: "u1" },
    });
    expect((await authError(findEmployeeForUid(db, "u1"))).status).toBe(403);
  });

  it("allows several docs for the uid inside one company and prefers the indexed Employees/{uid}", async () => {
    const db = fakeDb({
      "userCompanyIndex/u1": { companyID: "a" },
      "companies/a/Employees/u1": { uid: "u1", name: "Direct" },
      "companies/a/Employees/old": { uid: "u1", name: "Old" },
    });
    expect(await findEmployeeForUid(db, "u1")).toMatchObject({ companyID: "a", docID: "u1" });
  });

  it("finds the indexed company's doc by uid field when it is not stored at Employees/{uid}", async () => {
    const db = fakeDb({
      "userCompanyIndex/u1": { companyID: "a" },
      "companies/a/Employees/abc": { uid: "u1" },
    });
    expect(await findEmployeeForUid(db, "u1")).toMatchObject({ companyID: "a", docID: "abc" });
  });

  it("returns null for someone who is not an employee", async () => {
    expect(await findEmployeeForUid(fakeDb({}), "u1")).toBeNull();
  });
});

describe("MCP tool permissions", () => {
  const names = (c: McpCaller) => toolsFor(c).map((t) => t.name);

  it("declares unique tools with known capabilities", () => {
    expect(new Set(ALL_TOOLS.map((t) => t.name)).size).toBe(ALL_TOOLS.length);
    for (const t of ALL_TOOLS) expect(CAPABILITIES).toContain(t.capability);
  });

  it("covers every area in the brief", () => {
    const all = ALL_TOOLS.map((t) => t.name);
    for (const required of [
      "list_inventory", "list_warehouses", "create_product", "create_category", "create_unit_type", "create_employee",
      "checkout_equipment", "return_equipment", "report_equipment_repair", "approve_equipment_repair", "assign_vehicle",
      "create_purchase_order", "receive_purchase_order", "submit_inventory_request", "complete_inventory_request",
      "inventory_request_history", "bulk_edit_history", "inventory_events", "inventory_valuation", "fieldroutes_audit",
      "fieldroutes_backfill", "link_fieldroutes_chemical", "update_notification_settings", "bulk_edit_inventory",
    ]) {
      expect(all).toContain(required);
    }
  });

  it("lists every tool for an admin", () => {
    expect(names(asCaller(admin))).toHaveLength(ALL_TOOLS.length);
  });

  it("lists only a manager's granted areas", () => {
    const list = names(asCaller(manager));
    expect(list).toEqual(expect.arrayContaining(["create_product", "update_product", "bulk_edit_inventory", "receive_purchase_order", "list_orders_to_receive", "cancel_purchase_order", "bulk_edit_history"]));
    for (const forbidden of ["delete_product", "create_employee", "list_vehicles", "create_purchase_order", "list_purchase_orders", "inventory_valuation", "fieldroutes_audit", "create_warehouse", "link_fieldroutes_chemical", "list_pending_requests"]) {
      expect(list).not.toContain(forbidden);
    }
  });

  it("gives a regular employee only the everyday tools", () => {
    expect(names(asCaller(employee)).sort()).toEqual(
      [
        "get_equipment", "get_notification_settings", "list_categories", "list_equipment", "list_inventory", "list_my_requests",
        "list_products", "list_unit_types", "list_warehouses", "report_equipment_repair", "return_equipment",
        "submit_inventory_request", "update_notification_settings", "whoami",
      ].sort()
    );
  });

  it("refuses a forbidden call before touching Firestore", async () => {
    const result = await callTool("create_employee", { name: "x", email: "x@y.z", password: "secret1" }, untouchableContext(asCaller(manager)));
    expect(result).toMatchObject({ isError: true });
    expect(result.content[0].text).toMatch(/permission/);
  });

  it("refuses unknown tools", async () => {
    expect(await callTool("drop_database", {}, untouchableContext(asCaller(admin)))).toMatchObject({ isError: true });
  });

  it("answers tools/list with the caller's tools only", async () => {
    const res = await handleRpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, untouchableContext(asCaller(employee)));
    expect((res?.result as { tools: unknown[] }).tools).toHaveLength(toolsFor(asCaller(employee)).length);
  });

  it("does not answer notifications", async () => {
    expect(await handleRpc({ jsonrpc: "2.0", method: "notifications/initialized" }, untouchableContext(asCaller(admin)))).toBeNull();
  });

  it("whoami reports the token identity, not arguments", async () => {
    const result = await callTool("whoami", { uid: "someone-else", companyID: "other" }, untouchableContext(asCaller(employee)));
    expect(JSON.parse(result.content[0].text)).toMatchObject({ uid: "employee-1", companyID: "co-1" });
  });
});

describe("callable functions", () => {
  it("forwards the caller's own ID token", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ result: { datesProcessed: 3 } }), { status: 200 }));
    const invoke = callableInvoker("proj", "user-token", fetchImpl as unknown as typeof fetch);
    expect(await invoke("backfillFieldroutesData", { startDate: "2026-01-01" })).toEqual({ datesProcessed: 3 });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://us-central1-proj.cloudfunctions.net/backfillFieldroutesData");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer user-token");
  });
});

describe("POST /api/mcp", () => {
  const saved = { ...process.env };
  beforeEach(() => {
    delete process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
    delete process.env.FIREBASE_PROJECT_ID;
    delete process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
    delete process.env.MCP_API_KEY;
    for (const adc of ["GOOGLE_APPLICATION_CREDENTIALS", "K_SERVICE", "FUNCTION_TARGET", "GAE_SERVICE"]) delete process.env[adc];
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  const rpc = (headers: Record<string, string> = {}) =>
    new NextRequest("http://localhost/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });

  it("returns 401 without a token", async () => {
    const res = await POST(rpc());
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/Bearer/);
  });

  it("does not accept the old shared API key header", async () => {
    expect((await POST(rpc({ "x-api-key": "anything" }))).status).toBe(401);
  });

  it("fails closed with 503 when Firebase Admin is not configured", async () => {
    expect((await POST(rpc({ authorization: "Bearer some.token.value" }))).status).toBe(503);
  });

  it("returns 503 with a project ID but no service-account key, as on Vercel today", async () => {
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "invntori-test";
    const res = await POST(rpc({ authorization: "Bearer some.token.value" }));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/FIREBASE_SERVICE_ACCOUNT_KEY/);
  });

  it("returns 503 when FIREBASE_SERVICE_ACCOUNT_KEY is not valid JSON", async () => {
    process.env.FIREBASE_SERVICE_ACCOUNT_KEY = Buffer.from("not json").toString("base64");
    expect((await POST(rpc({ authorization: "Bearer some.token.value" }))).status).toBe(503);
  });
});
