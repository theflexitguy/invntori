"use client";

import { useEffect, useRef, useState } from "react";
import {
  arrayUnion, collection, doc, getDocs, writeBatch, serverTimestamp, Timestamp, increment,
} from "firebase/firestore";
import { useRouter } from "next/navigation";
import { db, createEmployeeAuthUser, sendEmployeePasswordReset } from "@/lib/firebase";
import {
  importedEmployeeDoc,
  importEmployeeRow,
  inventoryImportFingerprint,
  inventoryImportWrites,
  packBatches,
  planInventoryImport,
  randomPassword,
  readImportIDs,
  resolveInventoryImportRun,
  summarizeEmployeeImport,
  validateEmployeeRows,
  type EmployeeImportResult,
} from "@/lib/bulk-import";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/permissions";
import { Spinner } from "@/components/ui/Spinner";
import { LargeTitle, CaptionHeader, Group, PickerRow, SegmentedControl } from "@/components/ui/ios";
import { CheckCircleIcon, XCircleIcon } from "@/components/layout/nav";

// ── Types ──────────────────────────────────────────────────────────────────

type UploadMode = "Employees" | "Inventory" | "Fleet";

interface EmployeeRow { name: string; email: string; role: string; customFields: Record<string, string>; error?: string; }
interface InventoryRow { name: string; category: string; quantity: number; unit: string; reorderThreshold: number; customFields: Record<string, string>; error?: string; }
interface VehicleRow { name: string; make: string; model: string; year: number; condition: string; vin: string; licensePlate: string; color: string; notes: string; customFields: Record<string, string>; error?: string; }

const MODES: { value: UploadMode; label: string }[] = [
  { value: "Employees", label: "Employees" },
  { value: "Inventory", label: "Inventory" },
  { value: "Fleet", label: "Fleet" },
];

// ── LLM Prompts ────────────────────────────────────────────────────────────

const LLM_PROMPTS: Record<UploadMode, string> = {
  Employees: `I need to import employees into our inventory management system. The CSV must use these columns:

name,email,role

Rules:
- role must be one of: admin, manager, employee
- Include the header row, one row per employee

For any extra employee attributes (department, job title, certifications, etc.), add columns prefixed with cf_ — e.g. cf_Department, cf_JobTitle. Add as many as you need.

Output only the CSV — header row first, no explanation or markdown.

My data:
[PASTE YOUR DATA HERE]`,

  Inventory: `I need to import inventory items. The CSV must use these columns:

name,category,quantity,unit,reorderThreshold

Rules:
- quantity and reorderThreshold must be plain numbers
- unit is the measurement unit (e.g. Gallon, Bottle, Lb, Each)
- Include the header row, one row per item

For any extra item attributes (supplier, SKU, storage location, etc.), add columns prefixed with cf_ — e.g. cf_Supplier, cf_SKU. Add as many as you need.

Output only the CSV — header row first, no explanation or markdown.

My data:
[PASTE YOUR DATA HERE]`,

  Fleet: `I need to import fleet vehicles. The CSV must use these columns — keep all of them even if blank:

name,make,model,year,condition,vin,licensePlate,color,notes

Rules:
- name: short label like "Truck 01" or "Service Van A"
- condition: excellent, good, fair, or poor
- year: 4-digit number
- Leave optional columns blank if unknown — do not remove them

For any extra vehicle attributes (department, mileage, next service date, insurance, etc.), add them as additional columns prefixed with cf_ — e.g. cf_Department, cf_CurrentMiles, cf_NextOilChange. Add as many cf_ columns as you need.

Output only the CSV text — header row first, one vehicle per row, no explanation or markdown.

My data:
[PASTE YOUR DATA HERE]`,
};

// ── Templates ──────────────────────────────────────────────────────────────

