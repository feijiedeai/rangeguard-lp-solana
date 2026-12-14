import { describe, expect, it, vi } from "vitest";
import {
  buildPayoffCurve,
  buildPresetBounds,
  computeClmmPosition,
  computeNetLpPnl,
  computeOhlcVolatility,
  computeRiskMetrics,
  estimateMarketImpliedFeeApr,
  evaluateClmmAtPrice,
  normalCdf,
} from "@/lib/clmm-math";
import {
  clearCoinGeckoQuantCache,
  COINGECKO_QUANT_CACHE_TTL_MS,
  getCoinGeckoQuantData,
  resolveCoinGeckoConfig,
} from "@/lib/coingecko-quant";
import { OhlcCandle } from "@/lib/rangeguard-types";
import { formatRiskMandateMemo, parseRangeGuardMemo } from "@/lib/solana-tx";

function makeSyntheticCandles(count = 42, intervalHours = 4, stepLogReturn = 0.015): OhlcCandle[] {
  const candles: OhlcCandle[] = [];
  let price = 100;
  const startTs = 1_796_000_000_000;
  for (let i = 0; i < count; i++) {
    const sign = i % 2 === 0 ? 1 : -1;
    const open = price;
    const close = i === 0 ? price : price * Math.exp(sign * stepLogReturn);
    const high = Math.max(open, close) * 1.005;
    const low = Math.min(open, close) * 0.995;
    candles.push({
      timestamp: startTs + i * intervalHours * 3_600_000,
      open,
      high,
      low,
      close,
    });
    price = close;
  }
  return candles;
}

