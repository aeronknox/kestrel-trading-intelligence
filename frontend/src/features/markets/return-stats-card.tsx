"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { DataSource } from "@/components/common/finance";
import { ErrorState } from "@/components/common/states";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/primitives";
import { Segmented, SegmentedItem } from "@/components/ui/segmented";
import { ReturnHistogram } from "@/features/charts/recharts";
import { formatPct, pnlClass } from "@/lib/format";
import { api } from "@/services/api";

const WINDOWS = { "90": "90d", "365": "1y", "730": "2y" } as const;
type Window = keyof typeof WINDOWS;

/** A calendar date from the API ("2026-03-09") shown as that day, whatever the viewer's timezone. */
function day(d: string | undefined): string {
  if (!d) return "—";
  return new Date(`${d}T00:00:00`).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

function Stat({ label, value, sub, className }: { label: string; value: React.ReactNode; sub?: React.ReactNode; className?: string }) {
  return (
    <div className={className}>
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className="text-sm font-semibold tabular">{value}</p>
      {sub && <p className="text-[11px] text-muted-foreground">{sub}</p>}
    </div>
  );
}

/** How the asset moved day to day over a past window, from closed daily candles. Not a forecast. */
export function ReturnStatsCard({ symbol }: { symbol: string }) {
  const [days, setDays] = useState<Window>("365");
  const q = useQuery({ queryKey: ["asset-stats", symbol, days], queryFn: () => api.market.stats(symbol, Number(days)), staleTime: 300_000 });
  const s = q.data;

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Return statistics</CardTitle>
          <CardDescription>
            From closed daily candles (today&apos;s unfinished bar is left out). They describe the past window, not what comes next.
          </CardDescription>
        </div>
        <Segmented value={days} onValueChange={(v) => setDays(v as Window)} label="Statistics window" className="shrink-0">
          {Object.entries(WINDOWS).map(([v, l]) => <SegmentedItem key={v} value={v}>{l}</SegmentedItem>)}
        </Segmented>
      </CardHeader>
      <CardContent>
        {q.isLoading ? (
          <Skeleton className="h-56 w-full" />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !s ? null : s.note || !s.histogram ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{s.note ?? "No statistics for this window."}</p>
        ) : (
          <div className="grid gap-6 lg:grid-cols-[1fr_1fr]">
            <div className="space-y-4">
              <div className="grid grid-cols-4 gap-3" aria-label="Returns">
                {(["7d", "30d", "90d", "365d"] as const).map((k) => (
                  <Stat key={k} label={k === "365d" ? "1y" : k} value={<span className={pnlClass(s.returns?.[k])}>{formatPct(s.returns?.[k], 1)}</span>} />
                ))}
              </div>
              <div className="grid grid-cols-2 gap-x-3 gap-y-3 sm:grid-cols-3">
                <Stat label="Volatility (annualized)" value={formatPct(s.volatility_annual_pct, 1, false)} sub={`${formatPct(s.volatility_daily_pct, 2, false)} a day, ${s.days_per_year} days/yr`} />
                <Stat label="Up days" value={formatPct(s.up_days_pct, 0, false)} sub={`of ${s.days_used} days`} />
                <Stat label="Average day" value={<span className={pnlClass(s.mean_daily_pct)}>{formatPct(s.mean_daily_pct, 2)}</span>} sub={`median ${formatPct(s.median_daily_pct, 2)}`} />
                <Stat label="Best day" value={<span className="text-gain">{formatPct(s.best_day?.pct, 1)}</span>} sub={day(s.best_day?.date)} />
                <Stat label="Worst day" value={<span className="text-loss">{formatPct(s.worst_day?.pct, 1)}</span>} sub={day(s.worst_day?.date)} />
                <Stat label="Max drawdown" value={<span className="text-loss">{formatPct(s.max_drawdown_pct, 1)}</span>} sub={`${day(s.max_drawdown_peak)} → ${day(s.max_drawdown_trough)}`} />
              </div>
              <p className="text-xs text-muted-foreground">
                Now {formatPct(s.below_high_pct, 1)} from its high in this window. {s.moves_over_2std} of {s.days_used} days moved more than twice the
                typical daily move. {day(s.start)} – {day(s.end)}.
              </p>
            </div>
            <div className="min-w-0">
              <p className="mb-1 text-xs font-medium text-muted-foreground">Daily returns: how many days fell in each range (%)</p>
              <ReturnHistogram bins={s.histogram} height={200} />
            </div>
          </div>
        )}
        {s && <DataSource meta={s.meta} className="pt-3" />}
      </CardContent>
    </Card>
  );
}
