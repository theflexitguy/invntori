import type { DocumentData, DocumentSnapshot, QueryDocumentSnapshot } from "firebase-admin/firestore";
import { canSeeWarehouse } from "@/lib/permissions";
import { toPlain } from "@/lib/mcp/args";
import { ToolError, type ToolContext } from "@/lib/mcp/types";

export function docOut(d: DocumentSnapshot<DocumentData> | QueryDocumentSnapshot<DocumentData>): { id: string } & Record<string, unknown> {
  return { id: d.id, ...(toPlain(d.data() ?? {}) as Record<string, unknown>) };
}

export async function visibleWarehouses(ctx: ToolContext) {
  const snap = await ctx.company.collection("warehouses").get();
  return snap.docs.filter((d) => canSeeWarehouse(ctx.caller, { officeID: d.data().officeID }));
}

/** A warehouse in the caller's company that their offices allow them to see. */
export async function requireWarehouse(ctx: ToolContext, warehouseID: string) {
  const snap = await ctx.company.collection("warehouses").doc(warehouseID).get();
  if (!snap.exists || !canSeeWarehouse(ctx.caller, { officeID: snap.get("officeID") })) {
    throw new ToolError(`Warehouse ${warehouseID} not found.`);
  }
  return snap;
}

export async function requireDoc(ctx: ToolContext, collection: string, id: string, label: string) {
  const snap = await ctx.company.collection(collection).doc(id).get();
  if (!snap.exists) throw new ToolError(`${label} ${id} not found.`);
  return snap;
}

/** An active employee of the caller's company, as an assignment target. */
export async function requireActiveEmployee(ctx: ToolContext, uid: string) {
  const employees = ctx.company.collection("Employees");
  let snap: DocumentSnapshot | QueryDocumentSnapshot = await employees.doc(uid).get();
  if (!snap.exists) {
    const q = await employees.where("uid", "==", uid).limit(1).get();
    if (q.empty) throw new ToolError(`Employee ${uid} not found.`);
    snap = q.docs[0];
  }
  const data = snap.data() ?? {};
  if (data.isActive === false) throw new ToolError(`Employee ${uid} is deactivated.`);
  return { uid: typeof data.uid === "string" ? data.uid : snap.id, docID: snap.id, name: String(data.name ?? ""), data };
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
