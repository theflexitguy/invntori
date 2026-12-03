"use client";

import { useEffect, useMemo, useState } from "react";
import { collection, deleteField, doc, getDocs, serverTimestamp, writeBatch } from "firebase/firestore";
import { useRouter } from "next/navigation";
import { db } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/permissions";
import { autoMatchChemical } from "@/lib/inventory-logic";
import {
  initialDecision,
  planChemicalLinks,
  sameDecision,
  type LinkDecision,
  type LinkerChemical,
  type LinkerProduct,
} from "@/lib/chemical-links";
import { Spinner } from "@/components/ui/Spinner";
import { Sheet } from "@/components/ui/Sheet";
import { Group, LargeTitle, Pill, SearchField, SegmentedControl, type Tint } from "@/components/ui/ios";

type Tab = "Review" | "Linked" | "Excluded";

function tabFor(d: LinkDecision | undefined): Tab {
  const kind: LinkDecision["kind"] = d?.kind ?? "needsAction";
  switch (kind) {
    case "needsAction":
    case "suggested":
      return "Review";
    case "confirmed":
    case "pendingCreate":
      return "Linked";
    case "noMatch":
      return "Excluded";
    default: {
      const exhaustive: never = kind;
      throw new Error(`Unknown decision ${String(exhaustive)}`);
    }
  }
}

function badgeFor(d: LinkDecision): { label: string; tint: Tint } {
  switch (d.kind) {
    case "needsAction":
      return { label: "Needs Action", tint: "orange" };
    case "suggested":
      return { label: "Suggested", tint: "orange" };
    case "confirmed":
      return { label: "Linked", tint: "green" };
    case "pendingCreate":
      return { label: "Will Create", tint: "blue" };
    case "noMatch":
      return { label: "Excluded", tint: "gray" };
    default: {
      const exhaustive: never = d;
      throw new Error(`Unknown decision ${String(exhaustive)}`);
    }
  }
}

function SmallButton({ onClick, children, tone = "blue" }: { onClick: () => void; children: React.ReactNode; tone?: "blue" | "gray" | "red" }) {
  const cls =
    tone === "blue"
      ? "bg-[#0A84FF]/15 text-[#0A84FF]"
      : tone === "red"
        ? "bg-[#FF453A]/15 text-[#FF453A]"
        : "bg-[#3A3A3C] text-[rgba(235,235,245,0.8)]";
  return (
    <button onClick={onClick} className={`px-3 py-1.5 rounded-[8px] text-[13px] font-medium ${cls}`}>
      {children}
    </button>
  );
}