const TEMPLATES: Record<UploadMode, { csv: string; filename: string }> = {
  Employees: {
    filename: "employees_template.csv",
    csv: "name,email,role,cf_Department,cf_JobTitle\nJane Smith,jane@example.com,employee,Operations,Technician\nBob Jones,bob@example.com,manager,Operations,Route Manager\nAlex Rivera,alex@example.com,admin,,",
  },
  Inventory: {
    filename: "inventory_template.csv",
    csv: "name,category,quantity,unit,reorderThreshold,cf_Supplier,cf_SKU\nTermidor SC,Termiticides,5,Gallon,2,Univar Solutions,TER-001\nSuspend SC,Insecticides,12,Bottle,4,Do My Own Pest Control,SUS-002\nTalstar P,Insecticides,8,Lb,3,,",
  },
  Fleet: {
    filename: "fleet_template.csv",
    csv: "name,make,model,year,condition,vin,licensePlate,color,notes,cf_Department,cf_CurrentMiles,cf_NextOilChange\nTruck 01,Ford,F-150,2024,good,1FTFW1E80MFA00001,ABC-1234,White,,Operations,33944,36000\nTruck 02,Chevrolet,Silverado,2023,fair,,,Blue,Needs oil change soon,,28500,30000\nVan 01,Ford,Transit,2022,excellent,,,White,,Service,,",
  },
};

// ── CSV Helpers ─────────────────────────────────────────────────────────────

function splitLine(line: string): string[] {
  const result: string[] = [];
  let cur = "";
  let inQ = false;
  for (const ch of line) {
    if (ch === '"') { inQ = !inQ; }
    else if (ch === "," && !inQ) { result.push(cur.trim()); cur = ""; }
    else { cur += ch; }
  }
  result.push(cur.trim());
  return result;
}

function parseCSV(raw: string): { headers: string[]; rows: string[][] } {
  const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length) return { headers: [], rows: [] };
  const headers = splitLine(lines[0]).map(h => h.toLowerCase());
  const rows = lines.slice(1).map(splitLine);
  return { headers, rows };
}

function col(row: string[], headers: string[], name: string): string {
  const i = headers.indexOf(name);
  return i >= 0 && i < row.length ? row[i] : "";
}

function parseEmployees(raw: string): EmployeeRow[] {
  const { headers, rows } = parseCSV(raw);
  const valid = ["admin", "manager", "employee"];
  const cfHeaders = headers.filter(h => h.startsWith("cf_"));
  return rows.map(row => {
    const name = col(row, headers, "name");
    const email = col(row, headers, "email");
    const role = col(row, headers, "role").toLowerCase();
    const customFields: Record<string, string> = {};
    for (const h of cfHeaders) { const v = col(row, headers, h); if (v) customFields[h.slice(3)] = v; }
    let error: string | undefined;
    if (!name) error = "name is required";
    else if (!email.includes("@")) error = "invalid email";
    else if (!valid.includes(role)) error = "role must be: admin, manager, or employee";
    return { name, email, role, customFields, error };
  });
}

function parseInventory(raw: string, warehouseID: string): InventoryRow[] {
  const { headers, rows } = parseCSV(raw);
  const cfHeaders = headers.filter(h => h.startsWith("cf_"));
  return rows.map(row => {
    const name = col(row, headers, "name");
    const category = col(row, headers, "category");
    const quantity = parseFloat(col(row, headers, "quantity"));
    const unit = col(row, headers, "unit");
    const reorderThreshold = parseFloat(col(row, headers, "reorderthreshold") || col(row, headers, "reorder_threshold") || "0");
    const customFields: Record<string, string> = {};
    for (const h of cfHeaders) { const v = col(row, headers, h); if (v) customFields[h.slice(3)] = v; }
    let error: string | undefined;
    if (!name) error = "name is required";
    else if (isNaN(quantity) || quantity < 0) error = "quantity must be a number";
    else if (!unit) error = "unit is required";
    else if (!warehouseID) error = "select a warehouse first";
    return { name, category, quantity: isNaN(quantity) ? 0 : Math.floor(quantity), unit, reorderThreshold: isNaN(reorderThreshold) ? 0 : reorderThreshold, customFields, error };
  });
}

