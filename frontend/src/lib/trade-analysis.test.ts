import { describe, expect, it } from "vitest";

import type { BacktestTrade } from "@/types/api";

import { analyzeTrades, returnBins } from "./trade-analysis";

let clock = 0;
const trade = (ret: number, reason = "signal", bars = 5, open = false): BacktestTrade => ({
  entry_time: (clock += 100),
  entry_price: 100,
  quantity: 1,
  entry_fee: 0,
  exit_time: open ? null : clock + 50,
  exit_price: open ? null : 100 * (1 + ret / 100),
  exit_fee: 0,
  exit_reason: reason,
  pnl: ret, // $1 per % on a $100 position
  return_pct: ret,
  bars_held: bars,
});

describe("analyzeTrades", () => {
  it("is null without closed trades", () => {
    expect(analyzeTrades([])).toBeNull();
    expect(analyzeTrades([trade(5, "signal", 3, true)])).toBeNull();
  });

  it("computes wins, payoff, expectancy and streaks", () => {
    // W W L L L W, then an open trade that must be ignored.
    const ts = [trade(10, "take_profit", 4), trade(6, "signal", 8), trade(-5, "stop_loss", 2), trade(-5, "stop_loss", 2),
      trade(-10, "stop_loss", 3), trade(2, "signal", 6), trade(50, "signal", 1, true)];
    const a = analyzeTrades(ts)!;
    expect(a.closed).toBe(6);
    expect([a.wins, a.losses]).toEqual([3, 3]);
    expect(a.avgWin).toBeCloseTo(6);
    expect(a.avgLoss).toBeCloseTo(-20 / 3);
    expect(a.payoff).toBeCloseTo(6 / (20 / 3));
    expect(a.expectancy).toBeCloseTo(-2 / 6);
    expect(a.longestWinStreak).toBe(2);
    expect(a.longestLossStreak).toBe(3);
    expect(a.worstLosingRun).toBeCloseTo((0.95 * 0.95 * 0.9 - 1) * 100); // compounded, not summed
    expect(a.avgBarsWin).toBeCloseTo(6);
    expect(a.avgBarsLoss).toBeCloseTo(7 / 3);
    expect(a.byReason.map((r) => [r.reason, r.count])).toEqual([["stop_loss", 3], ["signal", 2], ["take_profit", 1]]);
    expect(a.byReason[0]!.winRate).toBe(0);
    expect(a.byReason[1]!.winRate).toBe(100);
    expect(a.histogram.reduce((n, b) => n + b.count, 0)).toBe(6);
  });

  it("has no payoff without losses, and a flat trade counts as a loss", () => {
    const allWins = analyzeTrades([trade(3), trade(4)])!;
    expect(allWins.payoff).toBeNull();
    expect(allWins.worstLosingRun).toBeNull();
    const flat = analyzeTrades([trade(0), trade(4)])!;
    expect([flat.wins, flat.losses]).toEqual([1, 1]);
    expect(flat.payoff).toBeNull(); // average loss of 0%: no ratio
  });
});

describe("returnBins", () => {
  it("covers every return and 0 with contiguous bins", () => {
    const bins = returnBins([0.5, -0.5, 1, 40, -40]);
    expect(bins[0]!.lo).toBeLessThanOrEqual(-40);
    expect(bins.at(-1)!.hi).toBeGreaterThan(40);
    expect(bins.length).toBeLessThanOrEqual(13);
    expect(bins.reduce((n, b) => n + b.count, 0)).toBe(5);
    for (let i = 1; i < bins.length; i++) expect(bins[i]!.lo).toBeCloseTo(bins[i - 1]!.hi);
  });

  it("spreads all-positive returns instead of piling them in one bar", () => {
    const bins = returnBins([1.2, 1.6, 1.9, 2.4, 2.8, 3.1, 1.4]);
    expect(bins[0]!.lo).toBe(0); // starts at 0, not at a symmetric negative range
    expect(Math.max(...bins.map((b) => b.count))).toBeLessThan(7);
    expect(bins.reduce((n, b) => n + b.count, 0)).toBe(7);
  });
});
