/** Save rules from iOS FieldRoutesChemicalLinkerView.saveLinks. */

export type LinkDecision =
  | { kind: "needsAction" }
  | { kind: "suggested"; productID: string }
  | { kind: "confirmed"; productID: string }
  | { kind: "pendingCreate" }
  | { kind: "noMatch" };

export interface LinkerChemical {
  chemicalID: number;
  docID: string;
  name: string;
  unit: string;
  isNoMatch: boolean;
}

export interface LinkerProduct {
  id: string;
  name: string;
  unit: string;
  linkedChemID: number | null;
}

export function initialDecision(chem: LinkerChemical, products: LinkerProduct[]): LinkDecision {
  if (chem.isNoMatch) return { kind: "noMatch" };
  const linked = products.find((p) => p.linkedChemID === chem.chemicalID);
  return linked ? { kind: "confirmed", productID: linked.id } : { kind: "needsAction" };
}

export function sameDecision(a: LinkDecision | undefined, b: LinkDecision | undefined): boolean {
  if (!a || !b || a.kind !== b.kind) return a === b;
  if ((a.kind === "suggested" || a.kind === "confirmed") && (b.kind === "suggested" || b.kind === "confirmed")) {
    return a.productID === b.productID;
  }
  return true;
}

/**
 * Every currently linked product is cleared unless a confirmed decision points
 * at it; suggestions are not saved. When two chemicals are confirmed against
 * the same product the later one wins, as in iOS.
 */
export function planChemicalLinks(
  chemicals: LinkerChemical[],
  products: LinkerProduct[],
  decisions: Record<number, LinkDecision>
) {
  const target = new Map<string, number | null>();
  for (const p of products) if (p.linkedChemID != null) target.set(p.id, null);
  for (const chem of chemicals) {
    const d = decisions[chem.chemicalID];
    if (d?.kind === "confirmed") target.set(d.productID, chem.chemicalID);
  }

  const productUpdates: { productID: string; chemicalID: number | null }[] = [];
  for (const [productID, chemicalID] of target) {
    const current = products.find((p) => p.id === productID)?.linkedChemID ?? null;
    if (current !== chemicalID) productUpdates.push({ productID, chemicalID });
  }

  const noMatchUpdates = chemicals
    .filter((c) => (decisions[c.chemicalID]?.kind === "noMatch") !== c.isNoMatch)
    .map((c) => ({ docID: c.docID, noMatch: decisions[c.chemicalID]?.kind === "noMatch" }));

  const creates = chemicals.filter((c) => decisions[c.chemicalID]?.kind === "pendingCreate");

  return { productUpdates, noMatchUpdates, creates, changeCount: productUpdates.length + noMatchUpdates.length + creates.length };
}