function parseFleet(raw: string): VehicleRow[] {
  const { headers, rows } = parseCSV(raw);
  const validConditions = ["excellent", "good", "fair", "poor"];
  const currentYear = new Date().getFullYear();
  const cfHeaders = headers.filter(h => h.startsWith("cf_"));

  return rows.map(row => {
    const name = col(row, headers, "name");
    const make = col(row, headers, "make");
    const model = col(row, headers, "model");
    const yearStr = col(row, headers, "year");
    const year = parseInt(yearStr);
    const condition = col(row, headers, "condition").toLowerCase();
    const vin = col(row, headers, "vin");
    const licensePlate = col(row, headers, "licenseplate") || col(row, headers, "license_plate");
    const color = col(row, headers, "color");
    const notes = col(row, headers, "notes");
    const customFields: Record<string, string> = {};
    for (const h of cfHeaders) {
      const val = col(row, headers, h);
      if (val) customFields[h.slice(3)] = val; // strip "cf_"
    }
    let error: string | undefined;
    if (!name) error = "name is required";
    else if (!make) error = "make is required";
    else if (!model) error = "model is required";
    else if (isNaN(year) || year < 1900 || year > currentYear + 1) error = "year must be a valid 4-digit number";
    else if (!validConditions.includes(condition)) error = "condition must be: excellent, good, fair, or poor";
    return { name, make, model, year: isNaN(year) ? 0 : year, condition, vin, licensePlate, color, notes, customFields, error };
  });
}

// ── CSV Helpers ─────────────────────────────────────────────────────────────

function downloadCSV(filename: string, content: string) {
  const blob = new Blob([content], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

// ── Components ─────────────────────────────────────────────────────────────

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  function copy() {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }
  return (
    <button
      onClick={copy}
      className="text-[13px] font-medium text-[#0A84FF] active:opacity-60 transition-opacity shrink-0"
    >
      {copied ? "Copied!" : label}
    </button>
  );
}

function TemplateCard({
  title, description, headers, example, llmPrompt, templateCSV, templateFilename,
}: {
  title: string; description: string; headers: string; example: string;
  llmPrompt: string; templateCSV: string; templateFilename: string;
}) {
  return (
    <div className="bg-[#1C1C1E] rounded-[16px] p-4 space-y-4">
      <div className="flex items-start gap-3">
        <div className="flex-1">
          <p className="text-[17px] font-semibold text-white">{title}</p>
          <p className="text-[13px] text-[rgba(235,235,245,0.6)] mt-1 leading-snug">{description}</p>
        </div>
        <button
          onClick={() => downloadCSV(templateFilename, templateCSV)}
          className="flex items-center gap-1.5 shrink-0 text-[13px] font-semibold text-[#0A84FF] active:opacity-60 transition-opacity pt-0.5"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 3v12m0 0l-4-4m4 4l4-4M3 17v2a2 2 0 002 2h14a2 2 0 002-2v-2" />
          </svg>
          Template
        </button>
      </div>

      <div className="space-y-2">
        <p className="text-[12px] font-semibold text-[rgba(235,235,245,0.5)] uppercase tracking-wider">Required columns</p>
        <div className="flex items-center justify-between gap-2 bg-[#2C2C2E] rounded-[10px] px-3 py-2">
          <code className="text-[13px] text-[#30D158] font-mono break-all">{headers}</code>
          <CopyButton text={headers} />
        </div>
      </div>

      <div className="space-y-2">
        <p className="text-[12px] font-semibold text-[rgba(235,235,245,0.5)] uppercase tracking-wider">Example rows</p>
        <div className="flex items-start justify-between gap-2 bg-[#2C2C2E] rounded-[10px] px-3 py-2">
          <pre className="text-[12px] text-[rgba(235,235,245,0.7)] font-mono whitespace-pre-wrap break-all flex-1">{example}</pre>
          <CopyButton text={`${headers}\n${example}`} label="Copy CSV" />
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <p className="text-[12px] font-semibold text-[rgba(235,235,245,0.5)] uppercase tracking-wider">Prompt for AI (ChatGPT, Claude, etc.)</p>
          <CopyButton text={llmPrompt} label="Copy prompt" />
        </div>
        <div className="bg-[#2C2C2E] rounded-[10px] px-3 py-2">
          <pre className="text-[12px] text-[rgba(235,235,245,0.55)] font-mono whitespace-pre-wrap leading-relaxed">{llmPrompt}</pre>
        </div>
      </div>
    </div>
  );
}

function DropZone({ onFile, label }: { onFile: (content: string) => void; label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  function read(file: File) {
    const reader = new FileReader();
    reader.onload = (e) => onFile((e.target?.result as string) ?? "");
    reader.readAsText(file, "utf-8");
  }

  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => { e.preventDefault(); setDragging(false); const f = e.dataTransfer.files[0]; if (f) read(f); }}
      onClick={() => ref.current?.click()}
      className={`border-2 border-dashed rounded-[14px] py-8 flex flex-col items-center justify-center gap-2 cursor-pointer transition-colors ${
        dragging ? "border-[#0A84FF] bg-[#0A84FF]/10" : "border-[#38383A] hover:border-[#0A84FF]/60"
      }`}
    >
      <input ref={ref} type="file" accept=".csv,.txt" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) read(f); e.target.value = ""; }} />
      <svg className="w-8 h-8 text-[rgba(235,235,245,0.3)]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
      </svg>
      <p className="text-[15px] text-[rgba(235,235,245,0.6)]">{label}</p>
      <p className="text-[13px] text-[rgba(235,235,245,0.3)]">Drop a .csv file here or tap to browse</p>
    </div>
  );
}

