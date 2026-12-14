import {
  ClmmEvaluation,
  ClmmPosition,
  ClmmRiskAssessment,
  ClmmZoneStatus,
  FeeScenarioId,
  NetLpPnlSummary,
  NetPnlVerdict,
  OhlcCandle,
  OhlcVolatilityStats,
  PayoffCurvePoint,
  PoolMarketSnapshot,
  RangePresetId,
  RiskSeverity,
} from "@/lib/rangeguard-types";

const HOURS_PER_DAY = 24;
const DAYS_PER_YEAR = 365;
const HOURS_PER_YEAR = DAYS_PER_YEAR * HOURS_PER_DAY;
const DEFAULT_CANDLE_HOURS = 4;

/**
 * High-precision standard normal CDF Phi(x) using Abramowitz & Stegun 7.1.26 (error < 1.5e-7).
 */
export function normalCdf(x: number): number {
  if (!Number.isFinite(x)) return x > 0 ? 1 : 0;
  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x) / Math.SQRT2;

  const t = 1 / (1 + 0.3275911 * absX);
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;

  const erf = 1 - ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-absX * absX);
  return 0.5 * (1 + sign * erf);
}

function normalPdf(z: number): number {
  return Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);
}

function median(values: number[]): number {
  if (values.length === 0) return DEFAULT_CANDLE_HOURS;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Computes realized log-return volatility from real CoinGecko 7d OHLC candles.
 * r_i = ln(C_i / C_{i-1})
 * s = sqrt( sum((r_i - r_bar)^2) / (n - 1) )
 * sigma_ann = s * sqrt(365 * 24 / intervalHours)
 * sigma_7d  = sigma_ann * sqrt(7 / 365)
 */
export function computeOhlcVolatility(candles: OhlcCandle[]): OhlcVolatilityStats {
  const valid = [...candles]
    .filter(
      (c) =>
        Number.isFinite(c.timestamp) &&
        Number.isFinite(c.open) &&
        Number.isFinite(c.high) &&
        Number.isFinite(c.low) &&
        Number.isFinite(c.close) &&
        c.close > 0 &&
        c.high > 0 &&
        c.low > 0
    )
    .sort((a, b) => a.timestamp - b.timestamp);

  if (valid.length < 3) {
    throw new Error("At least 3 valid OHLC candles are required to compute realized volatility.");
  }

  const dtHours: number[] = [];
  const logReturns: number[] = [];

  let high7d = valid[0].high;
  let low7d = valid[0].low;

  for (let i = 0; i < valid.length; i++) {
    if (valid[i].high > high7d) high7d = valid[i].high;
    if (valid[i].low < low7d) low7d = valid[i].low;

    if (i > 0) {
      const deltaMs = valid[i].timestamp - valid[i - 1].timestamp;
      if (deltaMs > 0) {
        dtHours.push(deltaMs / 3_600_000);
      }
      logReturns.push(Math.log(valid[i].close / valid[i - 1].close));
    }
  }

  const intervalHours = Math.max(0.25, median(dtHours));
  const mean = logReturns.reduce((acc, r) => acc + r, 0) / logReturns.length;
  const variance =
    logReturns.reduce((acc, r) => acc + Math.pow(r - mean, 2), 0) /
    Math.max(1, logReturns.length - 1);
  const sampleStdDevLogReturn = Math.sqrt(Math.max(0, variance));

  const periodsPerYear = HOURS_PER_YEAR / intervalHours;
  const sigmaAnnualized = sampleStdDevLogReturn * Math.sqrt(periodsPerYear);
  const sigma7d = sigmaAnnualized * Math.sqrt(7 / DAYS_PER_YEAR);
  const realizedRange7dPct = low7d > 0 ? ((high7d - low7d) / low7d) * 100 : 0;

  return {
    candleCount: valid.length,
    intervalHours: Number(intervalHours.toFixed(2)),
    sampleStdDevLogReturn,
    sigmaAnnualized,
    sigmaAnnualizedPct: Number((sigmaAnnualized * 100).toFixed(2)),
    sigma7d,
    sigma7dPct: Number((sigma7d * 100).toFixed(2)),
    high7d,
    low7d,
    realizedRange7dPct: Number(realizedRange7dPct.toFixed(2)),
  };
}

/**
 * Generates geometrically symmetric bounds [Pa, Pb] around spot P0 so initial deposit split is exact 50/50.
 * - tight: +/- 6% geometric factor (Pa = P0 / 1.06, Pb = P0 * 1.06)
 * - vol_matched: +/- 1*sigma_7d lognormal band (Pa = P0 * exp(-sigma_7d), Pb = P0 * exp(+sigma_7d))
 * - wide: +/- 25% geometric factor (Pa = P0 / 1.25, Pb = P0 * 1.25)
 */
export function buildPresetBounds(
  spotPrice: number,
  preset: Exclude<RangePresetId, "custom">,
  sigma7d: number
): { lowerPrice: number; upperPrice: number } {
  if (!(spotPrice > 0)) {
    throw new Error("Spot price must be positive.");
  }

  let factor: number;
  if (preset === "tight") {
    factor = 1.06;
  } else if (preset === "wide") {
    factor = 1.25;
  } else {
    // Clamp sigma_7d into a sensible institutional band [4%, 45%] for vol-matched preset
    const boundedSigma = Math.min(Math.max(Number.isFinite(sigma7d) ? sigma7d : 0.12, 0.04), 0.45);
    factor = Math.exp(boundedSigma);
  }

  return {
    lowerPrice: spotPrice / factor,
    upperPrice: spotPrice * factor,
  };
}

/**
 * Exact Uniswap v3 / Orca Whirlpool concentrated liquidity position solver.
 * Given P0 in (Pa, Pb) and capital V0 (USD, Token Y = USDC = $1):
 *   x_1 = 1/sqrt(P0) - 1/sqrt(Pb)
 *   y_1 = sqrt(P0) - sqrt(Pa)
 *   v_1(P0) = x_1 * P0 + y_1 = 2*sqrt(P0) - P0/sqrt(Pb) - sqrt(Pa)
 *   L = V0 / v_1(P0)
 *   L_full = V0 / (2 * sqrt(P0))
 *   M_eff = L / L_full = 2*sqrt(P0) / (2*sqrt(P0) - P0/sqrt(Pb) - sqrt(Pa))
 *   (Identical to 1 / (1 - (Pa/Pb)^(1/4)) for geometrically symmetric bounds.)
 */
export function computeClmmPosition(
  spotPrice: number,
  capitalUsd: number,
  lowerPrice: number,
  upperPrice: number
): ClmmPosition {
  if (!(spotPrice > 0) || !(capitalUsd > 0)) {
    throw new Error("Spot price and capital must be strictly positive.");
  }
  if (!(lowerPrice > 0) || !(upperPrice > lowerPrice)) {
    throw new Error("CLMM bounds must satisfy 0 < Pa < Pb.");
  }
  if (!(lowerPrice < spotPrice && spotPrice < upperPrice)) {
    throw new Error("Active spot price P0 must lie strictly inside (Pa, Pb).");
  }

  const sqrtSpot = Math.sqrt(spotPrice);
  const sqrtLower = Math.sqrt(lowerPrice);
  const sqrtUpper = Math.sqrt(upperPrice);

  const unitBase = 1 / sqrtSpot - 1 / sqrtUpper;
  const unitQuote = sqrtSpot - sqrtLower;
  const unitValueAtSpot = unitBase * spotPrice + unitQuote;

  const virtualLiquidity = capitalUsd / unitValueAtSpot;
  const fullRangeLiquidity = capitalUsd / (2 * sqrtSpot);
  const capitalEfficiency = virtualLiquidity / fullRangeLiquidity;
  const symmetricEfficiencyFormula = 1 / (1 - Math.pow(lowerPrice / upperPrice, 0.25));

  const initialBaseTokens = virtualLiquidity * unitBase;
  const initialQuoteUsdc = virtualLiquidity * unitQuote;
  const initialBaseUsd = initialBaseTokens * spotPrice;

  return {
    spotPrice,
    capitalUsd,
    lowerPrice,
    upperPrice,
    sqrtSpot,
    sqrtLower,
    sqrtUpper,
    virtualLiquidity,
    fullRangeLiquidity,
    capitalEfficiency,
    symmetricEfficiencyFormula,
    initialBaseTokens,
    initialQuoteUsdc,
    initialBaseWeightPct: (initialBaseUsd / capitalUsd) * 100,
    initialQuoteWeightPct: (initialQuoteUsdc / capitalUsd) * 100,
    lowerOffsetPct: ((lowerPrice - spotPrice) / spotPrice) * 100,
    upperOffsetPct: ((upperPrice - spotPrice) / spotPrice) * 100,
  };
}

/**
 * Evaluates exact CLMM position value, token inventory, and concentrated impermanent loss at any target price P1.
 *
 * Regimes:
 * - P1 <= Pa: 100% Base Token X, x = L*(1/sqrt(Pa) - 1/sqrt(Pb)), y = 0, V_LP = x * P1
 * - Pa < P1 < Pb: x = L*(1/sqrt(P1) - 1/sqrt(Pb)), y = L*(sqrt(P1) - sqrt(Pa)), V_LP = x*P1 + y
 * - P1 >= Pb: 100% Quote USDC, x = 0, y = L*(sqrt(Pb) - sqrt(Pa)), V_LP = y
 *
 * By strict concavity of V_LP(P1) with tangent slope x0 at P0:
 *   IL_CLMM(P1) = (V_LP(P1) - V_HODL(P1)) / V_HODL(P1) <= 0 for all P1 > 0, with equality iff P1 == P0,
 * where V_HODL(P1) = x0 * P1 + y0 (identical to 50/50 HODL for geometrically symmetric ranges).
 */
export function evaluateClmmAtPrice(
  position: ClmmPosition,
  targetPrice: number
): ClmmEvaluation {
  const safePrice = Math.max(targetPrice, position.spotPrice * 1e-6);
  const { virtualLiquidity: L, sqrtLower: sa, sqrtUpper: sb, spotPrice: P0, capitalUsd: V0 } = position;

  let zone: ClmmZoneStatus;
  let baseTokens: number;
  let quoteUsdc: number;

  if (safePrice <= position.lowerPrice) {
    zone = "BELOW_RANGE";
    baseTokens = L * (1 / sa - 1 / sb);
    quoteUsdc = 0;
  } else if (safePrice >= position.upperPrice) {
    zone = "ABOVE_RANGE";
    baseTokens = 0;
    quoteUsdc = L * (sb - sa);
  } else {
    zone = "IN_RANGE";
    const s1 = Math.sqrt(safePrice);
    baseTokens = L * (1 / s1 - 1 / sb);
    quoteUsdc = L * (s1 - sa);
  }

  const baseValueUsd = baseTokens * safePrice;
  const quoteValueUsd = quoteUsdc;
  const lpValueUsd = baseValueUsd + quoteValueUsd;

  const hodlValueUsd = position.initialBaseTokens * safePrice + position.initialQuoteUsdc;
  const hodl5050ValueUsd = 0.5 * V0 * (safePrice / P0) + 0.5 * V0;

  // Guard tiny IEEE-754 +1e-16 noise right at P1 === P0
  const rawDiff = lpValueUsd - hodlValueUsd;
  const impermanentLossUsd = Math.abs(rawDiff) < 1e-9 ? 0 : rawDiff;
  const impermanentLossPct = hodlValueUsd > 0 ? (impermanentLossUsd / hodlValueUsd) * 100 : 0;

  const rawDiff5050 = lpValueUsd - hodl5050ValueUsd;
  const ilVs5050Pct =
    hodl5050ValueUsd > 0 ? ((Math.abs(rawDiff5050) < 1e-9 ? 0 : rawDiff5050) / hodl5050ValueUsd) * 100 : 0;

  const lpPnlUsd = lpValueUsd - V0;
  const lpPnlPct = (lpPnlUsd / V0) * 100;
  const priceChangePct = ((safePrice - P0) / P0) * 100;

  const baseSharePct = lpValueUsd > 0 ? (baseValueUsd / lpValueUsd) * 100 : 0;
  const quoteSharePct = lpValueUsd > 0 ? (quoteValueUsd / lpValueUsd) * 100 : 0;

  return {
    targetPrice: safePrice,
    priceChangePct,
    zone,
    baseTokens,
    quoteUsdc,
    baseValueUsd,
    quoteValueUsd,
    baseSharePct,
    quoteSharePct,
    lpValueUsd,
    hodlValueUsd,
    hodl5050ValueUsd,
    impermanentLossUsd,
    impermanentLossPct,
    ilVs5050Pct,
    lpPnlUsd,
    lpPnlPct,
  };
}

/**
 * Computes 7-day lognormal GBM out-of-range probability (zero-drift conservative risk assumption),
 * exact expected 7-day impermanent loss via 100-step Simpson quadrature, breakeven fee APR,
 * and historical 7-day OHLC backtest breach count.
 */
export function computeRiskMetrics(
  position: ClmmPosition,
  volatility: OhlcVolatilityStats,
  candles: OhlcCandle[]
): ClmmRiskAssessment {
  const T = 7 / DAYS_PER_YEAR;
  const sigmaAnn = Math.max(volatility.sigmaAnnualized, 0.01);
  const sigmaT = sigmaAnn * Math.sqrt(T);
  const muT = -0.5 * sigmaAnn * sigmaAnn * T;

  const zLower = (Math.log(position.lowerPrice / position.spotPrice) - muT) / sigmaT;
  const zUpper = (Math.log(position.upperPrice / position.spotPrice) - muT) / sigmaT;

  const probBelow = normalCdf(zLower);
  const probAbove = 1 - normalCdf(zUpper);
  const outOfRangeProb = Math.min(1, Math.max(0, probBelow + probAbove));
  const inRangeProb = 1 - outOfRangeProb;

  // Deterministic 100-interval Simpson quadrature over z in [-5, 5] for exact E[IL_7d]
  const steps = 100;
  const zMin = -5;
  const zMax = 5;
  const h = (zMax - zMin) / steps;
  let integral = 0;

  for (let i = 0; i <= steps; i++) {
    const z = zMin + i * h;
    const priceT = position.spotPrice * Math.exp(muT + sigmaT * z);
    const ilFraction = evaluateClmmAtPrice(position, priceT).impermanentLossPct / 100;
    const weight = i === 0 || i === steps ? 1 : i % 2 === 1 ? 4 : 2;
    integral += weight * ilFraction * normalPdf(z);
  }

  const expectedIl7dFraction = (h / 3) * integral; // <= 0
  const expectedIl7dPct = Number((expectedIl7dFraction * 100).toFixed(3));

  // Annualized Breakeven Fee APR needed on active capital to offset expected 7d IL
  // Scaled by expected in-range uptime floor (min 15%) since out-of-range positions earn 0 swap fees
  const activeUptimeFactor = Math.max(0.15, inRangeProb);
  const breakevenFeeAprPct = Number(
    ((Math.abs(expectedIl7dFraction) / (T * activeUptimeFactor)) * 100).toFixed(2)
  );

  // Historical 7d OHLC backtest against [Pa, Pb]
  let inRangeCandles = 0;
  let historicalBreaches7d = 0;
  for (const c of candles) {
    const breached = c.low < position.lowerPrice || c.high > position.upperPrice;
    if (breached) {
      historicalBreaches7d += 1;
    } else {
      inRangeCandles += 1;
    }
  }
  const historicalInRangePct =
    candles.length > 0 ? Number(((inRangeCandles / candles.length) * 100).toFixed(1)) : 100;

  const outOfRangeProb7dPct = Number((outOfRangeProb * 100).toFixed(1));
  const probBelowLower7dPct = Number((probBelow * 100).toFixed(1));
  const probAboveUpper7dPct = Number((probAbove * 100).toFixed(1));
  const inRangeProb7dPct = Number((inRangeProb * 100).toFixed(1));

  let riskSeverity: RiskSeverity;
  let riskSummary: string;
  if (outOfRangeProb7dPct < 20 && breakevenFeeAprPct < 20) {
    riskSeverity = "LOW";
    riskSummary = "Conservative range width with high 7d uptime and manageable divergence loss.";
  } else if (outOfRangeProb7dPct < 42 && breakevenFeeAprPct < 60) {
    riskSeverity = "MODERATE";
    riskSummary = "Volatility-balanced CLMM profile; requires active fee monitoring near bounds.";
  } else if (outOfRangeProb7dPct < 68) {
    riskSeverity = "HIGH";
    riskSummary = "Elevated 7d range-exit risk; strict rebalance trigger mandate recommended.";
  } else {
    riskSeverity = "CRITICAL";
    riskSummary = "Ultra-tight liquidity band; severe gamma & IL exposure without automated hedges.";
  }

  return {
    outOfRangeProb7dPct,
    probBelowLower7dPct,
    probAboveUpper7dPct,
    inRangeProb7dPct,
    expectedIl7dPct,
    breakevenFeeAprPct,
    historicalInRangePct,
    historicalBreaches7d,
    riskSeverity,
    riskSummary,
  };
}

/**
 * Generates LP vs HODL payoff & IL curve across shock range (default -45% to +65%).
 */
export function buildPayoffCurve(
  position: ClmmPosition,
  minShockPct = -45,
  maxShockPct = 65,
  steps = 44
): PayoffCurvePoint[] {
  const points: PayoffCurvePoint[] = [];
  const span = maxShockPct - minShockPct;

  for (let i = 0; i <= steps; i++) {
    const shockPct = minShockPct + (span * i) / steps;
    const targetPrice = position.spotPrice * (1 + shockPct / 100);
    const evaluated = evaluateClmmAtPrice(position, targetPrice);
    points.push({
      shockPct: Number(shockPct.toFixed(2)),
      price: targetPrice,
      lpValueUsd: evaluated.lpValueUsd,
      hodlValueUsd: evaluated.hodlValueUsd,
      impermanentLossPct: evaluated.impermanentLossPct,
      zone: evaluated.zone,
    });
  }
  return points;
}

/**
 * Estimates a market-implied CLMM Fee APR from live CoinGecko 24h Volume/MCap turnover,
 * pool fee tier (bps), and active position Capital Efficiency Multiplier.
 * Bounded to realistic Solana CLMM operating range [15%, 240%].
 */
export function estimateMarketImpliedFeeApr(
  pool: Pick<PoolMarketSnapshot, "volumeToMcapPct" | "feeTierBps">,
  capitalEfficiency: number
): number {
  const turnoverFraction = Math.max(0.005, (pool.volumeToMcapPct || 2) / 100);
  const feeRate = Math.max(0.0001, (pool.feeTierBps || 15) / 10_000);
  // Active Solana DEX pool TVL typically turns over ~20x faster than total token market cap;
  // concentrated liquidity amplifies active fee share sub-linearly with M_eff^0.65.
  const baseAnnualizedPct = turnoverFraction * feeRate * DAYS_PER_YEAR * 100 * 20;
  const concentrationBoost = Math.pow(Math.max(1, Math.min(capitalEfficiency, 40)), 0.65);
  const implied = baseAnnualizedPct * concentrationBoost;
  return Number(Math.min(240, Math.max(15, implied)).toFixed(1));
}

/**
 * Computes 7-day Net LP Strategy PnL = Expected 7d In-Range Fee Yield + Stressed CLMM Impermanent Loss.
 *
 * Fee_7d = V0 * (APR / 100) * (7 / 365) * (inRangeProb7dPct / 100)
 * Net_7d_PnL = Fee_7d + IL_CLMM(P1)   (where IL_CLMM <= 0)
 */
export function computeNetLpPnl(
  position: ClmmPosition,
  evaluation: ClmmEvaluation,
  risk: ClmmRiskAssessment,
  scenario: FeeScenarioId,
  marketImpliedAprPct: number
): NetLpPnlSummary {
  const effectiveAprPct =
    scenario === "conservative"
      ? 35
      : scenario === "high_vol"
        ? 180
        : marketImpliedAprPct;

  const uptimeFraction = Math.min(1, Math.max(0.05, risk.inRangeProb7dPct / 100));
  const T = 7 / DAYS_PER_YEAR;

  const projected7dFeeUsd = position.capitalUsd * (effectiveAprPct / 100) * T * uptimeFraction;
  const projected7dFeePct = (projected7dFeeUsd / position.capitalUsd) * 100;

  const stressedIlUsd = evaluation.impermanentLossUsd;
  const stressedIlPct = evaluation.impermanentLossPct;

  const net7dStrategyPnlUsd = projected7dFeeUsd + stressedIlUsd;
  const net7dStrategyPnlPct = (net7dStrategyPnlUsd / position.capitalUsd) * 100;

  let verdict: NetPnlVerdict;
  if (net7dStrategyPnlUsd > position.capitalUsd * 0.0005) {
    verdict = "NET_POSITIVE";
  } else if (net7dStrategyPnlUsd < -position.capitalUsd * 0.0005) {
    verdict = "IL_EXCEEDS_FEES";
  } else {
    verdict = "BREAKEVEN";
  }

  return {
    scenario,
    effectiveAprPct: Number(effectiveAprPct.toFixed(1)),
    marketImpliedAprPct: Number(marketImpliedAprPct.toFixed(1)),
    inRangeUptimePct: Number((uptimeFraction * 100).toFixed(1)),
    projected7dFeeUsd: Number(projected7dFeeUsd.toFixed(2)),
    projected7dFeePct: Number(projected7dFeePct.toFixed(2)),
    stressedIlUsd: Number(stressedIlUsd.toFixed(2)),
    stressedIlPct: Number(stressedIlPct.toFixed(2)),
    net7dStrategyPnlUsd: Number(net7dStrategyPnlUsd.toFixed(2)),
    net7dStrategyPnlPct: Number(net7dStrategyPnlPct.toFixed(2)),
    verdict,
  };
}

export function formatAdaptivePrice(price: number): string {
  if (!Number.isFinite(price)) return "$0.00";
  if (price >= 100) return `$${price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (price >= 10) return `$${price.toFixed(2)}`;
  if (price >= 1) return `$${price.toFixed(3)}`;
  if (price >= 0.01) return `$${price.toFixed(4)}`;
  return `$${price.toFixed(6)}`;
}

export function formatCompactUsd(value: number): string {
  if (!Number.isFinite(value)) return "$0";
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}
