/**
 * FieldRoutesAuditView.runAudit, as a pure function over the documents it
 * reads: fieldroutes/{cid}/appointments, chemicalUse, chemicals, serviceTypes,
 * and (for the employee comparison) products, inventoryRequests and
 * bulkInventoryEdits.
 */

type Doc = Record<string, unknown>;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const int = (v: unknown): number | null => {
  const n = num(v);
  return n == null ? null : Math.trunc(n);
};

export interface AuditInput {
  appointments: Doc[];
  chemicalUse: Doc[];
  chemicals: Doc[];
  serviceTypes: Doc[];
  /** FieldRoutes tech IDs for the selected employee; empty for company-wide analytics. */
  employeeFRIDs: number[];
  /** Present only when an employee is selected. */
  comparison?: {
    employeeUID: string;
    products: { id: string; data: Doc }[];
    requests: Doc[];
    bulkEdits: Doc[];
  };
}

export interface ChemAmount {
  chemicalID: number;
  chemicalName: string;
  unit: string;
}

export interface AuditResult {
  totalJobCount: number;
  serviceAnalytics: {
    serviceTypeID: number;
    serviceTypeName: string;
    jobCount: number;
    percentOfTotal: number;
    chemicals: (ChemAmount & { totalUsed: number; avgPerJob: number })[];
  }[];
  chemicalTotals: (ChemAmount & { totalUsed: number; avgPerJob: number })[];
  comparison?: {
    byServiceType: {
      serviceTypeID: number;
      serviceTypeName: string;
      jobCount: number;
      rows: (ChemAmount & { reportedUsed: number; takenFromInventory: number; delta: number })[];
    }[];
    totals: (ChemAmount & { totalReported: number; totalTaken: number; delta: number })[];
    benchmark: (ChemAmount & { expectedUsed: number; takenFromInventory: number; delta: number })[];
  };
}

/** The FieldRoutes IDs linked to an employee record (fieldroutesEmployeeIDs or the single ID). */
export function linkedFieldRoutesIDs(employee: Doc): number[] {
  const ids = Array.isArray(employee.fieldroutesEmployeeIDs)
    ? employee.fieldroutesEmployeeIDs.map(int).filter((v): v is number => v != null)
    : [];
  if (ids.length > 0) return ids;
  const primary = int(employee.fieldroutesEmployeeID);
  return primary == null ? [] : [primary];
}

