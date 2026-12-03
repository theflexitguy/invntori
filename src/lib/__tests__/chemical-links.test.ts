import { describe, expect, it } from "vitest";
import { initialDecision, planChemicalLinks, sameDecision, type LinkerChemical, type LinkerProduct } from "@/lib/chemical-links";

const chems: LinkerChemical[] = [
  { chemicalID: 1, docID: "c1", name: "Termidor SC", unit: "oz", isNoMatch: false },
  { chemicalID: 2, docID: "c2", name: "Advion Gel", unit: "g", isNoMatch: false },
  { chemicalID: 3, docID: "c3", name: "Water", unit: "", isNoMatch: true },
];
const products: LinkerProduct[] = [
  { id: "p1", name: "Termidor", unit: "oz", linkedChemID: 1 },
  { id: "p2", name: "Advion", unit: "g", linkedChemID: null },
];

describe("chemical link plan", () => {
  it("derives initial decisions from existing links and no-match flags", () => {
    expect(initialDecision(chems[0], products)).toEqual({ kind: "confirmed", productID: "p1" });
    expect(initialDecision(chems[1], products)).toEqual({ kind: "needsAction" });
    expect(initialDecision(chems[2], products)).toEqual({ kind: "noMatch" });
  });

  it("writes nothing when decisions are unchanged", () => {
    const decisions = Object.fromEntries(chems.map((c) => [c.chemicalID, initialDecision(c, products)]));
    expect(planChemicalLinks(chems, products, decisions).changeCount).toBe(0);
  });

  it("clears links that are no longer confirmed and ignores unconfirmed suggestions", () => {
    const plan = planChemicalLinks(chems, products, {
      1: { kind: "needsAction" },
      2: { kind: "suggested", productID: "p2" },
      3: { kind: "noMatch" },
    });
    expect(plan.productUpdates).toEqual([{ productID: "p1", chemicalID: null }]);
    expect(plan.noMatchUpdates).toEqual([]);
  });

  it("links, excludes and creates", () => {
    const plan = planChemicalLinks(chems, products, {
      1: { kind: "noMatch" },
      2: { kind: "confirmed", productID: "p2" },
      3: { kind: "pendingCreate" },
    });
    expect(plan.productUpdates).toEqual(expect.arrayContaining([{ productID: "p1", chemicalID: null }, { productID: "p2", chemicalID: 2 }]));
    expect(plan.noMatchUpdates).toEqual([
      { docID: "c1", noMatch: true },
      { docID: "c3", noMatch: false },
    ]);
    expect(plan.creates.map((c) => c.chemicalID)).toEqual([3]);
  });

  it("compares decisions by kind and product", () => {
    expect(sameDecision({ kind: "confirmed", productID: "a" }, { kind: "confirmed", productID: "a" })).toBe(true);
    expect(sameDecision({ kind: "confirmed", productID: "a" }, { kind: "confirmed", productID: "b" })).toBe(false);
    expect(sameDecision({ kind: "noMatch" }, { kind: "needsAction" })).toBe(false);
  });
});
