import { describe, expect, it } from "vitest";
import { ComputeBudgetProgram, Keypair, Transaction } from "@solana/web3.js";
import bs58 from "bs58";
import { FallbackConnection } from "@/lib/solana-rpc";
import {
  buildRiskMandateTransaction,
  formatRiskMandateMemo,
  MEMO_PROGRAM_ID,
  parseSecretKeyInput,
  serializeAndInspectTransaction,
} from "@/lib/solana-tx";

describe("Solana Devnet RPC & RangeGuard Risk Mandate Wire Suite", () => {
  const rpc = new FallbackConnection({
    commitment: "confirmed",
    maxRetries: 3,
    timeoutMs: 12000,
  });

  it("connects to real Solana Devnet RPC and probes live slot & latency", async () => {
    const telemetry = await rpc.probeSlotAndLatency("confirmed");

    expect(telemetry.slot).toBeGreaterThan(300_000_000);
    expect(telemetry.latencyMs).toBeGreaterThan(0);
    expect(telemetry.endpoint).toMatch(/^https:\/\//);
  });

  it("generates an ephemeral Judge Burner Keypair and round-trips base58 secret key", () => {
    const burner = Keypair.generate();

    expect(burner.publicKey.toBytes().length).toBe(32);
    expect(burner.secretKey.length).toBe(64);

    const encodedSecret = bs58.encode(burner.secretKey);
    const restored = parseSecretKeyInput(encodedSecret);
    expect(restored.publicKey.toBase58()).toBe(burner.publicKey.toBase58());
  });

  it("fetches a real Devnet blockhash, compiles ComputeBudget + SPL Memo Risk Mandate, signs offline, and verifies wire bytes", async () => {
    const signer = Keypair.generate();
    const { blockhash, lastValidBlockHeight } = await rpc.getLatestBlockhash("confirmed");

    expect(typeof blockhash).toBe("string");
    expect(blockhash.length).toBeGreaterThanOrEqual(32);
    expect(lastValidBlockHeight).toBeGreaterThan(0);

    const memoPayload = formatRiskMandateMemo({
      pair: "SOL/USDC",
      spotPrice: 57.5,
      lowerPrice: 52.1,
      upperPrice: 63.4,
      volAnnPct: 64.2,
      maxIlPct: -4.15,
      shockPct: -25,
      breakevenAprPct: 28.6,
      capitalUsd: 10_000,
    });

    const built = buildRiskMandateTransaction({
      feePayer: signer.publicKey,
      recentBlockhash: blockhash,
      memoText: memoPayload,
      priorityFeeMicroLamports: 25_000,
    });

    expect(built.summary.instructionCount).toBe(3);
    expect(built.summary.programIds).toContain(ComputeBudgetProgram.programId.toBase58());
    expect(built.summary.programIds).toContain(MEMO_PROGRAM_ID.toBase58());

    const inspected = serializeAndInspectTransaction(built.transaction, [signer]);

    expect(inspected.isSigned).toBe(true);
    expect(inspected.signatureBase58).toBeTruthy();
    expect(inspected.byteLength).toBeGreaterThan(150);
    expect(inspected.byteLength).toBeLessThanOrEqual(1232);

    const decoded = Transaction.from(inspected.serialized);
    expect(decoded.verifySignatures()).toBe(true);
    expect(decoded.recentBlockhash).toBe(blockhash);

    const memoIx = decoded.instructions.find((ix) => ix.programId.equals(MEMO_PROGRAM_ID));
    expect(memoIx).toBeDefined();
    expect(new TextDecoder().decode(memoIx!.data)).toBe(memoPayload);
  });

  it("automatically fails over to healthy Devnet RPC when primary endpoint fails", async () => {
    const failoverRpc = new FallbackConnection({
      endpoints: ["http://127.0.0.1:1", "https://api.devnet.solana.com"],
      maxRetries: 4,
      baseBackoffMs: 100,
      timeoutMs: 12000,
    });

    const slot = await failoverRpc.getSlot("confirmed");
    expect(slot).toBeGreaterThan(300_000_000);
    expect(failoverRpc.failoverCount).toBeGreaterThanOrEqual(1);
    expect(failoverRpc.activeEndpoint).toBe("https://api.devnet.solana.com");
  });
});
