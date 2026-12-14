"use client";

import React, { useEffect, useState } from "react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { Activity, ExternalLink, Flame, ShieldAlert, Zap } from "lucide-react";
import { useQuantTerminal } from "@/components/SolanaProviders";
import { shortenBase58 } from "@/lib/solana-tx";

export function Navbar() {
  const {
    telemetry,
    isProbingTelemetry,
    burnerMode,
    burnerKeypair,
    activeBalanceSol,
    activateBurnerWallet,
    exitBurnerMode,
  } = useQuantTerminal();

  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const handleToggleBurner = async () => {
    if (burnerMode) {
      exitBurnerMode();
    } else {
      await activateBurnerWallet();
    }
  };

  return (
    <header className="sticky top-0 z-40 h-14 w-full border-b border-slate-800/80 bg-[#070A0F]/95 backdrop-blur-md">
      <div className="quant-accent-bar h-[2px] w-full opacity-90" />
      <div className="mx-auto flex h-[54px] max-w-[1600px] items-center justify-between gap-3 px-4">
        {/* Brand Identity */}
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-amber-500/40 bg-amber-500/10 shadow-amber-glow">
            <ShieldAlert className="h-4 w-4 text-amber-400" />
          </div>
          <div className="leading-tight">
            <div className="flex items-center gap-2">
              <span className="text-sm font-bold tracking-tight text-slate-50">RangeGuard</span>
              <span className="rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-amber-300">
                CLMM Risk Desk
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              Solana Concentrated Liquidity · Volatility &amp; IL Stress Terminal
            </p>
          </div>
        </div>

        {/* Center Live Devnet Telemetry + CoinGecko Attribution */}
        <div className="hidden items-center gap-2.5 xl:flex">
          <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-[#0C111B] px-2.5 py-1 text-xs">
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
            </span>
            <span className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
              Devnet Slot
            </span>
            <span
              data-testid="live-slot-value"
              className="font-mono text-xs font-semibold text-emerald-300 tabular-nums"
            >
              {telemetry ? telemetry.slot.toLocaleString("en-US") : isProbingTelemetry ? "Probing…" : "—"}
            </span>
            <span className="text-slate-700">|</span>
            <Activity className="h-3 w-3 text-lime-400" />
            <span
              data-testid="rpc-latency-value"
              className="font-mono text-xs font-medium text-lime-300 tabular-nums"
            >
              {telemetry ? `${telemetry.latencyMs}ms` : "—"}
            </span>
            {telemetry && (
              <span className="rounded bg-slate-800/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                {telemetry.endpointLabel}
              </span>
            )}
          </div>

          <a
            href="https://www.coingecko.com/en/api"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="coingecko-attribution-badge"
            className="inline-flex items-center gap-1.5 rounded-lg border border-lime-400/35 bg-lime-400/10 px-2.5 py-1 text-xs font-semibold text-lime-300 transition hover:border-lime-400/70 hover:bg-lime-400/15"
          >
            <Zap className="h-3.5 w-3.5 text-lime-400" />
            <span>Data by CoinGecko API</span>
            <ExternalLink className="h-3 w-3 opacity-75" />
          </a>
        </div>

        {/* Right Wallet & Instant Judge Burner Controls */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void handleToggleBurner()}
            data-testid="judge-burner-btn"
            className={`inline-flex h-[34px] items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition ${
              burnerMode && burnerKeypair
                ? "border-amber-400/70 bg-amber-500/20 text-amber-200 shadow-amber-glow"
                : "border-amber-500/35 bg-amber-500/10 text-amber-300 hover:border-amber-400/70 hover:bg-amber-500/20"
            }`}
          >
            <Flame className="h-3.5 w-3.5 text-amber-400" />
            {burnerMode && burnerKeypair ? (
              <span className="font-mono text-[11px] tabular-nums">
                Burner {shortenBase58(burnerKeypair.publicKey.toBase58(), 4, 4)}
                {typeof activeBalanceSol === "number" ? ` · ${activeBalanceSol.toFixed(2)} SOL` : ""}
              </span>
            ) : (
              <span>Instant Judge Burner</span>
            )}
          </button>

          {mounted ? (
            <WalletMultiButton />
          ) : (
            <div className="h-[34px] w-[124px] rounded-lg border border-amber-500/30 bg-slate-900/70" />
          )}
        </div>
      </div>
    </header>
  );
}
