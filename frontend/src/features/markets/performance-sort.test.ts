import { describe, expect, it } from "vitest";

import type { AssetPerformance } from "@/types/api";

import { nextPerfSort, sortPerformance } from "./performance-sort";

const row = (symbol: string, r30: number | null, vol?: number): AssetPerformance => ({
  symbol,
  name: symbol,
  asset_class: "crypto",
  ...(r30 === null && vol === undefined
    ? { note: "Only 5 daily returns" }
    : { returns: { "7d": 0, "30d": r30, "90d": null, "365d": null }, volatility_annual_pct: vol ?? 50, below_high_pct: -10 }),
});

describe("sortPerformance", () => {
  const rows = [row("A", 5), row("B", null), row("C", -3), row("D", 12)];

  it("keeps the given order without a sort", () => {
    expect(sortPerformance(rows, null).map((r) => r.symbol)).toEqual(["A", "B", "C", "D"]);
  });

  it("sorts by a return, missing values last either way", () => {
    expect(sortPerformance(rows, { key: "30d", dir: "desc" }).map((r) => r.symbol)).toEqual(["D", "A", "C", "B"]);
    expect(sortPerformance(rows, { key: "30d", dir: "asc" }).map((r) => r.symbol)).toEqual(["C", "A", "D", "B"]);
  });

  it("sorts by volatility", () => {
    const v = [row("A", 1, 80), row("B", 1, 20), row("C", 1, 50)];
    expect(sortPerformance(v, { key: "volatility", dir: "asc" }).map((r) => r.symbol)).toEqual(["B", "C", "A"]);
  });
});

describe("nextPerfSort", () => {
  it("cycles returns desc → asc → off, volatility asc first", () => {
    const a = nextPerfSort(null, "30d");
    expect(a).toEqual({ key: "30d", dir: "desc" });
    const b = nextPerfSort(a, "30d");
    expect(b).toEqual({ key: "30d", dir: "asc" });
    expect(nextPerfSort(b, "30d")).toBeNull();
    expect(nextPerfSort(b, "volatility")).toEqual({ key: "volatility", dir: "asc" });
  });
});
