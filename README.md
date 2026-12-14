# RangeGuard — Institutional Solana CLMM Liquidity Risk & Impermanent Loss Terminal

**RangeGuard** is a quantitative risk and stress-testing desk built for **Solana Concentrated Liquidity Market Makers (CLMMs)** such as Orca Whirlpools and Raydium CLMM. Powered by real-time **CoinGecko 7-day 4-hour OHLC** volatility feeds and **Solana Devnet** on-chain risk mandate anchoring, RangeGuard answers the single question that governs every LP vault: *"Are the numbers right, and is the risk handled?"*

- **Live Demo URL**: https://rangeguard-lp-solana.netlify.app
- **Demo Video (2K HD)**: https://youtu.be/F9q3UU287lw
- **GitHub Repository**: https://github.com/feijiedeai/rangeguard-lp-solana
- **Track**: Trading & Financial Markets (Solana + CoinGecko API)
- **Network**: Solana Devnet (`ComputeBudgetProgram` + `SPL Memo v1` On-Chain Risk Mandate Anchoring)

---

## Product Screenshots (1440×900 Live Devnet & CoinGecko OHLC API)

### 1. CLMM Quant Terminal — Live 7d CoinGecko OHLC Range Band & Volatility-Matched ±1σ Preset
![RangeGuard CLMM Quant Terminal](./public/screenshots/01-clmm-quant-terminal.png)

### 2. Black-Swan `-25%` Price Shock — Exact CLMM Payoff & IL Curve + Solana Wire Transaction Inspector
![RangeGuard Stress Shock Payoff and Wire Bytes](./public/screenshots/02-stress-shock-payoff.png)

### 3. Instant Judge Burner — Verified Risk Mandate Attestation & Live Devnet Solscan Feed
![RangeGuard On-Chain Risk Mandate and Solscan Receipts](./public/screenshots/03-onchain-risk-mandate.png)

---

## How Coingecko API is used

RangeGuard consumes the CoinGecko API exclusively through a dedicated server-side quantitative market engine ([`src/lib/coingecko-quant.ts`](src/lib/coingecko-quant.ts)) exposed via [`GET /api/coingecko/quant`](src/app/api/coingecko/quant/route.ts). No CoinGecko API key is ever bundled into browser code or prefixed with `NEXT_PUBLIC_`.

1. **Server-Only Multi-Tier Key Resolution (`resolveCoinGeckoConfig`)**
   - Automatically checks `COINGECKO_PRO_API_KEY` (`https://pro-api.coingecko.com/api/v3` with `x-cg-pro-api-key`), then `COINGECKO_DEMO_API_KEY` (`https://api.coingecko.com/api/v3` with `x-cg-demo-api-key`), and gracefully falls back to the public CoinGecko v3 endpoint when neither key is set.
2. **Concurrent Live Markets & 7-Day 4-Hour OHLC Pipeline**
   - Fetches `/coins/markets?vs_currency=usd&ids=solana,jupiter-exchange-solana,raydium,jito-governance-token&price_change_percentage=24h,7d` to display live USD spot pricing, 24h high/low, 24h volume, market capitalization, and `Volume / Market Cap` liquidity turnover ratios across four major Solana CLMM pools (`SOL/USDC`, `JUP/USDC`, `RAY/USDC`, `JTO/USDC`).
   - Concurrently fetches `/coins/{id}/ohlc?vs_currency=usd&days=7` (`[timestamp, open, high, low, close]` 4-hour candles) for the selected pool to render live candlestick price action directly beneath the active CLMM range corridor $[P_a, P_b]$.
3. **Realized Volatility & Dynamic `Vol-Matched ±1σ` Range Calibration**
   - Feeds the live CoinGecko OHLC closing series directly into `computeOhlcVolatility` to compute log-return sample standard deviation, **Annualized Realized Volatility ($\sigma_{\text{ann}}$)**, and **7-Day Expected Volatility ($\sigma_{7d}$)**.
   - The one-click **`Vol-Matched ±1σ`** preset automatically sets geometrically symmetric LP bounds $[P_0 e^{-\sigma_{7d}}, P_0 e^{+\sigma_{7d}}]$ directly from CoinGecko's live realized volatility and backtests how many of the past 7 days' candles stayed inside range.
4. **90-Second Server-Side SWR Cache & Concurrent Promise Deduplication**
   - Maintains separate 90-second in-memory SWR caches (`COINGECKO_QUANT_CACHE_TTL_MS = 90_000`) with in-flight `Promise` deduplication for both `/coins/markets` and per-pool `/ohlc`, preventing upstream HTTP 429 storms when traders switch pairs rapidly.

---

## How Solana is used

RangeGuard closes the institutional pre-trade governance loop by cryptographically anchoring each desk's CLMM risk mandate onto Solana Devnet before capital deployment:

