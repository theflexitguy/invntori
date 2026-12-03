"use client";

import { useEffect, useState } from "react";
import { collection, getDocs, query, Timestamp, where } from "firebase/firestore";
import { useRouter } from "next/navigation";
import { db } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/permissions";
import { daysAgo, localDateKey } from "@/lib/dates";
import { linkedFieldRoutesIDs, runFieldRoutesAudit, type AuditResult } from "@/lib/fieldroutes-audit";
import { Spinner } from "@/components/ui/Spinner";
import { Group, LargeTitle, SectionHeader, SegmentedControl, SelectRow, fieldCls } from "@/components/ui/ios";

interface LinkedEmployee {
  id: string;
  uid: string;
  name: string;
  frIDs: number[];
}

type View = "Analytics" | "Inventory Audit";

function fmt(value: number, unit = ""): string {
  const s = Number.isInteger(value) ? String(value) : value.toFixed(2);
  return unit ? `${s} ${unit}` : s;
}

function fmtAvg(value: number, unit = ""): string {
  return value.toFixed(1) + (unit ? ` ${unit}` : "");
}

function deltaClass(delta: number): string {
  if (Math.abs(delta) < 1e-9) return "text-[#30D158]";
  return delta > 0 ? "text-[#FF453A]" : "text-[#FF9F0A]";
}

function parseLocalDate(key: string, endOfDay = false): Date {
  const [y, m, d] = key.split("-").map(Number);
  return endOfDay ? new Date(y, m - 1, d, 23, 59, 59, 999) : new Date(y, m - 1, d);
}

