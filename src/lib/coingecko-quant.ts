import { computeOhlcVolatility } from "@/lib/clmm-math";
import {
  CoinGeckoQuantResponse,
  normalizePoolId,
  OhlcCandle,
  POOL_METADATA,
  PoolMarketSnapshot,
  SUPPORTED_POOL_IDS,
  SupportedPoolId,
} from "@/lib/rangeguard-types";

export const COINGECKO_QUANT_CACHE_TTL_MS = 90_000;
const COINGECKO_STALE_MAX_AGE_MS = 15 * 60_000;
const COINGECKO_USER_AGENT = "RangeGuard-LP-Solana/1.0 (+https://github.com/feijiedeai/rangeguard-lp-solana)";

export interface CoinGeckoEndpointConfig {
  tier: "pro" | "demo" | "public";
  baseUrl: string;
  headers: Record<string, string>;
}

interface RawCoinGeckoMarketItem {
  id: string;
  symbol: string;
  name: string;
  image?: string;
  current_price: number;
  high_24h?: number | null;
  low_24h?: number | null;
  total_volume?: number | null;
  market_cap?: number | null;
  price_change_percentage_24h?: number | null;
  price_change_percentage_24h_in_currency?: number | null;
  price_change_percentage_7d_in_currency?: number | null;
  last_updated?: string;
}

type CacheStatus = "MISS" | "HIT" | "STALE" | "DEDUPED";

interface MarketsCacheEntry {
  pools: PoolMarketSnapshot[];
  tier: CoinGeckoEndpointConfig["tier"];
  fetchedAtMs: number;
}

interface OhlcCacheEntry {
  candles: OhlcCandle[];
  tier: CoinGeckoEndpointConfig["tier"];
  fetchedAtMs: number;
}

let marketsCache: MarketsCacheEntry | null = null;
let marketsInFlight: Promise<MarketsCacheEntry> | null = null;

const ohlcCache = new Map<SupportedPoolId, OhlcCacheEntry>();
const ohlcInFlight = new Map<SupportedPoolId, Promise<OhlcCacheEntry>>();

/**
 * Resolves CoinGecko API tier strictly from server-side environment variables.
 * Priority: COINGECKO_PRO_API_KEY -> COINGECKO_DEMO_API_KEY -> public v3 endpoint.
 * Never reads or exposes NEXT_PUBLIC_* keys.
 */
export function resolveCoinGeckoConfig(
  env: Record<string, string | undefined> = process.env
): CoinGeckoEndpointConfig {
  const proKey = env.COINGECKO_PRO_API_KEY?.trim();
  if (proKey) {
    return {
      tier: "pro",
      baseUrl: "https://pro-api.coingecko.com/api/v3",
      headers: {
        Accept: "application/json",
        "User-Agent": COINGECKO_USER_AGENT,
        "x-cg-pro-api-key": proKey,
      },
    };
  }

  const demoKey = env.COINGECKO_DEMO_API_KEY?.trim();
  if (demoKey) {
    return {
      tier: "demo",
      baseUrl: "https://api.coingecko.com/api/v3",
      headers: {
        Accept: "application/json",
        "User-Agent": COINGECKO_USER_AGENT,
        "x-cg-demo-api-key": demoKey,
      },
    };
  }

  return {
    tier: "public",
    baseUrl: "https://api.coingecko.com/api/v3",
    headers: {
      Accept: "application/json",
      "User-Agent": COINGECKO_USER_AGENT,
    },
  };
}

async function fetchJsonWithTimeout<T>(
  url: string,
  headers: Record<string, string>,
  fetchImpl: typeof fetch,
  tier: string
): Promise<T> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 12_000);

  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers,
      cache: "no-store",
      signal: controller.signal,
    });

    if (!response.ok) {
      const snippet = await response.text().catch(() => "");
      throw new Error(
        `CoinGecko API HTTP ${response.status} (${tier}): ${snippet.slice(0, 140) || response.statusText}`
      );
    }

    return (await response.json()) as T;
  } finally {
    clearTimeout(timeoutId);
  }
}

