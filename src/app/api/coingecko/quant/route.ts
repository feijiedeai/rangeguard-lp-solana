import { NextRequest, NextResponse } from "next/server";
import { getCoinGeckoQuantData } from "@/lib/coingecko-quant";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const pool = request.nextUrl.searchParams.get("pool") ?? "solana";
  const forceRefresh = request.nextUrl.searchParams.get("refresh") === "1";

  try {
    const payload = await getCoinGeckoQuantData(pool, { forceRefresh });
    return NextResponse.json(payload, {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "X-CoinGecko-Cache": payload.cacheStatus,
        "X-CoinGecko-Tier": payload.tier,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load CoinGecko quant data";
    return NextResponse.json(
      {
        error: message,
        attribution: "Data by CoinGecko API",
      },
      { status: 502, headers: { "Cache-Control": "no-store" } }
    );
  }
}
