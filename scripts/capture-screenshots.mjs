import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";

const PROJECT_ROOT = process.cwd();
const PORT = Number(process.env.SCREENSHOT_PORT ?? 3052);
const BASE_URL = process.env.SCREENSHOT_URL ?? `http://127.0.0.1:${PORT}`;
const OUT_DIR = path.resolve(PROJECT_ROOT, "public", "screenshots");

const SHOTS = {
  terminal: path.join(OUT_DIR, "01-clmm-quant-terminal.png"),
  stress: path.join(OUT_DIR, "02-stress-shock-payoff.png"),
  mandate: path.join(OUT_DIR, "03-onchain-risk-mandate.png"),
};

function resolveChromiumExecutable() {
  try {
    const defaultPath = chromium.executablePath();
    if (defaultPath && fs.existsSync(defaultPath)) {
      return defaultPath;
    }
  } catch {
    // Fallback to cached local ms-playwright Chromium binaries
  }

  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    const cacheDir = path.join(localAppData, "ms-playwright");
    if (fs.existsSync(cacheDir)) {
      const dirs = fs
        .readdirSync(cacheDir)
        .filter((d) => d.startsWith("chromium-"))
        .sort()
        .reverse();
      for (const dir of dirs) {
        for (const candidate of [
          path.join(cacheDir, dir, "chrome-win64", "chrome.exe"),
          path.join(cacheDir, dir, "chrome-win", "chrome.exe"),
        ]) {
          if (fs.existsSync(candidate)) {
            return candidate;
          }
        }
      }
    }
  }
  return undefined;
}

async function waitForServerReady(url, timeoutMs = 35000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Server still booting
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  throw new Error(`Timed out waiting for production server at ${url}`);
}

function startProductionServer() {
  const isWin = process.platform === "win32";
  const nextBin = path.resolve(
    PROJECT_ROOT,
    "node_modules",
    ".bin",
    isWin ? "next.cmd" : "next"
  );

  const child = isWin
    ? spawn("cmd.exe", ["/c", nextBin, "start", "-H", "127.0.0.1", "-p", String(PORT)], {
        cwd: PROJECT_ROOT,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, NODE_ENV: "production" },
      })
    : spawn(nextBin, ["start", "-H", "127.0.0.1", "-p", String(PORT)], {
        cwd: PROJECT_ROOT,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, NODE_ENV: "production" },
      });

  child.stdout?.on("data", (chunk) => process.stdout.write(`[next start] ${chunk}`));
  child.stderr?.on("data", (chunk) => process.stderr.write(`[next start err] ${chunk}`));
  return child;
}

function stopProcessTree(child) {
  if (!child || child.killed || !child.pid) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
  } else {
    child.kill("SIGTERM");
  }
}