function normalizePools(rawItems: RawCoinGeckoMarketItem[], nowMs: number): PoolMarketSnapshot[] {
  const byId = new Map<string, RawCoinGeckoMarketItem>();
  for (const item of rawItems) {
    if (item && typeof item.id === "string") {
      byId.set(item.id, item);
    }
  }

  const pools: PoolMarketSnapshot[] = [];
  for (const id of SUPPORTED_POOL_IDS) {
    const raw = byId.get(id);
    if (!raw || typeof raw.current_price !== "number" || !Number.isFinite(raw.current_price)) {
      continue;
    }

    const meta = POOL_METADATA[id];
    const change24h =
      typeof raw.price_change_percentage_24h_in_currency === "number"
        ? raw.price_change_percentage_24h_in_currency
        : typeof raw.price_change_percentage_24h === "number"
          ? raw.price_change_percentage_24h
          : 0;
    const change7d =
      typeof raw.price_change_percentage_7d_in_currency === "number"
        ? Number(raw.price_change_percentage_7d_in_currency.toFixed(2))
        : null;

    const high24h =
      typeof raw.high_24h === "number" && Number.isFinite(raw.high_24h)
        ? raw.high_24h
        : raw.current_price;
    const low24h =
      typeof raw.low_24h === "number" && Number.isFinite(raw.low_24h)
        ? raw.low_24h
        : raw.current_price;

    const volume24hUsd =
      typeof raw.total_volume === "number" && Number.isFinite(raw.total_volume)
        ? raw.total_volume
        : 0;
    const marketCapUsd =
      typeof raw.market_cap === "number" && Number.isFinite(raw.market_cap)
        ? raw.market_cap
        : 0;
    const volumeToMcapPct =
      marketCapUsd > 0 ? Number(((volume24hUsd / marketCapUsd) * 100).toFixed(2)) : 0;

    pools.push({
      id,
      symbol: meta.symbol,
      pair: meta.pair,
      name: raw.name || meta.name,
      venueHint: meta.venueHint,
      feeTierBps: meta.feeTierBps,
      image: raw.image || "",
      currentPrice: raw.current_price,
      high24h,
      low24h,
      priceChange24hPct: Number(change24h.toFixed(2)),
      priceChange7dPct: change7d,
      volume24hUsd,
      marketCapUsd,
      volumeToMcapPct,
      lastUpdated: raw.last_updated || new Date(nowMs).toISOString(),
    });
  }

  if (pools.length === 0) {
    throw new Error("CoinGecko returned an empty Solana LP markets dataset.");
  }
  return pools;
}

function normalizeOhlc(raw: unknown): OhlcCandle[] {
  if (!Array.isArray(raw)) {
    throw new Error("Unexpected CoinGecko /ohlc payload format.");
  }

  const candles: OhlcCandle[] = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const [timestamp, open, high, low, close] = row.map(Number);
    if (
      Number.isFinite(timestamp) &&
      Number.isFinite(open) &&
      Number.isFinite(high) &&
      Number.isFinite(low) &&
      Number.isFinite(close) &&
      close > 0
    ) {
      candles.push({ timestamp, open, high, low, close });
    }
  }

  if (candles.length < 3) {
    throw new Error("CoinGecko returned insufficient OHLC candles for volatility calculation.");
  }

  candles.sort((a, b) => a.timestamp - b.timestamp);
  return candles;
}

async function fetchMarketsFromCoinGecko(fetchImpl: typeof fetch): Promise<MarketsCacheEntry> {
  const config = resolveCoinGeckoConfig();
  const params = new URLSearchParams({
    vs_currency: "usd",
    ids: SUPPORTED_POOL_IDS.join(","),
    price_change_percentage: "24h,7d",
  });
  const url = `${config.baseUrl}/coins/markets?${params.toString()}`;
  const raw = await fetchJsonWithTimeout<RawCoinGeckoMarketItem[]>(
    url,
    config.headers,
    fetchImpl,
    config.tier
  );
  if (!Array.isArray(raw)) {
    throw new Error("Unexpected CoinGecko /coins/markets payload format.");
  }
  const nowMs = Date.now();
  const entry: MarketsCacheEntry = {
    pools: normalizePools(raw, nowMs),
    tier: config.tier,
    fetchedAtMs: nowMs,
  };
  marketsCache = entry;
  return entry;
}

async function fetchOhlcFromCoinGecko(
  poolId: SupportedPoolId,
  fetchImpl: typeof fetch
): Promise<OhlcCacheEntry> {
  const config = resolveCoinGeckoConfig();
  const params = new URLSearchParams({
    vs_currency: "usd",
    days: "7",
  });
  const url = `${config.baseUrl}/coins/${poolId}/ohlc?${params.toString()}`;
  const raw = await fetchJsonWithTimeout<unknown>(url, config.headers, fetchImpl, config.tier);
  const nowMs = Date.now();
  const entry: OhlcCacheEntry = {
    candles: normalizeOhlc(raw),
    tier: config.tier,
    fetchedAtMs: nowMs,
  };
  ohlcCache.set(poolId, entry);
  return entry;
}

