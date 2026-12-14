"use client";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ReturnHistogram } from "@/features/charts/recharts";
import { formatNumber, formatPct, formatUsd, pnlClass } from "@/lib/format";
import { analyzeTrades } from "@/lib/trade-analysis";
import { cn } from "@/lib/utils";
import type { BacktestTrade } from "@/types/api";

import { EXIT_LABEL } from "./exit-labels";

function Stat({ label, value, sub, hint }: { label: string; value: React.ReactNode; sub?: React.ReactNode; hint?: string }) {
  return (
    <div title={hint}>
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className="text-sm font-semibold tabular">{value}</p>
      {sub && <p className="text-[11px] text-muted-foreground">{sub}</p>}
    </div>
  );
}

/** How the backtest's closed trades were made up: wins against losses, streaks, exits, and the spread of returns. */
export function TradeAnalysisCard({ trades, timeframe }: { trades: BacktestTrade[]; timeframe: string }) {
  const a = analyzeTrades(trades);
  if (!a) return null;
  const few = a.closed < 30;

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Trade analysis</CardTitle>
          <CardDescription>
            From the {a.closed} closed trade{a.closed === 1 ? "" : "s"} of this hypothetical run, in order. Returns are per trade, after fees and slippage.
            {few && " Under 30 trades, these figures can swing a lot with one more or one fewer trade."}
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-x-3 gap-y-3 sm:grid-cols-3">
              <Stat label="Average win" value={<span className="text-gain">{formatPct(a.avgWin, 2)}</span>} sub={`${a.wins} wins · ${formatNumber(a.avgBarsWin, 1)} bars held`} />
              <Stat label="Average loss" value={a.avgLoss === null ? "—" : <span className="text-loss">{formatPct(a.avgLoss, 2)}</span>} sub={a.losses ? `${a.losses} losses · ${formatNumber(a.avgBarsLoss, 1)} bars held` : "No losing trades"} />
              <Stat label="Payoff ratio" value={a.payoff === null ? "—" : `${a.payoff.toFixed(2)}×`} sub={a.payoff === null ? "Needs wins and losses" : "Average win ÷ average loss"} hint="How much a typical win pays against what a typical loss costs." />
              <Stat label="Expectancy" value={<span className={pnlClass(a.expectancy)}>{formatPct(a.expectancy, 2)}</span>} sub="Average return per trade" />
              <Stat label="Longest streaks" value={<><span className="text-gain">{a.longestWinStreak}W</span> · <span className="text-loss">{a.longestLossStreak}L</span></>} sub="Wins and losses in a row" />
              <Stat label="Worst losing run" value={a.worstLosingRun === null ? "—" : <span className={a.worstLosingRun < 0 ? "text-loss" : undefined}>{formatPct(a.worstLosingRun, 1)}</span>} sub={a.worstLosingRun === null ? "No losing trades" : "Consecutive losses, compounded"} hint="What a run of back-to-back losing trades cost, each on the capital left by the one before." />
            </div>
            <Table>
              <THead>
                <TR className="hover:bg-transparent">
                  <TH>Exit</TH>
                  <TH className="text-right">Trades</TH>
                  <TH className="text-right">Won</TH>
                  <TH className="text-right">Avg return</TH>
                  <TH className="hidden text-right sm:table-cell">P&amp;L</TH>
                </TR>
              </THead>
              <TBody>
                {a.byReason.map((r) => (
                  <TR key={r.reason}>
                    <TD>{EXIT_LABEL[r.reason] ?? r.reason}</TD>
                    <TD className="text-right tabular">{r.count}</TD>
                    <TD className="text-right tabular">{formatPct(r.winRate, 0, false)}</TD>
                    <TD className={cn("text-right tabular", pnlClass(r.avgReturn))}>{formatPct(r.avgReturn, 2)}</TD>
                    <TD className={cn("hidden text-right tabular sm:table-cell", pnlClass(r.pnl))}>{formatUsd(r.pnl, { sign: true })}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
          <div className="min-w-0">
            <p className="mb-1 text-xs font-medium text-muted-foreground">Trade returns: how many trades fell in each range (%)</p>
            <ReturnHistogram bins={a.histogram} height={220} unit="trades" />
            <p className="mt-1 text-[11px] text-muted-foreground">Bars are {timeframe} candles.</p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
