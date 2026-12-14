import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "@solana/wallet-adapter-react-ui/styles.css";
import "./globals.css";
import { SolanaProviders } from "@/components/SolanaProviders";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "RangeGuard · Solana CLMM Liquidity Risk & Impermanent Loss Terminal",
  description:
    "Institutional Solana CLMM concentrated liquidity risk terminal with live CoinGecko 7d OHLC realized volatility, exact v3 impermanent loss stress testing, and on-chain Devnet risk mandate anchoring.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${inter.variable} ${jetbrainsMono.variable} dark`}>
      <body className="quant-backdrop font-sans text-slate-100 antialiased selection:bg-[#F59E0B]/25 selection:text-[#F59E0B]">
        <SolanaProviders>{children}</SolanaProviders>
      </body>
    </html>
  );
}
