import { Buffer } from "buffer";
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import bs58 from "bs58";

export const MEMO_PROGRAM_ID = new PublicKey(
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"
);

export const DEFAULT_PRIORITY_FEE_MICRO_LAMPORTS = 25_000;
export const DEFAULT_COMPUTE_UNIT_LIMIT = 120_000;

export interface RiskMandatePayloadParams {
  pair: string;
  spotPrice: number;
  lowerPrice: number;
  upperPrice: number;
  volAnnPct: number;
  maxIlPct: number;
  shockPct: number;
  breakevenAprPct: number;
  capitalUsd: number;
}

export interface ParsedRangeGuardMemo {
  version: string;
  pair: string;
  spot: string;
  pa: string;
  pb: string;
  volAnn: string;
  maxIl: string;
  shock: string;
  apr: string;
  cap: string;
}

export interface RiskMandateTxParams {
  feePayer: PublicKey;
  recentBlockhash: string;
  memoText: string;
  priorityFeeMicroLamports?: number;
  computeUnitLimit?: number;
}

export interface BuiltRiskMandateTx {
  transaction: Transaction;
  summary: {
    instructionCount: number;
    programIds: string[];
    memoBytes: number;
    priorityFeeMicroLamports: number;
    computeUnitLimit: number;
  };
}

export interface SerializedTxInspection {
  serialized: Uint8Array;
  byteLength: number;
  signatureBase58: string | null;
  isSigned: boolean;
  hexPreview: string;
  base64Payload: string;
}

export function getSolscanTxUrl(signature: string): string {
  return `https://solscan.io/tx/${signature}?cluster=devnet`;
}

export function getSolscanAccountUrl(address: string): string {
  return `https://solscan.io/account/${address}?cluster=devnet`;
}

export function shortenBase58(value: string, head = 6, tail = 6): string {
  if (value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

function formatPriceCompact(p: number): string {
  if (p >= 10) return p.toFixed(2);
  if (p >= 1) return p.toFixed(3);
  return p.toFixed(4);
}

/**
 * Formats an auditable, compact on-chain SPL Memo risk mandate string:
 * rangeguard:v1|pair=SOL/USDC|spot=57.50|Pa=51.40|Pb=64.32|volAnn=68.4%|maxIL=-4.82%|shock=-25%|apr=34.2%|cap=10000
 */
export function formatRiskMandateMemo(params: RiskMandatePayloadParams): string {
  const shockSign = params.shockPct > 0 ? "+" : "";
  return [
    "rangeguard:v1",
    `pair=${params.pair}`,
    `spot=${formatPriceCompact(params.spotPrice)}`,
    `Pa=${formatPriceCompact(params.lowerPrice)}`,
    `Pb=${formatPriceCompact(params.upperPrice)}`,
    `volAnn=${params.volAnnPct.toFixed(1)}%`,
    `maxIL=${params.maxIlPct.toFixed(2)}%`,
    `shock=${shockSign}${Math.round(params.shockPct)}%`,
    `apr=${params.breakevenAprPct.toFixed(1)}%`,
    `cap=${Math.round(params.capitalUsd)}`,
  ].join("|");
}

export function parseRangeGuardMemo(memoText: string | null | undefined): ParsedRangeGuardMemo | null {
  if (!memoText) return null;
  const idx = memoText.indexOf("rangeguard:v1|");
  if (idx === -1) return null;

  const slice = memoText.slice(idx);
  const parts = slice.split("|");
  const fields: Record<string, string> = {};
  for (const part of parts.slice(1)) {
    const eq = part.indexOf("=");
    if (eq > 0) {
      fields[part.slice(0, eq)] = part.slice(eq + 1);
    }
  }

  if (!fields.pair || !fields.Pa || !fields.Pb) {
    return null;
  }

  return {
    version: "v1",
    pair: fields.pair,
    spot: fields.spot ?? "-",
    pa: fields.Pa,
    pb: fields.Pb,
    volAnn: fields.volAnn ?? "-",
    maxIl: fields.maxIL ?? "-",
    shock: fields.shock ?? "0%",
    apr: fields.apr ?? "-",
    cap: fields.cap ?? "-",
  };
}

/**
 * Builds a Solana Devnet risk mandate anchoring transaction:
 * 1. ComputeBudgetProgram.setComputeUnitLimit
 * 2. ComputeBudgetProgram.setComputeUnitPrice
 * 3. SPL Memo (MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr) writing the structured RangeGuard mandate
 */
export function buildRiskMandateTransaction(params: RiskMandateTxParams): BuiltRiskMandateTx {
  const {
    feePayer,
    recentBlockhash,
    memoText,
    priorityFeeMicroLamports = DEFAULT_PRIORITY_FEE_MICRO_LAMPORTS,
    computeUnitLimit = DEFAULT_COMPUTE_UNIT_LIMIT,
  } = params;

  const trimmedMemo = memoText.trim();
  if (!trimmedMemo) {
    throw new Error("Risk mandate memo payload cannot be empty.");
  }

  const memoBuffer = Buffer.from(new TextEncoder().encode(trimmedMemo));
  if (memoBuffer.length > 566) {
    throw new Error("Risk mandate memo payload exceeds single-transaction safe limit (566 bytes).");
  }

  const instructions: TransactionInstruction[] = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: computeUnitLimit }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priorityFeeMicroLamports }),
    new TransactionInstruction({
      keys: [{ pubkey: feePayer, isSigner: true, isWritable: true }],
      programId: MEMO_PROGRAM_ID,
      data: memoBuffer,
    }),
  ];

  const transaction = new Transaction({
    feePayer,
    recentBlockhash,
  });
  transaction.add(...instructions);

  return {
    transaction,
    summary: {
      instructionCount: instructions.length,
      programIds: instructions.map((ix) => ix.programId.toBase58()),
      memoBytes: memoBuffer.length,
      priorityFeeMicroLamports,
      computeUnitLimit,
    },
  };
}

export function serializeAndInspectTransaction(
  transaction: Transaction,
  signers?: Keypair[]
): SerializedTxInspection {
  let isSigned = false;
  let signatureBase58: string | null = null;

  if (signers && signers.length > 0) {
    transaction.sign(...signers);
    isSigned = true;
    const primarySig = transaction.signatures[0]?.signature;
    if (primarySig) {
      signatureBase58 = bs58.encode(primarySig);
    }
  }

  const raw = isSigned
    ? transaction.serialize()
    : transaction.serialize({ requireAllSignatures: false, verifySignatures: false });

  const bytes = new Uint8Array(raw);
  const hexPreview = Array.from(bytes.slice(0, 28))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  return {
    serialized: bytes,
    byteLength: bytes.byteLength,
    signatureBase58,
    isSigned,
    hexPreview,
    base64Payload: Buffer.from(bytes).toString("base64"),
  };
}

export function parseSecretKeyInput(secretInput: string): Keypair {
  const trimmed = secretInput.trim();
  if (!trimmed) {
    throw new Error("Secret key input is empty.");
  }

  if (trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed) as number[];
    if (!Array.isArray(parsed) || parsed.length !== 64) {
      throw new Error("JSON secret key must be a 64-byte integer array.");
    }
    return Keypair.fromSecretKey(Uint8Array.from(parsed));
  }

  const decoded = bs58.decode(trimmed);
  if (decoded.length !== 64) {
    throw new Error("Base58 secret key must decode to 64 bytes.");
  }
  return Keypair.fromSecretKey(decoded);
}
