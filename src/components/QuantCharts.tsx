"use client";

import React from "react";
import { BarChart3, TrendingDown } from "lucide-react";
import { formatAdaptivePrice } from "@/lib/clmm-math";
import {
  ClmmEvaluation,
  ClmmPosition,
  ClmmRiskAssessment,
  OhlcCandle,
  PayoffCurvePoint,
} from "@/lib/rangeguard-types";

export type QuantChartTab = "ohlc" | "payoff";

interface QuantChartsProps {
  activeTab: QuantChartTab;
  onTabChange: (tab: QuantChartTab) => void;
  pair: string;
  symbol: string;
  candles: OhlcCandle[];
  position: ClmmPosition;
  evaluation: ClmmEvaluation;
  risk: ClmmRiskAssessment;
  payoffCurve: PayoffCurvePoint[];
  shockPct: number;
}

const W = 580;
const H = 296;
const PAD = { top: 20, right: 66, bottom: 28, left: 16 };
const PLOT_W = W - PAD.left - PAD.right;
const PLOT_H = H - PAD.top - PAD.bottom;

function formatShortDate(timestampMs: number): string {
  const d = new Date(timestampMs);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

export function QuantCharts({
  activeTab,
  onTabChange,
  pair,
  symbol,
  candles,
  position,
  evaluation,
  risk,
  payoffCurve,
  shockPct,
}: QuantChartsProps) {
  return (
    <div className="quant-panel flex flex-col rounded-xl p-3">
      {/* Chart Header + Tabs */}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#070A0F] p-0.5">
          <button
            type="button"
            onClick={() => onTabChange("ohlc")}
            data-testid="chart-tab-ohlc"
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
              activeTab === "ohlc"
                ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                : "text-slate-400 hover:text-slate-200 border border-transparent"
            }`}
          >
            <BarChart3 className="h-3.5 w-3.5" />
            <span>7d OHLC &amp; Active Range Band</span>
          </button>
          <button
            type="button"
            onClick={() => onTabChange("payoff")}
            data-testid="chart-tab-payoff"
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
              activeTab === "payoff"
                ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                : "text-slate-400 hover:text-slate-200 border border-transparent"
            }`}
          >
            <TrendingDown className="h-3.5 w-3.5" />
            <span>CLMM Payoff &amp; IL Curve</span>
          </button>
        </div>

        <div className="flex items-center gap-2 font-mono text-[10px]">
          {activeTab === "ohlc" ? (
            <>
              <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-emerald-300 tabular-nums">
                7d In-Range: {risk.historicalInRangePct.toFixed(1)}%
              </span>
              <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-slate-300 tabular-nums">
                Breaches: {risk.historicalBreaches7d}/{candles.length}
              </span>
            </>
          ) : (
            <>
              <span className="inline-flex items-center gap-1 text-emerald-300">
                <span className="h-2 w-2 rounded-full bg-emerald-400" />
                LP Value
              </span>
              <span className="inline-flex items-center gap-1 text-slate-400">
                <span className="h-0.5 w-3 bg-slate-400" />
                HODL
              </span>
              <span className="inline-flex items-center gap-1 text-rose-400">
                <span className="h-2 w-2 rounded-sm bg-rose-500/40 border border-rose-400" />
                IL Gap
              </span>
            </>
          )}
        </div>
      </div>

      {/* Main SVG Viewport */}
      <div
        data-testid={activeTab === "ohlc" ? "ohlc-range-chart" : "payoff-il-chart"}
        className="relative w-full overflow-hidden rounded-lg border border-slate-800/80 bg-[#070A0F]"
      >
        {activeTab === "ohlc" ? (
          <OhlcRangeSvg
            pair={pair}
            candles={candles}
            position={position}
            evaluation={evaluation}
            shockPct={shockPct}
          />
        ) : (
          <PayoffCurveSvg
            symbol={symbol}
            position={position}
            evaluation={evaluation}
            payoffCurve={payoffCurve}
            shockPct={shockPct}
          />
        )}
      </div>

      {/* Concise Bottom Legend / Formula Bar */}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400 font-mono">
        <span>
          Bounds: <strong className="text-amber-300">{formatAdaptivePrice(position.lowerPrice)}</strong>
          {" → "}
          <strong className="text-amber-300">{formatAdaptivePrice(position.upperPrice)}</strong>
          {" ("}
          <span className="text-slate-300">
            {position.lowerOffsetPct.toFixed(1)}% / +{position.upperOffsetPct.toFixed(1)}%
          </span>
          {")"}
        </span>
        <span>
          Spot <strong className="text-slate-200">{formatAdaptivePrice(position.spotPrice)}</strong>
          {shockPct !== 0 && (
            <>
              {" · Shock "}
              <strong className={shockPct < 0 ? "text-rose-400" : "text-emerald-400"}>
                {shockPct > 0 ? `+${shockPct}%` : `${shockPct}%`} ({formatAdaptivePrice(evaluation.targetPrice)})
              </strong>
            </>
          )}
        </span>
      </div>
    </div>
  );
}

