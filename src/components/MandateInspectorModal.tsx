"use client";

import React, { useEffect, useState } from "react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { Check, Code2, Copy, Cpu, Loader2, X } from "lucide-react";
import { useQuantTerminal } from "@/components/SolanaProviders";
import {
  buildRiskMandateTransaction,
  serializeAndInspectTransaction,
  shortenBase58,
} from "@/lib/solana-tx";

interface MandateInspectorModalProps {
  open: boolean;
  onClose: () => void;
  memoText: string;
  pair: string;
}

interface InspectionPayload {
  blockhash: string;
  feePayer: string;
  instructionCount: number;
  programIds: string[];
  memoBytes: number;
  byteLength: number;
  priorityFeeMicroLamports: number;
  computeUnitLimit: number;
  hexPreview: string;
  base64Payload: string;
}

export function MandateInspectorModal({
  open,
  onClose,
  memoText,
  pair,
}: MandateInspectorModalProps) {
  const { rpc, activePublicKey } = useQuantTerminal();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<InspectionPayload | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    const inspect = async () => {
      setLoading(true);
      setError(null);
      try {
        const feePayer: PublicKey = activePublicKey ?? Keypair.generate().publicKey;
        const { blockhash } = await rpc.getLatestBlockhash("confirmed");
        const built = buildRiskMandateTransaction({
          feePayer,
          recentBlockhash: blockhash,
          memoText,
        });
        const inspected = serializeAndInspectTransaction(built.transaction);

        if (!cancelled) {
          setData({
            blockhash,
            feePayer: feePayer.toBase58(),
            instructionCount: built.summary.instructionCount,
            programIds: built.summary.programIds,
            memoBytes: built.summary.memoBytes,
            byteLength: inspected.byteLength,
            priorityFeeMicroLamports: built.summary.priorityFeeMicroLamports,
            computeUnitLimit: built.summary.computeUnitLimit,
            hexPreview: inspected.hexPreview,
            base64Payload: inspected.base64Payload,
          });
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to serialize mandate transaction");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void inspect();
    return () => {
      cancelled = true;
    };
  }, [open, memoText, rpc, activePublicKey]);

  if (!open) return null;

  const handleCopy = async () => {
    if (!data) return;
    await navigator.clipboard.writeText(data.base64Payload).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="fixed inset-x-0 top-14 bottom-0 z-30 flex items-stretch justify-end bg-black/20">
      <div
        data-testid="mandate-inspector-modal"
        className="quant-panel flex h-full w-full max-w-[495px] flex-col overflow-y-auto border-l border-amber-500/45 bg-[#0C111B] p-4 shadow-[-24px_0_64px_rgba(0,0,0,0.85)] quant-scroll"
      >
        <div className="mb-4 flex items-center justify-between border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-amber-500/35 bg-amber-500/15">
              <Code2 className="h-4 w-4 text-amber-400" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-100">
                Solana Devnet Wire Transaction Inspector
              </h3>
              <p className="text-[11px] text-slate-400">
                Live blockhash compilation · {pair} Risk Mandate (ComputeBudget + SPL Memo)
              </p>
            </div>
          </div>

          <button
            type="button"
            aria-label="Close inspector modal"
            onClick={onClose}
            className="rounded-lg border border-slate-700/80 bg-slate-900 p-1.5 text-slate-400 transition hover:border-amber-500/50 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {loading && (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-amber-300">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Fetching live Solana Devnet blockhash &amp; compiling wire bytes…</span>
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">
            {error}
          </div>
        )}

        {!loading && data && (
          <div data-testid="wire-tx-output" className="space-y-3 font-mono text-xs">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-lg border border-slate-800 bg-[#070A0F] p-2.5">
                <div className="text-[10px] text-slate-400">Wire Packet Size</div>
                <div className="mt-0.5 font-bold text-amber-300 tabular-nums">
                  {data.byteLength} / 1232 B
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-[#070A0F] p-2.5">
                <div className="text-[10px] text-slate-400">Instructions</div>
                <div className="mt-0.5 font-bold text-emerald-300">
                  {data.instructionCount} Compiled
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-[#070A0F] p-2.5">
                <div className="text-[10px] text-slate-400">Priority Fee</div>
                <div className="mt-0.5 font-bold text-lime-300 tabular-nums">
                  {data.priorityFeeMicroLamports.toLocaleString("en-US")} μL
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-[#070A0F] p-2.5">
                <div className="text-[10px] text-slate-400">Memo UTF-8</div>
                <div className="mt-0.5 font-bold text-slate-200 tabular-nums">
                  {data.memoBytes} Bytes
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#070A0F] p-3">
              <div className="mb-1.5 flex items-center justify-between text-[10px] uppercase tracking-wider text-slate-400">
                <span>Live Devnet Blockhash &amp; Fee Payer</span>
                <span className="text-emerald-400">CONFIRMED RPC</span>
              </div>
              <div className="space-y-1 text-[11px] text-slate-300">
                <div>
                  <span className="text-slate-500">recentBlockhash: </span>
                  <span className="text-amber-200">{data.blockhash}</span>
                </div>
                <div>
                  <span className="text-slate-500">feePayer: </span>
                  <span>{shortenBase58(data.feePayer, 12, 10)}</span>
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#070A0F] p-3">
              <div className="mb-1.5 flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-slate-400">
                <Cpu className="h-3.5 w-3.5 text-amber-400" />
                <span>Compiled Instruction Stack</span>
              </div>
              <ol className="space-y-1 text-[11px] text-slate-300">
                <li>
                  <span className="text-amber-400">1.</span> ComputeBudgetProgram::SetComputeUnitLimit ({data.computeUnitLimit.toLocaleString("en-US")} CU)
                </li>
                <li>
                  <span className="text-amber-400">2.</span> ComputeBudgetProgram::SetComputeUnitPrice ({data.priorityFeeMicroLamports.toLocaleString("en-US")} micro-lamports)
                </li>
                <li>
                  <span className="text-emerald-400">3.</span> SPL Memo ({shortenBase58(data.programIds[2] ?? "", 8, 8)}) → structured risk mandate
                </li>
              </ol>
            </div>

            <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 p-3">
              <div className="mb-1 text-[10px] uppercase tracking-wider text-amber-300">
                SPL Memo On-Chain Risk Mandate Payload
              </div>
              <div className="break-all text-[11px] leading-relaxed text-amber-100">
                {memoText}
              </div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#070A0F] p-3">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[10px] uppercase tracking-wider text-slate-400">
                  Serialized Wire Bytes (Hex Head + Base64)
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-200 transition hover:border-amber-500/50 hover:text-amber-300"
                >
                  {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                  <span>{copied ? "Copied Base64" : "Copy Base64"}</span>
                </button>
              </div>
              <div className="truncate text-[10px] text-lime-300/90">
                0x{data.hexPreview}…
              </div>
              <div className="mt-1.5 max-h-20 overflow-y-auto break-all rounded bg-slate-950/90 p-2 text-[10px] text-slate-400 quant-scroll">
                {data.base64Payload}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
