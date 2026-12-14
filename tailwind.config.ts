import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        quant: {
          bg: "#070A0F",
          surface: "#0C111B",
          elevated: "#111826",
          border: "rgba(148, 163, 184, 0.14)",
          amber: "#F59E0B",
          emerald: "#10B981",
          crimson: "#F43F5E",
          lime: "#A3E635",
        },
      },
      fontFamily: {
        sans: ["var(--font-inter)", "system-ui", "sans-serif"],
        mono: ["var(--font-jetbrains-mono)", "ui-monospace", "monospace"],
      },
      boxShadow: {
        quant: "0 18px 44px -20px rgba(0, 0, 0, 0.8), inset 0 1px 0 0 rgba(255, 255, 255, 0.04)",
        "amber-glow": "0 0 24px -6px rgba(245, 158, 11, 0.36)",
        "emerald-glow": "0 0 24px -6px rgba(16, 185, 129, 0.3)",
      },
    },
  },
  plugins: [],
};

export default config;