function OhlcRangeSvg({
  pair,
  candles,
  position,
  evaluation,
  shockPct,
}: {
  pair: string;
  candles: OhlcCandle[];
  position: ClmmPosition;
  evaluation: ClmmEvaluation;
  shockPct: number;
}) {
  const prices = [
    position.lowerPrice,
    position.upperPrice,
    position.spotPrice,
    ...(shockPct !== 0 ? [evaluation.targetPrice] : []),
    ...candles.flatMap((c) => [c.high, c.low]),
  ];

  const rawMin = Math.min(...prices);
  const rawMax = Math.max(...prices);
  const margin = Math.max((rawMax - rawMin) * 0.09, position.spotPrice * 0.015);
  const yMin = Math.max(0, rawMin - margin);
  const yMax = rawMax + margin;
  const ySpan = Math.max(1e-9, yMax - yMin);

  const toY = (price: number) => PAD.top + ((yMax - price) / ySpan) * PLOT_H;
  const count = Math.max(1, candles.length);
  const stepX = PLOT_W / count;
  const candleW = Math.max(3, Math.min(9, stepX * 0.62));

  const yLower = toY(position.lowerPrice);
  const yUpper = toY(position.upperPrice);
  const ySpot = toY(position.spotPrice);
  const yShock = toY(evaluation.targetPrice);

  const gridTicks = [0, 0.25, 0.5, 0.75, 1].map((frac) => {
    const price = yMax - frac * ySpan;
    return { y: PAD.top + frac * PLOT_H, price };
  });

  const dateIndices = [0, Math.floor(count * 0.33), Math.floor(count * 0.66), count - 1];

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="block h-[296px] w-full select-none">
      <defs>
        <linearGradient id="rangeBandGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#10B981" stopOpacity="0.20" />
          <stop offset="50%" stopColor="#10B981" stopOpacity="0.10" />
          <stop offset="100%" stopColor="#10B981" stopOpacity="0.20" />
        </linearGradient>
      </defs>

      {/* Horizontal Grid Lines & Right Price Axis */}
      {gridTicks.map((tick, idx) => (
        <g key={idx}>
          <line
            x1={PAD.left}
            y1={tick.y}
            x2={PAD.left + PLOT_W}
            y2={tick.y}
            stroke="rgba(148,163,184,0.10)"
            strokeWidth="1"
          />
          <text
            x={W - 6}
            y={tick.y + 3}
            textAnchor="end"
            fill="#64748B"
            fontSize="9.5"
            fontFamily="var(--font-jetbrains-mono), monospace"
          >
            {formatAdaptivePrice(tick.price)}
          </text>
        </g>
      ))}

      {/* Active CLMM Liquidity Corridor [Pa, Pb] */}
      <rect
        x={PAD.left}
        y={Math.min(yUpper, yLower)}
        width={PLOT_W}
        height={Math.max(2, Math.abs(yLower - yUpper))}
        fill="url(#rangeBandGrad)"
      />

      {/* Upper Bound Pb Line */}
      <line
        x1={PAD.left}
        y1={yUpper}
        x2={PAD.left + PLOT_W}
        y2={yUpper}
        stroke="#F59E0B"
        strokeWidth="1.4"
        strokeDasharray="5 3"
      />
      <rect x={PAD.left + PLOT_W + 3} y={yUpper - 8} width={60} height={16} rx={3} fill="#F59E0B" />
      <text
        x={PAD.left + PLOT_W + 33}
        y={yUpper + 3}
        textAnchor="middle"
        fill="#070A0F"
        fontSize="9"
        fontWeight="700"
        fontFamily="var(--font-jetbrains-mono), monospace"
      >
        Pb {formatAdaptivePrice(position.upperPrice)}
      </text>

      {/* Lower Bound Pa Line */}
      <line
        x1={PAD.left}
        y1={yLower}
        x2={PAD.left + PLOT_W}
        y2={yLower}
        stroke="#F59E0B"
        strokeWidth="1.4"
        strokeDasharray="5 3"
      />
      <rect x={PAD.left + PLOT_W + 3} y={yLower - 8} width={60} height={16} rx={3} fill="#F59E0B" />
      <text
        x={PAD.left + PLOT_W + 33}
        y={yLower + 3}
        textAnchor="middle"
        fill="#070A0F"
        fontSize="9"
        fontWeight="700"
        fontFamily="var(--font-jetbrains-mono), monospace"
      >
        Pa {formatAdaptivePrice(position.lowerPrice)}
      </text>

      {/* 7-Day Real CoinGecko 4h OHLC Candles */}
      {candles.map((c, idx) => {
        const cx = PAD.left + idx * stepX + stepX / 2;
        const yHigh = toY(c.high);
        const yLow = toY(c.low);
        const yOpen = toY(c.open);
        const yClose = toY(c.close);
        const isUp = c.close >= c.open;
        const breached = c.low < position.lowerPrice || c.high > position.upperPrice;
        const fill = breached ? "#F43F5E" : isUp ? "#10B981" : "#FB7185";
        const bodyTop = Math.min(yOpen, yClose);
        const bodyHeight = Math.max(1.8, Math.abs(yClose - yOpen));

        return (
          <g key={c.timestamp}>
            <line
              x1={cx}
              y1={yHigh}
              x2={cx}
              y2={yLow}
              stroke={fill}
              strokeWidth={breached ? "1.6" : "1.2"}
              opacity={breached ? 1 : 0.85}
            />
            <rect
              x={cx - candleW / 2}
              y={bodyTop}
              width={candleW}
              height={bodyHeight}
              rx={1}
              fill={fill}
              opacity={breached ? 0.96 : 0.88}
            />
          </g>
        );
      })}

      {/* Current Spot Line P0 */}
      <line
        x1={PAD.left}
        y1={ySpot}
        x2={PAD.left + PLOT_W}
        y2={ySpot}
        stroke="#A3E635"
        strokeWidth="1.2"
        strokeDasharray="2 2"
        opacity="0.85"
      />
      <rect x={PAD.left + 6} y={ySpot - 9} width={96} height={16} rx={3} fill="rgba(7,10,15,0.86)" stroke="#A3E635" strokeWidth="0.8" />
      <text
        x={PAD.left + 54}
        y={ySpot + 2.5}
        textAnchor="middle"
        fill="#A3E635"
        fontSize="9"
        fontWeight="600"
        fontFamily="var(--font-jetbrains-mono), monospace"
      >
        SPOT {formatAdaptivePrice(position.spotPrice)}
      </text>

      {/* Active Shock Price Marker (visible whenever shockPct != 0) */}
      {shockPct !== 0 && (
        <g>
          <line
            x1={PAD.left}
            y1={yShock}
            x2={PAD.left + PLOT_W}
            y2={yShock}
            stroke={evaluation.zone === "IN_RANGE" ? "#38BDF8" : "#F43F5E"}
            strokeWidth="1.6"
          />
          <rect
            x={PAD.left + PLOT_W - 146}
            y={Math.max(PAD.top + 2, Math.min(yShock - 9, H - PAD.bottom - 18))}
            width={140}
            height={17}
            rx={3}
            fill={evaluation.zone === "IN_RANGE" ? "#0369A1" : "#BE123C"}
          />
          <text
            x={PAD.left + PLOT_W - 76}
            y={Math.max(PAD.top + 13.5, Math.min(yShock + 2.5, H - PAD.bottom - 6.5))}
            textAnchor="middle"
            fill="#F8FAFC"
            fontSize="9"
            fontWeight="700"
            fontFamily="var(--font-jetbrains-mono), monospace"
          >
            SHOCK {shockPct > 0 ? `+${shockPct}%` : `${shockPct}%`} · {formatAdaptivePrice(evaluation.targetPrice)}
          </text>
        </g>
      )}

      {/* Top Left Pair Watermark */}
      <text
        x={PAD.left + 6}
        y={PAD.top + 11}
        fill="#94A3B8"
        fontSize="9.5"
        fontWeight="600"
        fontFamily="var(--font-jetbrains-mono), monospace"
      >
        {pair} · 7D 4H COINGECKO OHLC
      </text>

      {/* Bottom Time Axis */}
      {dateIndices.map((idx) => {
        const candle = candles[idx];
        if (!candle) return null;
        const cx = PAD.left + idx * stepX + stepX / 2;
        return (
          <text
            key={idx}
            x={cx}
            y={H - 8}
            textAnchor="middle"
            fill="#64748B"
            fontSize="9.5"
            fontFamily="var(--font-jetbrains-mono), monospace"
          >
            {formatShortDate(candle.timestamp)}
          </text>
        );
      })}
    </svg>
  );
}

