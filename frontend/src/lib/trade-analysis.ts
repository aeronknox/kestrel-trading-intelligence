import type { BacktestTrade } from "@/types/api";

export interface ReasonStats {
  reason: string;
  count: number;
  winRate: number;
  avgReturn: number;
  pnl: number;
}

export interface TradeAnalysis {
  closed: number;
  wins: number;
  losses: number;
  avgWin: number | null; // % return of the average winning trade
  avgLoss: number | null; // % return of the average losing trade (negative)
  /** average win ÷ |average loss|: how much a typical win pays against a typical loss */
  payoff: number | null;
  /** average % return per closed trade, wins and losses together */
  expectancy: number;
  longestWinStreak: number;
  longestLossStreak: number;
  /** % lost across the worst run of consecutive losing trades, compounded; null without losses */
  worstLosingRun: number | null;
  avgBarsWin: number | null;
  avgBarsLoss: number | null;
  byReason: ReasonStats[];
  histogram: { lo: number; hi: number; count: number }[];
}

const NICE_WIDTHS = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 50, 100];
const TARGET_BINS = 12;

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Equal bins covering every return and 0 (so wins and losses split at a bin edge), about a dozen of them. */
export function returnBins(returns: number[]): TradeAnalysis["histogram"] {
  if (!returns.length) return [];
  const lo = Math.min(0, ...returns);
  const hi = Math.max(0, ...returns);
  const w = NICE_WIDTHS.find((x) => x >= (hi - lo) / TARGET_BINS) ?? NICE_WIDTHS[NICE_WIDTHS.length - 1]!;
  const first = Math.floor(lo / w);
  const last = Math.max(first + 1, Math.floor(hi / w) + 1); // a return exactly on the top edge gets its own bin
  const counts = new Array<number>(last - first).fill(0);
  for (const r of returns) counts[Math.min(Math.floor(r / w) - first, counts.length - 1)]! += 1;
  return counts.map((count, i) => ({ lo: +((first + i) * w).toFixed(4), hi: +((first + i + 1) * w).toFixed(4), count }));
}

/** Statistics of a backtest's closed trades, in the order they were made. A trade at exactly 0 counts as a loss. */
export function analyzeTrades(trades: BacktestTrade[]): TradeAnalysis | null {
  const closed = trades.filter((t) => t.exit_time != null).sort((a, b) => a.entry_time - b.entry_time);
  if (!closed.length) return null;
  const wins = closed.filter((t) => t.pnl > 0);
  const losses = closed.filter((t) => t.pnl <= 0);
  const avgWin = wins.length ? mean(wins.map((t) => t.return_pct)) : null;
  const avgLoss = losses.length ? mean(losses.map((t) => t.return_pct)) : null;

  let winRun = 0, lossRun = 0, longestWin = 0, longestLoss = 0, runFactor = 1, worstFactor = 1;
  for (const t of closed) {
    if (t.pnl > 0) {
      winRun += 1;
      lossRun = 0;
      runFactor = 1;
    } else {
      lossRun += 1;
      winRun = 0;
      runFactor *= 1 + t.return_pct / 100;
      worstFactor = Math.min(worstFactor, runFactor);
    }
    longestWin = Math.max(longestWin, winRun);
    longestLoss = Math.max(longestLoss, lossRun);
  }

  const reasons = new Map<string, BacktestTrade[]>();
  for (const t of closed) reasons.set(t.exit_reason, [...(reasons.get(t.exit_reason) ?? []), t]);
  const byReason = [...reasons.entries()]
    .map(([reason, ts]) => ({
      reason,
      count: ts.length,
      winRate: (ts.filter((t) => t.pnl > 0).length / ts.length) * 100,
      avgReturn: mean(ts.map((t) => t.return_pct)),
      pnl: ts.reduce((a, t) => a + t.pnl, 0),
    }))
    .sort((a, b) => b.count - a.count);

  return {
    closed: closed.length,
    wins: wins.length,
    losses: losses.length,
    avgWin,
    avgLoss,
    payoff: avgWin !== null && avgLoss !== null && avgLoss < 0 ? avgWin / Math.abs(avgLoss) : null,
    expectancy: mean(closed.map((t) => t.return_pct)),
    longestWinStreak: longestWin,
    longestLossStreak: longestLoss,
    worstLosingRun: losses.length ? (worstFactor - 1) * 100 : null,
    avgBarsWin: wins.length ? mean(wins.map((t) => t.bars_held)) : null,
    avgBarsLoss: losses.length ? mean(losses.map((t) => t.bars_held)) : null,
    byReason,
    histogram: returnBins(closed.map((t) => t.return_pct)),
  };
}
