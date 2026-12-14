"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { ConfirmedSignatureInfo, PublicKey, Transaction } from "@solana/web3.js";
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  Code2,
  ExternalLink,
  Flame,
  Gauge,
  Layers,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sliders,
} from "lucide-react";
import { MandateInspectorModal } from "@/components/MandateInspectorModal";
import { Navbar } from "@/components/Navbar";
import { QuantCharts, QuantChartTab } from "@/components/QuantCharts";
import { useQuantTerminal } from "@/components/SolanaProviders";
import {
  buildPayoffCurve,
  buildPresetBounds,
  computeClmmPosition,
  computeNetLpPnl,
  computeRiskMetrics,
  estimateMarketImpliedFeeApr,
  evaluateClmmAtPrice,
  formatAdaptivePrice,
  formatCompactUsd,
} from "@/lib/clmm-math";
import {
  AnchoredMandateRecord,
  CoinGeckoQuantResponse,
  FeeScenarioId,
  RangePresetId,
  RiskSeverity,
  SupportedPoolId,
} from "@/lib/rangeguard-types";
import {
  buildRiskMandateTransaction,
  formatRiskMandateMemo,
  getSolscanAccountUrl,
  getSolscanTxUrl,
  MEMO_PROGRAM_ID,
  parseRangeGuardMemo,
  serializeAndInspectTransaction,
  shortenBase58,
} from "@/lib/solana-tx";

const CAPITAL_PRESETS = [5_000, 10_000, 50_000, 100_000] as const;
const SHOCK_PRESETS = [-35, -25, 0, 25, 50] as const;

function formatRelativeAge(blockTimeSec: number | null | undefined): string {
  if (!blockTimeSec) return "live";
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000) - blockTimeSec);
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function summarizeRawMemo(rawMemo: string | null | undefined): string | null {
  if (!rawMemo) return null;
  const cleaned = rawMemo.replace(/^\[\d+\]\s*/, "").trim();
  if (!cleaned) return null;
  return cleaned.length > 42 ? `${cleaned.slice(0, 42)}…` : cleaned;
}

function severityStyles(severity: RiskSeverity): {
  badge: string;
  text: string;
  border: string;
} {
  switch (severity) {
    case "LOW":
      return {
        badge: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
        text: "text-emerald-300",
        border: "border-emerald-500/30",
      };
    case "MODERATE":
      return {
        badge: "border-amber-500/45 bg-amber-500/15 text-amber-300",
        text: "text-amber-300",
        border: "border-amber-500/30",
      };
    case "HIGH":
      return {
        badge: "border-orange-500/45 bg-orange-500/15 text-orange-300",
        text: "text-orange-300",
        border: "border-orange-500/30",
      };
    case "CRITICAL":
      return {
        badge: "border-rose-500/50 bg-rose-500/20 text-rose-300",
        text: "text-rose-300",
        border: "border-rose-500/35",
      };
  }
}