async function run() {
  let server = null;
  let browser = null;

  try {
    if (!process.env.SCREENSHOT_URL) {
      server = startProductionServer();
      await waitForServerReady(BASE_URL, 40000);
    }

    const quantRes = await fetch(`${BASE_URL}/api/coingecko/quant?pool=solana`);
    const quantJson = await quantRes.json();

    const executablePath = resolveChromiumExecutable();
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
    });

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();

    const consoleErrors = [];
    const pageErrors = [];

    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err instanceof Error ? err.message : String(err));
    });

    fs.mkdirSync(OUT_DIR, { recursive: true });
    await page.goto(BASE_URL, { waitUntil: "domcontentloaded", timeout: 30000 });

    // Wait for real Devnet slot > 300,000,000
    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="live-slot-value"]');
        if (!el) return false;
        const digits = (el.textContent ?? "").replace(/[^0-9]/g, "");
        return digits.length > 0 && Number(digits) > 300_000_000;
      },
      { timeout: 25000 }
    );

    // Wait for live CoinGecko OHLC chart & spot price
    await page.waitForSelector('[data-testid="ohlc-range-chart"]', { timeout: 25000 });
    await page
      .waitForSelector('[data-testid="live-tx-list"] a[href*="solscan.io/tx/"]', {
        timeout: 20000,
      })
      .catch(() => {});

    await page.waitForTimeout(550);

    // Screenshot 1: SOL/USDC Vol-Matched +/-1sigma + 7d OHLC Range Band + 4 Risk Metric Cards
    await page.screenshot({ path: SHOTS.terminal, fullPage: false });

    // Screenshot 2: Switch to Payoff & IL Curve + Apply -25% Black-Swan Shock + Docked Wire Bytes Inspector
    await page.locator('[data-testid="chart-tab-payoff"]').click();
    await page.waitForSelector('[data-testid="payoff-il-chart"]', { timeout: 10000 });
    await page.locator('[data-testid="shock-pill--25"]').click();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="shock-readout-badge"]')?.textContent?.trim() === "-25%",
      { timeout: 10000 }
    );
    await page.locator('[data-testid="inspect-tx-bytes-btn"]').click();
    await page.waitForSelector('[data-testid="wire-tx-output"]', { timeout: 20000 });
    await page.waitForTimeout(450);

    await page.screenshot({ path: SHOTS.stress, fullPage: false });

    // Screenshot 3: Close Inspector, Activate Judge Burner, Anchor Risk Mandate & Verify Attestation + Solscan
    await page.locator('button[aria-label="Close inspector modal"]').click();
    await page.waitForTimeout(250);
    await page.locator('[data-testid="judge-burner-btn"]').click();
    await page.waitForSelector('[data-testid="burner-active-panel"]', { timeout: 15000 });
    await page.locator('[data-testid="anchor-mandate-btn"]').click();
    await page.waitForSelector('[data-testid="verified-mandate-card"]', { timeout: 25000 });
    await page
      .waitForFunction(
        () => !document.body.innerText.includes("Requesting 1.0 Devnet SOL"),
        { timeout: 12000 }
      )
      .catch(() => {});
    await page.waitForTimeout(500);

    await page.screenshot({ path: SHOTS.mandate, fullPage: false });

    const slotText = (await page.locator('[data-testid="live-slot-value"]').textContent()) ?? "";
    const slotValue = Number(slotText.replace(/[^0-9]/g, ""));
    const txLinksCount = await page
      .locator('[data-testid="live-tx-list"] a[href*="solscan.io/tx/"]')
      .count();

    if (!(slotValue > 300_000_000)) {
      throw new Error(`Expected live Devnet slot > 300,000,000, got ${slotValue}`);
    }
    if (consoleErrors.length !== 0) {
      throw new Error(`Console errors detected (${consoleErrors.length}):\n${consoleErrors.join("\n")}`);
    }
    if (pageErrors.length !== 0) {
      throw new Error(`Page errors detected (${pageErrors.length}):\n${pageErrors.join("\n")}`);
    }

    console.log("SCREENSHOT_CAPTURE_PASS");
    console.log(
      JSON.stringify(
        {
          viewport: "1440x900",
          liveSlot: slotValue,
          solscanReceiptLinks: txLinksCount,
          consoleErrorCount: consoleErrors.length,
          pageErrorCount: pageErrors.length,
          screenshots: SHOTS,
          liveQuantSummary: {
            pool: quantJson.selectedPool?.pair,
            spot: quantJson.selectedPool?.currentPrice,
            ohlcCandles: quantJson.ohlc7d?.length,
            sigmaAnnPct: quantJson.volatility?.sigmaAnnualizedPct,
            sigma7dPct: quantJson.volatility?.sigma7dPct,
            tier: quantJson.tier,
            cacheStatus: quantJson.cacheStatus,
          },
        },
        null,
        2
      )
    );
  } finally {
    if (browser) await browser.close();
    stopProcessTree(server);
  }
}

run().catch((err) => {
  console.error("SCREENSHOT_CAPTURE_FAIL:", err);
  process.exit(1);
});