describe("RangeGuard Exact CLMM Mathematics & Risk Invariants", () => {
  it("conserves initial capital exactly and matches closed-form symmetric v3 capital efficiency", () => {
    const P0 = 100;
    const V0 = 10_000;
    const bounds = buildPresetBounds(P0, "tight", 0.12);
    const pos = computeClmmPosition(P0, V0, bounds.lowerPrice, bounds.upperPrice);

    expect(pos.initialBaseTokens * P0 + pos.initialQuoteUsdc).toBeCloseTo(V0, 8);
    expect(pos.initialBaseWeightPct).toBeCloseTo(50, 6);
    expect(pos.initialQuoteWeightPct).toBeCloseTo(50, 6);
    expect(pos.capitalEfficiency).toBeCloseTo(pos.symmetricEfficiencyFormula, 8);
    expect(pos.capitalEfficiency).toBeGreaterThan(15);
  });

  it("satisfies IL = 0% at P1 = P0 and strictly IL_CLMM <= 0 for every P1 != P0 (symmetric & asymmetric)", () => {
    const P0 = 60;
    const V0 = 25_000;
    const symmetric = computeClmmPosition(P0, V0, P0 / 1.15, P0 * 1.15);
    const asymmetric = computeClmmPosition(P0, V0, 48, 84);

    for (const pos of [symmetric, asymmetric]) {
      const atSpot = evaluateClmmAtPrice(pos, P0);
      expect(atSpot.impermanentLossPct).toBe(0);
      expect(atSpot.impermanentLossUsd).toBe(0);
      expect(atSpot.lpValueUsd).toBeCloseTo(V0, 8);

      const testPrices = [15, 30, 45, 52, 58, 62, 70, 85, 110, 150];
      for (const P1 of testPrices) {
        const res = evaluateClmmAtPrice(pos, P1);
        expect(res.impermanentLossPct).toBeLessThan(0);
        expect(res.impermanentLossUsd).toBeLessThan(0);
        expect(res.lpValueUsd).toBeLessThan(res.hodlValueUsd);
      }
    }
  });

  it("enforces strict monotonicity: narrower range amplifies Capital Efficiency, |IL|, OOR risk, and Breakeven APR", () => {
    const P0 = 58;
    const V0 = 10_000;
    const candles = makeSyntheticCandles(42, 4, 0.018);
    const vol = computeOhlcVolatility(candles);

    const tightBounds = buildPresetBounds(P0, "tight", vol.sigma7d);
    const wideBounds = buildPresetBounds(P0, "wide", vol.sigma7d);

    const tightPos = computeClmmPosition(P0, V0, tightBounds.lowerPrice, tightBounds.upperPrice);
    const widePos = computeClmmPosition(P0, V0, wideBounds.lowerPrice, wideBounds.upperPrice);

    expect(tightPos.capitalEfficiency).toBeGreaterThan(widePos.capitalEfficiency);

    for (const shockMult of [0.75, 0.85, 1.15, 1.35]) {
      const tightEval = evaluateClmmAtPrice(tightPos, P0 * shockMult);
      const wideEval = evaluateClmmAtPrice(widePos, P0 * shockMult);
      expect(Math.abs(tightEval.impermanentLossPct)).toBeGreaterThan(
        Math.abs(wideEval.impermanentLossPct)
      );
    }

    const tightRisk = computeRiskMetrics(tightPos, vol, candles);
    const wideRisk = computeRiskMetrics(widePos, vol, candles);

    expect(tightRisk.outOfRangeProb7dPct).toBeGreaterThan(wideRisk.outOfRangeProb7dPct);
    expect(tightRisk.breakevenFeeAprPct).toBeGreaterThan(wideRisk.breakevenFeeAprPct);
  });

  it("converts position to 100% single-sided asset upon breaching lower Pa or upper Pb", () => {
    const P0 = 100;
    const pos = computeClmmPosition(P0, 10_000, 90, 110);

    const below = evaluateClmmAtPrice(pos, 75);
    expect(below.zone).toBe("BELOW_RANGE");
    expect(below.quoteUsdc).toBe(0);
    expect(below.quoteSharePct).toBe(0);
    expect(below.baseSharePct).toBeCloseTo(100, 8);
    expect(below.baseTokens).toBeGreaterThan(pos.initialBaseTokens);

    const above = evaluateClmmAtPrice(pos, 130);
    expect(above.zone).toBe("ABOVE_RANGE");
    expect(above.baseTokens).toBe(0);
    expect(above.baseSharePct).toBe(0);
    expect(above.quoteSharePct).toBeCloseTo(100, 8);
    expect(above.quoteUsdc).toBeGreaterThan(pos.initialQuoteUsdc);

    const curve = buildPayoffCurve(pos, -40, 60, 20);
    expect(curve).toHaveLength(21);
    expect(curve.every((pt) => pt.impermanentLossPct <= 0)).toBe(true);
  });

  it("computes exact annualized and 7-day realized OHLC log-return volatility", () => {
    // Alternating +/- 0.02 log returns every 4h => exact sample std dev near 0.02024
    const candles = makeSyntheticCandles(42, 4, 0.02);
    const vol = computeOhlcVolatility(candles);

    expect(vol.candleCount).toBe(42);
    expect(vol.intervalHours).toBe(4);

    // 41 returns: 20 equal to +0.02 and 21 equal to -0.02
    const returns: number[] = [];
    for (let i = 1; i < candles.length; i++) {
      returns.push(Math.log(candles[i].close / candles[i - 1].close));
    }
    const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
    const expectedS = Math.sqrt(
      returns.reduce((a, r) => a + (r - mean) ** 2, 0) / (returns.length - 1)
    );
    const expectedAnn = expectedS * Math.sqrt((365 * 24) / 4);
    const expected7d = expectedAnn * Math.sqrt(7 / 365);

    expect(vol.sigmaAnnualized).toBeCloseTo(expectedAnn, 8);
    expect(vol.sigma7d).toBeCloseTo(expected7d, 8);
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(1.959964)).toBeCloseTo(0.975, 5);
  });

  it("round-trips structured RangeGuard SPL Memo risk mandate strings cleanly", () => {
    const memo = formatRiskMandateMemo({
      pair: "SOL/USDC",
      spotPrice: 57.5,
      lowerPrice: 51.4,
      upperPrice: 64.32,
      volAnnPct: 68.4,
      maxIlPct: -4.82,
      shockPct: -25,
      breakevenAprPct: 34.2,
      capitalUsd: 10_000,
    });
    expect(memo).toContain("rangeguard:v1|pair=SOL/USDC");
    const parsed = parseRangeGuardMemo(memo);
    expect(parsed).not.toBeNull();
    expect(parsed?.pair).toBe("SOL/USDC");
    expect(parsed?.pa).toBe("51.40");
    expect(parsed?.pb).toBe("64.32");
    expect(parsed?.shock).toBe("-25%");
  });

  it("computes 7d Net LP Strategy PnL (Fee Yield vs Stressed IL) accurately across fee scenarios and crash regimes", () => {
    const P0 = 60;
    const V0 = 10_000;
    const candles = makeSyntheticCandles(42, 4, 0.016);
    const vol = computeOhlcVolatility(candles);
    const bounds = buildPresetBounds(P0, "vol_matched", vol.sigma7d);
    const pos = computeClmmPosition(P0, V0, bounds.lowerPrice, bounds.upperPrice);
    const risk = computeRiskMetrics(pos, vol, candles);

    const impliedApr = estimateMarketImpliedFeeApr(
      { volumeToMcapPct: 5.0, feeTierBps: 4 },
      pos.capitalEfficiency
    );
    expect(impliedApr).toBeGreaterThanOrEqual(15);
    expect(impliedApr).toBeLessThanOrEqual(240);

    // At 0% shock (IL = 0), all fee scenarios yield NET_POSITIVE and scale monotonically with APR
    const evalZero = evaluateClmmAtPrice(pos, P0);
    const netConsZero = computeNetLpPnl(pos, evalZero, risk, "conservative", impliedApr);
    const netHighZero = computeNetLpPnl(pos, evalZero, risk, "high_vol", impliedApr);

    expect(netConsZero.verdict).toBe("NET_POSITIVE");
    expect(netConsZero.projected7dFeeUsd).toBeGreaterThan(0);
    expect(netConsZero.net7dStrategyPnlUsd).toBeCloseTo(
      netConsZero.projected7dFeeUsd + netConsZero.stressedIlUsd,
      1
    );
    expect(netHighZero.projected7dFeeUsd).toBeGreaterThan(netConsZero.projected7dFeeUsd);

    // Under a -25% black-swan crash, concentrated IL overwhelms conservative 7d fees -> IL_EXCEEDS_FEES
    const evalCrash = evaluateClmmAtPrice(pos, P0 * 0.75);
    const netCrash = computeNetLpPnl(pos, evalCrash, risk, "conservative", impliedApr);
    expect(netCrash.stressedIlUsd).toBeLessThan(-100);
    expect(netCrash.net7dStrategyPnlUsd).toBeLessThan(0);
    expect(netCrash.verdict).toBe("IL_EXCEEDS_FEES");
    expect(netCrash.net7dStrategyPnlUsd).toBeCloseTo(
      netCrash.projected7dFeeUsd + netCrash.stressedIlUsd,
      1
    );
  });
});

