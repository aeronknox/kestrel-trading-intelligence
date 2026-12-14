"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, GitCompare, X } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";

import { DataSource } from "@/components/common/finance";
import { EmptyState, ErrorState, LoadingRows } from "@/components/common/states";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/primitives";
import { Segmented, SegmentedItem } from "@/components/ui/segmented";
import { MultiLineChart } from "@/features/charts/recharts";
import { formatPct, pnlClass } from "@/lib/format";
import { api } from "@/services/api";
import type { AssetCompare } from "@/types/api";

const MAX = 5;
const WINDOWS = { "90": "90d", "365": "1y", "730": "2y" } as const;
type Window = keyof typeof WINDOWS;

function day(d: string | undefined): string {
  if (!d) return "—";
  return new Date(`${d}T00:00:00`).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

type Row = { label: string; hint?: string; cell: (s: NonNullable<AssetCompare["stats"]>[string]) => React.ReactNode };
const ROWS: Row[] = [
  { label: "Return", cell: (s) => <span className={pnlClass(s.window_return_pct)}>{formatPct(s.window_return_pct, 1)}</span> },
  { label: "Volatility (annualized)", hint: "How widely daily returns swing, scaled to a year", cell: (s) => formatPct(s.volatility_annual_pct, 1, false) },
  { label: "Max drawdown", cell: (s) => <span className="text-loss">{formatPct(s.max_drawdown_pct, 1)}</span> },
  { label: "Up days", cell: (s) => formatPct(s.up_days_pct, 0, false) },
  { label: "Best day", cell: (s) => <><span className="text-gain">{formatPct(s.best_day.pct, 1)}</span> <span className="block text-[11px] text-muted-foreground">{day(s.best_day.date)}</span></> },
  { label: "Worst day", cell: (s) => <><span className="text-loss">{formatPct(s.worst_day.pct, 1)}</span> <span className="block text-[11px] text-muted-foreground">{day(s.worst_day.date)}</span></> },
];

/** Assets side by side over a past window, from closed daily candles. */
export function CompareView() {
  const params = useSearchParams();
  const router = useRouter();
  const symbols = [...new Set((params.get("symbols") ?? "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean))].slice(0, MAX);
  const [days, setDays] = useState<Window>("365");
  const assets = useQuery({ queryKey: ["assets"], queryFn: () => api.market.assets(), staleTime: 300_000 });
  const q = useQuery({
    queryKey: ["asset-compare", symbols, days],
    queryFn: () => api.market.compare(symbols, Number(days)),
    enabled: symbols.length >= 2,
    staleTime: 300_000,
  });
  const setSymbols = (next: string[]) => router.replace(`/markets/compare${next.length ? `?symbols=${next.join(",")}` : ""}`, { scroll: false });
  const choices = (assets.data ?? []).filter((a) => !symbols.includes(a.symbol));
  const d = q.data;

  return (
    <>
      <Button variant="ghost" size="sm" asChild className="mb-2 -ml-2">
        <Link href="/markets"><ArrowLeft /> Markets</Link>
      </Button>
      <PageHeader title="Compare assets" description="How assets moved over the same past window, from closed daily candles. Not a forecast." />
      <div className="space-y-4">
        <Card>
          <CardContent className="flex flex-wrap items-center gap-2 pt-4">
            {symbols.map((s) => (
              <span key={s} className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/40 py-1 pr-1 pl-2 text-xs font-medium">
                {s}
                <button
                  className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                  aria-label={`Remove ${s}`}
                  onClick={() => setSymbols(symbols.filter((x) => x !== s))}
                >
                  <X className="size-3" />
                </button>
              </span>
            ))}
            {symbols.length < MAX && (
              <>
                <Label htmlFor="compare-add" className="sr-only">Add an asset</Label>
                <select
                  id="compare-add"
                  value=""
                  onChange={(e) => e.target.value && setSymbols([...symbols, e.target.value])}
                  className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                >
                  <option value="">Add an asset…</option>
                  {choices.map((a) => <option key={a.symbol} value={a.symbol}>{a.symbol} · {a.name}</option>)}
                </select>
              </>
            )}
            <span className="text-xs text-muted-foreground">{symbols.length}/{MAX}</span>
            <Segmented value={days} onValueChange={(v) => setDays(v as Window)} label="Comparison window" className="ml-auto">
              {Object.entries(WINDOWS).map(([v, l]) => <SegmentedItem key={v} value={v}>{l}</SegmentedItem>)}
            </Segmented>
          </CardContent>
        </Card>

        {symbols.length < 2 ? (
          <Card><EmptyState icon={GitCompare} title="Pick at least two assets" description="Add assets above to see them side by side." /></Card>
        ) : q.isLoading ? (
          <LoadingRows rows={8} />
        ) : q.error ? (
          <Card><ErrorState error={q.error} onRetry={() => q.refetch()} /></Card>
        ) : !d ? null : d.note || !d.dates ? (
          <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">{d.note}</CardContent></Card>
        ) : (
          <>
            <Card>
              <CardHeader>
                <div>
                  <CardTitle>Change since {day(d.start)}</CardTitle>
                  <CardDescription>Each price as a % change from its close on the first day all of them have, so they start together.</CardDescription>
                </div>
              </CardHeader>
              <CardContent>
                <MultiLineChart
                  height={320}
                  series={d.symbols.map((s) => ({
                    name: s,
                    points: d.dates!.map((t, i) => ({ time: Date.parse(`${t}T00:00:00`) / 1000, value: d.rebased![s]![i]! - 100 })),
                  }))}
                />
              </CardContent>
            </Card>
            <div className="grid gap-4 xl:grid-cols-3">
              <Card className="min-w-0 xl:col-span-2">
                <CardHeader>
                  <div>
                    <CardTitle>Side by side</CardTitle>
                    <CardDescription>{d.days_used} daily returns, {day(d.start)} – {day(d.end)}</CardDescription>
                  </div>
                </CardHeader>
                <CardContent className="overflow-x-auto">
                  <table className="w-full text-sm tabular">
                    <thead>
                      <tr className="text-xs text-muted-foreground">
                        <th scope="col" className="py-1.5 pr-3 text-left font-medium"><span className="sr-only">Statistic</span></th>
                        {d.symbols.map((s) => <th key={s} scope="col" className="px-2 py-1.5 text-right font-medium">{s}</th>)}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {ROWS.map((r) => (
                        <tr key={r.label}>
                          <th scope="row" className="py-2 pr-3 text-left text-xs font-normal text-muted-foreground" title={r.hint}>{r.label}</th>
                          {d.symbols.map((s) => <td key={s} className="px-2 py-2 text-right whitespace-nowrap">{d.stats![s] ? r.cell(d.stats![s]) : "—"}</td>)}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <div>
                    <CardTitle>Move together?</CardTitle>
                    <CardDescription>Correlation of daily returns: 1 moves as one, 0 unrelated, −1 opposite.</CardDescription>
                  </div>
                </CardHeader>
                <CardContent>
                  <ul className="space-y-1.5 text-sm">
                    {d.symbols.flatMap((a, i) =>
                      d.symbols.slice(i + 1).map((b, j) => {
                        const c = d.correlation!.matrix[i]![i + 1 + j];
                        return (
                          <li key={`${a}-${b}`} className="flex justify-between gap-2">
                            <span>{a} · {b}</span>
                            <span className="font-medium tabular">{c == null ? "—" : c.toFixed(2)}</span>
                          </li>
                        );
                      }),
                    )}
                  </ul>
                </CardContent>
              </Card>
            </div>
          </>
        )}
        {d && <DataSource meta={d.meta} />}
      </div>
    </>
  );
}
