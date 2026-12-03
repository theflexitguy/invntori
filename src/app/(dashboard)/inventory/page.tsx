"use client";

import { useEffect, useState, useMemo, useCallback } from "react";
import { collection, getDocs, updateDoc, doc, writeBatch, serverTimestamp } from "firebase/firestore";
import Link from "next/link";
import { db } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { can, canSeeWarehouse } from "@/lib/permissions";
import { planBulkEdit } from "@/lib/inventory-logic";
import { Spinner } from "@/components/ui/Spinner";
import { Sheet, SheetActions, PrimaryButton } from "@/components/ui/Sheet";
import { LargeTitle, Switch, TextAction, SearchField, Pill } from "@/components/ui/ios";
import { BoxIcon, ChevronDownIcon, ChevronRightIcon, CloseIcon } from "@/components/layout/nav";
import type { FirestoreInventoryItem, Warehouse, DetailField } from "@/lib/types";

interface InventoryEntry extends FirestoreInventoryItem {
  warehouseName?: string;
}

export default function InventoryPage() {
  const { user } = useAuth();
  const [items, setItems] = useState<InventoryEntry[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [selectedWarehouse, setSelectedWarehouse] = useState<string>("all");
  const [selectedCategory, setSelectedCategory] = useState<string>("All");
  const [search, setSearch] = useState("");
  const [showLowOnly, setShowLowOnly] = useState(false);
  const [hideOutOfStock, setHideOutOfStock] = useState(false);
  const [loading, setLoading] = useState(true);
  const [detail, setDetail] = useState<InventoryEntry | null>(null);
  const [detailFields, setDetailFields] = useState<DetailField[]>([]);
  const [filtersOpen, setFiltersOpen] = useState(true);
  const [categoriesOpen, setCategoriesOpen] = useState(false);

  const load = useCallback(async () => {
    if (!user?.companyID) return;
    const cid = user.companyID;
    const [whSnap, dfSnap, productSnap] = await Promise.all([
      getDocs(collection(db, "companies", cid, "warehouses")),
      getDocs(collection(db, "companies", cid, "detailFields")),
      getDocs(collection(db, "companies", cid, "products")),
    ]);
    const whs: Warehouse[] = whSnap.docs
      .map((d) => ({ id: d.id, name: d.data().name, ...d.data() }) as Warehouse)
      .filter((w) => canSeeWarehouse(user, w))
      .sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
    setWarehouses(whs);

    // iOS InventoryListView reads threshold and category from the product and hides retired products.
    const retired = new Set<string>();
    const productInfo = new Map<string, { reorderThreshold: number; category: string }>();
    for (const d of productSnap.docs) {
      const data = d.data();
      if (data.isRetired === true) {
        retired.add(d.id);
        continue;
      }
      productInfo.set(d.id, {
        reorderThreshold: typeof data.reorderThreshold === "number" ? data.reorderThreshold : 0,
        category: typeof data.category === "string" ? data.category.trim() : "",
      });
    }
    setDetailFields(dfSnap.docs.map((d) => ({ id: d.id, name: d.data().name as string })).sort((a, b) => a.name.localeCompare(b.name)));

    const allItems: InventoryEntry[] = [];
    await Promise.all(
      whs.map(async (wh) => {
        const snap = await getDocs(collection(db, "companies", cid, "warehouses", wh.id!, "inventory"));
        snap.docs.forEach((d) => {
          if (retired.has(d.id)) return;
          const data = d.data();
          const info = productInfo.get(d.id);
          const category = (typeof data.category === "string" ? data.category.trim() : "") || info?.category || "Uncategorized";
          allItems.push({
            ...data,
            id: d.id,
            warehouseID: wh.id,
            warehouseName: wh.name,
            category,
            reorderThreshold: info?.reorderThreshold ?? 0,
          } as InventoryEntry);
        });
      })
    );
    setItems(allItems.sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "")));
    setLoading(false);
  }, [user]);

  useEffect(() => {
    if (user?.companyID) load();
  }, [user?.companyID, load]);

  const categories = useMemo(() => {
    const cats = new Set(items.map((i) => i.category).filter(Boolean) as string[]);
    return ["All", ...Array.from(cats).sort()];
  }, [items]);

  const filtered = useMemo(() => {
    return items.filter((item) => {
      if (selectedWarehouse !== "all" && item.warehouseID !== selectedWarehouse) return false;
      if (selectedCategory !== "All" && item.category !== selectedCategory) return false;
      if (search && !item.name?.toLowerCase().includes(search.toLowerCase())) return false;
      if (hideOutOfStock && (item.quantity ?? 0) === 0) return false;
      if (showLowOnly && (item.quantity ?? 0) > (item.reorderThreshold ?? 0)) return false;
      return true;
    });
  }, [items, selectedWarehouse, selectedCategory, search, showLowOnly, hideOutOfStock]);

  // Logged as a single-item bulk edit so it shows up in Bulk Edit History and Inventory Events like iOS edits do.
  async function updateItemQty(item: InventoryEntry, newQty: number, notes: string) {
    if (!user?.companyID || !item.warehouseID || !item.id) return;
    const cid = user.companyID;
    const plan = planBulkEdit([
      {
        productID: item.id,
        name: item.name ?? "",
        unit: item.unit ?? "",
        category: item.category ?? "",
        originalQuantity: item.quantity ?? 0,
        action: "Set",
        amount: newQty,
      },
    ]);
    const actorName = user.name || user.displayName || user.email || "Unknown";
    const batch = writeBatch(db);
    batch.update(doc(db, "companies", cid, "warehouses", item.warehouseID, "inventory", item.id), { quantity: newQty });
    batch.set(doc(collection(db, "companies", cid, "bulkInventoryEdits")), {
      createdAt: serverTimestamp(),
      createdByUID: user.uid,
      createdByName: actorName,
      warehouseID: item.warehouseID,
      warehouseName: item.warehouseName ?? item.warehouseID,
      companyID: cid,
      notes,
      submittedBy: user.uid,
      submittedByName: actorName,
      changes: plan.changes,
    });
    await batch.commit();
    setItems((prev) =>
      prev.map((i) => i.id === item.id && i.warehouseID === item.warehouseID ? { ...i, quantity: newQty } : i)
    );
    setDetail((prev) => {
      if (!prev || prev.id !== item.id || prev.warehouseID !== item.warehouseID) return prev;
      return { ...prev, quantity: newQty };
    });
  }

  async function updateItemDetails(item: InventoryEntry, details: Record<string, string>) {
    if (!user?.companyID || !item.warehouseID || !item.id) return;
    await updateDoc(
      doc(db, "companies", user.companyID, "warehouses", item.warehouseID, "inventory", item.id),
      { details }
    );
    setItems((prev) =>
      prev.map((i) => i.id === item.id && i.warehouseID === item.warehouseID ? { ...i, details } : i)
    );
    setDetail((prev) => {
      if (!prev || prev.id !== item.id || prev.warehouseID !== item.warehouseID) return prev;
      return { ...prev, details };
    });
  }

  if (loading) {
    return <div className="flex items-center justify-center h-64"><Spinner size={32} /></div>;
  }

  const lowCount = items.filter((i) => (i.quantity ?? 0) <= (i.reorderThreshold ?? 0) && (i.reorderThreshold ?? 0) > 0).length;

  return (
    <div className="px-4 sm:px-6 xl:px-8 pt-1 pb-6 w-full">
      <LargeTitle
        title="Inventory"
        subtitle={`${filtered.length} items · ${warehouses.length} warehouses${lowCount > 0 ? ` · ${lowCount} low` : ""}`}
      />

      {/* Warehouse + admin actions */}
      <div className="flex items-center gap-2 mb-3 overflow-x-auto no-scrollbar">
        <select
          value={selectedWarehouse}
          onChange={(e) => setSelectedWarehouse(e.target.value)}
          aria-label="Warehouse selection"
          className="shrink-0 bg-[#1C1C1E] rounded-full px-4 py-2 text-[15px] font-medium text-[#0A84FF] focus:outline-none appearance-none text-center"
        >
          <option value="all">Warehouse Selection</option>
          {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select>
        {can(user, "warehouses.manage") && (
          <Link
            href="/admin/warehouses"
            className="shrink-0 bg-[#1C1C1E] rounded-full px-4 py-2 text-[15px] font-medium text-[#0A84FF] active:bg-[#2C2C2E] transition-colors"
          >
            Warehouses
          </Link>
        )}
        {can(user, "products.manage") && (
          <Link
            href="/admin/products"
            className="shrink-0 bg-[#1C1C1E] rounded-full px-4 py-2 text-[15px] font-medium text-[#0A84FF] active:bg-[#2C2C2E] transition-colors"
          >
            Products
          </Link>
        )}
      </div>

      {/* Filter card */}
      <div className="bg-[#1C1C1E] rounded-[14px] p-4 mb-3">
        <div className="grid grid-cols-2 gap-x-4 gap-y-3">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <span className="text-[14px] text-white leading-tight min-w-0">Low Inventory Only</span>
            <Switch checked={showLowOnly} onChange={setShowLowOnly} label="Low inventory only" />
          </div>
          <div className="flex items-center justify-between gap-2 min-w-0">
            <span className="text-[14px] text-white leading-tight min-w-0">Hide Out of Stock</span>
            <Switch checked={hideOutOfStock} onChange={setHideOutOfStock} label="Hide out of stock" />
          </div>
        </div>
        <div className="flex items-center justify-between gap-1 mt-1 -mx-2 flex-wrap">
          <TextAction
            onClick={() => setFiltersOpen((v) => !v)}
            icon={<CircleGlyph><ChevronDownIcon className={`w-3 h-3 transition-transform ${filtersOpen ? "rotate-180" : ""}`} /></CircleGlyph>}
          >
            {filtersOpen ? "Hide Filters" : "Show Filters"}
          </TextAction>
          <TextAction
            onClick={() => { setSelectedCategory("All"); setSearch(""); setShowLowOnly(false); setHideOutOfStock(false); setSelectedWarehouse("all"); }}
            icon={<CircleGlyph><CloseIcon className="w-3 h-3" /></CircleGlyph>}
          >
            Clear Filters
          </TextAction>
          <TextAction onClick={() => load()} icon={<RefreshGlyph />}>
            Refresh
          </TextAction>
        </div>
      </div>

      {filtersOpen && (
        <div className="space-y-3 mb-3">
          <SearchField value={search} onChange={setSearch} />

          {categories.length > 1 && (
            <>
              <button
                onClick={() => setCategoriesOpen((v) => !v)}
                className="w-full bg-[#1C1C1E] rounded-[14px] px-4 py-3.5 flex items-center justify-between"
              >
                <span className="text-[17px] font-medium text-[#0A84FF]">
                  {selectedCategory === "All" ? "Filter Categories" : selectedCategory}
                </span>
                <SlidersGlyph />
              </button>
              {categoriesOpen && (
                <div className="flex gap-2 overflow-x-auto no-scrollbar sm:flex-wrap">
                  {categories.map((cat) => (
                    <button
                      key={cat}
                      onClick={() => setSelectedCategory(cat)}
                      className={`shrink-0 px-3.5 py-2 rounded-full text-[13px] font-semibold transition-colors ${
                        selectedCategory === cat ? "bg-[#0A84FF] text-white" : "bg-[#1C1C1E] text-[rgba(235,235,245,0.6)]"
                      }`}
                    >
                      {cat}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Item cards */}
      {filtered.length === 0 ? (
        <div className="bg-[#1C1C1E] rounded-[14px] px-6 py-12 text-center text-[15px] text-[rgba(235,235,245,0.6)]">
          No items match your filters
        </div>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((item) => (
            <InventoryCard
              key={`${item.warehouseID}-${item.id}`}
              item={item}
              onSelect={() => setDetail(item)}
            />
          ))}
        </div>
      )}

      {detail && (
        <ItemDetailModal
          item={detail}
          onClose={() => setDetail(null)}
          canAdjustQty={can(user, "inventory.bulkEdit")}
          canEditDetails={can(user, "products.manage")}
          onUpdateQty={updateItemQty}
          onUpdateDetails={updateItemDetails}
          detailFields={detailFields}
        />
      )}
    </div>
  );
}

function ItemDetailModal({
  item,
  onClose,
  canAdjustQty,
  canEditDetails,
  onUpdateQty,
  onUpdateDetails,
  detailFields,
}: {
  item: InventoryEntry;
  onClose: () => void;
  canAdjustQty?: boolean;
  canEditDetails?: boolean;
  onUpdateQty?: (item: InventoryEntry, newQty: number, notes: string) => Promise<void>;
  onUpdateDetails?: (item: InventoryEntry, details: Record<string, string>) => Promise<void>;
  detailFields?: DetailField[];
}) {
  const qty = item.quantity ?? 0;
  const threshold = item.reorderThreshold ?? 0;
  const outOfStock = qty === 0;
  const low = threshold > 0 && qty <= threshold;
  const pct = threshold > 0 ? Math.min(100, Math.round((qty / (threshold * 2)) * 100)) : null;
  const stockColor = outOfStock ? "text-red-400" : low ? "text-amber-400" : "text-green-400";
  const barColor = outOfStock ? "bg-red-500" : low ? "bg-amber-400" : "bg-[#0A84FF]";

  const [editingQty, setEditingQty] = useState(false);
  const [newQtyText, setNewQtyText] = useState(String(qty));
  const [savingQty, setSavingQty] = useState(false);
  const [qtyNotes, setQtyNotes] = useState("");
  const [qtyError, setQtyError] = useState<string | null>(null);

  const [editingDetails, setEditingDetails] = useState(false);
  const [detailValues, setDetailValues] = useState<Record<string, string>>(item.details ?? {});
  const [savingDetails, setSavingDetails] = useState(false);

  async function handleSaveQty() {
    const newQty = Number(newQtyText);
    if (!Number.isInteger(newQty) || newQty < 0 || !onUpdateQty) {
      setQtyError("Enter a whole number of 0 or more.");
      return;
    }
    if (!qtyNotes.trim()) {
      setQtyError("Add a note explaining the adjustment.");
      return;
    }
    setSavingQty(true);
    setQtyError(null);
    try {
      await onUpdateQty(item, newQty, qtyNotes.trim());
      setEditingQty(false);
      setQtyNotes("");
    } catch {
      setQtyError("Failed to save the adjustment.");
    } finally {
      setSavingQty(false);
    }
  }

  async function handleSaveDetails() {
    if (!onUpdateDetails) return;
    setSavingDetails(true);
    try {
      await onUpdateDetails(item, detailValues);
      setEditingDetails(false);
    } finally {
      setSavingDetails(false);
    }
  }

  const hasDetailFields = (detailFields?.length ?? 0) > 0;

  return (
    <Sheet title={item.name} subtitle={item.category} onClose={onClose}>
      <>
        {outOfStock ? (
          <div className="mb-5 flex items-center gap-2 bg-red-500/10 border border-red-500/20 rounded-xl px-4 py-2.5">
            <svg className="w-4 h-4 text-red-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
            <span className="text-sm text-red-400 font-medium">Out of Stock — needs immediate reorder</span>
          </div>
        ) : low ? (
          <div className="mb-5 flex items-center gap-2 bg-amber-400/10 border border-amber-400/20 rounded-xl px-4 py-2.5">
            <svg className="w-4 h-4 text-amber-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
            <span className="text-sm text-amber-400 font-medium">Low Stock — at or below reorder threshold</span>
          </div>
        ) : null}

        <div className="bg-[#000000] rounded-xl p-4 mb-4">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs text-gray-500 mb-1">Current Stock</p>
              <p className={`text-3xl font-black ${stockColor}`}>
                {item.quantity ?? 0} <span className="text-lg font-medium text-gray-400">{item.unit ?? ""}</span>
              </p>
            </div>
            {threshold > 0 && (
              <div className="text-right">
                <p className="text-xs text-gray-500 mb-1">Reorder at</p>
                <p className="text-xl font-bold text-gray-300">{threshold} <span className="text-sm text-gray-500">{item.unit ?? ""}</span></p>
              </div>
            )}
          </div>
          {canAdjustQty && !editingQty && (
            <button
              onClick={() => { setNewQtyText(String(item.quantity ?? 0)); setEditingQty(true); }}
              className="mt-3 px-3 py-2 -ml-1 rounded-lg text-xs font-medium text-[#0A84FF] bg-[#0A84FF]/10 border border-[#0A84FF]/20 active:bg-[#0A84FF]/20 transition-colors"
            >
              Adjust Quantity
            </button>
          )}
          {canAdjustQty && editingQty && (
            <div className="flex items-center gap-2 mt-3 flex-wrap">
              <input
                value={qtyNotes}
                onChange={(e) => setQtyNotes(e.target.value)}
                placeholder="Reason for adjustment (required)"
                className="w-full bg-[#1C1C1E] rounded-[12px] px-3 py-2 text-sm text-white placeholder-gray-600 focus:outline-none"
              />
              <input
                type="number"
                min="0"
                value={newQtyText}
                onChange={(e) => setNewQtyText(e.target.value)}
                inputMode="numeric"
                className="w-24 bg-[#1C1C1E] rounded-[12px] px-3 py-2 text-sm text-white focus:outline-none focus:border-[#0A84FF]"
              />
              <span className="text-xs text-gray-500">{item.unit ?? ""}</span>
              <button
                onClick={handleSaveQty}
                disabled={savingQty}
                className="px-4 py-2 text-xs font-medium rounded-lg bg-[#0A84FF]/15 text-[#0A84FF] border border-[#0A84FF]/20 hover:bg-[#0A84FF]/25 transition-colors disabled:opacity-50"
              >
                {savingQty ? "…" : "Save"}
              </button>
              <button
                onClick={() => setEditingQty(false)}
                className="px-4 py-2 text-xs rounded-lg border border-[#2C2C2E] text-gray-400 hover:text-white transition-colors"
              >
                Cancel
              </button>
              {qtyError && <p className="w-full text-xs text-red-400">{qtyError}</p>}
            </div>
          )}
        </div>

        {pct !== null && (
          <div className="mb-5">
            <div className="h-2 bg-[#3A3A3C] rounded-full overflow-hidden">
              <div className={`h-full rounded-full ${barColor}`} style={{ width: `${pct}%` }} />
            </div>
            <p className="text-xs text-gray-500 mt-1.5">{pct}% of reorder buffer</p>
          </div>
        )}

        <div className="space-y-2.5 text-sm mb-4">
          <DetailRow label="Warehouse">
            <span className="text-white">{item.warehouseName ?? "—"}</span>
          </DetailRow>
          {item.category && (
            <DetailRow label="Category">
              <span className="text-white">{item.category}</span>
            </DetailRow>
          )}
          {item.unit && (
            <DetailRow label="Unit">
              <span className="text-white">{item.unit}</span>
            </DetailRow>
          )}
        </div>

        {/* Detail Fields */}
        {hasDetailFields && (
          <div className="border-t border-[#2C2C2E] pt-4">
            <div className="flex items-center justify-between mb-3">
              <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Details</p>
              {canEditDetails && !editingDetails && (
                <button
                  onClick={() => { setDetailValues(item.details ?? {}); setEditingDetails(true); }}
                  className="px-3 py-1.5 -mr-1 text-xs font-medium text-[#0A84FF] rounded-lg active:bg-[#0A84FF]/10 transition-colors"
                >
                  Edit
                </button>
              )}
            </div>
            {!editingDetails ? (
              <div className="space-y-2">
                {detailFields!.map((field) => (
                  <div key={field.id} className="flex items-center justify-between py-1.5 border-b border-[#2C2C2E] last:border-0">
                    <span className="text-xs text-gray-500">{field.name}</span>
                    <span className="text-xs text-white">{item.details?.[field.name] || "—"}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-2">
                {detailFields!.map((field) => (
                  <div key={field.id}>
                    <label className="block text-xs text-gray-500 mb-1">{field.name}</label>
                    <input
                      value={detailValues[field.name] ?? ""}
                      onChange={(e) => setDetailValues((prev) => ({ ...prev, [field.name]: e.target.value }))}
                      className="w-full bg-[#2C2C2E] border border-[#2C2C2E] rounded-lg px-3 py-2.5 text-sm text-white placeholder-gray-600 focus:outline-none focus:border-[#0A84FF]"
                      placeholder={`Enter ${field.name}`}
                    />
                  </div>
                ))}
                <div className="flex gap-2 pt-1">
                  <button
                    onClick={() => setEditingDetails(false)}
                    className="flex-1 py-2.5 rounded-lg text-xs border border-[#2C2C2E] text-gray-400 hover:text-white transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleSaveDetails}
                    disabled={savingDetails}
                    className="flex-1 py-2.5 rounded-lg text-xs font-medium bg-[#0A84FF]/15 text-[#0A84FF] border border-[#0A84FF]/20 hover:bg-[#0A84FF]/25 transition-colors disabled:opacity-50"
                  >
                    {savingDetails ? "Saving…" : "Save"}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </>
    </Sheet>
  );
}

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between py-2 border-b border-[#2C2C2E] last:border-0">
      <span className="text-gray-500">{label}</span>
      <div>{children}</div>
    </div>
  );
}


// ── Inventory item card — one card per item, with the reorder threshold
// marked on the stock bar, matching the native list. ────────────────────────

function InventoryCard({ item, onSelect }: { item: InventoryEntry; onSelect: () => void }) {
  const qty = item.quantity ?? 0;
  const threshold = item.reorderThreshold ?? 0;
  const outOfStock = qty === 0;
  const low = threshold > 0 && qty <= threshold;

  // Full-scale bar: threshold sits at a fixed fraction so the marker is
  // meaningful across very different stock levels.
  const scaleMax = Math.max(qty, threshold * 2, 1);
  const fillPct = Math.min(100, (qty / scaleMax) * 100);
  const markPct = threshold > 0 ? Math.min(100, (threshold / scaleMax) * 100) : null;

  const barColor = outOfStock ? "bg-[#FF453A]" : low ? "bg-[#FF9F0A]" : "bg-[#30D158]";
  const availColor = outOfStock ? "text-[#FF453A]" : low ? "text-[#FF9F0A]" : "text-[rgba(235,235,245,0.6)]";

  return (
    <button
      onClick={onSelect}
      className="w-full text-left bg-[#1C1C1E] rounded-[14px] px-4 py-3 active:bg-[#2C2C2E] transition-colors"
    >
      <div className="flex items-start gap-3">
        <BoxIcon className="w-[22px] h-[22px] text-[#0A84FF] shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[16px] font-semibold text-white leading-snug break-words">{item.name}</span>
            {outOfStock ? <Pill tint="red">Out of stock</Pill> : low ? <Pill tint="orange">Low stock</Pill> : null}
          </div>
          <p className={`text-[14px] mt-0.5 ${availColor}`}>
            Available: {qty.toLocaleString()} {item.unit ?? ""}
          </p>
          {item.warehouseName && (
            <p className="text-[12px] text-[rgba(235,235,245,0.3)] mt-0.5 truncate">
              {[item.category, item.warehouseName].filter(Boolean).join(" · ")}
            </p>
          )}
        </div>
        <ChevronRightIcon className="w-[13px] h-[13px] text-[rgba(235,235,245,0.3)] shrink-0 mt-2" />
      </div>

      <div className="relative mt-2.5 h-[3px] rounded-full bg-[#3A3A3C]">
        <div className={`absolute inset-y-0 left-0 rounded-full ${barColor}`} style={{ width: `${fillPct}%` }} />
        {markPct !== null && (
          <span
            aria-hidden="true"
            title={`Reorder at ${threshold}`}
            className="absolute -top-[2px] w-[2px] h-[7px] rounded-full bg-[#FF453A]"
            style={{ left: `calc(${markPct}% - 1px)` }}
          />
        )}
      </div>
    </button>
  );
}

function CircleGlyph({ children }: { children: React.ReactNode }) {
  return (
    <span className="w-[18px] h-[18px] rounded-full border-[1.5px] border-current flex items-center justify-center shrink-0">
      {children}
    </span>
  );
}

function RefreshGlyph() {
  return (
    <svg className="w-[17px] h-[17px] shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
    </svg>
  );
}

function SlidersGlyph() {
  return (
    <svg className="w-[19px] h-[19px] text-[#0A84FF] shrink-0" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 6.6h9.2a2.8 2.8 0 0 0 5.4 0H21a.9.9 0 0 0 0-1.8h-3.4a2.8 2.8 0 0 0-5.4 0H3a.9.9 0 0 0 0 1.8Zm18 4.5h-9.2a2.8 2.8 0 0 0-5.4 0H3a.9.9 0 1 0 0 1.8h3.4a2.8 2.8 0 0 0 5.4 0H21a.9.9 0 0 0 0-1.8Zm0 6.3h-3.4a2.8 2.8 0 0 0-5.4 0H3a.9.9 0 0 0 0 1.8h9.2a2.8 2.8 0 0 0 5.4 0H21a.9.9 0 0 0 0-1.8Z" />
    </svg>
  );
}
