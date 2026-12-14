import type { AssetPerformance } from "@/types/api";

export type PerfKey = "symbol" | "7d" | "30d" | "90d" | "365d" | "volatility" | "below_high";
export type PerfSort = { key: PerfKey; dir: "asc" | "desc" } | null;

function value(key: PerfKey, r: AssetPerformance): number | string | null {
  if (key === "symbol") return r.symbol;
  if (key === "volatility") return r.volatility_annual_pct ?? null;
  if (key === "below_high") return r.below_high_pct ?? null;
  return r.returns?.[key] ?? null;
}

/** Rows in `sort` order; assets without a value (too little history, prices unavailable) always go last. */
export function sortPerformance(rows: AssetPerformance[], sort: PerfSort): AssetPerformance[] {
  if (!sort) return rows;
  const sign = sort.dir === "asc" ? 1 : -1;
  return rows
    .map((row, i) => ({ row, i, v: value(sort.key, row) }))
    .sort((a, b) => {
      if (a.v === null || b.v === null) return a.v === b.v ? a.i - b.i : a.v === null ? 1 : -1;
      const c = typeof a.v === "string" ? a.v.localeCompare(b.v as string) : (a.v as number) - (b.v as number);
      return c ? sign * c : a.i - b.i;
    })
    .map((x) => x.row);
}

/** First click: best first (names A–Z, lowest volatility, nearest the high); second flips; third resets. */
export function nextPerfSort(current: PerfSort, key: PerfKey): PerfSort {
  const first = key === "symbol" || key === "volatility" ? "asc" : "desc";
  if (!current || current.key !== key) return { key, dir: first };
  return current.dir === first ? { key, dir: first === "asc" ? "desc" : "asc" } : null;
}
