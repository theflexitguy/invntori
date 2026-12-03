/** Planning for CSV bulk upload: pure, so the rules can be tested without Firestore or Auth. */

import { newEmployeeDoc, type EmployeeForm } from "@/lib/employee-records";
import { errorMessage, provisionEmployee, recordsFailureMessage, type ProvisionSteps } from "@/lib/employee-provisioning";
import type { PermissionSubject } from "@/lib/permissions";

// ── Employees ───────────────────────────────────────────────────────────────

export interface EmployeeImportRow {
  name: string;
  email: string;
  role: string;
  customFields: Record<string, string>;
  error?: string;
}

/** Flags rows that can't be imported: admin role without grant rights, repeated or already-registered emails. */
export function validateEmployeeRows(
  rows: EmployeeImportRow[],
  editor: PermissionSubject,
  existingEmails: Iterable<string>
): EmployeeImportRow[] {
  const taken = new Set([...existingEmails].map((e) => e.trim().toLowerCase()));
  const seen = new Set<string>();
  return rows.map((row) => {
    if (row.error) return row;
    const email = row.email.trim().toLowerCase();
    let error: string | undefined;
    if (row.role === "admin" && !editor.isAdmin) error = "Only admins can add admins";
    else if (taken.has(email)) error = "an employee with this email already exists";
    else if (seen.has(email)) error = "email appears more than once in this file";
    seen.add(email);
    return error ? { ...row, error } : row;
  });
}

/**
 * The record for a bulk-imported employee. It carries the Auth uid (so sign-in
 * and MCP auth can find it) and the doc is stored at Employees/{uid}.
 */
export function importedEmployeeDoc(
  row: EmployeeImportRow,
  editor: PermissionSubject,
  ids: { uid: string; companyID: string },
  invitedAt: unknown
): Record<string, unknown> {
  const form: EmployeeForm = {
    name: row.name,
    email: row.email,
    isAdmin: row.role === "admin",
    isManager: row.role === "manager",
    managePermissions: [],
    officeIDs: [],
    customFields: row.customFields,
    fieldroutesEmployeeID: null,
  };
  return {
    ...newEmployeeDoc(form, editor, ids),
    isActive: true,
    inviteStatus: "pending",
    invitedAt,
    aiConsentAccepted: false,
  };
}

export type EmployeeImportResult =
  | { email: string; added: true; passwordEmailSent: boolean }
  | { email: string; added: false; reason: string };

/**
 * One CSV row: account, then records (the account is deleted if they fail),
 * then the password-setup email. The email is only reported as sent if it was.
 */
export async function importEmployeeRow(
  email: string,
  steps: ProvisionSteps & { sendPasswordSetup(email: string): Promise<void> }
): Promise<EmployeeImportResult> {
  const result = await provisionEmployee(steps);
  if (!result.ok) {
    if (result.stage === "records") return { email, added: false, reason: recordsFailureMessage(result) };
    const code = (result.error as { code?: string } | null)?.code;
    const reason =
      code === "auth/email-already-in-use"
        ? "a sign-in account already exists for this email; add them with Add Employee instead"
        : errorMessage(result.error);
    return { email, added: false, reason };
  }
  try {
    await steps.sendPasswordSetup(email);
    return { email, added: true, passwordEmailSent: true };
  } catch {
    return { email, added: true, passwordEmailSent: false };
  }
}

/** The success and error banners for an employee import. */
export function summarizeEmployeeImport(results: EmployeeImportResult[]): { result: string | null; error: string | null } {
  const added = results.filter((r) => r.added);
  const unsent = added.filter((r) => !r.passwordEmailSent).map((r) => r.email);
  const failed = results.flatMap((r) => (r.added ? [] : [`${r.email}: ${r.reason}`]));
  const plural = (n: number, word: string) => `${n} ${word}${n !== 1 ? "s" : ""}`;

  let result: string | null = null;
  if (added.length > 0) {
    const sent = added.length - unsent.length;
    const emails =
      unsent.length === 0
        ? added.length === 1
          ? "A password-setup email was sent."
          : "A password-setup email was sent to each."
        : sent === 0
          ? "No password-setup emails could be sent."
          : `A password-setup email was sent to ${sent} of them.`;
    result = `${plural(added.length, "employee")} added. ${emails}`;
  }

  const errors: string[] = [];
  if (failed.length > 0) errors.push(`${failed.length} not added — ${failed.join("; ")}.`);
  if (unsent.length > 0) {
    errors.push(
      `Password-setup email could not be sent to ${unsent.join(", ")}. They were added; use Reset Password on their employee page, or have them use Forgot password at sign-in.`
    );
  }
  return { result, error: errors.length > 0 ? errors.join(" ") : null };
}

