"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Segmented, SegmentedItem } from "@/components/ui/segmented";
import { cn } from "@/lib/utils";
import { api } from "@/services/api";

const WINDOWS = ["30", "90", "180"] as const;

/** Text for a correlation: plain words for what the number means. */
function describe(c: number): string {
  if (c >= 0.8) return "move almost as one";
  if (c >= 0.5) return "move together a lot";
  if (c >= 0.2) return "move together a little";
  if (c > -0.2) return "barely related";
  return "tend to move opposite";
}

/** How the assets you hold moved together (daily returns), so "diversified" can be checked. */
export function CorrelationCard({ holdings }: { holdings: number }) {
  const [days, setDays] = useState<(typeof WINDOWS)[number]>("90");
  const q = useQuery({ queryKey: ["paper", "correlation", days], queryFn: () => api.paper.correlation(Number(days)), enabled: holdings >= 2, staleTime: 300_000 });
  const d = q.data;

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>How your holdings move together</CardTitle>
          <CardDescription>
            Correlation of daily returns: 1 means they move as one, 0 unrelated, −1 opposite. Holdings that move as one are one bet, however many
            there are. It describes the past window, not what comes next.
          </CardDescription>
        </div>
        <Segmented value={days} onValueChange={(v) => setDays(v as typeof days)} label="Window" className="shrink-0">
          {WINDOWS.map((w) => <SegmentedItem key={w} value={w}>{w}d</SegmentedItem>)}
        </Segmented>
      </CardHeader>
      <CardContent className="space-y-3">
        {holdings < 2 ? (
          <p className="text-sm text-muted-foreground">Hold at least two assets to see how they move together.</p>
        ) : q.isLoading ? (
          <p className="text-sm text-muted-foreground">Loading prices…</p>
        ) : q.error ? (
          <p className="text-sm text-loss" role="alert">{q.error.message}</p>
        ) : d && !d.matrix ? (
          <p className="text-sm text-muted-foreground">{d.note}</p>
        ) : d?.matrix ? (
          <>
            <div className="overflow-x-auto">
              <table className="border-separate border-spacing-1 text-center text-xs">
                <caption className="sr-only">Correlation of daily returns over {d.days_used} days</caption>
                <thead>
                  <tr>
                    <td />
                    {d.symbols.map((s) => <th key={s} scope="col" className="px-1 font-medium text-muted-foreground">{s.split("-")[0]}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {d.symbols.map((row, i) => (
                    <tr key={row}>
                      <th scope="row" className="pr-2 text-right font-medium text-muted-foreground">{row.split("-")[0]}</th>
                      {d.matrix!.map((_, j) => {
                        const v = d.matrix![i][j];
                        const tint = v === null || i === j ? 0 : Math.round(Math.abs(v) * 30);
                        const color = v !== null && v < 0 ? "var(--color-loss)" : "var(--color-gain)";
                        return (
                          <td
                            key={j}
                            className={cn("h-9 min-w-12 rounded-md border border-border/60 tabular", i === j && "text-muted-foreground")}
                            style={tint ? { backgroundColor: `color-mix(in oklab, ${color} ${tint}%, transparent)` } : undefined}
                            title={v === null ? "Not enough data" : i === j ? undefined : `${row} and ${d.symbols[j]} ${describe(v)} (${v.toFixed(2)})`}
                          >
                            {v === null ? "—" : v.toFixed(2)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="space-y-1 text-sm">
              {d.most_correlated!.map((p) => (
                <li key={`${p.a}-${p.b}`}>
                  <span className="font-medium">{p.a.split("-")[0]} & {p.b.split("-")[0]}</span> {describe(p.correlation)} ({p.correlation.toFixed(2)})
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">
              Average pair {d.average?.toFixed(2) ?? "—"} over {d.days_used} days of daily closes from {d.meta?.source ?? "the market feed"}
              {d.meta?.is_sample && <span className="font-medium text-warn"> (sample data, not real prices)</span>}.
              {d.high_pairs ? ` ${d.high_pairs} pair${d.high_pairs === 1 ? "" : "s"} at 0.8 or more.` : ""}
            </p>
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}