async function getMarketsWithSwr(
  fetchImpl: typeof fetch,
  nowMs: number,
  forceRefresh: boolean
): Promise<{ entry: MarketsCacheEntry; status: CacheStatus }> {
  if (!forceRefresh && marketsCache) {
    const ageMs = nowMs - marketsCache.fetchedAtMs;
    if (ageMs < COINGECKO_QUANT_CACHE_TTL_MS) {
      return { entry: marketsCache, status: "HIT" };
    }
    if (ageMs < COINGECKO_STALE_MAX_AGE_MS) {
      if (!marketsInFlight) {
        const bg = fetchMarketsFromCoinGecko(fetchImpl)
          .catch(() => marketsCache!)
          .finally(() => {
            marketsInFlight = null;
          });
        marketsInFlight = bg;
      }
      return { entry: marketsCache, status: "STALE" };
    }
  }

  if (marketsInFlight) {
    const shared = await marketsInFlight;
    return { entry: shared, status: "DEDUPED" };
  }

  const req = fetchMarketsFromCoinGecko(fetchImpl).finally(() => {
    marketsInFlight = null;
  });
  marketsInFlight = req;

  try {
    const fresh = await req;
    return { entry: fresh, status: "MISS" };
  } catch (error) {
    if (marketsCache) {
      return { entry: marketsCache, status: "STALE" };
    }
    throw error;
  }
}

async function getOhlcWithSwr(
  poolId: SupportedPoolId,
  fetchImpl: typeof fetch,
  nowMs: number,
  forceRefresh: boolean
): Promise<{ entry: OhlcCacheEntry; status: CacheStatus }> {
  const cached = ohlcCache.get(poolId);
  if (!forceRefresh && cached) {
    const ageMs = nowMs - cached.fetchedAtMs;
    if (ageMs < COINGECKO_QUANT_CACHE_TTL_MS) {
      return { entry: cached, status: "HIT" };
    }
    if (ageMs < COINGECKO_STALE_MAX_AGE_MS) {
      if (!ohlcInFlight.has(poolId)) {
        const bg = fetchOhlcFromCoinGecko(poolId, fetchImpl)
          .catch(() => cached)
          .finally(() => {
            ohlcInFlight.delete(poolId);
          });
        ohlcInFlight.set(poolId, bg);
      }
      return { entry: cached, status: "STALE" };
    }
  }

  const existing = ohlcInFlight.get(poolId);
  if (existing) {
    const shared = await existing;
    return { entry: shared, status: "DEDUPED" };
  }

  const req = fetchOhlcFromCoinGecko(poolId, fetchImpl).finally(() => {
    ohlcInFlight.delete(poolId);
  });
  ohlcInFlight.set(poolId, req);

  try {
    const fresh = await req;
    return { entry: fresh, status: "MISS" };
  } catch (error) {
    if (cached) {
      return { entry: cached, status: "STALE" };
    }
    throw error;
  }
}

function combineCacheStatus(a: CacheStatus, b: CacheStatus): CacheStatus {
  if (a === "STALE" || b === "STALE") return "STALE";
  if (a === "HIT" && b === "HIT") return "HIT";
  if (a === "DEDUPED" || b === "DEDUPED") return "DEDUPED";
  return "MISS";
}

export interface GetQuantOptions {
  forceRefresh?: boolean;
  fetchImpl?: typeof fetch;
  nowMs?: number;
}

/**
 * Concurrently fetches live CoinGecko markets (4 Solana LP pools) + 7d OHLC candles for the selected pool,
 * protected by 90-second server-side SWR caching and concurrent in-flight Promise deduplication.
 */
export async function getCoinGeckoQuantData(
  rawPool: string = "solana",
  options: GetQuantOptions = {}
): Promise<CoinGeckoQuantResponse> {
  const poolId = normalizePoolId(rawPool);
  const fetchImpl = options.fetchImpl ?? fetch;
  const nowMs = options.nowMs ?? Date.now();
  const forceRefresh = Boolean(options.forceRefresh);

  const [marketsResult, ohlcResult] = await Promise.all([
    getMarketsWithSwr(fetchImpl, nowMs, forceRefresh),
    getOhlcWithSwr(poolId, fetchImpl, nowMs, forceRefresh),
  ]);

  const selectedPool = marketsResult.entry.pools.find((p) => p.id === poolId);
  if (!selectedPool) {
    throw new Error(`Market snapshot for pool "${poolId}" unavailable from CoinGecko.`);
  }

  const volatility = computeOhlcVolatility(ohlcResult.entry.candles);
  const fetchedAtMs = Math.max(marketsResult.entry.fetchedAtMs, ohlcResult.entry.fetchedAtMs);

  return {
    selectedPoolId: poolId,
    selectedPool,
    pools: marketsResult.entry.pools,
    ohlc7d: ohlcResult.entry.candles,
    volatility,
    tier: ohlcResult.entry.tier,
    cacheStatus: combineCacheStatus(marketsResult.status, ohlcResult.status),
    marketsCacheStatus: marketsResult.status,
    ohlcCacheStatus: ohlcResult.status,
    ttlSeconds: Math.round(COINGECKO_QUANT_CACHE_TTL_MS / 1000),
    fetchedAt: new Date(fetchedAtMs).toISOString(),
    fetchedAtMs,
    attribution: "Data by CoinGecko API",
  };
}

export function clearCoinGeckoQuantCache(): void {
  marketsCache = null;
  marketsInFlight = null;
  ohlcCache.clear();
  ohlcInFlight.clear();
}
