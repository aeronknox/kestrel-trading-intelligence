"use client";

import { useQuery } from "@tanstack/react-query";
import { GitCompare, Search, Star } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";

import { DataSource } from "@/components/common/finance";
import { EmptyState, ErrorState, LoadingRows } from "@/components/common/states";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Segmented, SegmentedItem } from "@/components/ui/segmented";
import { Input } from "@/components/ui/primitives";
import { api } from "@/services/api";

import { AddAssetDialog } from "./add-asset-dialog";
import { MarketHeatmap } from "./market-heatmap";
import { MarketPerformance } from "./market-performance";
import { MarketTable } from "./market-table";
import { useWatchlist } from "./use-watchlist";

type View = "table" | "performance" | "heatmap";
const VIEWS: View[] = ["table", "performance", "heatmap"];

export function MarketsView() {
  const overview = useQuery({ queryKey: ["market-overview"], queryFn: api.market.overview, refetchInterval: 60_000 });
  const { symbols: watched, toggle } = useWatchlist();
  const [tab, setTab] = useState<"all" | "watchlist">("all");
  const [filter, setFilter] = useState("");
  // The view is in the URL (?view=heatmap), so it survives a reload and can be linked to.
  const params = useSearchParams();
  const router = useRouter();
  const view: View = VIEWS.find((v) => v === params.get("view")) ?? "table";
  const setView = (v: View) => router.replace(v === "table" ? "/markets" : `/markets?view=${v}`, { scroll: false });

  const rows = useMemo(() => {
    let r = overview.data?.assets ?? [];
    if (tab === "watchlist") r = r.filter((a) => watched.has(a.asset.symbol));
    const f = filter.trim().toLowerCase();
    if (f) r = r.filter((a) => a.asset.symbol.toLowerCase().includes(f) || a.asset.name.toLowerCase().includes(f));
    return r;
  }, [overview.data, tab, watched, filter]);

  return (
    <>
      <PageHeader title="Markets" description="Live crypto prices and 24h statistics. Stocks and forex providers can be added via the provider interface." actions={
        <div className="flex gap-2">
          <Button variant="outline" size="sm" asChild><Link href="/markets/compare?symbols=BTC-USD,ETH-USD"><GitCompare /> Compare</Link></Button>
          <AddAssetDialog />
        </div>
      } />
      <Card>
        <CardHeader className="flex-col gap-3 sm:flex-row sm:items-center">
          <Segmented value={tab} onValueChange={(v) => setTab(v as typeof tab)} label="Show">
              <SegmentedItem value="all">All assets</SegmentedItem>
              <SegmentedItem value="watchlist">
                <Star className="size-3" /> Watchlist ({watched.size})
              </SegmentedItem>
            </Segmented>
          <div className="flex w-full gap-2 sm:w-auto">
            <div className="relative flex-1 sm:w-56">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter…" className="h-8 pl-8 text-xs" />
            </div>
            <Segmented value={view} onValueChange={(v) => setView(v as View)} label="View">
                <SegmentedItem value="table">Table</SegmentedItem>
                <SegmentedItem value="performance">Performance</SegmentedItem>
                <SegmentedItem value="heatmap">Heatmap</SegmentedItem>
              </Segmented>
          </div>
        </CardHeader>
        <CardContent className="px-2">
          {overview.isLoading ? (
            <LoadingRows rows={8} className="px-3" />
          ) : overview.error ? (
            <ErrorState error={overview.error} onRetry={() => overview.refetch()} />
          ) : rows.length === 0 ? (
            <EmptyState icon={Star} title={tab === "watchlist" ? "No assets on your watchlist" : "No assets match"} description={tab === "watchlist" ? "Click the star next to any asset to add it." : undefined} />
          ) : (
            view === "heatmap" ? <MarketHeatmap rows={rows} />
              : view === "performance" ? <MarketPerformance symbols={new Set(rows.map((r) => r.asset.symbol))} />
              : <MarketTable rows={rows} watchlist={watched} onToggleWatch={toggle} />
          )}
          {view !== "performance" && <DataSource meta={overview.data?.meta} className="px-3 pt-3" />}
        </CardContent>
      </Card>
    </>
  );
}
