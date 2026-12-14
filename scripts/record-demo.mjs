import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";

const PROJECT_ROOT = process.cwd();
const PORT = Number(process.env.DEMO_PORT ?? 3055);
const BASE_URL = process.env.DEMO_URL ?? `http://127.0.0.1:${PORT}`;
const ARTIFACTS_DIR = path.resolve(PROJECT_ROOT, "artifacts");
const AUDIO_DIR = path.join(ARTIFACTS_DIR, "audio");
const RAW_VIDEO_DIR = path.join(ARTIFACTS_DIR, "raw-video");
const OUTPUT_MP4 = path.join(ARTIFACTS_DIR, "rangeguard-demo.mp4");
const PAUSE_MS = 450;

function resolveChromiumExecutable() {
  try {
    const defaultPath = chromium.executablePath();
    if (defaultPath && fs.existsSync(defaultPath)) return defaultPath;
  } catch {
    // Fallback to cached local ms-playwright Chromium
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
          if (fs.existsSync(candidate)) return candidate;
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
      // Booting
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for Next.js production server at ${url}`);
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

function generateSegmentedVoiceover() {
  console.log("[demo] Generating 5-scene en-US-BrianMultilingualNeural voiceover tracks...");
  const scriptPath = path.resolve(PROJECT_ROOT, "scripts", "voiceover.py");
  execFileSync(
    "python",
    [scriptPath, "--batch", "--output-dir", AUDIO_DIR, "--pause-ms", String(PAUSE_MS)],
    { cwd: PROJECT_ROOT, stdio: "inherit" }
  );
  const manifestPath = path.join(AUDIO_DIR, "manifest.json");
  return JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
}

function buildMasterAudioTrack(manifest) {
  const masterAudioPath = path.join(AUDIO_DIR, "narration-master.m4a");
  const pauseSec = (manifest.pauseMs / 1000).toFixed(3);
  const inputs = [];
  const filterParts = [];
  const concatInputs = [];

  manifest.segments.forEach((seg, idx) => {
    inputs.push("-i", seg.file);
    filterParts.push(
      `[${idx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad=pad_dur=${pauseSec}[a${idx}]`
    );
    concatInputs.push(`[a${idx}]`);
  });

  const filterComplex = `${filterParts.join(";")};${concatInputs.join("")}concat=n=${manifest.segments.length}:v=0:a=1,loudnorm=I=-16:TP=-1.5:LRA=11[aout]`;

  execFileSync(
    "ffmpeg",
    [
      "-y",
      ...inputs,
      "-filter_complex",
      filterComplex,
      "-map",
      "[aout]",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      masterAudioPath,
    ],
    { stdio: "pipe" }
  );

  const durationRaw = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      masterAudioPath,
    ],
    { encoding: "utf-8" }
  ).trim();

  return {
    masterAudioPath,
    masterAudioSec: Number(durationRaw),
  };
}

/**
 * Installs an amber-gold glowing smooth cursor + amber click ripple (visually distinct from BlinkSplit).
 */
async function installVisibleAmberCursor(page) {
  await page.evaluate(() => {
    if (document.getElementById("demo-cursor-root")) return;

    const style = document.createElement("style");
    style.id = "demo-cursor-style";
    style.textContent = `
      #demo-cursor-root {
        position: fixed;
        top: 0;
        left: 0;
        width: 28px;
        height: 28px;
        pointer-events: none;
        z-index: 2147483647;
        transform: translate3d(720px, 450px, 0);
        will-change: transform;
      }
      #demo-cursor-halo {
        position: absolute;
        top: -10px;
        left: -10px;
        width: 30px;
        height: 30px;
        border-radius: 9999px;
        background: radial-gradient(circle, rgba(245, 158, 11, 0.50) 0%, rgba(163, 230, 53, 0.18) 55%, transparent 74%);
        box-shadow: 0 0 20px rgba(245, 158, 11, 0.58);
      }
      #demo-cursor-svg {
        position: relative;
        width: 24px;
        height: 24px;
        filter: drop-shadow(0 2px 6px rgba(0, 0, 0, 0.9)) drop-shadow(0 0 8px rgba(245, 158, 11, 0.65));
      }
      .demo-click-ripple {
        position: fixed;
        width: 18px;
        height: 18px;
        margin-left: -9px;
        margin-top: -9px;
        border-radius: 9999px;
        border: 2.5px solid #F59E0B;
        background: rgba(245, 158, 11, 0.28);
        pointer-events: none;
        z-index: 2147483646;
        animation: demoRippleExpand 540ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
      }
      @keyframes demoRippleExpand {
        0% { transform: scale(0.45); opacity: 0.95; }
        100% { transform: scale(3.2); opacity: 0; }
      }
    `;
    document.head.appendChild(style);

    const root = document.createElement("div");
    root.id = "demo-cursor-root";
    root.innerHTML = `
      <div id="demo-cursor-halo"></div>
      <svg id="demo-cursor-svg" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M4.5 3.2L19.4 11.1L12.3 13.1L9.4 20.1L4.5 3.2Z" fill="#FEF3C7" stroke="#070A0F" stroke-width="1.6" stroke-linejoin="round"/>
      </svg>
    `;
    document.body.appendChild(root);

    window.__demoCursorPos = { x: 720, y: 450 };
    window.__demoSetCursor = (x, y) => {
      window.__demoCursorPos = { x, y };
      root.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    };
    window.__demoClickRipple = (x, y) => {
      const ring = document.createElement("div");
      ring.className = "demo-click-ripple";
      ring.style.left = `${x}px`;
      ring.style.top = `${y}px`;
      document.body.appendChild(ring);
      window.setTimeout(() => ring.remove(), 580);
    };
  });
}

async function moveCursorSmoothly(page, target, options = {}) {
  const { durationMs = 700, offsetX = 0, offsetY = 0, steps = 28 } = options;

  let endX;
  let endY;
  if (typeof target === "string") {
    const locator = page.locator(target).first();
    await locator.waitFor({ state: "visible", timeout: 15000 });
    const box = await locator.boundingBox();
    if (!box) throw new Error(`Could not resolve boundingBox for selector: ${target}`);
    endX = box.x + box.width / 2 + offsetX;
    endY = box.y + box.height / 2 + offsetY;
  } else {
    endX = target.x + offsetX;
    endY = target.y + offsetY;
  }

  const start = await page.evaluate(() => window.__demoCursorPos ?? { x: 720, y: 450 });
  const dx = endX - start.x;
  const dy = endY - start.y;
  const dist = Math.hypot(dx, dy);
  const arcSign = dx >= 0 ? -1 : 1;
  const arcLift = Math.min(44, dist * 0.12) * arcSign;
  const ctrlX = (start.x + endX) / 2 + (-dy / (dist || 1)) * arcLift;
  const ctrlY = (start.y + endY) / 2 + (dx / (dist || 1)) * arcLift;

  const stepDelay = Math.max(8, Math.round(durationMs / steps));
  for (let i = 1; i <= steps; i++) {
    const rawT = i / steps;
    const t = rawT < 0.5 ? 4 * rawT * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 3) / 2;
    const inv = 1 - t;
    const x = inv * inv * start.x + 2 * inv * t * ctrlX + t * t * endX;
    const y = inv * inv * start.y + 2 * inv * t * ctrlY + t * t * endY;

    await page.mouse.move(x, y);
    await page.evaluate(([cx, cy]) => window.__demoSetCursor?.(cx, cy), [x, y]);
    await page.waitForTimeout(stepDelay);
  }

  return { x: endX, y: endY };
}

async function smoothClick(page, selector, options = {}) {
  const pos = await moveCursorSmoothly(page, selector, options);
  await page.evaluate(([cx, cy]) => window.__demoClickRipple?.(cx, cy), [pos.x, pos.y]);
  await page.mouse.click(pos.x, pos.y);
  await page.waitForTimeout(200);
  return pos;
}

function probeMediaStreams(mp4Path) {
  const raw = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "stream=codec_type,codec_name,width,height,duration:format=duration,size",
      "-of",
      "json",
      mp4Path,
    ],
    { encoding: "utf-8" }
  );
  const parsed = JSON.parse(raw);
  const videoStream = parsed.streams.find((s) => s.codec_type === "video");
  const audioStream = parsed.streams.find((s) => s.codec_type === "audio");
  const videoDurationSec = Number(videoStream?.duration ?? parsed.format?.duration ?? 0);
  const audioDurationSec = Number(audioStream?.duration ?? parsed.format?.duration ?? 0);
  const driftSec = Number(Math.abs(videoDurationSec - audioDurationSec).toFixed(4));

  return {
    formatDurationSec: Number(Number(parsed.format?.duration ?? 0).toFixed(4)),
    sizeBytes: Number(parsed.format?.size ?? 0),
    video: {
      codec: videoStream?.codec_name,
      width: videoStream?.width,
      height: videoStream?.height,
      durationSec: Number(videoDurationSec.toFixed(4)),
    },
    audio: {
      codec: audioStream?.codec_name,
      durationSec: Number(audioDurationSec.toFixed(4)),
    },
    avDriftSec: driftSec,
  };
}

async function run() {
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
  fs.rmSync(RAW_VIDEO_DIR, { recursive: true, force: true });
  fs.mkdirSync(RAW_VIDEO_DIR, { recursive: true });

  let server = null;
  let browser = null;

  try {
    // 1. Synthesize 5-scene en-US-BrianMultilingualNeural voiceover & -16 LUFS master track
    const manifest = generateSegmentedVoiceover();
    const { masterAudioPath, masterAudioSec } = buildMasterAudioTrack(manifest);
    console.log(
      `[demo] Master narration ready: ${masterAudioSec.toFixed(3)}s (${manifest.segments.length} scenes, voice=${manifest.voice})`
    );

    if (masterAudioSec < 90 || masterAudioSec > 112) {
      throw new Error(
        `Master narration duration ${masterAudioSec.toFixed(2)}s outside 90s–112s target window.`
      );
    }

    // 2. Boot production server & pre-warm 90s CoinGecko SWR caches for smooth pool switching
    if (!process.env.DEMO_URL) {
      server = startProductionServer();
      await waitForServerReady(BASE_URL, 40000);
    }

    await fetch(`${BASE_URL}/api/coingecko/quant?pool=solana`).catch(() => null);
    await new Promise((r) => setTimeout(r, 350));
    await fetch(`${BASE_URL}/api/coingecko/quant?pool=jupiter-exchange-solana`).catch(() => null);
    await new Promise((r) => setTimeout(r, 350));
    await fetch(`${BASE_URL}/api/coingecko/quant?pool=raydium`).catch(() => null);

    const executablePath = resolveChromiumExecutable();
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
    });

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
      recordVideo: {
        dir: RAW_VIDEO_DIR,
        size: { width: 1440, height: 900 },
      },
    });

    const page = await context.newPage();
    const recordStartWallMs = Date.now();
    const consoleErrors = [];
    const pageErrors = [];

    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err instanceof Error ? err.message : String(err));
    });

    await page.goto(BASE_URL, { waitUntil: "domcontentloaded", timeout: 30000 });

    // Wait for live Devnet Slot + live CoinGecko OHLC chart + live Solscan feed before t=0
    await page.waitForFunction(
      () => {
        const slotEl = document.querySelector('[data-testid="live-slot-value"]');
        const chartEl = document.querySelector('[data-testid="ohlc-range-chart"]');
        if (!slotEl || !chartEl) return false;
        const digits = (slotEl.textContent ?? "").replace(/[^0-9]/g, "");
        return digits.length > 0 && Number(digits) > 300_000_000;
      },
      { timeout: 25000 }
    );

    await page
      .waitForSelector('[data-testid="live-tx-list"] a[href*="solscan.io/tx/"]', {
        timeout: 20000,
      })
      .catch(() => {});

    await installVisibleAmberCursor(page);

    const timelineOriginMs = Date.now();
    const trimStartSec = Math.max(0, (timelineOriginMs - recordStartWallMs) / 1000);

    const waitUntilOffsetMs = async (offsetMs) => {
      const remaining = timelineOriginMs + offsetMs - Date.now();
      if (remaining > 0) {
        await page.waitForTimeout(remaining);
      }
    };

    const [seg1, seg2, seg3, seg4, seg5] = manifest.segments;

    // ── SCENE 1: Hero Reveal, Devnet Telemetry & CoinGecko Attribution ─────
    console.log(`[demo] Scene 1 (${seg1.startMs}ms -> ${seg1.endMs}ms)`);
    await moveCursorSmoothly(page, '[data-testid="active-pair-hero"]', { durationMs: 750 });
    await page.waitForTimeout(950);
    await moveCursorSmoothly(page, '[data-testid="ohlc-range-chart"]', { durationMs: 800 });
    await page.waitForTimeout(1050);
    await moveCursorSmoothly(page, '[data-testid="live-slot-value"]', { durationMs: 750 });
    await page.waitForTimeout(900);
    await moveCursorSmoothly(page, '[data-testid="rpc-latency-value"]', { durationMs: 600 });
    await page.waitForTimeout(850);
    await moveCursorSmoothly(page, '[data-testid="coingecko-attribution-badge"]', { durationMs: 750 });
    await page.waitForTimeout(1000);
    await moveCursorSmoothly(page, '[data-testid="quant-cache-pill"]', { durationMs: 700 });
    await waitUntilOffsetMs(seg1.endMs);

    // ── SCENE 2: Pool Switching, 7d OHLC Volatility & Vol-Matched ±1σ Preset ──
    console.log(`[demo] Scene 2 (${seg2.startMs}ms -> ${seg2.endMs}ms)`);
    await smoothClick(page, '[data-testid="pool-card-jupiter-exchange-solana"]', { durationMs: 650 });
    await page.waitForTimeout(1200);
    await moveCursorSmoothly(page, '[data-testid="metric-volatility"]', { durationMs: 700 });
    await page.waitForTimeout(1100);
    await smoothClick(page, '[data-testid="pool-card-raydium"]', { durationMs: 650 });
    await page.waitForTimeout(1150);
    await smoothClick(page, '[data-testid="pool-card-solana"]', { durationMs: 650 });
    await page.waitForTimeout(950);
    await smoothClick(page, '[data-testid="preset-tight"]', { durationMs: 650 });
    await page.waitForTimeout(900);
    await smoothClick(page, '[data-testid="preset-vol_matched"]', { durationMs: 650 });
    await page.waitForTimeout(950);
    await moveCursorSmoothly(page, '[data-testid="ohlc-range-chart"]', { durationMs: 750 });
    await waitUntilOffsetMs(seg2.endMs);

    // ── SCENE 3: CLMM Payoff & IL Curve + Black-Swan -25% Price Shock + 7d Net LP PnL ──
    console.log(`[demo] Scene 3 (${seg3.startMs}ms -> ${seg3.endMs}ms)`);
    await smoothClick(page, '[data-testid="chart-tab-payoff"]', { durationMs: 650 });
    await page.waitForSelector('[data-testid="payoff-il-chart"]', { timeout: 10000 });
    await page.waitForTimeout(750);
    await moveCursorSmoothly(page, '[data-testid="net-pnl-summary"]', { durationMs: 650 });
    await page.waitForTimeout(850);
    await smoothClick(page, '[data-testid="shock-pill--25"]', { durationMs: 650 });
    await page.waitForTimeout(1100);
    await moveCursorSmoothly(page, '[data-testid="payoff-il-chart"]', { durationMs: 700 });
    await page.waitForTimeout(1000);
    await smoothClick(page, '[data-testid="fee-scenario-high_vol"]', { durationMs: 650 });
    await page.waitForTimeout(950);
    await smoothClick(page, '[data-testid="fee-scenario-market"]', { durationMs: 600 });
    await page.waitForTimeout(850);
    await moveCursorSmoothly(page, '[data-testid="net-pnl-verdict"]', { durationMs: 650 });
    await page.waitForTimeout(950);
    await moveCursorSmoothly(page, '[data-testid="metric-oor-apr"]', { durationMs: 650 });
    await waitUntilOffsetMs(seg3.endMs);

    // ── SCENE 4: Docked Solana Devnet Wire Transaction Inspector ───────────
    console.log(`[demo] Scene 4 (${seg4.startMs}ms -> ${seg4.endMs}ms)`);
    await smoothClick(page, '[data-testid="inspect-tx-bytes-btn"]', { durationMs: 700 });
    await page.waitForSelector('[data-testid="wire-tx-output"]', { timeout: 20000 });
    await page.waitForTimeout(1000);
    await moveCursorSmoothly(page, '[data-testid="wire-tx-output"]', {
      durationMs: 750,
      offsetY: -120,
    });
    await page.waitForTimeout(1200);
    await moveCursorSmoothly(page, '[data-testid="wire-tx-output"]', {
      durationMs: 800,
      offsetY: 30,
    });
    await page.waitForTimeout(1250);
    await moveCursorSmoothly(page, '[data-testid="wire-tx-output"]', {
      durationMs: 800,
      offsetY: 145,
    });
    await waitUntilOffsetMs(seg4.endMs);

    // ── SCENE 5: Judge Burner, Anchor Risk Mandate & Solscan Audit Outro ───
    console.log(`[demo] Scene 5 (${seg5.startMs}ms -> ${seg5.endMs}ms)`);
    await smoothClick(page, 'button[aria-label="Close inspector modal"]', { durationMs: 600 });
    await page.waitForTimeout(550);
    await smoothClick(page, '[data-testid="judge-burner-btn"]', { durationMs: 700 });
    await page.waitForSelector('[data-testid="burner-active-panel"]', { timeout: 15000 });
    await page.waitForTimeout(800);
    await smoothClick(page, '[data-testid="anchor-mandate-btn"]', { durationMs: 700 });
    await page.waitForSelector('[data-testid="verified-mandate-card"]', { timeout: 25000 });
    await page.waitForTimeout(1050);
    await moveCursorSmoothly(page, '[data-testid="verified-mandate-card"]', { durationMs: 750 });
    await page.waitForTimeout(1250);
    const txLinks = page.locator('[data-testid="live-tx-list"] a[href*="solscan.io/tx/"]');
    if ((await txLinks.count()) > 0) {
      await moveCursorSmoothly(page, '[data-testid="live-tx-list"] a[href*="solscan.io/tx/"]', {
        durationMs: 750,
      });
      await page.waitForTimeout(1150);
    }
    await moveCursorSmoothly(page, '[data-testid="payoff-il-chart"]', { durationMs: 800 });
    await waitUntilOffsetMs(seg5.endMs);

    // Extra tail frames so FFmpeg trim never runs short
    await page.waitForTimeout(1200);

    const videoObj = page.video();
    await page.close();
    const rawWebmPath = path.join(RAW_VIDEO_DIR, "capture.webm");
    await videoObj.saveAs(rawWebmPath);
    await context.close();

    if (!fs.existsSync(rawWebmPath) || fs.statSync(rawWebmPath).size === 0) {
      throw new Error(`Recorded WebM video missing or empty at ${rawWebmPath}`);
    }

    if (consoleErrors.length !== 0 || pageErrors.length !== 0) {
      throw new Error(
        `Runtime errors detected during demo recording: consoleErrors=${consoleErrors.length}, pageErrors=${pageErrors.length}\n${consoleErrors.join("\n")}\n${pageErrors.join("\n")}`
      );
    }

    // 4. Mux trimmed 1440x900 H.264 30fps video + exact master AAC narration
    console.log(
      `[demo] Muxing H.264 + AAC into ${OUTPUT_MP4} (trimStart=${trimStartSec.toFixed(3)}s, duration=${masterAudioSec.toFixed(3)}s)...`
    );
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-ss",
        trimStartSec.toFixed(3),
        "-i",
        rawWebmPath,
        "-i",
        masterAudioPath,
        "-vf",
        "tpad=stop_mode=clone:stop_duration=2,fps=30",
        "-t",
        masterAudioSec.toFixed(3),
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        "19",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-ar",
        "48000",
        "-movflags",
        "+faststart",
        OUTPUT_MP4,
      ],
      { stdio: "pipe" }
    );

    const probe = probeMediaStreams(OUTPUT_MP4);
    if (probe.avDriftSec >= 0.3) {
      throw new Error(
        `A/V drift exceeded 0.3s threshold: video=${probe.video.durationSec}s, audio=${probe.audio.durationSec}s, drift=${probe.avDriftSec}s`
      );
    }

    console.log("DEMO_PIPELINE_VERIFICATION_PASS");
    console.log(
      JSON.stringify(
        {
          outputPath: OUTPUT_MP4,
          voice: manifest.voice,
          consoleErrorCount: consoleErrors.length,
          pageErrorCount: pageErrors.length,
          segments: manifest.segments.map((s) => ({
            id: s.id,
            title: s.title,
            audioDurationMs: s.durationMs,
            slotDurationMs: s.slotMs,
            startMs: s.startMs,
            endMs: s.endMs,
          })),
          ffprobe: probe,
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
  console.error("DEMO_PIPELINE_VERIFICATION_FAIL:", err);
  process.exit(1);
});