function Table({ head, rows }: { head: string[]; rows: React.ReactNode[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[14px]">
        <thead>
          <tr className="text-[12px] text-[rgba(235,235,245,0.6)]">
            {head.map((h, i) => (
              <th key={h} className={`py-2 font-medium ${i === 0 ? "text-left" : "text-right pl-3"}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-[#38383A]/70">
              {r.map((cell, j) => (
                <td key={j} className={`py-2 ${j === 0 ? "text-left text-white" : "text-right pl-3 tabular-nums"}`}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** iOS FieldRoutesAuditView: chemical use per service type, and per-employee inventory comparison. */
export default function FieldRoutesAuditPage() {
  const { user } = useAuth();
  const router = useRouter();
  const allowed = can(user, "fieldRoutes.audit");

  const [employees, setEmployees] = useState<LinkedEmployee[]>([]);
  const [loadingEmployees, setLoadingEmployees] = useState(true);
  const [employeeID, setEmployeeID] = useState("");
  const [startDate, setStartDate] = useState(localDateKey(daysAgo(7)));
  const [endDate, setEndDate] = useState(localDateKey(new Date()));
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<(AuditResult & { employeeName: string; startDate: string; endDate: string }) | null>(null);
  const [view, setView] = useState<View>("Analytics");

  useEffect(() => {
    if (user && !allowed) router.replace("/inventory");
  }, [user, allowed, router]);

  useEffect(() => {
    if (!user?.companyID || !allowed) return;
    getDocs(collection(db, "companies", user.companyID, "Employees"))
      .then((snap) =>
        setEmployees(
          snap.docs
            .map((d) => ({ id: d.id, uid: String(d.data().uid ?? d.id), name: String(d.data().name ?? ""), frIDs: linkedFieldRoutesIDs(d.data()) }))
            .filter((e) => e.frIDs.length > 0)
            .sort((a, b) => a.name.localeCompare(b.name))
        )
      )
      .finally(() => setLoadingEmployees(false));
  }, [user, allowed]);

  async function runAudit() {
    if (!user?.companyID) return;
    const cid = user.companyID;
    setRunning(true);
    setError(null);
    setResult(null);
    try {
      const employee = employees.find((e) => e.id === employeeID);
      const fr = (name: string) =>
        getDocs(query(collection(db, "fieldroutes", cid, name), where("dateKey", ">=", startDate), where("dateKey", "<=", endDate)));
      const start = Timestamp.fromDate(parseLocalDate(startDate));
      const end = Timestamp.fromDate(parseLocalDate(endDate, true));

      const [appointments, chemicalUse, chemicals, serviceTypes, comparisonDocs] = await Promise.all([
        fr("appointments"),
        fr("chemicalUse"),
        getDocs(collection(db, "fieldroutes", cid, "chemicals")),
        getDocs(collection(db, "fieldroutes", cid, "serviceTypes")),
        employee
          ? Promise.all([
              getDocs(collection(db, "companies", cid, "products")),
              getDocs(query(collection(db, "companies", cid, "inventoryRequests"), where("timestamp", ">=", start), where("timestamp", "<=", end))),
              getDocs(query(collection(db, "companies", cid, "bulkInventoryEdits"), where("createdAt", ">=", start), where("createdAt", "<=", end))),
            ])
          : Promise.resolve(null),
      ]);

      const audit = runFieldRoutesAudit({
        appointments: appointments.docs.map((d) => d.data()),
        chemicalUse: chemicalUse.docs.map((d) => d.data()),
        chemicals: chemicals.docs.map((d) => d.data()),
        serviceTypes: serviceTypes.docs.map((d) => d.data()),
        employeeFRIDs: employee?.frIDs ?? [],
        comparison:
          employee && comparisonDocs
            ? {
                employeeUID: employee.uid,
                products: comparisonDocs[0].docs.map((d) => ({ id: d.id, data: d.data() })),
                requests: comparisonDocs[1].docs.map((d) => d.data()),
                bulkEdits: comparisonDocs[2].docs.map((d) => d.data()),
              }
            : undefined,
      });
      setResult({ ...audit, employeeName: employee?.name ?? "All Employees", startDate, endDate });
      setView("Analytics");
    } catch (err) {
      setError(`Audit failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRunning(false);
    }
  }

  if (!allowed) return null;

  const fmtRange = (a: string, b: string) =>
    `${parseLocalDate(a).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} – ${parseLocalDate(b).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`;

  return (
    <div className="px-4 sm:px-6 xl:px-8 pt-1 pb-6 w-full max-w-4xl">
      <LargeTitle title="Inventory Audit" />

      <Group className="p-4 mb-4 space-y-3">
        {loadingEmployees ? (
          <p className="flex items-center gap-2 text-[15px] text-[rgba(235,235,245,0.6)]">
            <Spinner size={16} /> Loading employees…
          </p>
        ) : employees.length === 0 ? (
          <p className="text-[15px] text-[rgba(235,235,245,0.6)]">
            No employees have a FieldRoutes Employee ID set. Edit an employee to link them.
          </p>
        ) : (
          <>
            <SelectRow
              label="Employee"
              value={employeeID}
              onChange={setEmployeeID}
              options={[{ value: "", label: "All Employees" }, ...employees.map((e) => ({ value: e.id, label: e.name }))]}
            />
            {!employeeID && (
              <p className="text-[13px] text-[rgba(235,235,245,0.6)]">
                Analytics only — inventory comparison requires selecting a specific employee.
              </p>
            )}
          </>
        )}
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="text-[13px] text-[rgba(235,235,245,0.6)]">From</span>
            <input type="date" value={startDate} max={endDate} onChange={(e) => setStartDate(e.target.value)} className={fieldCls} />
          </label>
          <label className="block">
            <span className="text-[13px] text-[rgba(235,235,245,0.6)]">To</span>
            <input type="date" value={endDate} min={startDate} onChange={(e) => setEndDate(e.target.value)} className={fieldCls} />
          </label>
        </div>
        <button
          onClick={runAudit}
          disabled={running || !startDate || !endDate || startDate > endDate}
          className="w-full py-3 rounded-[12px] text-[17px] font-semibold bg-[#0A84FF] text-white disabled:opacity-40"
        >
          {running ? "Running audit…" : "Run Audit"}
        </button>
      </Group>

      {error && <p className="text-[15px] text-[#FF453A] mb-3">{error}</p>}

      {result && result.totalJobCount === 0 && (
        <p className="text-[15px] text-[rgba(235,235,245,0.6)] text-center py-10">
          No appointments found for this selection in the given date range.
        </p>
      )}

      {result && result.totalJobCount > 0 && (
        <>
          <Group className="p-4 mb-4 flex items-center justify-between">
            <div>
              <p className="text-[17px] font-semibold text-white">{result.employeeName}</p>
              <p className="text-[13px] text-[rgba(235,235,245,0.6)]">{fmtRange(result.startDate, result.endDate)}</p>
            </div>
            <p className="text-[17px] font-semibold text-white">
              {result.totalJobCount} job{result.totalJobCount === 1 ? "" : "s"}
            </p>
          </Group>

          {result.comparison && (
            <div className="mb-4">
              <SegmentedControl
                value={view}
                onChange={setView}
                options={(["Analytics", "Inventory Audit"] as const).map((v) => ({ value: v, label: v }))}
              />
            </div>
          )}

          {(!result.comparison || view === "Analytics") && (
            <>
              {result.serviceAnalytics.map((svc) => (
                <Group key={svc.serviceTypeID} className="p-4 mb-3">
                  <div className="flex items-center justify-between gap-3 mb-2">
                    <p className="text-[16px] font-semibold text-white break-words">{svc.serviceTypeName}</p>
                    <p className="text-[13px] text-[rgba(235,235,245,0.6)] shrink-0">
                      {svc.jobCount} job{svc.jobCount === 1 ? "" : "s"} · {Math.round(svc.percentOfTotal)}%
                    </p>
                  </div>
                  <div className="h-[4px] rounded-full bg-[#3A3A3C] mb-3">
                    <div className="h-full rounded-full bg-[#0A84FF]" style={{ width: `${Math.min(100, svc.percentOfTotal)}%` }} />
                  </div>
                  {svc.chemicals.length > 0 && (
                    <>
                      <p className="text-[12px] text-[rgba(235,235,245,0.6)] mb-1">Chemical Usage per Job</p>
                      {svc.chemicals.map((c) => (
                        <div key={c.chemicalID} className="flex items-center justify-between gap-3 py-1 text-[14px]">
                          <span className="text-white min-w-0 break-words">{c.chemicalName}</span>
                          <span className="text-[rgba(235,235,245,0.6)] shrink-0 tabular-nums">
                            {fmtAvg(c.avgPerJob, c.unit)} ({fmt(c.totalUsed, c.unit)})
                          </span>
                        </div>
                      ))}
                    </>
                  )}
                </Group>
              ))}

              {result.chemicalTotals.length > 0 && (
                <>
                  <SectionHeader tone="secondary">Chemical Summary</SectionHeader>
                  <Group className="px-4 py-2 mb-4">
                    <Table
                      head={["Chemical", "Total", "Avg / Job"]}
                      rows={result.chemicalTotals.map((c) => [c.chemicalName, fmt(c.totalUsed, c.unit), fmtAvg(c.avgPerJob, c.unit)])}
                    />
                  </Group>
                </>
              )}
            </>
          )}

          {result.comparison && view === "Inventory Audit" && (
            <>
              {result.comparison.benchmark.length > 0 && (
                <>
                  <SectionHeader tone="secondary">Benchmark vs. Company Average</SectionHeader>
                  <p className="text-[12px] text-[rgba(235,235,245,0.6)] px-4 mb-1">
                    Expected = company avg per job × this employee&apos;s job count
                  </p>
                  <Group className="px-4 py-2 mb-4">
                    <Table
                      head={["Chemical", "Expected", "Taken", "Over/Under"]}
                      rows={result.comparison.benchmark.map((r) => [
                        r.chemicalName,
                        fmt(r.expectedUsed, r.unit),
                        fmt(r.takenFromInventory, r.unit),
                        <span key="d" className={deltaClass(r.delta)}>
                          {Math.abs(r.delta) < 1e-9 ? "On avg" : `${r.delta > 0 ? "+" : ""}${fmt(r.delta)}`}
                        </span>,
                      ])}
                    />
                  </Group>
                </>
              )}

              {result.comparison.byServiceType.map((group) => (
                <Group key={group.serviceTypeID} className="px-4 py-3 mb-3">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-[16px] font-semibold text-white">{group.serviceTypeName}</p>
                    <p className="text-[13px] text-[rgba(235,235,245,0.6)]">
                      {group.jobCount} job{group.jobCount === 1 ? "" : "s"}
                    </p>
                  </div>
                  <Table
                    head={["Chemical", "Reported", "Taken", "Delta"]}
                    rows={group.rows.map((r) => [
                      r.chemicalName,
                      fmt(r.reportedUsed, r.unit),
                      fmt(r.takenFromInventory, r.unit),
                      <span key="d" className={deltaClass(r.delta)}>
                        {fmt(r.delta)}
                      </span>,
                    ])}
                  />
                </Group>
              ))}

              <SectionHeader tone="secondary">Totals</SectionHeader>
              <Group className="px-4 py-2 mb-3">
                <Table
                  head={["Chemical", "Reported", "Taken", "Unaccounted"]}
                  rows={result.comparison.totals.map((r) => [
                    r.chemicalName,
                    fmt(r.totalReported, r.unit),
                    fmt(r.totalTaken, r.unit),
                    <span key="d" className={deltaClass(r.delta)}>
                      {fmt(r.delta)}
                    </span>,
                  ])}
                />
              </Group>
              <p className="text-[12px] text-[rgba(235,235,245,0.6)] px-4">
                &quot;Taken&quot; includes approved inventory requests (Completed/Fulfilled) and bulk edit removals by this employee in the
                selected date range. Only products with a FieldRoutes Chemical ID linked will appear in the Taken column.
              </p>
            </>
          )}
        </>
      )}
    </div>
  );
}