describe("CoinGecko Server-Only Quant Engine (Tiering, 90s SWR Cache, Dedup & Live API)", () => {
  it("resolves server-only API keys with priority PRO -> DEMO -> PUBLIC", () => {
    const proCfg = resolveCoinGeckoConfig({
      COINGECKO_PRO_API_KEY: "pro-secret",
      COINGECKO_DEMO_API_KEY: "demo-secret",
    });
    expect(proCfg.tier).toBe("pro");
    expect(proCfg.headers["x-cg-pro-api-key"]).toBe("pro-secret");

    const demoCfg = resolveCoinGeckoConfig({
      COINGECKO_DEMO_API_KEY: "demo-secret",
    });
    expect(demoCfg.tier).toBe("demo");
    expect(demoCfg.headers["x-cg-demo-api-key"]).toBe("demo-secret");

    const publicCfg = resolveCoinGeckoConfig({});
    expect(publicCfg.tier).toBe("public");
    expect(publicCfg.headers["x-cg-pro-api-key"]).toBeUndefined();
    expect(publicCfg.headers["x-cg-demo-api-key"]).toBeUndefined();
    expect(COINGECKO_QUANT_CACHE_TTL_MS).toBe(90_000);
  });

  it("deduplicates concurrent requests and serves warm 90s SWR cache HITs", async () => {
    clearCoinGeckoQuantCache();

    const mockMarkets = [
      {
        id: "solana",
        symbol: "sol",
        name: "Solana",
        current_price: 58.5,
        high_24h: 60.1,
        low_24h: 56.8,
        total_volume: 1_500_000_000,
        market_cap: 34_000_000_000,
        price_change_percentage_24h_in_currency: 1.4,
        price_change_percentage_7d_in_currency: -3.2,
      },
    ];
    const mockOhlc = makeSyntheticCandles(42, 4, 0.014).map((c) => [
      c.timestamp,
      c.open,
      c.high,
      c.low,
      c.close,
    ]);

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      await new Promise((r) => setTimeout(r, 25));
      if (url.includes("/coins/markets")) {
        return new Response(JSON.stringify(mockMarkets), { status: 200 });
      }
      return new Response(JSON.stringify(mockOhlc), { status: 200 });
    }) as unknown as typeof fetch;

    const [r1, r2] = await Promise.all([
      getCoinGeckoQuantData("solana", { fetchImpl: fetchMock }),
      getCoinGeckoQuantData("solana", { fetchImpl: fetchMock }),
    ]);

    // 1 markets fetch + 1 ohlc fetch total despite 2 concurrent callers
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(r1.selectedPool.currentPrice).toBe(58.5);
    expect(r2.cacheStatus).toBe("DEDUPED");

    // Subsequent call within 90s TTL hits memory cache with zero additional upstream fetches
    const r3 = await getCoinGeckoQuantData("solana", { fetchImpl: fetchMock });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(r3.cacheStatus).toBe("HIT");
  });

  it("fetches real live CoinGecko markets + 7d OHLC candles for SOL/USDC and computes realized volatility", async () => {
    clearCoinGeckoQuantCache();
    const live = await getCoinGeckoQuantData("solana");

    expect(live.selectedPoolId).toBe("solana");
    expect(live.pools.length).toBeGreaterThanOrEqual(4);
    expect(live.selectedPool.currentPrice).toBeGreaterThan(1);
    expect(live.ohlc7d.length).toBeGreaterThanOrEqual(24);
    expect(live.volatility.sigmaAnnualizedPct).toBeGreaterThan(0);
    expect(live.volatility.sigma7dPct).toBeGreaterThan(0);
    expect(live.attribution).toBe("Data by CoinGecko API");
  });
});