/** A password nobody sees: the employee sets their own through the reset email. */
export function randomPassword(random: (n: number) => Uint8Array): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
  return Array.from(random(24), (b) => alphabet[b % alphabet.length]).join("");
}

// ── Inventory ───────────────────────────────────────────────────────────────

export interface InventoryImportRow {
  name: string;
  category: string;
  quantity: number;
  unit: string;
  reorderThreshold: number;
  customFields: Record<string, string>;
  error?: string;
}

export interface CatalogProduct {
  id: string;
  name: string;
}

export interface InventoryImportPlan {
  /** Catalog products to create (one per distinct name not already in the catalog). */
  newProducts: { id: string; data: { name: string; category: string; unit: string; details: Record<string, string>; isRetired: false; reorderThreshold: number } }[];
  /** Stock to add in the chosen warehouse, keyed by catalog product ID. */
  stock: { productID: string; name: string; category: string; unit: string; quantity: number; details: Record<string, string> }[];
}

const keyOf = (name: string) => name.trim().toLowerCase();

/**
 * Each row resolves to a catalog product by name (case-insensitive): an
 * existing one, or a new product created with the row's category, unit,
 * threshold and details. Rows for the same product are summed. The warehouse
 * stock doc uses the product's ID, as every other screen expects.
 */
export function planInventoryImport(
  rows: InventoryImportRow[],
  catalog: CatalogProduct[],
  newID: () => string
): InventoryImportPlan {
  const byName = new Map(catalog.map((p) => [keyOf(p.name), { id: p.id, name: p.name }]));
  const plan: InventoryImportPlan = { newProducts: [], stock: [] };
  const stockByProduct = new Map<string, InventoryImportPlan["stock"][number]>();

  for (const row of rows) {
    if (row.error) continue;
    const key = keyOf(row.name);
    let product = byName.get(key);
    if (!product) {
      product = { id: newID(), name: row.name.trim() };
      byName.set(key, product);
      plan.newProducts.push({
        id: product.id,
        data: {
          name: row.name.trim(),
          category: row.category,
          unit: row.unit,
          details: row.customFields,
          isRetired: false,
          reorderThreshold: Math.max(0, Math.floor(row.reorderThreshold)),
        },
      });
    }
    const productID = product.id;
    const quantity = Math.max(0, Math.floor(row.quantity));
    const existing = stockByProduct.get(productID);
    if (existing) {
      existing.quantity += quantity;
      existing.details = { ...existing.details, ...row.customFields };
    } else {
      const entry = { productID, name: product.name, category: row.category, unit: row.unit, quantity, details: row.customFields };
      stockByProduct.set(productID, entry);
      plan.stock.push(entry);
    }
  }
  return plan;
}

// ── Inventory import reruns ─────────────────────────────────────────────────
//
// Stock is added with increment() across several batches, so a failed import
// can leave some rows applied. Each stock write also adds the import's ID to
// the stock doc's `importIDs` in the same write, and a rerun of the same file
// skips stock docs that already carry it, instead of counting them twice.

export const IMPORT_IDS_FIELD = "importIDs";

/** Firestore caps a batch at 500 writes; stay well under it. */
export const MAX_BATCH_WRITES = 400;

/**
 * The same file into the same warehouse always gets the same ID, whatever the
 * row order. Only valid rows count, normalised the way the import reads them.
 */