1. **Structured On-Chain Risk Mandate Anchoring (`src/lib/solana-tx.ts`)**
   - Compiles a real 3-instruction Solana Devnet transaction using a live Devnet `recentBlockhash`:
     1. `ComputeBudgetProgram.setComputeUnitLimit` (`120,000` CU)
     2. `ComputeBudgetProgram.setComputeUnitPrice` (`25,000` micro-lamports)
     3. `SPL Memo` (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`) storing a machine-parseable audit contract:
        `rangeguard:v1|pair=SOL/USDC|spot=...|Pa=...|Pb=...|volAnn=...|maxIL=...|shock=...|apr=...|cap=...`
2. **Docked Solana Devnet Wire Transaction Inspector**
   - Clicking **`Inspect Tx Bytes`** compiles the live transaction against a fresh Devnet blockhash and displays exact wire packet size (`< 1232` bytes), compiled program stack, UTF-8 memo payload, hex header preview, and copyable Base64 bytes.
3. **Wallet Standard & Zero-Extension Instant Judge Burner**
   - Integrates `@solana/wallet-adapter-react` with Wallet Standard auto-discovery (Phantom, Backpack, Solflare) plus a session-scoped **`Instant Judge Burner`** stored strictly in `sessionStorage`.
   - When the burner holds Devnet SOL, RangeGuard broadcasts and confirms the transaction on Devnet and links directly to `https://solscan.io/tx/<sig>?cluster=devnet`. If public Devnet RPC faucets return HTTP 410/429 and balance is `0 SOL`, RangeGuard signs the real live-blockhash transaction offline with Ed25519, validates `Transaction.from(bytes).verifySignatures() === true`, and pins an honest **`Verified Risk Mandate Attestation (ED25519 PROOF)`** above the live Devnet `getSignaturesForAddress` feed.
4. **Multi-RPC Automatic Failover (`src/lib/solana-rpc.ts`)**
   - Wraps `@solana/web3.js` `Connection` in `FallbackConnection` with per-request timeouts, 429/network error detection, exponential backoff, and automatic failover across Devnet RPC nodes while streaming live Devnet Slot and RPC latency in the top bar.

---

## Quantitative Model & CLMM Formulas

All quantitative formulas live in the pure, unit-tested module [`src/lib/clmm-math.ts`](src/lib/clmm-math.ts):

1. **OHLC Realized Log-Return Volatility**
   - From consecutive 4-hour closes $C_0, \dots, C_n$:
     $$r_i = \ln\!\left(\frac{C_i}{C_{i-1}}\right), \quad s = \sqrt{\frac{1}{m-1}\sum_{i=1}^{m}(r_i - \bar{r})^2}$$
   - Annualized & 7-day realized volatility ($\Delta t$ derived dynamically from median candle timestamps, typically 4h):
     $$\sigma_{\text{ann}} = s \sqrt{\frac{365 \times 24}{\Delta t_{\text{hours}}}}, \qquad \sigma_{7d} = \sigma_{\text{ann}} \sqrt{\frac{7}{365}}$$
2. **Exact Uniswap v3 / Orca Whirlpool Virtual Liquidity & Capital Efficiency**
   - Given spot $P_0 \in (P_a, P_b)$ and capital $V_0$ (USD, quote token = USDC):
     $$L = \frac{V_0}{2\sqrt{P_0} - \frac{P_0}{\sqrt{P_b}} - \sqrt{P_a}}, \qquad x_0 = L\!\left(\frac{1}{\sqrt{P_0}} - \frac{1}{\sqrt{P_b}}\right), \qquad y_0 = L(\sqrt{P_0} - \sqrt{P_a})$$
   - Capital Efficiency Multiplier relative to full-range liquidity $L_{\text{full}} = \frac{V_0}{2\sqrt{P_0}}$:
     $$M_{\text{eff}} = \frac{L}{L_{\text{full}}} = \frac{2\sqrt{P_0}}{2\sqrt{P_0} - \frac{P_0}{\sqrt{P_b}} - \sqrt{P_a}}$$
     *(Reduces identically to $\frac{1}{1 - (P_a / P_b)^{1/4}}$ for geometrically symmetric bounds where initial weights are exact 50/50.)*
3. **Exact Three-Regime Valuation & Concentrated Impermanent Loss**
   - For any stressed target price $P_1 > 0$:
     - **$P_1 \le P_a$ (`BELOW_RANGE`)**: $100\%$ Base Token X, $x(P_1) = L(\frac{1}{\sqrt{P_a}} - \frac{1}{\sqrt{P_b}})$, $y(P_1) = 0$, $V_{\text{LP}}(P_1) = x(P_1) P_1$.
     - **$P_a < P_1 < P_b$ (`IN_RANGE`)**: $x(P_1) = L(\frac{1}{\sqrt{P_1}} - \frac{1}{\sqrt{P_b}})$, $y(P_1) = L(\sqrt{P_1} - \sqrt{P_a})$, $V_{\text{LP}}(P_1) = x(P_1) P_1 + y(P_1)$.
     - **$P_1 \ge P_b$ (`ABOVE_RANGE`)**: $100\%$ Quote USDC, $x(P_1) = 0$, $y(P_1) = L(\sqrt{P_b} - \sqrt{P_a})$, $V_{\text{LP}}(P_1) = y(P_1)$.
   - Exact Divergence / Impermanent Loss vs Initial-Mix HODL ($V_{\text{HODL}}(P_1) = x_0 P_1 + y_0$, identical to 50/50 HODL for symmetric bands):
     $$\text{IL}_{\text{CLMM}}(P_1) = \frac{V_{\text{LP}}(P_1) - V_{\text{HODL}}(P_1)}{V_{\text{HODL}}(P_1)} \le 0$$
4. **7-Day Out-of-Range Probability & Breakeven Fee APR**
   - Under conservative zero-drift geometric Brownian motion ($\ln(P_T / P_0) \sim \mathcal{N}(-\tfrac{1}{2}\sigma_{\text{ann}}^2 T, \sigma_{\text{ann}}^2 T)$, $T = 7/365$):
     $$P_{\text{OOR},7d} = \Phi\!\left(\frac{\ln(P_a / P_0) - \mu_T}{\sigma_T}\right) + 1 - \Phi\!\left(\frac{\ln(P_b / P_0) - \mu_T}{\sigma_T}\right)$$
   - Expected 7-day impermanent loss $E[\text{IL}_{7d}]$ is integrated deterministically via 100-interval Simpson quadrature over the lognormal density, yielding the minimum annualized **Breakeven Fee APR** required while in-range:
     $$\text{Breakeven APR} = \frac{|E[\text{IL}_{7d}]|}{T \cdot \max(0.15,\, 1 - P_{\text{OOR},7d})}$$
5. **7-Day Net LP Strategy PnL (Fee Yield vs Stressed IL)**
   - Estimates a CoinGecko turnover-implied pool fee APR from live `24h Volume / Market Cap`, pool fee tier (`bps`), and active Capital Efficiency $M_{\text{eff}}$ (alongside `Conservative 35%` and `High-Vol 180%` stress scenarios):
     $$\text{Fee}_{7d} = V_0 \cdot \frac{\text{APR}}{100} \cdot \frac{7}{365} \cdot \frac{P_{\text{in-range},7d}}{100}, \qquad \text{Net PnL}_{7d} = \text{Fee}_{7d} + \text{IL}_{\text{CLMM}}(P_1)$$
   - Directly signals **`NET POSITIVE`** vs **`IL EXCEEDS FEES`** as traders sweep the price shock simulator.

---

## Local Setup & Environment Variables

### Prerequisites

- Node.js `>= 20`
- `pnpm >= 10`

### Environment Variables

Copy `.env.example` to `.env.local`. Never commit `.env.local` or any private keys (`.gitignore` excludes `.env*` except `.env.example`).

| Variable | Scope | Required | Description |
|---|---|---|---|
| `COINGECKO_PRO_API_KEY` | Server-only | Optional | CoinGecko Pro API key sent via `x-cg-pro-api-key` (highest priority) |
| `COINGECKO_DEMO_API_KEY` | Server-only | Optional | CoinGecko Demo API key sent via `x-cg-demo-api-key` |
| `NEXT_PUBLIC_SOLANA_RPC_URL` | Client + Server | Optional | Custom Solana Devnet RPC endpoint (Helius / Triton / QuickNode) |
| `NEXT_PUBLIC_SOLANA_FALLBACK_RPCS` | Client + Server | Optional | Comma-separated extra Devnet fallback RPC URLs |
| `NEXT_PUBLIC_DEVNET_DEMO_SECRET_KEY` | Client (Devnet only) | Optional | Pre-funded Devnet test keypair for local burner demos (never mainnet) |

### Run & Verify Locally

```bash
pnpm install --frozen-lockfile
cp .env.example .env.local
pnpm dev
```

Run the full quality gate and mathematical + live integration test suite:

```bash
pnpm run lint
pnpm run typecheck
pnpm test
pnpm run build
pnpm run screenshots
pnpm run demo:record
```

---

## Attribution

**Data by Coingecko API** — Live Solana LP spot prices, 24-hour liquidity turnover metrics, and 7-day 4-hour OHLC candlestick series powering RangeGuard's realized volatility and stress-testing engine are provided by the [CoinGecko API](https://www.coingecko.com/en/api).