function PreviewRow({ label, sublabel, error }: { label: string; sublabel: string; error?: string }) {
  return (
    <div className={`flex items-start gap-3 p-3 rounded-[10px] ${error ? "bg-[#FF453A]/10" : "bg-[#2C2C2E]"}`}>
      {error
        ? <XCircleIcon className="w-5 h-5 text-[#FF453A] shrink-0 mt-0.5" />
        : <CheckCircleIcon className="w-5 h-5 text-[#30D158] shrink-0 mt-0.5" />}
      <div className="min-w-0">
        <p className="text-[15px] text-white font-medium">{label}</p>
        <p className="text-[13px] text-[rgba(235,235,245,0.6)]">{sublabel}</p>
        {error && <p className="text-[12px] text-[#FF453A] mt-0.5">{error}</p>}
      </div>
    </div>
  );
}

// ── Page ────────────────────────────────────────────────────────────────────

export default function BulkUploadPage() {
  const { user } = useAuth();
  const router = useRouter();

  const [mode, setMode] = useState<UploadMode>("Employees");
  const [warehouses, setWarehouses] = useState<{ id: string; name: string }[]>([]);
  const [warehouseID, setWarehouseID] = useState("");

  const [existingEmails, setExistingEmails] = useState<string[]>([]);
  const [employeeRows, setEmployeeRows] = useState<EmployeeRow[]>([]);
  const [inventoryRows, setInventoryRows] = useState<InventoryRow[]>([]);
  const [vehicleRows, setVehicleRows] = useState<VehicleRow[]>([]);

  const [confirmed, setConfirmed] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [offerRepeat, setOfferRepeat] = useState(false);

  useEffect(() => {
    if (user && !can(user, "company.bulkUpload")) router.replace("/admin");
  }, [user, router]);

  useEffect(() => {
    if (!user?.companyID) return;
    getDocs(collection(db, "companies", user.companyID, "Employees")).then(snap => {
      setExistingEmails(snap.docs.map(d => String(d.data().email ?? "")).filter(Boolean));
    });
  }, [user]);

  useEffect(() => {
    if (!user?.companyID) return;
    getDocs(collection(db, "companies", user.companyID, "warehouses")).then(snap => {
      const whs = snap.docs.map(d => ({ id: d.id, name: d.data().name as string })).sort((a, b) => a.name.localeCompare(b.name));
      setWarehouses(whs);
      if (whs.length) setWarehouseID(whs[0].id);
    });
  }, [user]);

  function reset() {
    setEmployeeRows([]); setInventoryRows([]); setVehicleRows([]);
    setConfirmed(false); setResult(null); setError(null); setOfferRepeat(false);
  }

  function handleFile(content: string) {
    reset();
    if (mode === "Employees") {
      setEmployeeRows(user ? validateEmployeeRows(parseEmployees(content), user, existingEmails) : []);
    } else if (mode === "Inventory") setInventoryRows(parseInventory(content, warehouseID));
    else setVehicleRows(parseFleet(content));
  }

  // ── Upload handlers ────────────────────────────────────────────────────

  /**
   * Each employee gets a real Firebase Auth account (random password, then a
   * reset email) and a record at Employees/{uid} with that uid, like Add
   * Employee. Rows are processed one at a time so a failure only skips that
   * row; an account whose records fail to save is deleted again.
   */
  async function uploadEmployees() {
    if (!user?.companyID) return;
    const cid = user.companyID;
    setUploading(true); setError(null);
    const results: EmployeeImportResult[] = [];
    for (const row of employeeRows.filter(r => !r.error)) {
      const email = row.email.trim().toLowerCase();
      results.push(
        await importEmployeeRow(email, {
          createAccount: () => createEmployeeAuthUser(email, randomPassword((n) => crypto.getRandomValues(new Uint8Array(n)))),
          writeRecords: async (uid) => {
            const batch = writeBatch(db);
            batch.set(doc(db, "companies", cid, "Employees", uid), importedEmployeeDoc(row, user, { uid, companyID: cid }, serverTimestamp()));
            batch.set(doc(db, "userCompanyIndex", uid), { companyID: cid, updatedAt: Timestamp.now() }, { merge: true });
            await batch.commit();
          },
          sendPasswordSetup: sendEmployeePasswordReset,
        })
      );
    }
    const added = results.filter((r) => r.added).map((r) => r.email);
    const summary = summarizeEmployeeImport(results);
    if (added.length > 0) {
      setExistingEmails((prev) => [...prev, ...added]);
      setEmployeeRows([]);
    }
    setResult(summary.result);
    setError(summary.error);
    setUploading(false); setConfirmed(false);
  }

  /**
   * Rows resolve to catalog products (existing by name, or newly created), and
   * the warehouse stock doc uses the product ID, so imported items can be
   * requested, reordered and show their threshold. New products are also
   * stocked at 0 in every other warehouse, as Add Product does.
   *
   * Rerunning the same file after a failure only adds what the failed run did
   * not (see resolveInventoryImportRun). `again` deliberately adds it all once
   * more, for when the same stock really arrived twice.
   */
  async function uploadInventory(again = false) {
    if (!user?.companyID || !warehouseID) return;
    const cid = user.companyID;
    setUploading(true); setError(null); setResult(null); setOfferRepeat(false);
    try {
      const [productSnap, warehouseSnap, stockSnap, fingerprint] = await Promise.all([
        getDocs(collection(db, "companies", cid, "products")),
        getDocs(collection(db, "companies", cid, "warehouses")),
        getDocs(collection(db, "companies", cid, "warehouses", warehouseID, "inventory")),
        inventoryImportFingerprint(warehouseID, inventoryRows),
      ]);
      const plan = planInventoryImport(
        inventoryRows,
        productSnap.docs.map((d) => ({ id: d.id, name: String(d.data().name ?? "") })),
        () => doc(collection(db, "companies", cid, "products")).id
      );
      const applied = new Map(stockSnap.docs.map((d) => [d.id, readImportIDs(d.data())]));
      const run = resolveInventoryImportRun(fingerprint, plan, applied, again);
      const plural = (n: number, word: string) => `${n} ${word}${n !== 1 ? "s" : ""}`;

      if (run.pending.length === 0) {
        setError(
          `This file was already imported into this warehouse (${plural(run.skipped.length, "item")}). Nothing was added. ` +
            "If this stock really arrived again, import it again as new stock."
        );
        setOfferRepeat(true);
        return;
      }

      const groups = inventoryImportWrites(
        plan,
        run,
        { warehouseID, allWarehouseIDs: warehouseSnap.docs.map((w) => w.id) },
        { increment, addImportID: (id) => arrayUnion(id), now: serverTimestamp }
      );
      let written = 0;
      try {
        for (const writes of packBatches(groups)) {
          const batch = writeBatch(db);
          for (const w of writes) {
            const ref = doc(db, "companies", cid, ...w.path);
            if (w.merge) batch.set(ref, w.data, { merge: true });
            else batch.set(ref, w.data);
          }
          await batch.commit();
          written += writes.filter((w) => w.path[0] === "warehouses" && w.path[1] === warehouseID).length;
        }
      } catch (e) {
        setError(
          `Upload stopped: ${(e as Error).message}. ${plural(written, "item")} of ${run.pending.length} were added before it stopped. ` +
            "Upload the same file again to add the rest; items already added will be skipped."
        );
        return;
      }

      const created = plan.newProducts.filter((p) => run.pending.some((s) => s.productID === p.id)).length;
      const skippedNote = run.skipped.length > 0 ? ` ${plural(run.skipped.length, "item")} already added by an earlier run of this file ${run.skipped.length !== 1 ? "were" : "was"} skipped.` : "";
      setResult(`${plural(run.pending.length, "item")} added to inventory (${plural(created, "new catalog product")}).${skippedNote}`);
      setInventoryRows([]);
    } catch (e) {
      setError(`Upload failed: ${(e as Error).message}`);
    } finally {
      setUploading(false); setConfirmed(false);
    }
  }

  async function uploadFleet() {
    if (!user?.companyID) return;
    setUploading(true); setError(null);
    const batch = writeBatch(db);
    let count = 0;
    for (const row of vehicleRows.filter(r => !r.error)) {
      const ref = doc(collection(db, "companies", user.companyID, "vehicles"));
      const data: Record<string, unknown> = {
        name: row.name, make: row.make, model: row.model,
        year: row.year, condition: row.condition,
        createdAt: serverTimestamp(),
      };
      if (row.vin) data.vin = row.vin;
      if (row.licensePlate) data.licensePlate = row.licensePlate;
      if (row.color) data.color = row.color;
      if (row.notes) data.notes = row.notes;
      if (Object.keys(row.customFields).length) data.customFields = row.customFields;
      batch.set(ref, data);
      count++;
    }
    try {
      await batch.commit();
      setResult(`${count} vehicle${count !== 1 ? "s" : ""} added to your fleet.`);
      setVehicleRows([]);
    } catch (e) {
      setError(`Upload failed: ${(e as Error).message}`);
    } finally {
      setUploading(false); setConfirmed(false);
    }
  }

  function handleUpload() {
    if (mode === "Employees") uploadEmployees();
    else if (mode === "Inventory") uploadInventory();
    else uploadFleet();
  }

  const activeRows = mode === "Employees" ? employeeRows : mode === "Inventory" ? inventoryRows : vehicleRows;
  const validCount = activeRows.filter(r => !r.error).length;
  const invalidCount = activeRows.filter(r => !!r.error).length;
  const hasRows = activeRows.length > 0;
  const canUpload = confirmed && validCount > 0 && !uploading && (mode !== "Inventory" || !!warehouseID);

  if (!can(user, "company.bulkUpload")) return null;

  return (
    <div className="px-4 sm:px-6 xl:px-8 pt-1 pb-10 w-full">
      <LargeTitle title="Bulk Upload" />

      <div className="mb-4">
        <SegmentedControl value={mode} onChange={(v) => { setMode(v as UploadMode); reset(); }} options={MODES} />
      </div>

      {/* Template + LLM prompt card */}
      {mode === "Employees" && (
        <TemplateCard
          title="Employee Bulk Upload"
          description="Upload a CSV to add multiple employees at once. Add custom fields by prefixing any column with cf_ (e.g. cf_Department, cf_JobTitle)."
          headers="name,email,role,cf_Department,cf_JobTitle"
          example={`Jane Smith,jane@example.com,employee,Operations,Technician\nBob Jones,bob@example.com,manager,Operations,Route Manager\nAlex Rivera,alex@example.com,admin,,`}
          llmPrompt={LLM_PROMPTS.Employees}
          templateCSV={TEMPLATES.Employees.csv}
          templateFilename={TEMPLATES.Employees.filename}
        />
      )}
      {mode === "Inventory" && (
        <>
          <TemplateCard
            title="Inventory Bulk Upload"
            description="Upload a CSV to add inventory items. Add custom fields by prefixing any column with cf_ (e.g. cf_Supplier, cf_SKU)."
            headers="name,category,quantity,unit,reorderThreshold,cf_Supplier,cf_SKU"
            example={`Termidor SC,Termiticides,5,Gallon,2,Univar Solutions,TER-001\nSuspend SC,Insecticides,12,Bottle,4,,\nTalstar P,Insecticides,8,Lb,3,,`}
            llmPrompt={LLM_PROMPTS.Inventory}
            templateCSV={TEMPLATES.Inventory.csv}
            templateFilename={TEMPLATES.Inventory.filename}
          />
          <div className="mt-4">
            <CaptionHeader>Target Warehouse</CaptionHeader>
            <Group>
              <PickerRow
                label="Warehouse"
                value={warehouseID}
                onChange={setWarehouseID}
                placeholder="Select a warehouse"
                options={warehouses.map(w => ({ value: w.id, label: w.name }))}
              />
            </Group>
          </div>
        </>
      )}
      {mode === "Fleet" && (
        <TemplateCard
          title="Fleet Bulk Upload"
          description="Upload a CSV to add vehicles. Add as many custom fields as you need — just prefix any column with cf_ (e.g. cf_Department, cf_CurrentMiles, cf_NextOilChange)."
          headers="name,make,model,year,condition,vin,licensePlate,color,notes,cf_Department,cf_CurrentMiles,cf_NextOilChange"
          example={`Truck 01,Ford,F-150,2024,good,1FTFW1E80MFA00001,ABC-1234,White,,Operations,33944,36000\nTruck 02,Chevrolet,Silverado,2023,fair,,,Blue,Needs oil change soon,,28500,30000\nVan 01,Ford,Transit,2022,excellent,,,White,,Service,,`}
          llmPrompt={LLM_PROMPTS.Fleet}
          templateCSV={TEMPLATES.Fleet.csv}
          templateFilename={TEMPLATES.Fleet.filename}
        />
      )}

      {/* File drop zone */}
      <div className="mt-4">
        <DropZone onFile={handleFile} label="Choose a CSV file" />
      </div>

      {/* Preview */}
      {hasRows && (
        <div className="mt-5 space-y-3">
          <div className="flex items-center gap-3">
            <p className="text-[17px] font-semibold text-white flex-1">
              {activeRows.length} row{activeRows.length !== 1 ? "s" : ""} found
            </p>
            {validCount > 0 && (
              <span className="text-[13px] font-semibold text-[#30D158]">{validCount} valid</span>
            )}
            {invalidCount > 0 && (
              <span className="text-[13px] font-semibold text-[#FF453A]">{invalidCount} error{invalidCount !== 1 ? "s" : ""}</span>
            )}
          </div>

          <div className="space-y-2">
            {mode === "Employees" && (employeeRows as EmployeeRow[]).map((row, i) => (
              <PreviewRow
                key={i}
                label={row.name || "(empty)"}
                sublabel={`${row.email} · ${row.role || "—"}${Object.keys(row.customFields).length ? ` · ${Object.keys(row.customFields).length} custom field${Object.keys(row.customFields).length !== 1 ? "s" : ""}` : ""}`}
                error={row.error}
              />
            ))}
            {mode === "Inventory" && (inventoryRows as InventoryRow[]).map((row, i) => (
              <PreviewRow
                key={i}
                label={row.name || "(empty)"}
                sublabel={`${row.category} · ${row.quantity} ${row.unit} · reorder at ${row.reorderThreshold}${Object.keys(row.customFields).length ? ` · ${Object.keys(row.customFields).length} custom field${Object.keys(row.customFields).length !== 1 ? "s" : ""}` : ""}`}
                error={row.error}
              />
            ))}
            {mode === "Fleet" && (vehicleRows as VehicleRow[]).map((row, i) => (
              <PreviewRow
                key={i}
                label={row.name || "(empty)"}
                sublabel={`${row.year} ${row.make} ${row.model} · ${row.condition}${row.licensePlate ? ` · ${row.licensePlate}` : ""}${Object.keys(row.customFields).length ? ` · ${Object.keys(row.customFields).length} custom field${Object.keys(row.customFields).length !== 1 ? "s" : ""}` : ""}`}
                error={row.error}
              />
            ))}
          </div>

          {validCount > 0 && (
            <div className="pt-2 space-y-3">
              <button
                onClick={() => setConfirmed(c => !c)}
                className="flex items-start gap-3 w-full text-left active:opacity-70 transition-opacity"
              >
                <div className={`w-5 h-5 mt-0.5 rounded shrink-0 flex items-center justify-center border transition-colors ${confirmed ? "bg-[#0A84FF] border-[#0A84FF]" : "border-[rgba(235,235,245,0.3)]"}`}>
                  {confirmed && (
                    <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                    </svg>
                  )}
                </div>
                <span className="text-[15px] text-[rgba(235,235,245,0.8)]">I have reviewed the data above and confirm it is correct.</span>
              </button>

              <button
                onClick={handleUpload}
                disabled={!canUpload}
                className="w-full py-4 rounded-[14px] text-[17px] font-semibold bg-[#0A84FF] text-white transition-opacity disabled:opacity-40"
              >
                {uploading
                  ? <span className="flex items-center justify-center gap-2"><Spinner size={18} /> Uploading…</span>
                  : `Upload ${validCount} ${mode === "Employees" ? `Employee${validCount !== 1 ? "s" : ""}` : mode === "Inventory" ? `Item${validCount !== 1 ? "s" : ""}` : `Vehicle${validCount !== 1 ? "s" : ""}`}`}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Feedback */}
      {result && (
        <div className="mt-4 flex items-start gap-3 p-4 bg-[#30D158]/10 rounded-[14px]">
          <CheckCircleIcon className="w-5 h-5 text-[#30D158] shrink-0 mt-0.5" />
          <p className="text-[15px] text-[#30D158]">{result}</p>
        </div>
      )}
      {error && (
        <div className="mt-4 flex items-start gap-3 p-4 bg-[#FF453A]/10 rounded-[14px]">
          <XCircleIcon className="w-5 h-5 text-[#FF453A] shrink-0 mt-0.5" />
          <p className="text-[15px] text-[#FF453A]">{error}</p>
        </div>
      )}
      {offerRepeat && mode === "Inventory" && (
        <button
          onClick={() => uploadInventory(true)}
          disabled={uploading}
          className="mt-3 w-full py-3 rounded-[14px] text-[17px] font-medium bg-[#FF9F0A]/15 text-[#FF9F0A] active:bg-[#FF9F0A]/25 transition-colors disabled:opacity-40"
        >
          Import Again as New Stock
        </button>
      )}
    </div>
  );
}
