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