/** iOS FieldRoutesChemicalLinkerView: link FieldRoutes chemicals to inventory products. Admin only. */
export default function ChemicalLinkerPage() {
  const { user } = useAuth();
  const router = useRouter();
  const allowed = can(user, "fieldRoutes.linkChemicals");

  const [chemicals, setChemicals] = useState<LinkerChemical[]>([]);
  const [products, setProducts] = useState<LinkerProduct[]>([]);
  const [decisions, setDecisions] = useState<Record<number, LinkDecision>>({});
  const [original, setOriginal] = useState<Record<number, LinkDecision>>({});
  const [tab, setTab] = useState<Tab>("Review");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [picking, setPicking] = useState<number | null>(null);
  const [pickerSearch, setPickerSearch] = useState("");

  useEffect(() => {
    if (user && !allowed) router.replace("/inventory");
  }, [user, allowed, router]);

  useEffect(() => {
    if (!user?.companyID || !allowed) return;
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  async function load() {
    if (!user?.companyID) return;
    setLoading(true);
    setError(null);
    try {
      const [productSnap, chemSnap] = await Promise.all([
        getDocs(collection(db, "companies", user.companyID, "products")),
        getDocs(collection(db, "fieldroutes", user.companyID, "chemicals")),
      ]);
      const loadedProducts: LinkerProduct[] = productSnap.docs
        .filter((d) => typeof d.data().name === "string")
        .map((d) => {
          const data = d.data();
          return {
            id: d.id,
            name: data.name as string,
            unit: typeof data.unit === "string" ? data.unit : "",
            linkedChemID: typeof data.fieldroutesChemicalID === "number" ? data.fieldroutesChemicalID : null,
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
      const loadedChems: LinkerChemical[] = chemSnap.docs
        .filter((d) => typeof d.data().chemicalID === "number" && typeof d.data().name === "string")
        .map((d) => {
          const data = d.data();
          return {
            chemicalID: data.chemicalID as number,
            docID: d.id,
            name: data.name as string,
            unit: typeof data.inventoryUnit === "string" ? data.inventoryUnit : "",
            isNoMatch: data.inventoryNoMatch === true,
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
      const initial: Record<number, LinkDecision> = {};
      for (const c of loadedChems) initial[c.chemicalID] = initialDecision(c, loadedProducts);
      setProducts(loadedProducts);
      setChemicals(loadedChems);
      setDecisions(initial);
      setOriginal(initial);
    } catch (err) {
      setError(`Failed to load: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  }

  function decide(chemicalID: number, d: LinkDecision) {
    setDecisions((prev) => ({ ...prev, [chemicalID]: d }));
  }

  function findMatches() {
    setDecisions((prev) => {
      const next = { ...prev };
      for (const chem of chemicals) {
        if (next[chem.chemicalID]?.kind !== "needsAction") continue;
        const match = autoMatchChemical(chem.name, products);
        if (match) next[chem.chemicalID] = { kind: "suggested", productID: match.id };
      }
      return next;
    });
  }

  const plan = useMemo(() => planChemicalLinks(chemicals, products, decisions), [chemicals, products, decisions]);
  const dirty = chemicals.some((c) => !sameDecision(decisions[c.chemicalID], original[c.chemicalID]));

  async function save() {
    if (!user?.companyID) return;
    const cid = user.companyID;
    setSaving(true);
    setError(null);
    try {
      const warehouseSnap = plan.creates.length ? await getDocs(collection(db, "companies", cid, "warehouses")) : null;
      const batch = writeBatch(db);
      for (const u of plan.productUpdates) {
        batch.update(doc(db, "companies", cid, "products", u.productID), {
          fieldroutesChemicalID: u.chemicalID ?? deleteField(),
        });
      }
      for (const u of plan.noMatchUpdates) {
        batch.update(doc(db, "fieldroutes", cid, "chemicals", u.docID), { inventoryNoMatch: u.noMatch });
      }
      // Full product shape (not the bare iOS doc) so the new product shows up in inventory and requests.
      for (const chem of plan.creates) {
        const ref = doc(collection(db, "companies", cid, "products"));
        batch.set(ref, {
          name: chem.name,
          category: "",
          unit: chem.unit,
          details: {},
          isRetired: false,
          reorderThreshold: 0,
          fieldroutesChemicalID: chem.chemicalID,
          createdAt: serverTimestamp(),
        });
        warehouseSnap?.docs.forEach((w) =>
          batch.set(doc(db, "companies", cid, "warehouses", w.id, "inventory", ref.id), {
            name: chem.name,
            category: "",
            unit: chem.unit,
            reorderThreshold: 0,
            quantity: 0,
          })
        );
      }
      await batch.commit();
      setSaved(`Saved ${plan.changeCount} change${plan.changeCount === 1 ? "" : "s"}`);
      await load();
      setTimeout(() => setSaved(null), 2500);
    } catch (err) {
      setError(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  }

  if (!allowed) return null;
  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center h-64 gap-3">
        <Spinner size={32} />
        <p className="text-[15px] text-[rgba(235,235,245,0.6)]">Analyzing products & chemicals…</p>
      </div>
    );
  }

  const productName = (id: string) => products.find((p) => p.id === id)?.name ?? "Unknown product";
  const counts = { Review: 0, Linked: 0, Excluded: 0 } as Record<Tab, number>;
  chemicals.forEach((c) => counts[tabFor(decisions[c.chemicalID])]++);
  const visible = chemicals.filter((c) => tabFor(decisions[c.chemicalID]) === tab);
  const pickerProducts = products.filter((p) => !pickerSearch.trim() || p.name.toLowerCase().includes(pickerSearch.trim().toLowerCase()));

  return (
    <div className="px-4 sm:px-6 xl:px-8 pt-1 pb-24 w-full max-w-3xl">
      <LargeTitle title="Link Chemicals" subtitle={`${chemicals.length} FieldRoutes chemicals`} />

      {chemicals.length === 0 ? (
        <p className="text-[15px] text-[rgba(235,235,245,0.6)] text-center py-16">
          No FieldRoutes chemicals found.
          <br />
          Run a sync first.
        </p>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2 mb-3">
            {(["Review", "Linked", "Excluded"] as const).map((t) => (
              <div key={t} className="bg-[#1C1C1E] rounded-[12px] py-3 text-center">
                <p
                  className={`text-[20px] font-bold ${t === "Review" ? "text-[#FF9F0A]" : t === "Linked" ? "text-[#30D158]" : "text-[rgba(235,235,245,0.6)]"}`}
                >
                  {counts[t]}
                </p>
                <p className="text-[12px] text-[rgba(235,235,245,0.6)]">{t === "Review" ? "Needs Review" : t}</p>
              </div>
            ))}
          </div>

          <div className="flex gap-2 mb-3">
            <button onClick={findMatches} className="flex-1 py-2.5 rounded-[12px] text-[15px] font-medium bg-[#0A84FF]/15 text-[#0A84FF]">
              Find Matches
            </button>
            <button
              onClick={save}
              disabled={!dirty || saving}
              className="flex-1 py-2.5 rounded-[12px] text-[15px] font-semibold bg-[#0A84FF] text-white disabled:opacity-40"
            >
              {saving ? "Saving…" : "Save"}
            </button>
          </div>
          {saved && <p className="text-[15px] text-[#30D158] mb-3">{saved}</p>}
          {error && <p className="text-[15px] text-[#FF453A] mb-3">{error}</p>}

          <div className="mb-3">
            <SegmentedControl value={tab} onChange={setTab} options={(["Review", "Linked", "Excluded"] as const).map((t) => ({ value: t, label: t }))} />
          </div>

          {visible.length === 0 ? (
            <p className="text-[15px] text-[rgba(235,235,245,0.6)] text-center py-10">Nothing here.</p>
          ) : (
            <Group>
              {visible.map((chem, i) => {
                const d = decisions[chem.chemicalID] ?? { kind: "needsAction" };
                const badge = badgeFor(d);
                const revert = original[chem.chemicalID]?.kind === "noMatch" ? ({ kind: "needsAction" } as const) : (original[chem.chemicalID] ?? { kind: "needsAction" });
                return (
                  <div key={chem.chemicalID} className="pl-4">
                    <div className={`pr-4 py-3 ${i === visible.length - 1 ? "" : "border-b border-[#38383A]/70"}`}>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-[16px] font-semibold text-white break-words">{chem.name}</p>
                          <p className="text-[12px] text-[rgba(235,235,245,0.6)]">
                            FR ID: {chem.chemicalID}
                            {chem.unit ? ` · ${chem.unit}` : ""}
                          </p>
                        </div>
                        <Pill tint={badge.tint}>{badge.label}</Pill>
                      </div>
                      <p className="text-[13px] mt-1.5 text-[rgba(235,235,245,0.6)]">
                        {d.kind === "suggested" && `Suggested match: ${productName(d.productID)}`}
                        {d.kind === "confirmed" && `Linked to ${productName(d.productID)}`}
                        {d.kind === "pendingCreate" && `Will create "${chem.name}" in invntori on save`}
                        {d.kind === "noMatch" && "Marked as no match — won't be suggested again"}
                        {d.kind === "needsAction" && <span className="text-[#FF9F0A]">No inventory match found</span>}
                      </p>
                      <div className="flex flex-wrap gap-2 mt-2">
                        {d.kind === "suggested" && (
                          <>
                            <SmallButton onClick={() => decide(chem.chemicalID, { kind: "confirmed", productID: d.productID })}>Confirm</SmallButton>
                            <SmallButton tone="gray" onClick={() => { setPicking(chem.chemicalID); setPickerSearch(""); }}>Change</SmallButton>
                            <SmallButton tone="gray" onClick={() => decide(chem.chemicalID, { kind: "noMatch" })}>No Match</SmallButton>
                          </>
                        )}
                        {d.kind === "needsAction" && (
                          <>
                            <SmallButton onClick={() => { setPicking(chem.chemicalID); setPickerSearch(""); }}>Match Existing</SmallButton>
                            <SmallButton onClick={() => decide(chem.chemicalID, { kind: "pendingCreate" })}>Create Product</SmallButton>
                            <SmallButton tone="gray" onClick={() => decide(chem.chemicalID, { kind: "noMatch" })}>No Match</SmallButton>
                          </>
                        )}
                        {d.kind === "confirmed" && (
                          <>
                            <SmallButton tone="gray" onClick={() => { setPicking(chem.chemicalID); setPickerSearch(""); }}>Change</SmallButton>
                            <SmallButton tone="red" onClick={() => decide(chem.chemicalID, { kind: "needsAction" })}>Unlink</SmallButton>
                          </>
                        )}
                        {d.kind === "pendingCreate" && (
                          <>
                            <SmallButton onClick={() => { setPicking(chem.chemicalID); setPickerSearch(""); }}>Link Existing Instead</SmallButton>
                            <SmallButton tone="gray" onClick={() => decide(chem.chemicalID, { kind: "needsAction" })}>Cancel Create</SmallButton>
                          </>
                        )}
                        {d.kind === "noMatch" && (
                          <SmallButton tone="gray" onClick={() => decide(chem.chemicalID, revert)}>Undo</SmallButton>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </Group>
          )}
        </>
      )}

      {picking !== null && (
        <Sheet title="Select Product" onClose={() => setPicking(null)}>
          <div className="mb-3">
            <SearchField value={pickerSearch} onChange={setPickerSearch} placeholder="Search products" />
          </div>
          <div className="max-h-[60vh] overflow-y-auto">
            {pickerProducts.map((p) => (
              <button
                key={p.id}
                onClick={() => {
                  decide(picking, { kind: "confirmed", productID: p.id });
                  setPicking(null);
                }}
                className="w-full text-left px-3 py-2.5 rounded-[10px] active:bg-white/[0.06] flex items-center justify-between gap-3"
              >
                <span className="min-w-0">
                  <span className="block text-[15px] text-white break-words">{p.name}</span>
                  {p.unit && <span className="block text-[12px] text-[rgba(235,235,245,0.6)]">{p.unit}</span>}
                </span>
                {p.linkedChemID != null && <span className="text-[12px] text-[#0A84FF] shrink-0">Already linked</span>}
              </button>
            ))}
          </div>
        </Sheet>
      )}
    </div>
  );
}
