"use client";

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import type { SeasonBucket } from "@/types/api";
import { formatDate, formatDateTime, formatPct, formatUsd, timeAxisFormatter, usdAxisFormatter } from "@/lib/format";

const axisProps = {
  stroke: "var(--muted-foreground)",
  fontSize: 11,
  tickLine: false,
  axisLine: false,
} as const;

/** Axis tick formatter scaled to the series' time span. */
function timeTick(data: { time: number }[]) {
  return timeAxisFormatter(data.length > 1 ? data[data.length - 1]!.time - data[0]!.time : 0);
}

function TooltipBox({ children }: { children: React.ReactNode }) {
  return <div className="rounded-md border border-border bg-popover px-2.5 py-1.5 text-xs shadow-lg tabular">{children}</div>;
}

export function EquityAreaChart({
  data,
  height = 240,
  baseline,
  labels = ["Strategy", "Buy & hold"],
}: {
  data: { time: number; equity: number; benchmark?: number }[];
  height?: number;
  baseline?: number;
  /** Names of the equity line and the benchmark line. */
  labels?: [string, string];
}) {
  const up = data.length < 2 || data[data.length - 1]!.equity >= data[0]!.equity;
  const color = up ? "var(--gain)" : "var(--loss)";
  const id = up ? "eq-up" : "eq-down";
  const hasBenchmark = data.some((d) => d.benchmark !== undefined);
  return (
    <ResponsiveContainer width="100%" height={height}>
      <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.28} />
            <stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
        <XAxis dataKey="time" type="number" domain={["dataMin", "dataMax"]} {...axisProps} tickFormatter={timeTick(data)} minTickGap={48} />
        <YAxis {...axisProps} width={64} domain={["auto", "auto"]} tickFormatter={usdAxisFormatter(data.flatMap((d) => (d.benchmark !== undefined ? [d.equity, d.benchmark] : [d.equity])))} />
        {baseline !== undefined && <ReferenceLine y={baseline} stroke="var(--muted-foreground)" strokeDasharray="3 3" strokeOpacity={0.5} />}
        <Tooltip
          cursor={{ stroke: "var(--border)" }}
          content={({ active, payload }) => {
            const point = payload?.[0]?.payload as { time: number; equity: number; benchmark?: number } | undefined;
            return active && point ? (
              <TooltipBox>
                <div className="text-muted-foreground">{formatDateTime(point.time)}</div>
                <div className="font-medium">{hasBenchmark && `${labels[0]} `}{formatUsd(point.equity)}</div>
                {point.benchmark !== undefined && <div className="text-muted-foreground">{labels[1]} {formatUsd(point.benchmark)}</div>}
              </TooltipBox>
            ) : null;
          }}
        />
        <Area type="linear" dataKey="equity" name={labels[0]} stroke={color} strokeWidth={2} fill={`url(#${id})`} isAnimationActive={false} />
        {hasBenchmark && (
          <Line type="linear" dataKey="benchmark" name={labels[1]} stroke="var(--muted-foreground)" strokeWidth={1.5} strokeDasharray="4 3" dot={false} isAnimationActive={false} />
        )}
        {hasBenchmark && <Legend verticalAlign="top" height={24} iconSize={10} wrapperStyle={{ fontSize: 11 }} />}
      </ComposedChart>
    </ResponsiveContainer>
  );
}

export function DrawdownChart({ data, height = 140 }: { data: { time: number; drawdown_pct: number }[]; height?: number }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
        <XAxis dataKey="time" type="number" domain={["dataMin", "dataMax"]} {...axisProps} tickFormatter={timeTick(data)} minTickGap={48} />
        <YAxis {...axisProps} width={64} tickFormatter={(v: number) => `${v.toFixed(0)}%`} />
        <Tooltip
          content={({ active, payload }) =>
            active && payload?.[0] ? (
              <TooltipBox>
                <div className="text-muted-foreground">{formatDateTime(payload[0].payload.time as number)}</div>
                <div className="font-medium text-loss">{formatPct(payload[0].value as number)}</div>
              </TooltipBox>
            ) : null
          }
        />
        <Area type="linear" dataKey="drawdown_pct" stroke="var(--loss)" fill="var(--loss-soft)" strokeWidth={1.5} isAnimationActive={false} />
      </AreaChart>
    </ResponsiveContainer>
  );
}