export async function inventoryImportFingerprint(warehouseID: string, rows: InventoryImportRow[]): Promise<string> {
  const canonical = rows
    .filter((r) => !r.error)
    .map((r) =>
      JSON.stringify([
        keyOf(r.name),
        r.category.trim(),
        r.unit.trim(),
        Math.max(0, Math.floor(r.quantity)),
        Math.max(0, Math.floor(r.reorderThreshold)),
        Object.entries(r.customFields).sort(([a], [b]) => a.localeCompare(b)),
      ])
    )
    .sort();
  const bytes = new TextEncoder().encode(JSON.stringify([warehouseID, canonical]));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return `imp-${Array.from(digest.slice(0, 12), (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** Importing the same file again on purpose starts a new generation: `imp-…`, `imp-….2`, `imp-….3`. */
export function importGenerationID(fingerprint: string, generation: number): string {
  return generation <= 1 ? fingerprint : `${fingerprint}.${generation}`;
}

function generationOf(fingerprint: string, importID: string): number {
  if (importID === fingerprint) return 1;
  const m = importID.startsWith(`${fingerprint}.`) ? /^\d+$/.exec(importID.slice(fingerprint.length + 1)) : null;
  return m ? Number(m[0]) : 0;
}

export type ImportStock = InventoryImportPlan["stock"][number];

export interface InventoryImportRun {
  importID: string;
  /** Stock not yet applied under `importID`. */
  pending: ImportStock[];
  /** Stock an earlier run of this import already added. */
  skipped: ImportStock[];
}

/**
 * Resumes the latest run of this file (skipping stock it already added), or,
 * with `again`, starts a new run that adds everything once more.
 * `appliedImports` is each existing stock doc's `importIDs` in the warehouse.
 */
export function resolveInventoryImportRun(
  fingerprint: string,
  plan: InventoryImportPlan,
  appliedImports: ReadonlyMap<string, readonly string[]>,
  again = false
): InventoryImportRun {
  let latest = 0;
  for (const ids of appliedImports.values()) {
    for (const id of ids) latest = Math.max(latest, generationOf(fingerprint, id));
  }
  const importID = importGenerationID(fingerprint, again ? Math.max(latest, 1) + 1 : Math.max(latest, 1));
  const run: InventoryImportRun = { importID, pending: [], skipped: [] };
  for (const s of plan.stock) {
    (appliedImports.get(s.productID)?.includes(importID) ? run.skipped : run.pending).push(s);
  }
  return run;
}

/** Reads `importIDs` off a stock doc, ignoring anything malformed. */
export function readImportIDs(data: Record<string, unknown>): string[] {
  const raw = data[IMPORT_IDS_FIELD];
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : [];
}

export interface PlannedWrite {
  /** Path segments below companies/{cid}. */
  path: string[];
  data: Record<string, unknown>;
  merge?: boolean;
}

/**
 * The writes for one import run, grouped so each group must land together: a
 * new product, its zero stock in the other warehouses and its stock here
 * share a group, so a rerun never finds a product without its stock docs.
 * Firestore sentinels are passed in so this stays testable.
 */
export function inventoryImportWrites(
  plan: InventoryImportPlan,
  run: InventoryImportRun,
  target: { warehouseID: string; allWarehouseIDs: string[] },
  sentinels: { increment(n: number): unknown; addImportID(id: string): unknown; now(): unknown }
): PlannedWrite[][] {
  const fresh = new Map(plan.newProducts.map((p) => [p.id, p.data]));
  return run.pending.map((s) => {
    const product = fresh.get(s.productID);
    const group: PlannedWrite[] = [];
    if (product) {
      group.push({ path: ["products", s.productID], data: { ...product, createdAt: sentinels.now() } });
      for (const w of target.allWarehouseIDs) {
        if (w === target.warehouseID) continue;
        group.push({
          path: ["warehouses", w, "inventory", s.productID],
          data: { name: product.name, category: product.category, unit: product.unit, reorderThreshold: product.reorderThreshold, quantity: 0 },
        });
      }
    }
    group.push({
      path: ["warehouses", target.warehouseID, "inventory", s.productID],
      data: {
        name: s.name, category: s.category, unit: s.unit, warehouseID: target.warehouseID, details: s.details,
        quantity: sentinels.increment(s.quantity),
        [IMPORT_IDS_FIELD]: sentinels.addImportID(run.importID),
        ...(product ? { reorderThreshold: product.reorderThreshold } : {}),
      },
      merge: true,
    });
    return group;
  });
}

/** Packs groups into batches without splitting a group. */
export function packBatches<T>(groups: T[][], max = MAX_BATCH_WRITES): T[][] {
  const batches: T[][] = [];
  let current: T[] = [];
  for (const group of groups) {
    if (current.length > 0 && current.length + group.length > max) {
      batches.push(current);
      current = [];
    }
    current.push(...group);
  }
  if (current.length > 0) batches.push(current);
  return batches;
}
