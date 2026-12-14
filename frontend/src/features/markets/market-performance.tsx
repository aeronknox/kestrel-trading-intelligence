"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";

import { AssetIcon, DataSource } from "@/components/common/finance";
import { ErrorState, LoadingRows } from "@/components/common/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatPct, pnlClass } from "@/lib/format";
import { cn } from "@/lib/utils";
import { api } from "@/services/api";

import { nextPerfSort, type PerfKey, type PerfSort, sortPerformance } from "./performance-sort";

function SortHeader({ k, sort, onSort, className, children }: { k: PerfKey; sort: PerfSort; onSort: (k: PerfKey) => void; className?: string; children: ReactNode }) {
  const active = sort?.key === k ? sort.dir : null;
  const Icon = active === "asc" ? ArrowUp : active === "desc" ? ArrowDown : ArrowUpDown;
  return (
    <TH className={className} aria-sort={active === "asc" ? "ascending" : active === "desc" ? "descending" : "none"}>
      <button type="button" onClick={() => onSort(k)} className={cn("inline-flex items-center gap-1 hover:text-foreground", active && "text-foreground")}>
        {children}
        <Icon className="size-3" aria-hidden />
      </button>
    </TH>
  );
}

const RETURNS: [PerfKey & ("7d" | "30d" | "90d" | "365d"), string, string][] = [
  ["7d", "7d", "hidden md:table-cell"],
  ["30d", "30d", "hidden sm:table-cell"],
  ["90d", "90d", "hidden lg:table-cell"],
  ["365d", "1y", ""],
];

/** Returns over several windows for the assets shown, from closed daily candles. */
export function MarketPerformance({ symbols }: { symbols: Set<string> }) {
  const q = useQuery({ queryKey: ["market-performance"], queryFn: api.market.performance, staleTime: 300_000 });
  const router = useRouter();
  const [sort, setSort] = useState<PerfSort>(null);
  const onSort = (k: PerfKey) => setSort((s) => nextPerfSort(s, k));

  if (q.isLoading) return <LoadingRows rows={8} className="px-3" />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const rows = sortPerformance(q.data.assets.filter((r) => symbols.has(r.symbol)), sort);

  return (
    <>
      <Table>
        <THead>
          <TR className="hover:bg-transparent">
            <SortHeader k="symbol" sort={sort} onSort={onSort}>Asset</SortHeader>
            {RETURNS.map(([k, label, cls]) => (
              <SortHeader key={k} k={k} sort={sort} onSort={onSort} className={cn("text-right", cls)}>{label}</SortHeader>
            ))}
            <SortHeader k="volatility" sort={sort} onSort={onSort} className="hidden text-right lg:table-cell">Volatility (1y)</SortHeader>
            <SortHeader k="below_high" sort={sort} onSort={onSort} className="text-right">From 1y high</SortHeader>
          </TR>
        </THead>
        <TBody>
          {rows.map((r) => (
            <TR key={r.symbol} className="cursor-pointer" onClick={() => router.push(`/markets/${r.symbol}`)}>
              <TD>
                <Link href={`/markets/${r.symbol}`} className="flex items-center gap-2.5" onClick={(e) => e.stopPropagation()}>
                  <AssetIcon symbol={r.symbol} />
                  <span className="min-w-0">
                    <span className="block font-medium">{r.symbol}</span>
                    <span className="block truncate text-xs text-muted-foreground">{r.note ?? r.name}</span>
                  </span>
                </Link>
              </TD>
              {RETURNS.map(([k, , cls]) => (
                <TD key={k} className={cn("text-right tabular", cls, pnlClass(r.returns?.[k]))}>{formatPct(r.returns?.[k], 1)}</TD>
              ))}
              <TD className="hidden text-right tabular lg:table-cell">{formatPct(r.volatility_annual_pct, 0, false)}</TD>
              <TD className={cn("text-right tabular", r.below_high_pct != null && r.below_high_pct < 0 && "text-loss")}>{formatPct(r.below_high_pct, 1)}</TD>
            </TR>
          ))}
        </TBody>
      </Table>
      <p className="px-3 pt-3 text-xs text-muted-foreground">
        From closed daily candles (today&apos;s unfinished bar is left out). &quot;From 1y high&quot; is how far the last close is below the highest
        close of the last year. Past moves, not a forecast.
      </p>
      <DataSource meta={q.data.meta} className="px-3 pt-1" />
    </>
  );
}