const SERIES_COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)", "var(--info)"];

export function MultiLineChart({
  series,
  height = 300,
  valueFormatter = (v: number) => formatPct(v, 1),
}: {
  series: { name: string; points: { time: number; value: number }[] }[];
  height?: number;
  valueFormatter?: (v: number) => string;
}) {
  // Merge series onto a shared time axis.
  const rows = new Map<number, Record<string, number>>();
  series.forEach((s, i) => {
    for (const p of s.points) {
      const row = rows.get(p.time) ?? { time: p.time };
      row[`s${i}`] = p.value;
      rows.set(p.time, row);
    }
  });
  const data = [...rows.values()].sort((a, b) => a.time! - b.time!);
  return (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
        <XAxis dataKey="time" type="number" domain={["dataMin", "dataMax"]} {...axisProps} tickFormatter={(t: number) => formatDate(t)} minTickGap={48} />
        <YAxis {...axisProps} width={56} tickFormatter={valueFormatter} />
        <ReferenceLine y={0} stroke="var(--muted-foreground)" strokeOpacity={0.4} />
        <Tooltip
          content={({ active, payload, label }) =>
            active && payload?.length ? (
              <TooltipBox>
                <div className="mb-1 text-muted-foreground">{formatDateTime(label as number)}</div>
                {payload.map((p) => (
                  <div key={String(p.dataKey)} className="flex items-center gap-2">
                    <span className="size-2 rounded-full" style={{ background: p.color }} />
                    <span className="text-muted-foreground">{p.name}</span>
                    <span className="ml-auto font-medium">{valueFormatter(p.value as number)}</span>
                  </div>
                ))}
              </TooltipBox>
            ) : null
          }
        />
        <Legend wrapperStyle={{ fontSize: 11 }} iconType="circle" iconSize={8} />
        {series.map((s, i) => (
          <Line key={s.name} name={s.name} dataKey={`s${i}`} stroke={SERIES_COLORS[i % SERIES_COLORS.length]} dot={false} strokeWidth={2} connectNulls isAnimationActive={false} />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}

export function AllocationDonut({ data, height = 220 }: { data: { name: string; value: number }[]; height?: number }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <PieChart>
        <Pie data={data} dataKey="value" nameKey="name" innerRadius="62%" outerRadius="90%" paddingAngle={2} stroke="none" isAnimationActive={false}>
          {data.map((d, i) => (
            <Cell key={d.name} fill={d.name === "Cash" ? "var(--muted)" : SERIES_COLORS[i % SERIES_COLORS.length]} />
          ))}
        </Pie>
        <Tooltip
          content={({ active, payload }) =>
            active && payload?.[0] ? (
              <TooltipBox>
                <span className="text-muted-foreground">{payload[0].name}</span> <span className="font-medium">{formatUsd(payload[0].value as number)}</span>
              </TooltipBox>
            ) : null
          }
        />
      </PieChart>
    </ResponsiveContainer>
  );
}

export function ContributionBars({ data, height = 200 }: { data: { name: string; value: number }[]; height?: number }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} layout="vertical" margin={{ top: 0, right: 12, bottom: 0, left: 0 }}>
        <XAxis type="number" domain={[-1, 1]} {...axisProps} tickFormatter={(v: number) => v.toFixed(1)} />
        <YAxis type="category" dataKey="name" {...axisProps} width={120} />
        <ReferenceLine x={0} stroke="var(--muted-foreground)" strokeOpacity={0.5} />
        <Tooltip
          cursor={{ fill: "var(--muted)", opacity: 0.4 }}
          content={({ active, payload }) =>
            active && payload?.[0] ? (
              <TooltipBox>
                {payload[0].payload.name}: <span className="font-medium">{(payload[0].value as number).toFixed(2)}</span>
              </TooltipBox>
            ) : null
          }
        />
        <Bar dataKey="value" radius={3} isAnimationActive={false}>
          {data.map((d) => (
            <Cell key={d.name} fill={d.value >= 0 ? "var(--gain)" : "var(--loss)"} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

/** Average return per bucket; buckets that could easily be chance (|t| < 2) are drawn faint. */
export function SeasonalityBars({ buckets, height = 200 }: { buckets: SeasonBucket[]; height?: number }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={buckets} margin={{ top: 10, right: 4, bottom: 0, left: -8 }} barCategoryGap="15%">
        <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
        <XAxis dataKey="label" {...axisProps} interval="preserveStartEnd" />
        <YAxis {...axisProps} width={52} tickFormatter={(v: number) => `${+v.toFixed(2)}%`} />
        <ReferenceLine y={0} stroke="var(--muted-foreground)" strokeOpacity={0.5} />
        <Tooltip
          cursor={{ fill: "var(--muted)", opacity: 0.4 }}
          content={({ active, payload }) => {
            const b = active ? (payload?.[0]?.payload as SeasonBucket | undefined) : undefined;
            return b ? (
              <TooltipBox>
                <div className="mb-0.5 font-medium">{b.label}</div>
                <div>Average {formatPct(b.mean_pct, 3)} · median {formatPct(b.median_pct, 3)}</div>
                <div>Rose {formatPct(b.up_pct, 0, false)} of {b.n} times</div>
                <div className="text-muted-foreground">t = {b.t == null ? "—" : b.t.toFixed(2)}{b.notable ? "" : " (could easily be chance)"}</div>
              </TooltipBox>
            ) : null;
          }}
        />
        <Bar dataKey="mean_pct" radius={2} isAnimationActive={false}>
          {buckets.map((b) => (
            <Cell key={b.label} fill={(b.mean_pct ?? 0) >= 0 ? "var(--gain)" : "var(--loss)"} fillOpacity={b.notable ? 1 : 0.35} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

/** Count of daily returns per bin; the end bins also hold everything beyond them. */
export function ReturnHistogram({ bins, height = 180, unit = "days" }: { bins: { lo: number | null; hi: number | null; count: number }[]; height?: number; unit?: string }) {
  const label = (b: { lo: number | null; hi: number | null }) =>
    b.lo === null ? `≤ ${b.hi}%` : b.hi === null ? `≥ ${b.lo}%` : `${b.lo}% to ${b.hi}%`;
  const data = bins.map((b) => ({ ...b, name: label(b), mid: b.lo === null ? b.hi! : b.hi === null ? b.lo : (b.lo + b.hi) / 2 }));
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={{ top: 10, right: 4, bottom: 0, left: -8 }} barCategoryGap={1}>
        {/* Each bar is labelled at its middle; the end bars by the edge everything beyond lands on. */}
        <XAxis dataKey="name" {...axisProps} interval="preserveStartEnd" tickFormatter={(_: string, i: number) => {
          const b = data[i];
          return b ? (b.lo === null ? `≤${b.hi}` : b.hi === null ? `≥${b.lo}` : `${+b.mid.toFixed(2)}`) : "";
        }} />
        <YAxis {...axisProps} allowDecimals={false} width={44} />
        <Tooltip
          cursor={{ fill: "var(--muted)", opacity: 0.4 }}
          content={({ active, payload }) =>
            active && payload?.[0] ? (
              <TooltipBox>
                {payload[0].payload.name}: <span className="font-medium">{payload[0].value as number} {unit}</span>
              </TooltipBox>
            ) : null
          }
        />
        <Bar dataKey="count" radius={[2, 2, 0, 0]} isAnimationActive={false}>
          {data.map((d) => (
            <Cell key={d.name} fill={d.mid >= 0 ? "var(--gain)" : "var(--loss)"} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

export function Sparkline({ values, height = 32, positive }: { values: number[]; height?: number; positive?: boolean }) {
  const up = positive ?? (values.length > 1 && values[values.length - 1]! >= values[0]!);
  const data = values.map((v, i) => ({ i, v }));
  return (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart data={data} margin={{ top: 2, right: 0, bottom: 2, left: 0 }}>
        <YAxis hide domain={["dataMin", "dataMax"]} />
        <Line dataKey="v" stroke={up ? "var(--gain)" : "var(--loss)"} dot={false} strokeWidth={1.5} isAnimationActive={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}

const MIN_CHART_SPAN_SECONDS = 600;

/** True once a series covers enough time for a line chart to mean something. */
export function hasChartableSpan(data: { time: number }[], minSeconds = MIN_CHART_SPAN_SECONDS): boolean {
  return data.length > 1 && data[data.length - 1]!.time - data[0]!.time >= minSeconds;
}

/** Shown instead of a chart for a brand-new portfolio whose snapshots are only seconds apart. */
export function YoungHistoryNote({ since, height }: { since: number | undefined; height: number }) {
  return (
    <div className="flex flex-col items-center justify-center gap-1 rounded-md border border-dashed border-border px-6 text-center" style={{ height }}>
      <p className="text-sm font-medium">Tracking started {since ? formatDateTime(since) : "just now"}</p>
      <p className="max-w-sm text-xs text-muted-foreground">
        The chart fills in as equity snapshots are recorded: after every fill, and every few minutes while positions are open.
      </p>
    </div>
  );
}


/** Each trade's result in R (bars) and the running total (line), by trade number. */
export function RCurveChart({
  points,
  height = 220,
}: {
  points: { trade_id: number; symbol: string; closed_at: string; r: number; cumulative_r: number }[];
  height?: number;
}) {
  // `r` is renamed: chart dots (recharts 3.11+) read an `r` on the data point as their SVG radius, so a
  // losing trade's negative R would draw a circle with a negative radius.
  const data = points.map(({ r, ...p }, i) => ({ ...p, r_multiple: r, n: i + 1 }));
  const fmt = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(2)}R`;
  return (
    <ResponsiveContainer width="100%" height={height}>
      <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
        <XAxis dataKey="n" {...axisProps} minTickGap={16} />
        <YAxis {...axisProps} width={48} tickFormatter={(v: number) => `${v.toFixed(v % 1 ? 1 : 0)}R`} />
        <ReferenceLine y={0} stroke="var(--muted-foreground)" strokeOpacity={0.5} />
        <Tooltip
          cursor={{ fill: "var(--muted)", fillOpacity: 0.4 }}
          content={({ active, payload }) => {
            const p = payload?.[0]?.payload as (typeof data)[number] | undefined;
            return active && p ? (
              <TooltipBox>
                <div className="text-muted-foreground">Trade {p.n} · {p.symbol} · closed {formatDate(p.closed_at)}</div>
                <div className={p.r_multiple >= 0 ? "font-medium text-gain" : "font-medium text-loss"}>{fmt(p.r_multiple)}</div>
                <div>Total {fmt(p.cumulative_r)}</div>
              </TooltipBox>
            ) : null;
          }}
        />
        <Bar dataKey="r_multiple" isAnimationActive={false} maxBarSize={18}>
          {data.map((d) => (
            <Cell key={d.trade_id} fill={d.r_multiple >= 0 ? "var(--gain)" : "var(--loss)"} fillOpacity={0.55} />
          ))}
        </Bar>
        <Line type="linear" dataKey="cumulative_r" stroke="var(--chart-1)" strokeWidth={2} dot={data.length <= 40 ? { r: 3 } : false} isAnimationActive={false} />
      </ComposedChart>
    </ResponsiveContainer>
  );
}