export function RangeGuardWorkbench() {
  const wallet = useWallet();
  const {
    rpc,
    burnerKeypair,
    burnerMode,
    airdropState,
    activateBurnerWallet,
    activeSignerType,
    activePublicKey,
    activeBalanceSol,
    refreshBalance,
    anchoredMandates,
    recordAnchoredMandate,
    explorerAddress,
    explorerRefreshNonce,
    notifyTxBroadcast,
  } = useQuantTerminal();

  const [selectedPoolId, setSelectedPoolId] = useState<SupportedPoolId>("solana");
  const [quantData, setQuantData] = useState<CoinGeckoQuantResponse | null>(null);
  const [loadingQuant, setLoadingQuant] = useState<boolean>(true);
  const [quantError, setQuantError] = useState<string | null>(null);

  const [capitalUsd, setCapitalUsd] = useState<number>(10_000);
  const [preset, setPreset] = useState<RangePresetId>("vol_matched");
  const [customLower, setCustomLower] = useState<number | null>(null);
  const [customUpper, setCustomUpper] = useState<number | null>(null);
  const [shockPct, setShockPct] = useState<number>(0);
  const [feeScenario, setFeeScenario] = useState<FeeScenarioId>("market");
  const [chartTab, setChartTab] = useState<QuantChartTab>("ohlc");

  const [inspectorOpen, setInspectorOpen] = useState<boolean>(false);
  const [anchoring, setAnchoring] = useState<boolean>(false);
  const [mandateFeedback, setMandateFeedback] = useState<{
    kind: "confirmed" | "verified_offline" | "error";
    title: string;
    detail: string;
    signature?: string;
  } | null>(null);

  const [devnetFeed, setDevnetFeed] = useState<ConfirmedSignatureInfo[]>([]);
  const [loadingFeed, setLoadingFeed] = useState<boolean>(false);

  const requestSeqRef = useRef<number>(0);

  const fetchQuantPool = useCallback(async (poolId: SupportedPoolId, force = false) => {
    const seq = ++requestSeqRef.current;
    setLoadingQuant(true);
    setQuantError(null);
    try {
      const url = `/api/coingecko/quant?pool=${encodeURIComponent(poolId)}${force ? "&refresh=1" : ""}`;
      const res = await fetch(url, { cache: "no-store" });
      const body = (await res.json()) as CoinGeckoQuantResponse & { error?: string };
      if (!res.ok || body.error) {
        throw new Error(body.error ?? `HTTP ${res.status} loading CoinGecko quant feed`);
      }
      if (seq === requestSeqRef.current) {
        setQuantData(body);
      }
    } catch (err) {
      if (seq === requestSeqRef.current) {
        setQuantError(err instanceof Error ? err.message : "Failed to load live CoinGecko quant data.");
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setLoadingQuant(false);
      }
    }
  }, []);

  useEffect(() => {
    void fetchQuantPool(selectedPoolId, false);
  }, [selectedPoolId, fetchQuantPool]);

  const fetchDevnetFeed = useCallback(async () => {
    setLoadingFeed(true);
    try {
      const targetKey = new PublicKey(explorerAddress || MEMO_PROGRAM_ID.toBase58());
      let sigs = await rpc.getSignaturesForAddress(targetKey, 5);
      // If active burner has 0 on-chain tx yet, fall back cleanly to live SPL Memo Devnet activity
      if (sigs.length === 0 && targetKey.toBase58() !== MEMO_PROGRAM_ID.toBase58()) {
        sigs = await rpc.getSignaturesForAddress(MEMO_PROGRAM_ID, 5);
      }
      setDevnetFeed(sigs);
    } catch {
      // Keep last feed snapshot on transient RPC hiccup
    } finally {
      setLoadingFeed(false);
    }
  }, [explorerAddress, rpc]);

  useEffect(() => {
    void fetchDevnetFeed();
  }, [fetchDevnetFeed, explorerRefreshNonce]);

  const activePool = quantData?.selectedPool ?? null;
  const volatility = quantData?.volatility ?? null;
  const spotPrice = activePool?.currentPrice ?? 0;

  const { lowerPrice, upperPrice } = useMemo(() => {
    if (!(spotPrice > 0) || !volatility) {
      return { lowerPrice: 0, upperPrice: 0 };
    }
    if (
      preset === "custom" &&
      customLower !== null &&
      customUpper !== null &&
      customLower > 0 &&
      customLower < spotPrice &&
      customUpper > spotPrice
    ) {
      return { lowerPrice: customLower, upperPrice: customUpper };
    }
    return buildPresetBounds(
      spotPrice,
      preset === "custom" ? "vol_matched" : preset,
      volatility.sigma7d
    );
  }, [spotPrice, volatility, preset, customLower, customUpper]);

  const position = useMemo(() => {
    if (!(spotPrice > 0) || !(lowerPrice > 0) || !(upperPrice > spotPrice)) return null;
    const safeCapital = Math.max(100, Number.isFinite(capitalUsd) ? capitalUsd : 10_000);
    return computeClmmPosition(spotPrice, safeCapital, lowerPrice, upperPrice);
  }, [spotPrice, capitalUsd, lowerPrice, upperPrice]);

  const evaluation = useMemo(() => {
    if (!position) return null;
    const shockedPrice = position.spotPrice * (1 + shockPct / 100);
    return evaluateClmmAtPrice(position, shockedPrice);
  }, [position, shockPct]);

  const risk = useMemo(() => {
    if (!position || !volatility || !quantData) return null;
    return computeRiskMetrics(position, volatility, quantData.ohlc7d);
  }, [position, volatility, quantData]);

  const payoffCurve = useMemo(() => {
    if (!position) return [];
    return buildPayoffCurve(position, -45, 65, 44);
  }, [position]);

  const marketImpliedAprPct = useMemo(() => {
    if (!activePool || !position) return 85;
    return estimateMarketImpliedFeeApr(activePool, position.capitalEfficiency);
  }, [activePool, position]);

  const netLpPnl = useMemo(() => {
    if (!position || !evaluation || !risk) return null;
    return computeNetLpPnl(position, evaluation, risk, feeScenario, marketImpliedAprPct);
  }, [position, evaluation, risk, feeScenario, marketImpliedAprPct]);

  const mandateMemo = useMemo(() => {
    if (!activePool || !position || !evaluation || !volatility || !risk) return "";
    return formatRiskMandateMemo({
      pair: activePool.pair,
      spotPrice: position.spotPrice,
      lowerPrice: position.lowerPrice,
      upperPrice: position.upperPrice,
      volAnnPct: volatility.sigmaAnnualizedPct,
      maxIlPct: evaluation.impermanentLossPct,
      shockPct,
      breakevenAprPct: risk.breakevenFeeAprPct,
      capitalUsd: position.capitalUsd,
    });
  }, [activePool, position, evaluation, volatility, risk, shockPct]);

  const handleSelectPool = (poolId: SupportedPoolId) => {
    setSelectedPoolId(poolId);
    setPreset("vol_matched");
    setCustomLower(null);
    setCustomUpper(null);
    setShockPct(0);
    setMandateFeedback(null);
  };

  const handleSelectPreset = (nextPreset: Exclude<RangePresetId, "custom">) => {
    setPreset(nextPreset);
    setCustomLower(null);
    setCustomUpper(null);
  };

  const handleCustomLowerChange = (raw: string) => {
    const val = Number(raw);
    if (!Number.isFinite(val) || val <= 0 || !(spotPrice > 0)) return;
    const clampedLower = Math.min(val, spotPrice * 0.992);
    setPreset("custom");
    setCustomLower(clampedLower);
    setCustomUpper((prev) => (prev && prev > spotPrice * 1.008 ? prev : upperPrice));
  };

  const handleCustomUpperChange = (raw: string) => {
    const val = Number(raw);
    if (!Number.isFinite(val) || !(spotPrice > 0)) return;
    const clampedUpper = Math.max(val, spotPrice * 1.008);
    setPreset("custom");
    setCustomUpper(clampedUpper);
    setCustomLower((prev) => (prev && prev < spotPrice * 0.992 ? prev : lowerPrice));
  };

  const handleAnchorRiskMandate = async () => {
    if (!activePool || !position || !evaluation || !volatility || !risk || !mandateMemo) return;

    setAnchoring(true);
    setMandateFeedback(null);

    try {
      // Extension wallet signing & real Devnet broadcast
      if (activeSignerType === "extension" && wallet.publicKey && wallet.sendTransaction) {
        const latest = await rpc.getLatestBlockhash("confirmed");
        const built = buildRiskMandateTransaction({
          feePayer: wallet.publicKey,
          recentBlockhash: latest.blockhash,
          memoText: mandateMemo,
        });
        const sig = await wallet.sendTransaction(built.transaction, rpc.getActiveConnection());
        await rpc.confirmTransaction(
          {
            signature: sig,
            blockhash: latest.blockhash,
            lastValidBlockHeight: latest.lastValidBlockHeight,
          },
          "confirmed"
        );
        const inspected = serializeAndInspectTransaction(built.transaction);

        const rec: AnchoredMandateRecord = {
          id: `${Date.now()}`,
          signature: sig,
          status: "confirmed",
          pair: activePool.pair,
          spotPrice: position.spotPrice,
          lowerPrice: position.lowerPrice,
          upperPrice: position.upperPrice,
          volAnnPct: volatility.sigmaAnnualizedPct,
          maxIlPct: evaluation.impermanentLossPct,
          shockPct,
          breakevenAprPct: risk.breakevenFeeAprPct,
          capitalUsd: position.capitalUsd,
          memoText: mandateMemo,
          signerAddress: wallet.publicKey.toBase58(),
          blockhash: latest.blockhash,
          byteLength: inspected.byteLength,
          timestampIso: new Date().toISOString(),
        };
        recordAnchoredMandate(rec);
        notifyTxBroadcast(sig, wallet.publicKey.toBase58());
        void refreshBalance();

        setMandateFeedback({
          kind: "confirmed",
          title: "Risk Mandate Confirmed on Solana Devnet",
          detail: `Anchored ${activePool.pair} bounds [${formatAdaptivePrice(position.lowerPrice)}, ${formatAdaptivePrice(position.upperPrice)}] on-chain via SPL Memo.`,
          signature: sig,
        });
        return;
      }

      // Instant Judge Burner flow (auto-activates ephemeral session keypair if needed)
      const activeBurner = burnerMode && burnerKeypair ? burnerKeypair : await activateBurnerWallet();
      const latest = await rpc.getLatestBlockhash("confirmed");
      const built = buildRiskMandateTransaction({
        feePayer: activeBurner.publicKey,
        recentBlockhash: latest.blockhash,
        memoText: mandateMemo,
      });

      const inspected = serializeAndInspectTransaction(built.transaction, [activeBurner]);
      const verified = Transaction.from(inspected.serialized).verifySignatures();
      if (!verified || !inspected.signatureBase58) {
        throw new Error("Ed25519 signature verification failed on compiled mandate transaction.");
      }

      const lamports = await rpc.getBalance(activeBurner.publicKey, "confirmed").catch(() => 0);

      if (lamports >= 10_000) {
        const sig = await rpc.sendRawTransaction(inspected.serialized, {
          skipPreflight: false,
          preflightCommitment: "confirmed",
        });
        await rpc.confirmTransaction(
          {
            signature: sig,
            blockhash: latest.blockhash,
            lastValidBlockHeight: latest.lastValidBlockHeight,
          },
          "confirmed"
        );

        const rec: AnchoredMandateRecord = {
          id: `${Date.now()}`,
          signature: sig,
          status: "confirmed",
          pair: activePool.pair,
          spotPrice: position.spotPrice,
          lowerPrice: position.lowerPrice,
          upperPrice: position.upperPrice,
          volAnnPct: volatility.sigmaAnnualizedPct,
          maxIlPct: evaluation.impermanentLossPct,
          shockPct,
          breakevenAprPct: risk.breakevenFeeAprPct,
          capitalUsd: position.capitalUsd,
          memoText: mandateMemo,
          signerAddress: activeBurner.publicKey.toBase58(),
          blockhash: latest.blockhash,
          byteLength: inspected.byteLength,
          timestampIso: new Date().toISOString(),
        };
        recordAnchoredMandate(rec);
        notifyTxBroadcast(sig, activeBurner.publicKey.toBase58());
        void refreshBalance();

        setMandateFeedback({
          kind: "confirmed",
          title: "Risk Mandate Confirmed on Solana Devnet",
          detail: `Burner broadcast confirmed (${inspected.byteLength} wire bytes). View live receipt on Solscan.`,
          signature: sig,
        });
      } else {
        // Honest offline Ed25519 verification against live Devnet blockhash when public faucet is 410/429
        const rec: AnchoredMandateRecord = {
          id: `${Date.now()}`,
          signature: inspected.signatureBase58,
          status: "verified_offline",
          pair: activePool.pair,
          spotPrice: position.spotPrice,
          lowerPrice: position.lowerPrice,
          upperPrice: position.upperPrice,
          volAnnPct: volatility.sigmaAnnualizedPct,
          maxIlPct: evaluation.impermanentLossPct,
          shockPct,
          breakevenAprPct: risk.breakevenFeeAprPct,
          capitalUsd: position.capitalUsd,
          memoText: mandateMemo,
          signerAddress: activeBurner.publicKey.toBase58(),
          blockhash: latest.blockhash,
          byteLength: inspected.byteLength,
          timestampIso: new Date().toISOString(),
        };
        recordAnchoredMandate(rec);

        setMandateFeedback({
          kind: "verified_offline",
          title: "Verified Risk Mandate Attestation (Ed25519 Proof)",
          detail: `Signed against live Devnet blockhash (${inspected.byteLength}B, verifySignatures=true). Public Devnet faucet has 0 SOL; fund burner at faucet.solana.com to broadcast on-chain.`,
          signature: inspected.signatureBase58,
        });
      }
    } catch (err) {
      setMandateFeedback({
        kind: "error",
        title: "Mandate Signing Failed",
        detail: err instanceof Error ? err.message : "Unexpected error signing risk mandate.",
      });
    } finally {
      setAnchoring(false);
    }
  };

  const sev = risk ? severityStyles(risk.riskSeverity) : severityStyles("MODERATE");

  return (
    <div className="min-h-screen w-full bg-[#070A0F] text-slate-100">
      <Navbar />

      <main className="mx-auto max-w-[1600px] p-3 lg:h-[calc(100vh-56px)] lg:overflow-hidden">
        <div className="grid h-full grid-cols-1 gap-3 lg:grid-cols-12">
          {/* ════════════════════════════════════════════════════════════════
              COLUMN 1 (Left): CLMM Position & Stress Simulator
              ════════════════════════════════════════════════════════════════ */}
          <section className="quant-panel flex min-h-0 flex-col rounded-xl p-3 lg:col-span-3 lg:overflow-y-auto quant-scroll">
            <div className="mb-2.5 flex items-center justify-between border-b border-slate-800/80 pb-2">
              <div className="flex items-center gap-2">
                <span className="flex h-5 w-5 items-center justify-center rounded bg-amber-500/20 font-mono text-[11px] font-bold text-amber-300">
                  1
                </span>
                <h2 className="text-xs font-bold uppercase tracking-wider text-slate-100">
                  CLMM Position &amp; Stress Simulator
                </h2>
              </div>
              <button
                type="button"
                onClick={() => void fetchQuantPool(selectedPoolId, true)}
                title="Refresh live CoinGecko quant feed"
                className="rounded border border-slate-800 bg-slate-900/80 p-1 text-slate-400 transition hover:border-amber-500/50 hover:text-amber-300"
              >
                <RefreshCw className={`h-3 w-3 ${loadingQuant ? "animate-spin text-amber-400" : ""}`} />
              </button>
            </div>

            {/* 4 Solana LP Pair Selector Cards */}
            <div className="mb-2.5">
              <div className="mb-1.5 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                <span>Solana CLMM Liquidity Pools</span>
                <span className="font-mono text-lime-400/90">Vol / MCap</span>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {(quantData?.pools ?? []).map((pool) => {
                  const isActive = pool.id === selectedPoolId;
                  const isUp = pool.priceChange24hPct >= 0;
                  return (
                    <button
                      key={pool.id}
                      type="button"
                      onClick={() => handleSelectPool(pool.id)}
                      data-testid={`pool-card-${pool.id}`}
                      className={`rounded-lg border p-2 text-left transition ${
                        isActive
                          ? "border-amber-400/70 bg-amber-500/12 shadow-amber-glow"
                          : "border-slate-800/90 bg-[#070A0F]/85 hover:border-slate-700"
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-[11px] font-bold text-slate-100">
                          {pool.pair}
                        </span>
                        <span
                          className={`inline-flex items-center font-mono text-[10px] font-semibold tabular-nums ${
                            isUp ? "text-emerald-400" : "text-rose-400"
                          }`}
                        >
                          {isUp ? (
                            <ArrowUpRight className="h-2.5 w-2.5" />
                          ) : (
                            <ArrowDownRight className="h-2.5 w-2.5" />
                          )}
                          {Math.abs(pool.priceChange24hPct).toFixed(1)}%
                        </span>
                      </div>
                      <div className="mt-1 flex items-baseline justify-between">
                        <span className="font-mono text-xs font-bold text-amber-200 tabular-nums">
                          {formatAdaptivePrice(pool.currentPrice)}
                        </span>
                        <span className="font-mono text-[9.5px] text-lime-300/90 tabular-nums">
                          {pool.volumeToMcapPct.toFixed(1)}%
                        </span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[9px] text-slate-500">
                        24h Vol {formatCompactUsd(pool.volume24hUsd)}
                      </div>
                    </button>
                  );
                })}
                {!quantData &&
                  Array.from({ length: 4 }).map((_, idx) => (
                    <div
                      key={idx}
                      className="h-[64px] animate-pulse rounded-lg border border-slate-800 bg-slate-900/50"
                    />
                  ))}
              </div>
            </div>

            {/* Position Capital Input */}
            <div className="mb-2.5 rounded-lg border border-slate-800/90 bg-[#070A0F]/90 p-2.5">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label
                  htmlFor="capital-usd-input"
                  className="whitespace-nowrap text-[10px] font-semibold uppercase tracking-wider text-slate-400"
                >
                  LP Capital (USD)
                </label>
                <span className="whitespace-nowrap shrink-0 font-mono text-[10px] text-amber-300/90">
                  {activePool?.venueHint ?? "Orca · 4 bps"}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <div className="relative flex-1">
                  <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 font-mono text-xs text-amber-400">
                    $
                  </span>
                  <input
                    id="capital-usd-input"
                    data-testid="capital-input"
                    type="number"
                    min={100}
                    step={500}
                    value={capitalUsd}
                    onChange={(e) => setCapitalUsd(Math.max(100, Number(e.target.value) || 0))}
                    className="w-full rounded-md border border-slate-700/80 bg-[#0C111B] py-1.5 pl-6 pr-2 font-mono text-xs font-bold text-slate-100 tabular-nums focus:border-amber-400 focus:outline-none"
                  />
                </div>
                <div className="flex gap-1">
                  {CAPITAL_PRESETS.map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setCapitalUsd(amt)}
                      className={`rounded border px-1.5 py-1 font-mono text-[10px] font-semibold transition ${
                        capitalUsd === amt
                          ? "border-amber-400/70 bg-amber-500/20 text-amber-200"
                          : "border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      ${amt / 1000}K
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Range Width Presets */}
            <div className="mb-2.5">
              <div className="mb-1.5 flex items-center justify-between text-[10px] font-semibold tracking-wider text-slate-400">
                <span className="uppercase">Active Liquidity Band Preset</span>
                <span className="font-mono text-amber-300">
                  {volatility ? `1σ (7d) = ±${volatility.sigma7dPct.toFixed(1)}%` : "Loading…"}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  onClick={() => handleSelectPreset("tight")}
                  data-testid="preset-tight"
                  className={`rounded-lg border px-2 py-1.5 text-center transition ${
                    preset === "tight"
                      ? "border-amber-400 bg-amber-500/20 text-amber-200"
                      : "border-slate-800 bg-[#070A0F] text-slate-300 hover:border-slate-700"
                  }`}
                >
                  <div className="text-[11px] font-bold">⚡ Tight</div>
                  <div className="font-mono text-[9.5px] text-slate-400">±6% Band</div>
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectPreset("vol_matched")}
                  data-testid="preset-vol_matched"
                  className={`rounded-lg border px-2 py-1.5 text-center transition ${
                    preset === "vol_matched"
                      ? "border-emerald-400 bg-emerald-500/18 text-emerald-200 shadow-emerald-glow"
                      : "border-slate-800 bg-[#070A0F] text-slate-300 hover:border-slate-700"
                  }`}
                >
                  <div className="text-[11px] font-bold">⚖️ Vol ±1σ</div>
                  <div className="font-mono text-[9.5px] text-emerald-300/90">CoinGecko 7d</div>
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectPreset("wide")}
                  data-testid="preset-wide"
                  className={`rounded-lg border px-2 py-1.5 text-center transition ${
                    preset === "wide"
                      ? "border-amber-400 bg-amber-500/20 text-amber-200"
                      : "border-slate-800 bg-[#070A0F] text-slate-300 hover:border-slate-700"
                  }`}
                >
                  <div className="text-[11px] font-bold">🛡️ Wide</div>
                  <div className="font-mono text-[9.5px] text-slate-400">±25% Band</div>
                </button>
              </div>
            </div>

            {/* Fine-Tune Pa / Pb Bounds */}
            <div className="mb-2.5 grid grid-cols-2 gap-1.5">
              <div className="rounded-lg border border-slate-800 bg-[#070A0F] p-2">
                <label
                  htmlFor="lower-bound-pa"
                  className="flex items-center justify-between text-[10px] font-mono text-slate-400"
                >
                  <span>Lower Bound Pa</span>
                  <span className="text-rose-400">
                    {position ? `${position.lowerOffsetPct.toFixed(1)}%` : "—"}
                  </span>
                </label>
                <input
                  id="lower-bound-pa"
                  data-testid="lower-bound-input"
                  type="number"
                  step={spotPrice >= 10 ? 0.5 : 0.005}
                  value={lowerPrice ? Number(lowerPrice.toFixed(spotPrice >= 10 ? 2 : 4)) : ""}
                  onChange={(e) => handleCustomLowerChange(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-700/80 bg-[#0C111B] px-2 py-1 font-mono text-xs font-semibold text-amber-200 tabular-nums focus:border-amber-400 focus:outline-none"
                />
              </div>
              <div className="rounded-lg border border-slate-800 bg-[#070A0F] p-2">
                <label
                  htmlFor="upper-bound-pb"
                  className="flex items-center justify-between text-[10px] font-mono text-slate-400"
                >
                  <span>Upper Bound Pb</span>
                  <span className="text-emerald-400">
                    {position ? `+${position.upperOffsetPct.toFixed(1)}%` : "—"}
                  </span>
                </label>
                <input
                  id="upper-bound-pb"
                  data-testid="upper-bound-input"
                  type="number"
                  step={spotPrice >= 10 ? 0.5 : 0.005}
                  value={upperPrice ? Number(upperPrice.toFixed(spotPrice >= 10 ? 2 : 4)) : ""}
                  onChange={(e) => handleCustomUpperChange(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-700/80 bg-[#0C111B] px-2 py-1 font-mono text-xs font-semibold text-amber-200 tabular-nums focus:border-amber-400 focus:outline-none"
                />
              </div>
            </div>

            {/* Black-Swan Price Shock Stress Slider */}
            <div className="mb-2.5 rounded-lg border border-amber-500/30 bg-amber-500/[0.06] p-2.5">
              <div className="mb-1.5 flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-amber-300">
                  <Sliders className="h-3.5 w-3.5" />
                  <span>Price Shock Stress Test</span>
                </div>
                <span
                  data-testid="shock-readout-badge"
                  className={`rounded px-1.5 py-0.5 font-mono text-xs font-bold tabular-nums ${
                    shockPct < 0
                      ? "bg-rose-500/20 text-rose-300"
                      : shockPct > 0
                        ? "bg-emerald-500/20 text-emerald-300"
                        : "bg-slate-800 text-slate-200"
                  }`}
                >
                  {shockPct > 0 ? `+${shockPct}%` : `${shockPct}%`}
                </span>
              </div>

              <input
                type="range"
                min={-50}
                max={80}
                step={1}
                value={shockPct}
                onChange={(e) => setShockPct(Number(e.target.value))}
                data-testid="price-shock-slider"
                className="quant-slider w-full bg-slate-800"
              />

              <div className="mt-2 flex items-center justify-between gap-1">
                {SHOCK_PRESETS.map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => setShockPct(pct)}
                    data-testid={`shock-pill-${pct}`}
                    className={`flex-1 rounded border py-1 font-mono text-[10px] font-semibold transition ${
                      shockPct === pct
                        ? pct < 0
                          ? "border-rose-400 bg-rose-500/25 text-rose-200"
                          : pct > 0
                            ? "border-emerald-400 bg-emerald-500/25 text-emerald-200"
                            : "border-amber-400 bg-amber-500/25 text-amber-200"
                        : "border-slate-800 bg-[#070A0F] text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {pct > 0 ? `+${pct}%` : `${pct}%`}
                  </button>
                ))}
              </div>
            </div>

            {/* Post-Shock Token Inventory Mix */}
            {position && evaluation && activePool && (
              <div className="mt-auto rounded-lg border border-slate-800 bg-[#070A0F] p-2.5">
                <div className="mb-1 flex items-center justify-between text-[10px] font-mono">
                  <span className="text-slate-400">
                    {shockPct === 0 ? "Initial Deposit Mix" : "Post-Shock Inventory"}
                  </span>
                  <span className="font-semibold text-slate-200 tabular-nums">
                    {evaluation.baseSharePct.toFixed(0)}% {activePool.symbol} /{" "}
                    {evaluation.quoteSharePct.toFixed(0)}% USDC
                  </span>
                </div>
                <div className="flex h-2 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className="bg-amber-400 transition-all duration-200"
                    style={{ width: `${evaluation.baseSharePct}%` }}
                  />
                  <div
                    className="bg-emerald-400 transition-all duration-200"
                    style={{ width: `${evaluation.quoteSharePct}%` }}
                  />
                </div>
                <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] text-slate-400 tabular-nums">
                  <span>
                    {evaluation.baseTokens.toFixed(activePool.currentPrice >= 10 ? 2 : 0)}{" "}
                    {activePool.symbol}
                  </span>
                  <span>
                    ${evaluation.quoteUsdc.toLocaleString("en-US", { maximumFractionDigits: 0 })} USDC
                  </span>
                </div>
              </div>
            )}
          </section>

          {/* ════════════════════════════════════════════════════════════════
              COLUMN 2 (Center): Interactive CLMM Payoff, OHLC Band & Risk Metrics
              ════════════════════════════════════════════════════════════════ */}
          <section className="flex min-h-0 flex-col gap-3 lg:col-span-5 lg:overflow-y-auto quant-scroll">
            {/* Top Quant Telemetry Banner */}
            <div className="quant-panel flex flex-wrap items-center justify-between gap-2 rounded-xl px-3.5 py-2.5">
              <div className="flex items-center gap-2.5">
                <span className="flex h-5 w-5 items-center justify-center rounded bg-emerald-500/20 font-mono text-[11px] font-bold text-emerald-300">
                  2
                </span>
                <div>
                  <div className="flex items-center gap-2">
                    <span
                      data-testid="active-pair-hero"
                      className="font-mono text-sm font-bold text-slate-50"
                    >
                      {activePool ? activePool.pair : "Loading CoinGecko…"}
                    </span>
                    <span
                      data-testid="spot-price-hero"
                      className="font-mono text-sm font-bold text-amber-300 tabular-nums"
                    >
                      {activePool ? formatAdaptivePrice(activePool.currentPrice) : "—"}
                    </span>
                    {evaluation && (
                      <span
                        data-testid="zone-status-badge"
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                          evaluation.zone === "IN_RANGE"
                            ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                            : evaluation.zone === "BELOW_RANGE"
                              ? "border-rose-500/50 bg-rose-500/20 text-rose-300"
                              : "border-amber-500/45 bg-amber-500/20 text-amber-200"
                        }`}
                      >
                        {evaluation.zone === "IN_RANGE"
                          ? "IN RANGE · EARNING FEES"
                          : evaluation.zone === "BELOW_RANGE"
                            ? `BELOW Pa · 100% ${activePool?.symbol}`
                            : "ABOVE Pb · 100% USDC"}
                      </span>
                    )}
                  </div>
                  <p className="font-mono text-[10px] text-slate-400">
                    Exact Uniswap v3 / Orca Whirlpool Curve · Zero-Drift Lognormal GBM Risk Engine
                  </p>
                </div>
              </div>

              <div
                data-testid="quant-cache-pill"
                className="flex items-center gap-1.5 rounded-md border border-slate-800 bg-[#070A0F] px-2 py-1 font-mono text-[10px] text-slate-300"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-lime-400" />
                <span className="whitespace-nowrap">
                  {quantData
                    ? `LIVE COINGECKO OHLC · ${quantData.ttlSeconds}s SWR${
                        quantData.tier !== "public" ? " · AUTH" : ""
                      }`
                    : "Syncing CoinGecko…"}
                </span>
              </div>
            </div>

            {quantError && (
              <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">
                {quantError}
              </div>
            )}

            {/* Main Dual-View Interactive SVG Chart */}
            {quantData && position && evaluation && risk && activePool ? (
              <QuantCharts
                activeTab={chartTab}
                onTabChange={setChartTab}
                pair={activePool.pair}
                symbol={activePool.symbol}
                candles={quantData.ohlc7d}
                position={position}
                evaluation={evaluation}
                risk={risk}
                payoffCurve={payoffCurve}
                shockPct={shockPct}
              />
            ) : (
              <div className="quant-panel flex h-[358px] items-center justify-center rounded-xl text-xs text-slate-400">
                <Loader2 className="mr-2 h-4 w-4 animate-spin text-amber-400" />
                Loading real 7-day CoinGecko OHLC series…
              </div>
            )}

            {/* 7d Net LP Strategy PnL Strip (Fee Yield vs Stressed IL) */}
            {netLpPnl && (
              <div
                data-testid="net-pnl-summary"
                className={`quant-panel rounded-xl px-3 py-2 ${
                  netLpPnl.verdict === "NET_POSITIVE"
                    ? "border-emerald-500/35"
                    : netLpPnl.verdict === "IL_EXCEEDS_FEES"
                      ? "border-rose-500/40"
                      : "border-amber-500/35"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-300">
                      7d Net LP PnL (Fee Yield vs IL)
                    </span>
                    <span
                      data-testid="net-pnl-verdict"
                      className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] font-bold uppercase ${
                        netLpPnl.verdict === "NET_POSITIVE"
                          ? "border-emerald-500/45 bg-emerald-500/15 text-emerald-300"
                          : netLpPnl.verdict === "IL_EXCEEDS_FEES"
                            ? "border-rose-500/50 bg-rose-500/20 text-rose-300"
                            : "border-amber-500/45 bg-amber-500/15 text-amber-300"
                      }`}
                    >
                      {netLpPnl.verdict === "NET_POSITIVE"
                        ? "NET POSITIVE"
                        : netLpPnl.verdict === "IL_EXCEEDS_FEES"
                          ? "IL EXCEEDS FEES"
                          : "BREAKEVEN"}
                    </span>
                  </div>

                  {/* Pool Fee APR Scenario Switcher */}
                  <div className="flex items-center gap-1 rounded-md border border-slate-800 bg-[#070A0F] p-0.5 font-mono text-[9.5px]">
                    <button
                      type="button"
                      onClick={() => setFeeScenario("conservative")}
                      data-testid="fee-scenario-conservative"
                      className={`rounded px-1.5 py-0.5 font-semibold transition ${
                        feeScenario === "conservative"
                          ? "bg-amber-500/25 text-amber-200"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      35% Cons
                    </button>
                    <button
                      type="button"
                      onClick={() => setFeeScenario("market")}
                      data-testid="fee-scenario-market"
                      className={`rounded px-1.5 py-0.5 font-semibold transition ${
                        feeScenario === "market"
                          ? "bg-emerald-500/25 text-emerald-200"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      Mkt {marketImpliedAprPct.toFixed(0)}%
                    </button>
                    <button
                      type="button"
                      onClick={() => setFeeScenario("high_vol")}
                      data-testid="fee-scenario-high_vol"
                      className={`rounded px-1.5 py-0.5 font-semibold transition ${
                        feeScenario === "high_vol"
                          ? "bg-amber-500/25 text-amber-200"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      180% High
                    </button>
                  </div>
                </div>

                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
                  <div className="flex items-center gap-3">
                    <span className="text-emerald-300">
                      7d Fees: <strong>+${Math.round(netLpPnl.projected7dFeeUsd).toLocaleString("en-US")}</strong>
                      <span className="text-[10px] text-slate-400"> ({netLpPnl.effectiveAprPct.toFixed(0)}% APR)</span>
                    </span>
                    <span className="text-rose-300">
                      Stressed IL:{" "}
                      <strong>
                        {netLpPnl.stressedIlUsd < 0 ? "-" : ""}$
                        {Math.round(Math.abs(netLpPnl.stressedIlUsd)).toLocaleString("en-US")}
                      </strong>
                    </span>
                  </div>
                  <div
                    data-testid="net-pnl-value"
                    className={`text-xs font-bold ${
                      netLpPnl.net7dStrategyPnlUsd >= 0 ? "text-emerald-300" : "text-rose-400"
                    }`}
                  >
                    Net 7d:{" "}
                    {netLpPnl.net7dStrategyPnlUsd >= 0 ? "+" : "-"}$
                    {Math.round(Math.abs(netLpPnl.net7dStrategyPnlUsd)).toLocaleString("en-US")} (
                    {netLpPnl.net7dStrategyPnlPct >= 0 ? "+" : ""}
                    {netLpPnl.net7dStrategyPnlPct.toFixed(2)}%)
                  </div>
                </div>
              </div>
            )}

            {/* 4-Card Hardcore Quant Risk Metrics Grid */}
            <div data-testid="risk-metrics-grid" className="grid grid-cols-2 gap-2.5">
              {/* Card 1: Realized Volatility */}
              <div
                data-testid="metric-volatility"
                className="quant-panel rounded-xl p-3"
              >
                <div className="flex items-center justify-between text-[10px] font-semibold tracking-wider text-slate-400">
                  <span className="uppercase">
                    Realized 7d / Ann. Volatility (<span className="normal-case">σ</span>)
                  </span>
                  <Activity className="h-3.5 w-3.5 text-lime-400" />
                </div>
                <div className="mt-1.5 flex items-baseline gap-2 font-mono tabular-nums">
                  <span className="text-xl font-bold text-lime-300">
                    {volatility ? `${volatility.sigmaAnnualizedPct.toFixed(1)}%` : "—"}
                  </span>
                  <span className="text-xs font-semibold text-slate-300">
                    {volatility ? `7d ±${volatility.sigma7dPct.toFixed(1)}%` : ""}
                  </span>
                </div>
                <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] text-slate-400">
                  <span>
                    {volatility
                      ? `${volatility.candleCount} × ${volatility.intervalHours}h OHLC`
                      : "CoinGecko OHLC"}
                  </span>
                  <span className="text-slate-300 tabular-nums">
                    {volatility
                      ? `7d H/L ${formatAdaptivePrice(volatility.low7d)}–${formatAdaptivePrice(volatility.high7d)}`
                      : ""}
                  </span>
                </div>
              </div>

              {/* Card 2: Capital Efficiency */}
              <div
                data-testid="metric-efficiency"
                className="quant-panel rounded-xl p-3"
              >
                <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  <span>Capital Efficiency (vs Full-Range)</span>
                  <Layers className="h-3.5 w-3.5 text-amber-400" />
                </div>
                <div className="mt-1.5 flex items-baseline gap-2 font-mono tabular-nums">
                  <span className="text-xl font-bold text-amber-300">
                    {position ? `${position.capitalEfficiency.toFixed(2)}×` : "—"}
                  </span>
                  <span className="text-[11px] text-slate-400">
                    {position ? `L = ${position.virtualLiquidity.toLocaleString("en-US", { maximumFractionDigits: 1 })}` : ""}
                  </span>
                </div>
                <div className="mt-1.5 truncate font-mono text-[10px] text-slate-400" title="Exact v3 ratio M = L / L_full = 2√P₀ / (2√P₀ - P₀/√Pb - √Pa)">
                  M = L / L_full = 1 / (1 − (Pa/Pb)^¼)
                </div>
              </div>

              {/* Card 3: Exact CLMM Impermanent Loss */}
              <div
                data-testid="metric-il"
                className={`quant-panel rounded-xl p-3 ${
                  evaluation && evaluation.impermanentLossPct < -3 ? "border-rose-500/40" : ""
                }`}
              >
                <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  <span>Exact CLMM Impermanent Loss</span>
                  <AlertTriangle
                    className={`h-3.5 w-3.5 ${
                      evaluation && evaluation.impermanentLossPct < -2
                        ? "text-rose-400"
                        : "text-amber-400"
                    }`}
                  />
                </div>
                <div className="mt-1.5 flex items-baseline gap-2 font-mono tabular-nums">
                  <span
                    data-testid="il-pct-value"
                    className={`text-xl font-bold ${
                      evaluation && evaluation.impermanentLossPct < -0.5
                        ? "text-rose-400"
                        : "text-emerald-300"
                    }`}
                  >
                    {evaluation ? `${evaluation.impermanentLossPct.toFixed(2)}%` : "—"}
                  </span>
                  <span className="text-xs font-semibold text-rose-300/90">
                    {evaluation
                      ? `(${evaluation.impermanentLossUsd < 0 ? "-" : ""}$${Math.abs(evaluation.impermanentLossUsd).toLocaleString("en-US", { maximumFractionDigits: 0 })})`
                      : ""}
                  </span>
                </div>
                <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] text-slate-400 tabular-nums">
                  <span>
                    LP{" "}
                    <strong className="text-slate-200">
                      ${evaluation ? Math.round(evaluation.lpValueUsd).toLocaleString("en-US") : "—"}
                    </strong>
                  </span>
                  <span>
                    HODL{" "}
                    <strong className="text-slate-300">
                      ${evaluation ? Math.round(evaluation.hodlValueUsd).toLocaleString("en-US") : "—"}
                    </strong>
                  </span>
                </div>
              </div>

              {/* Card 4: 7d Out-of-Range Probability & Breakeven Fee APR */}
              <div
                data-testid="metric-oor-apr"
                className={`quant-panel rounded-xl p-3 ${sev.border}`}
              >
                <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  <span>7d OOR Risk &amp; Breakeven APR</span>
                  <Gauge className="h-3.5 w-3.5 text-amber-400" />
                </div>
                <div className="mt-1.5 flex items-center justify-between gap-2 font-mono tabular-nums">
                  <div className="flex items-baseline gap-2">
                    <span className={`text-xl font-bold ${sev.text}`}>
                      {risk ? `${risk.outOfRangeProb7dPct.toFixed(1)}%` : "—"}
                    </span>
                    <span className="text-xs font-semibold text-amber-200">
                      {risk ? `≥ ${risk.breakevenFeeAprPct.toFixed(1)}% APR` : ""}
                    </span>
                  </div>
                  {risk && (
                    <span
                      data-testid="risk-severity-badge"
                      className={`rounded border px-1.5 py-0.5 text-[9.5px] font-bold uppercase ${sev.badge}`}
                    >
                      {risk.riskSeverity}
                    </span>
                  )}
                </div>
                <div className="mt-1.5 truncate font-mono text-[10px] text-slate-400 tabular-nums">
                  {risk
                    ? `E[IL₇d] ${risk.expectedIl7dPct.toFixed(2)}% · P(<Pa) ${risk.probBelowLower7dPct}% / P(>Pb) ${risk.probAboveUpper7dPct}%`
                    : "Computing lognormal GBM…"}
                </div>
              </div>
            </div>
          </section>

          {/* ════════════════════════════════════════════════════════════════
              COLUMN 3 (Right): On-Chain Risk Mandate & Rebalance Guard
              ════════════════════════════════════════════════════════════════ */}
          <section className="quant-panel flex min-h-0 flex-col rounded-xl p-3 lg:col-span-4 lg:overflow-hidden">
            <div className="mb-2.5 flex items-center justify-between border-b border-slate-800/80 pb-2">
              <div className="flex items-center gap-2">
                <span className="flex h-5 w-5 items-center justify-center rounded bg-amber-500/20 font-mono text-[11px] font-bold text-amber-300">
                  3
                </span>
                <h2 className="text-xs font-bold uppercase tracking-wider text-slate-100">
                  On-Chain Risk Mandate &amp; Rebalance Guard
                </h2>
              </div>
              <span className="rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-emerald-300">
                SPL MEMO v1
              </span>
            </div>

            {/* Active Signer / Instant Judge Burner Strip */}
            <div
              data-testid={burnerMode && burnerKeypair ? "burner-active-panel" : "signer-status-panel"}
              className={`mb-2.5 rounded-lg border p-2.5 ${
                burnerMode && burnerKeypair
                  ? "border-amber-500/40 bg-amber-500/[0.08]"
                  : "border-slate-800 bg-[#070A0F]"
              }`}
            >
              <div className="flex items-center justify-between text-[10px]">
                <span className="flex items-center gap-1.5 font-semibold uppercase tracking-wider text-slate-300">
                  <Flame className="h-3.5 w-3.5 text-amber-400" />
                  {activeSignerType === "burner"
                    ? "Instant Judge Burner (Session Ephemeral)"
                    : activeSignerType === "extension"
                      ? "Wallet Standard Signer Connected"
                      : "Signer Standby (Auto-Burner Ready)"}
                </span>
                {activePublicKey && (
                  <a
                    href={getSolscanAccountUrl(activePublicKey.toBase58())}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-mono text-[10px] text-amber-300 hover:underline"
                  >
                    <span>Solscan</span>
                    <ExternalLink className="h-2.5 w-2.5" />
                  </a>
                )}
              </div>

              {activePublicKey ? (
                <div className="mt-1.5 flex items-center justify-between font-mono text-[11px]">
                  <span data-testid="burner-pubkey" className="text-slate-200">
                    {shortenBase58(activePublicKey.toBase58(), 8, 8)}
                  </span>
                  <span className="font-semibold text-emerald-300 tabular-nums">
                    {typeof activeBalanceSol === "number" ? `${activeBalanceSol.toFixed(4)} SOL` : "…"}
                  </span>
                </div>
              ) : (
                <p className="mt-1 text-[11px] text-slate-400">
                  Click <strong className="text-amber-300">Anchor Risk Mandate</strong> to auto-spin an ephemeral Judge Burner or connect Phantom/Solflare above.
                </p>
              )}

              {burnerMode && airdropState.message && (
                <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-slate-800/80 pt-1.5 text-[10px] text-slate-400">
                  <span className="truncate">{airdropState.message}</span>
                  {airdropState.status === "rate_limited" && (
                    <a
                      href="https://faucet.solana.com"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="shrink-0 font-mono text-amber-300 hover:underline"
                    >
                      faucet.solana.com ↗
                    </a>
                  )}
                </div>
              )}
            </div>

            {/* Rebalance Guard Contract Preview */}
            <div className="mb-2.5 rounded-lg border border-slate-800 bg-[#070A0F] p-2.5">
              <div className="mb-1.5 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                <span>Vault Discipline Guardrails</span>
                <span className="font-mono text-amber-300">Pre-Trade Audit</span>
              </div>
              <div className="grid grid-cols-3 gap-1.5 font-mono text-[10px] tabular-nums">
                <div className="rounded border border-slate-800/90 bg-[#0C111B] p-1.5">
                  <div className="text-[9px] text-slate-500">Stop / Rebalance &lt;</div>
                  <div className="font-bold text-rose-300">
                    {position ? formatAdaptivePrice(position.lowerPrice) : "—"}
                  </div>
                </div>
                <div className="rounded border border-slate-800/90 bg-[#0C111B] p-1.5">
                  <div className="text-[9px] text-slate-500">Take-Profit &gt;</div>
                  <div className="font-bold text-emerald-300">
                    {position ? formatAdaptivePrice(position.upperPrice) : "—"}
                  </div>
                </div>
                <div className="rounded border border-slate-800/90 bg-[#0C111B] p-1.5">
                  <div className="text-[9px] text-slate-500">Min Fee Hurdle</div>
                  <div className="font-bold text-amber-300">
                    {risk ? `${risk.breakevenFeeAprPct.toFixed(1)}%` : "—"}
                  </div>
                </div>
              </div>
              <div className="mt-2 rounded border border-slate-800/90 bg-slate-950/90 px-2 py-1.5 font-mono text-[10px] leading-snug text-lime-300/90 break-all">
                {mandateMemo || "rangeguard:v1|loading…"}
              </div>
            </div>

            {/* Primary Anchor + Inspect Wire Bytes Buttons */}
            <div className="mb-2.5 grid grid-cols-1 gap-1.5 sm:grid-cols-12">
              <button
                type="button"
                disabled={anchoring || !mandateMemo}
                onClick={() => void handleAnchorRiskMandate()}
                data-testid="anchor-mandate-btn"
                className="sm:col-span-7 inline-flex items-center justify-center gap-1.5 rounded-lg border border-amber-400/75 bg-gradient-to-r from-amber-500 to-amber-400 px-3 py-2 text-xs font-bold text-[#070A0F] shadow-amber-glow transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {anchoring ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="h-4 w-4" />
                )}
                <span>Anchor Risk Mandate on Solana</span>
              </button>

              <button
                type="button"
                disabled={!mandateMemo}
                onClick={() => setInspectorOpen(true)}
                data-testid="inspect-tx-bytes-btn"
                className="sm:col-span-5 inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-[#070A0F] px-2.5 py-2 text-xs font-semibold text-slate-200 transition hover:border-amber-400/60 hover:text-amber-200 disabled:opacity-50"
              >
                <Code2 className="h-3.5 w-3.5 text-amber-400" />
                <span>Inspect Tx Bytes</span>
              </button>
            </div>

            {/* Execution Feedback Banner */}
            {mandateFeedback && (
              <div
                data-testid="mandate-feedback-banner"
                className={`mb-2.5 rounded-lg border p-2 text-[11px] ${
                  mandateFeedback.kind === "confirmed"
                    ? "border-emerald-500/45 bg-emerald-500/12 text-emerald-200"
                    : mandateFeedback.kind === "verified_offline"
                      ? "border-amber-500/45 bg-amber-500/12 text-amber-100"
                      : "border-rose-500/45 bg-rose-500/12 text-rose-200"
                }`}
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  <span>{mandateFeedback.title}</span>
                </div>
                <p className="mt-0.5 text-[10px] opacity-90">{mandateFeedback.detail}</p>
              </div>
            )}

            {/* Pinned Verified Risk Mandates + Live Devnet Solscan Ledger */}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-slate-800 bg-[#070A0F]/95">
              <div className="flex items-center justify-between border-b border-slate-800/90 px-2.5 py-1.5">
                <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Mandate Attestations &amp; Live Devnet Feed
                </span>
                <button
                  type="button"
                  onClick={() => void fetchDevnetFeed()}
                  className="inline-flex items-center gap-1 font-mono text-[10px] text-slate-400 hover:text-amber-300"
                >
                  <RefreshCw className={`h-2.5 w-2.5 ${loadingFeed ? "animate-spin" : ""}`} />
                  <span>Sync</span>
                </button>
              </div>

              <div className="flex-1 space-y-1.5 overflow-y-auto p-2 quant-scroll">
                {/* Pinned Local Verified Mandates */}
                {anchoredMandates.map((rec) => (
                  <div
                    key={rec.id}
                    data-testid="verified-mandate-card"
                    className="rounded-lg border border-amber-400/50 bg-amber-500/[0.09] p-2 font-mono text-[10px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-amber-200">
                        Verified Risk Mandate · {rec.pair}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                          rec.status === "confirmed"
                            ? "bg-emerald-500/20 text-emerald-300"
                            : "bg-amber-500/25 text-amber-200"
                        }`}
                      >
                        {rec.status === "confirmed" ? "DEVNET CONFIRMED" : "ED25519 PROOF"}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-1 text-slate-300 tabular-nums">
                      <span>
                        [{formatAdaptivePrice(rec.lowerPrice)} – {formatAdaptivePrice(rec.upperPrice)}]
                      </span>
                      <span className="text-rose-300">IL {rec.maxIlPct.toFixed(2)}%</span>
                      <span className="text-lime-300">σ {rec.volAnnPct.toFixed(1)}%</span>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[9.5px] text-slate-400">
                      <span>
                        Sig {shortenBase58(rec.signature, 6, 6)} · {rec.byteLength}B
                      </span>
                      {rec.status === "confirmed" ? (
                        <a
                          href={getSolscanTxUrl(rec.signature)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-0.5 text-emerald-300 hover:underline"
                        >
                          Solscan <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      ) : (
                        <span className="text-amber-300/90">
                          Blockhash {shortenBase58(rec.blockhash, 5, 5)}
                        </span>
                      )}
                    </div>
                  </div>
                ))}

                {/* Live Devnet RPC getSignaturesForAddress Feed */}
                <div data-testid="live-tx-list" className="space-y-1.5">
                  {devnetFeed.map((sigInfo) => {
                    const parsed = parseRangeGuardMemo(sigInfo.memo);
                    const rawSnippet = summarizeRawMemo(sigInfo.memo);
                    const statusLabel =
                      sigInfo.confirmationStatus === "finalized"
                        ? "FINALIZED"
                        : sigInfo.confirmationStatus === "confirmed"
                          ? "CONFIRMED"
                          : "PROCESSED";
                    return (
                      <div
                        key={sigInfo.signature}
                        className="rounded-lg border border-slate-800/90 bg-[#0C111B]/90 px-2.5 py-1.5 font-mono text-[10px]"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span
                              className={`shrink-0 rounded px-1 py-0.5 text-[8.5px] font-bold uppercase ${
                                sigInfo.err
                                  ? "bg-rose-500/20 text-rose-300"
                                  : statusLabel === "FINALIZED"
                                    ? "bg-emerald-500/15 text-emerald-300"
                                    : "bg-lime-500/15 text-lime-300"
                              }`}
                            >
                              {sigInfo.err ? "ERR" : statusLabel}
                            </span>
                            <span className="truncate font-semibold text-slate-200">
                              {parsed
                                ? `RangeGuard ${parsed.pair} [${parsed.pa}–${parsed.pb}]`
                                : rawSnippet
                                  ? `Memo: ${rawSnippet}`
                                  : `Slot #${sigInfo.slot.toLocaleString("en-US")} Attestation`}
                            </span>
                          </div>
                          <a
                            href={getSolscanTxUrl(sigInfo.signature)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex shrink-0 items-center gap-0.5 text-amber-300 hover:underline"
                          >
                            <span>Solscan</span>
                            <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                        </div>
                        <div className="mt-0.5 flex items-center justify-between text-[9.5px] text-slate-400 tabular-nums">
                          <span>{shortenBase58(sigInfo.signature, 8, 6)}</span>
                          <span>
                            Slot #{sigInfo.slot.toLocaleString("en-US")} · {formatRelativeAge(sigInfo.blockTime)}
                          </span>
                        </div>
                      </div>
                    );
                  })}

                  {!loadingFeed && devnetFeed.length === 0 && (
                    <div className="py-4 text-center font-mono text-[10px] text-slate-500">
                      Waiting for Solana Devnet RPC signature telemetry…
                    </div>
                  )}
                </div>
              </div>
            </div>
          </section>
        </div>
      </main>

      <MandateInspectorModal
        open={inspectorOpen}
        onClose={() => setInspectorOpen(false)}
        memoText={mandateMemo}
        pair={activePool?.pair ?? "SOL/USDC"}
      />
    </div>
  );
}