function PayoffCurveSvg({
  symbol,
  position,
  evaluation,
  payoffCurve,
  shockPct,
}: {
  symbol: string;
  position: ClmmPosition;
  evaluation: ClmmEvaluation;
  payoffCurve: PayoffCurvePoint[];
  shockPct: number;
}) {
  const minShock = payoffCurve[0]?.shockPct ?? -45;
  const maxShock = payoffCurve[payoffCurve.length - 1]?.shockPct ?? 65;
  const shockSpan = Math.max(1, maxShock - minShock);

  const allValues = [
    ...payoffCurve.flatMap((p) => [p.lpValueUsd, p.hodlValueUsd]),
    evaluation.lpValueUsd,
    evaluation.hodlValueUsd,
  ];
  const rawMin = Math.min(...allValues);
  const rawMax = Math.max(...allValues);
  const padVal = Math.max((rawMax - rawMin) * 0.1, position.capitalUsd * 0.04);
  const yMin = Math.max(0, rawMin - padVal);
  const yMax = rawMax + padVal;
  const ySpan = Math.max(1, yMax - yMin);

  const toX = (sPct: number) =>
    PAD.left + (Math.min(maxShock, Math.max(minShock, sPct)) - minShock) / shockSpan * PLOT_W;
  const toY = (val: number) => PAD.top + ((yMax - val) / ySpan) * PLOT_H;

  const lpPath = payoffCurve
    .map((p, i) => `${i === 0 ? "M" : "L"}${toX(p.shockPct).toFixed(1)},${toY(p.lpValueUsd).toFixed(1)}`)
    .join(" ");

  const hodlPath = payoffCurve
    .map((p, i) => `${i === 0 ? "M" : "L"}${toX(p.shockPct).toFixed(1)},${toY(p.hodlValueUsd).toFixed(1)}`)
    .join(" ");

  // Shaded IL divergence area between HODL (top) and LP (bottom)
  const ilAreaPath = [
    ...payoffCurve.map((p, i) => `${i === 0 ? "M" : "L"}${toX(p.shockPct).toFixed(1)},${toY(p.hodlValueUsd).toFixed(1)}`),
    ...[...payoffCurve]
      .reverse()
      .map((p) => `L${toX(p.shockPct).toFixed(1)},${toY(p.lpValueUsd).toFixed(1)}`),
    "Z",
  ].join(" ");

  const xLower = toX(position.lowerOffsetPct);
  const xUpper = toX(position.upperOffsetPct);
  const xSpot = toX(0);
  const xShock = toX(shockPct);
  const yShockLp = toY(evaluation.lpValueUsd);
  const yShockHodl = toY(evaluation.hodlValueUsd);

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => ({
    y: PAD.top + f * PLOT_H,
    val: yMax - f * ySpan,
  }));

  const xTicks = [-40, -20, 0, 20, 40, 60];

  const calloutWidth = 178;
  const calloutX = Math.min(
    Math.max(PAD.left + 6, xShock - calloutWidth / 2),
    PAD.left + PLOT_W - calloutWidth - 6
  );
  const calloutY = Math.max(PAD.top + 4, yShockLp > PAD.top + 86 ? yShockLp - 56 : yShockLp + 14);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="block h-[296px] w-full select-none">
      {/* Horizontal Value Grid */}
      {yTicks.map((t, i) => (
        <g key={i}>
          <line
            x1={PAD.left}
            y1={t.y}
            x2={PAD.left + PLOT_W}
            y2={t.y}
            stroke="rgba(148,163,184,0.10)"
            strokeWidth="1"
          />
          <text
            x={W - 6}
            y={t.y + 3}
            textAnchor="end"
            fill="#64748B"
            fontSize="9.5"
            fontFamily="var(--font-jetbrains-mono), monospace"
          >
            ${Math.round(t.val).toLocaleString("en-US")}
          </text>
        </g>
      ))}

      {/* Active Range Vertical Band */}
      <rect
        x={Math.min(xLower, xUpper)}
        y={PAD.top}
        width={Math.max(2, Math.abs(xUpper - xLower))}
        height={PLOT_H}
        fill="rgba(16, 185, 129, 0.09)"
      />
      <line x1={xLower} y1={PAD.top} x2={xLower} y2={PAD.top + PLOT_H} stroke="#F59E0B" strokeWidth="1.2" strokeDasharray="4 3" />
      <line x1={xUpper} y1={PAD.top} x2={xUpper} y2={PAD.top + PLOT_H} stroke="#F59E0B" strokeWidth="1.2" strokeDasharray="4 3" />
      <line x1={xSpot} y1={PAD.top} x2={xSpot} y2={PAD.top + PLOT_H} stroke="rgba(163,230,53,0.45)" strokeWidth="1" strokeDasharray="2 2" />

      <text x={xLower + 3} y={PAD.top + 11} fill="#F59E0B" fontSize="9" fontWeight="700" fontFamily="var(--font-jetbrains-mono), monospace">
        Pa
      </text>
      <text x={xUpper - 14} y={PAD.top + 11} fill="#F59E0B" fontSize="9" fontWeight="700" fontFamily="var(--font-jetbrains-mono), monospace">
        Pb
      </text>

      {/* Crimson IL Divergence Gap Fill */}
      <path d={ilAreaPath} fill="rgba(244, 63, 94, 0.22)" />

      {/* HODL Benchmark Curve */}
      <path d={hodlPath} fill="none" stroke="#94A3B8" strokeWidth="1.7" strokeDasharray="5 4" />

      {/* Concentrated CLMM LP Payoff Curve */}
      <path d={lpPath} fill="none" stroke="#10B981" strokeWidth="2.5" strokeLinecap="round" />

      {/* Current Shock Vertical Segment showing Exact IL Gap */}
      <line
        x1={xShock}
        y1={yShockHodl}
        x2={xShock}
        y2={yShockLp}
        stroke="#F43F5E"
        strokeWidth="2.2"
      />
      <circle cx={xShock} cy={yShockHodl} r="3.5" fill="#94A3B8" stroke="#070A0F" strokeWidth="1.2" />
      <circle
        cx={xShock}
        cy={yShockLp}
        r="5.2"
        fill={evaluation.zone === "IN_RANGE" ? "#10B981" : "#F43F5E"}
        stroke="#F8FAFC"
        strokeWidth="1.6"
      />

      {/* Live Shock Callout Card */}
      <g>
        <rect
          x={calloutX}
          y={calloutY}
          width={calloutWidth}
          height={42}
          rx={6}
          fill="rgba(7, 10, 15, 0.94)"
          stroke={evaluation.zone === "IN_RANGE" ? "#10B981" : "#F43F5E"}
          strokeWidth="1.2"
        />
        <text
          x={calloutX + 8}
          y={calloutY + 15}
          fill="#F8FAFC"
          fontSize="9.5"
          fontWeight="700"
          fontFamily="var(--font-jetbrains-mono), monospace"
        >
          Shock {shockPct > 0 ? `+${shockPct}%` : `${shockPct}%`} · LP ${Math.round(evaluation.lpValueUsd).toLocaleString("en-US")}
        </text>
        <text
          x={calloutX + 8}
          y={calloutY + 31}
          fill={evaluation.impermanentLossPct < -2 ? "#FB7185" : "#FCD34D"}
          fontSize="9.5"
          fontWeight="600"
          fontFamily="var(--font-jetbrains-mono), monospace"
        >
          IL {evaluation.impermanentLossPct.toFixed(2)}% ({evaluation.zone === "BELOW_RANGE" ? `100% ${symbol}` : evaluation.zone === "ABOVE_RANGE" ? "100% USDC" : "IN RANGE"})
        </text>
      </g>

      {/* Bottom Shock % Axis */}
      {xTicks.map((t) => (
        <text
          key={t}
          x={toX(t)}
          y={H - 8}
          textAnchor="middle"
          fill={t === 0 ? "#A3E635" : "#64748B"}
          fontSize="9.5"
          fontWeight={t === 0 ? "700" : "400"}
          fontFamily="var(--font-jetbrains-mono), monospace"
        >
          {t > 0 ? `+${t}%` : `${t}%`}
        </text>
      ))}
    </svg>
  );
}