export function runFieldRoutesAudit(input: AuditInput): AuditResult {
  const chemName = new Map<number, string>();
  const chemUnit = new Map<number, string>();
  for (const c of input.chemicals) {
    const id = int(c.chemicalID);
    if (id == null) continue;
    chemName.set(id, typeof c.name === "string" ? c.name : `Chemical ${id}`);
    chemUnit.set(id, typeof c.inventoryUnit === "string" ? c.inventoryUnit : "");
  }
  const stName = new Map<number, string>();
  for (const s of input.serviceTypes) {
    const id = int(s.serviceTypeID);
    if (id != null) stName.set(id, typeof s.description === "string" ? s.description : `Service Type ${id}`);
  }
  const chem = (id: number): ChemAmount => ({
    chemicalID: id,
    chemicalName: chemName.get(id) ?? `Chemical ${id}`,
    unit: chemUnit.get(id) ?? "",
  });
  const serviceName = (id: number) => stName.get(id) ?? (id === 0 ? "Unknown Service Type" : `Service Type ${id}`);
  const byName = (a: number, b: number) => (chemName.get(a) ?? "").localeCompare(chemName.get(b) ?? "");

  type Appt = { id: number; serviceTypeID: number };
  const all: Appt[] = [];
  const mine: Appt[] = [];
  const filterIDs = new Set(input.employeeFRIDs);
  for (const a of input.appointments) {
    const id = int(a.appointmentID);
    if (id == null || typeof a.dateKey !== "string") continue;
    const appt = { id, serviceTypeID: int(a.serviceTypeID) ?? 0 };
    all.push(appt);
    if (filterIDs.size > 0) {
      const tech = int(a.servicedBy);
      if (tech == null || !filterIDs.has(tech)) continue;
    }
    mine.push(appt);
  }

  const empty: AuditResult = { totalJobCount: 0, serviceAnalytics: [], chemicalTotals: [] };
  if (mine.length === 0) return empty;

  const allSet = new Set(all.map((a) => a.id));
  const mineSet = new Set(mine.map((a) => a.id));
  const allUse: { appt: number; chem: number; amount: number }[] = [];
  for (const u of input.chemicalUse) {
    const appt = int(u.appointmentID);
    const chemID = int(u.chemicalID);
    const amount = num(u.amount);
    if (appt == null || chemID == null || amount == null || !allSet.has(appt)) continue;
    allUse.push({ appt, chem: chemID, amount });
  }
  const myUse = allUse.filter((u) => mineSet.has(u.appt));

  const sumByST = (appts: Appt[], uses: typeof allUse) => {
    const stOf = new Map(appts.map((a) => [a.id, a.serviceTypeID]));
    const out = new Map<number, Map<number, number>>();
    for (const u of uses) {
      const st = stOf.get(u.appt) ?? 0;
      const m = out.get(st) ?? new Map<number, number>();
      m.set(u.chem, (m.get(u.chem) ?? 0) + u.amount);
      out.set(st, m);
    }
    return out;
  };
  const countByST = (appts: Appt[]) => {
    const out = new Map<number, number>();
    for (const a of appts) out.set(a.serviceTypeID, (out.get(a.serviceTypeID) ?? 0) + 1);
    return out;
  };

  const reportedByST = sumByST(mine, myUse);
  const jobsByST = countByST(mine);
  const totalJobs = mine.length;

  const serviceAnalytics = Array.from(jobsByST.entries())
    .sort(([a], [b]) => a - b)
    .map(([st, jobs]) => {
      const chems = Array.from((reportedByST.get(st) ?? new Map()).entries()).sort(([a], [b]) => byName(a, b));
      return {
        serviceTypeID: st,
        serviceTypeName: serviceName(st),
        jobCount: jobs,
        percentOfTotal: totalJobs > 0 ? jobs / totalJobs : 0,
        chemicals: chems.map(([id, total]) => ({ ...chem(id), totalUsed: total, avgPerJob: jobs > 0 ? total / jobs : 0 })),
      };
    })
    .sort((a, b) => b.jobCount - a.jobCount);

  const totals = new Map<number, number>();
  for (const m of reportedByST.values()) for (const [id, amt] of m) totals.set(id, (totals.get(id) ?? 0) + amt);
  const chemicalTotals = Array.from(totals.entries())
    .sort(([a], [b]) => byName(a, b))
    .map(([id, total]) => ({ ...chem(id), totalUsed: total, avgPerJob: totalJobs > 0 ? total / totalJobs : 0 }));

  const result: AuditResult = { totalJobCount: totalJobs, serviceAnalytics, chemicalTotals };
  if (!input.comparison) return result;

  const { employeeUID, products, requests, bulkEdits } = input.comparison;
  const chemOfProduct = new Map<string, number>();
  for (const p of products) {
    const id = int(p.data.fieldroutesChemicalID);
    if (id != null) chemOfProduct.set(p.id, id);
  }
  const taken = new Map<number, number>();
  const take = (productID: unknown, qty: number) => {
    const chemID = typeof productID === "string" ? chemOfProduct.get(productID) : undefined;
    if (chemID != null) taken.set(chemID, (taken.get(chemID) ?? 0) + qty);
  };
  for (const r of requests) {
    const uid = r.submittedByUID ?? r.submittedByUid;
    if (uid !== employeeUID || (r.status !== "Completed" && r.status !== "Fulfilled") || !Array.isArray(r.items)) continue;
    for (const item of r.items as Doc[]) {
      const qty = num(item.quantity);
      if (qty != null) take(item.productID ?? item.productId, qty);
    }
  }
  for (const b of bulkEdits) {
    const uid = b.createdByUID ?? b.submittedBy;
    if (uid !== employeeUID || !b.changes || typeof b.changes !== "object") continue;
    for (const change of Object.values(b.changes as Record<string, Doc>)) {
      const delta = int(change?.changeAmount);
      if (delta != null && delta < 0) take(change.productID, Math.abs(delta));
    }
  }

  const byServiceType = Array.from(jobsByST.entries())
    .sort(([a], [b]) => a - b)
    .flatMap(([st, jobs]) => {
      const chems = reportedByST.get(st);
      if (!chems || chems.size === 0) return [];
      const rows = Array.from(chems.entries())
        .sort(([a], [b]) => byName(a, b))
        .map(([id, reported]) => {
          const takenQty = taken.get(id) ?? 0;
          return { ...chem(id), reportedUsed: reported, takenFromInventory: takenQty, delta: takenQty - reported };
        });
      return [{ serviceTypeID: st, serviceTypeName: serviceName(st), jobCount: jobs, rows }];
    });

  const comparisonTotals = Array.from(totals.entries())
    .sort(([a], [b]) => byName(a, b))
    .map(([id, reported]) => {
      const t = taken.get(id) ?? 0;
      return { ...chem(id), totalReported: reported, totalTaken: t, delta: t - reported };
    });

  const companyChem = sumByST(all, allUse);
  const companyJobs = countByST(all);
  const expected = new Map<number, number>();
  for (const [st, jobs] of jobsByST) {
    const chems = companyChem.get(st);
    if (!chems) continue;
    const companyJobCount = Math.max(companyJobs.get(st) ?? 1, 1);
    for (const [id, total] of chems) expected.set(id, (expected.get(id) ?? 0) + (total / companyJobCount) * jobs);
  }
  const benchmark = Array.from(expected.entries())
    .sort(([a], [b]) => byName(a, b))
    .map(([id, exp]) => {
      const t = taken.get(id) ?? 0;
      return { ...chem(id), expectedUsed: exp, takenFromInventory: t, delta: t - exp };
    });

  return { ...result, comparison: { byServiceType, totals: comparisonTotals, benchmark } };
}
