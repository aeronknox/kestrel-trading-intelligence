"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { DataSource } from "@/components/common/finance";
import { ErrorState } from "@/components/common/states";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/primitives";
import { Segmented, SegmentedItem } from "@/components/ui/segmented";
import { SeasonalityBars } from "@/features/charts/recharts";
import { formatPct } from "@/lib/format";
import { api } from "@/services/api";
import type { Seasonality } from "@/types/api";

const VIEWS = { weekday: "Weekday", month: "Month", hour: "Hour (UTC)" } as const;
type View = keyof typeof VIEWS;
const WHAT: Record<View, string> = { weekday: "daily returns", month: "complete months", hour: "hourly returns" };

function day(d: string | undefined, monthOnly = false): string {
  if (!d) return "—";
  return new Date(`${d}T00:00:00`).toLocaleDateString("en-US", monthOnly ? { year: "numeric", month: "short" } : { year: "numeric", month: "short", day: "numeric" });
}

/** What the numbers support, in words: most "patterns" here are noise, and the card should say so. */
function verdict(s: Seasonality, view: View): string {
  const v = s[view];
  const few = v.buckets.filter((b) => b.few).length;
  if (few === v.buckets.length)
    return `Each bucket holds fewer than ${s.min_bucket} returns, too few to tell a pattern from chance, so none is flagged.`;
  const notable = v.buckets.filter((b) => b.notable).sort((a, b) => Math.abs(b.t!) - Math.abs(a.t!));
  const tail = few ? ` ${few} bucket${few > 1 ? "s" : ""} with fewer than ${s.min_bucket} returns can't be flagged.` : "";
  if (!notable.length) return `None of these averages differs from zero by more than chance would easily produce (|t| < ${s.notable_t}).${tail}`;
  const shown = notable.slice(0, 3).map((b) => `${b.label} (${formatPct(b.mean_pct, 2)}, t = ${b.t!.toFixed(1)})`).join(", ");
  const more = notable.length > 3 ? ` and ${notable.length - 3} more` : "";
  return `Stands out from chance: ${shown}${more}. Some buckets look like this by luck, and past patterns often fade: a lead to test, not an edge.${tail}`;
}

/** Average return by weekday, calendar month and UTC hour, from closed candles. */
export function SeasonalityCard({ symbol }: { symbol: string }) {
  const [view, setView] = useState<View>("weekday");
  const q = useQuery({ queryKey: ["seasonality", symbol], queryFn: () => api.market.seasonality(symbol), staleTime: 600_000 });
  const s = q.data;
  const v = s?.[view];

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Seasonality</CardTitle>
          <CardDescription>
            Average return by {view === "hour" ? "hour of day (UTC)" : view === "month" ? "calendar month" : "day of the week"}, from closed candles.
            Faint bars could easily be chance. Past averages, not a forecast.
          </CardDescription>
        </div>
        <Segmented value={view} onValueChange={(x) => setView(x as View)} label="Group by" className="shrink-0">
          {Object.entries(VIEWS).map(([k, l]) => <SegmentedItem key={k} value={k}>{l}</SegmentedItem>)}
        </Segmented>
      </CardHeader>
      <CardContent className="space-y-2">
        {q.isLoading ? (
          <Skeleton className="h-52 w-full" />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !s || !v ? null : v.note || !v.buckets.length ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{v.note}</p>
        ) : (
          <>
            <SeasonalityBars buckets={v.buckets} height={210} />
            <p className="text-xs text-muted-foreground">
              {v.n} {WHAT[view]}, {day(v.start, view === "month")} – {day(v.end, view === "month")}. {verdict(s, view)}
            </p>
          </>
        )}
        {s && <DataSource meta={s.meta} />}
      </CardContent>
    </Card>
  );
}
