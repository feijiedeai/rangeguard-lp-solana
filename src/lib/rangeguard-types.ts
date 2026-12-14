export const SUPPORTED_POOL_IDS = [
  "solana",
  "jupiter-exchange-solana",
  "raydium",
  "jito-governance-token",
] as const;

export type SupportedPoolId = (typeof SUPPORTED_POOL_IDS)[number];

export type RangePresetId = "tight" | "vol_matched" | "wide" | "custom";

export interface PoolDisplayMeta {
  id: SupportedPoolId;
  symbol: string;
  pair: string;
  name: string;
  venueHint: string;
  feeTierBps: number;
  accentHex: string;
}

export const POOL_METADATA: Record<SupportedPoolId, PoolDisplayMeta> = {
  solana: {
    id: "solana",
    symbol: "SOL",
    pair: "SOL/USDC",
    name: "Solana",
    venueHint: "Orca · 4 bps",
    feeTierBps: 4,
    accentHex: "#F59E0B",
  },
  "jupiter-exchange-solana": {
    id: "jupiter-exchange-solana",
    symbol: "JUP",
    pair: "JUP/USDC",
    name: "Jupiter",
    venueHint: "Raydium · 25 bps",
    feeTierBps: 25,
    accentHex: "#10B981",
  },
  raydium: {
    id: "raydium",
    symbol: "RAY",
    pair: "RAY/USDC",
    name: "Raydium",
    venueHint: "Raydium · 25 bps",
    feeTierBps: 25,
    accentHex: "#A3E635",
  },
  "jito-governance-token": {
    id: "jito-governance-token",
    symbol: "JTO",
    pair: "JTO/USDC",
    name: "Jito",
    venueHint: "Orca · 30 bps",
    feeTierBps: 30,
    accentHex: "#38BDF8",
  },
};

export function normalizePoolId(raw?: string | null): SupportedPoolId {
  const cleaned = (raw ?? "").trim().toLowerCase();
  if ((SUPPORTED_POOL_IDS as readonly string[]).includes(cleaned)) {
    return cleaned as SupportedPoolId;
  }
  if (cleaned === "sol" || cleaned === "sol/usdc") return "solana";
  if (cleaned === "jup" || cleaned === "jup/usdc") return "jupiter-exchange-solana";
  if (cleaned === "ray" || cleaned === "ray/usdc") return "raydium";
  if (cleaned === "jto" || cleaned === "jto/usdc") return "jito-governance-token";
  return "solana";
}

export interface OhlcCandle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface PoolMarketSnapshot {
  id: SupportedPoolId;
  symbol: string;
  pair: string;
  name: string;
  venueHint: string;
  feeTierBps: number;
  image: string;
  currentPrice: number;
  high24h: number;
  low24h: number;
  priceChange24hPct: number;
  priceChange7dPct: number | null;
  volume24hUsd: number;
  marketCapUsd: number;
  volumeToMcapPct: number;
  lastUpdated: string;
}

export interface OhlcVolatilityStats {
  candleCount: number;
  intervalHours: number;
  sampleStdDevLogReturn: number;
  sigmaAnnualized: number;
  sigmaAnnualizedPct: number;
  sigma7d: number;
  sigma7dPct: number;
  high7d: number;
  low7d: number;
  realizedRange7dPct: number;
}

export interface CoinGeckoQuantResponse {
  selectedPoolId: SupportedPoolId;
  selectedPool: PoolMarketSnapshot;
  pools: PoolMarketSnapshot[];
  ohlc7d: OhlcCandle[];
  volatility: OhlcVolatilityStats;
  tier: "pro" | "demo" | "public";
  cacheStatus: "MISS" | "HIT" | "STALE" | "DEDUPED";
  marketsCacheStatus: "MISS" | "HIT" | "STALE" | "DEDUPED";
  ohlcCacheStatus: "MISS" | "HIT" | "STALE" | "DEDUPED";
  ttlSeconds: number;
  fetchedAt: string;
  fetchedAtMs: number;
  attribution: "Data by CoinGecko API";
}

export interface ClmmPosition {
  spotPrice: number;
  capitalUsd: number;
  lowerPrice: number;
  upperPrice: number;
  sqrtSpot: number;
  sqrtLower: number;
  sqrtUpper: number;
  virtualLiquidity: number;
  fullRangeLiquidity: number;
  capitalEfficiency: number;
  symmetricEfficiencyFormula: number;
  initialBaseTokens: number;
  initialQuoteUsdc: number;
  initialBaseWeightPct: number;
  initialQuoteWeightPct: number;
  lowerOffsetPct: number;
  upperOffsetPct: number;
}

export type ClmmZoneStatus = "BELOW_RANGE" | "IN_RANGE" | "ABOVE_RANGE";

export interface ClmmEvaluation {
  targetPrice: number;
  priceChangePct: number;
  zone: ClmmZoneStatus;
  baseTokens: number;
  quoteUsdc: number;
  baseValueUsd: number;
  quoteValueUsd: number;
  baseSharePct: number;
  quoteSharePct: number;
  lpValueUsd: number;
  hodlValueUsd: number;
  hodl5050ValueUsd: number;
  impermanentLossUsd: number;
  impermanentLossPct: number;
  ilVs5050Pct: number;
  lpPnlUsd: number;
  lpPnlPct: number;
}

export type RiskSeverity = "LOW" | "MODERATE" | "HIGH" | "CRITICAL";

export interface ClmmRiskAssessment {
  outOfRangeProb7dPct: number;
  probBelowLower7dPct: number;
  probAboveUpper7dPct: number;
  inRangeProb7dPct: number;
  expectedIl7dPct: number;
  breakevenFeeAprPct: number;
  historicalInRangePct: number;
  historicalBreaches7d: number;
  riskSeverity: RiskSeverity;
  riskSummary: string;
}

export interface PayoffCurvePoint {
  shockPct: number;
  price: number;
  lpValueUsd: number;
  hodlValueUsd: number;
  impermanentLossPct: number;
  zone: ClmmZoneStatus;
}

export type FeeScenarioId = "conservative" | "market" | "high_vol";

export type NetPnlVerdict = "NET_POSITIVE" | "BREAKEVEN" | "IL_EXCEEDS_FEES";

export interface NetLpPnlSummary {
  scenario: FeeScenarioId;
  effectiveAprPct: number;
  marketImpliedAprPct: number;
  inRangeUptimePct: number;
  projected7dFeeUsd: number;
  projected7dFeePct: number;
  stressedIlUsd: number;
  stressedIlPct: number;
  net7dStrategyPnlUsd: number;
  net7dStrategyPnlPct: number;
  verdict: NetPnlVerdict;
}

export interface AnchoredMandateRecord {
  id: string;
  signature: string;
  status: "confirmed" | "verified_offline";
  pair: string;
  spotPrice: number;
  lowerPrice: number;
  upperPrice: number;
  volAnnPct: number;
  maxIlPct: number;
  shockPct: number;
  breakevenAprPct: number;
  capitalUsd: number;
  memoText: string;
  signerAddress: string;
  blockhash: string;
  byteLength: number;
  timestampIso: string;
}
