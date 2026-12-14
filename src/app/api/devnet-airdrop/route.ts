import { LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { NextRequest, NextResponse } from "next/server";
import { FallbackConnection } from "@/lib/solana-rpc";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as { address?: string; sol?: number };
    const address = body.address?.trim();

    if (!address) {
      return NextResponse.json(
        { ok: false, rateLimited: false, error: "Missing Devnet wallet address." },
        { status: 400 }
      );
    }

    let pubkey: PublicKey;
    try {
      pubkey = new PublicKey(address);
    } catch {
      return NextResponse.json(
        { ok: false, rateLimited: false, error: "Invalid Solana base58 public key." },
        { status: 400 }
      );
    }

    const requestedSol = Math.min(Math.max(Number(body.sol ?? 1), 0.1), 2);
    const lamports = Math.round(requestedSol * LAMPORTS_PER_SOL);

    const rpc = new FallbackConnection({ maxRetries: 1, timeoutMs: 10000 });
    const signature = await rpc.requestAirdrop(pubkey, lamports);

    try {
      const latestBlockhash = await rpc.getLatestBlockhash("confirmed");
      await rpc.confirmTransaction(
        {
          signature,
          blockhash: latestBlockhash.blockhash,
          lastValidBlockHeight: latestBlockhash.lastValidBlockHeight,
        },
        "confirmed"
      );
    } catch {
      // Airdrop was accepted by Devnet RPC; confirmation can finish asynchronously
    }

    const balanceLamports = await rpc.getBalance(pubkey, "confirmed").catch(() => 0);

    return NextResponse.json({
      ok: true,
      rateLimited: false,
      signature,
      endpoint: rpc.activeEndpoint,
      balanceSol: balanceLamports / LAMPORTS_PER_SOL,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const lower = message.toLowerCase();
    const rateLimited =
      lower.includes("429") ||
      lower.includes("410") ||
      lower.includes("faucet is closed") ||
      lower.includes("airdrop limit") ||
      lower.includes("too many requests") ||
      lower.includes("faucet has run dry") ||
      lower.includes("rate limit");

    return NextResponse.json({
      ok: false,
      rateLimited,
      error: rateLimited
        ? "Public Devnet RPC faucet is currently rate-limited or closed (HTTP 429/410). Copy this Burner address to faucet.solana.com or import a pre-funded Devnet test key."
        : message,
    });
  }
}
