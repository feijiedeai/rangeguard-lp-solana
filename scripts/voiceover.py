#!/usr/bin/env python3
"""
RangeGuard Demo Video Voiceover Pipeline (edge-tts >= 7.4.0)

Synthesizes calm institutional quant narration using en-US-BrianMultilingualNeural
with strict spoken-script validation and exact ffprobe millisecond segment timing manifests.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import subprocess
import sys
from pathlib import Path
import edge_tts

DEFAULT_VOICE = "en-US-BrianMultilingualNeural"
DEFAULT_RATE = "+2%"

DEFAULT_SCENES = [
    {
        "id": "seg1",
        "title": "Concentrated Liquidity Risk Problem and RangeGuard Hero Reveal",
        "text": (
            "Concentrated liquidity on Solana multiplies capital efficiency, "
            "yet one sharp swing can erase weeks of fees via impermanent loss and inventory drift. "
            "Meet RangeGuard: an institutional Solana liquidity risk terminal powered by "
            "live Devnet telemetry and the CoinGecko API."
        ),
    },
    {
        "id": "seg2",
        "title": "Live CoinGecko OHLC Volatility Engine and Pool Switching",
        "text": (
            "On the left, RangeGuard streams real-time pricing and volume-to-market-cap turnover "
            "across Solana, Jupiter, Raydium, and Jito pools with ninety-second server caching "
            "and request deduplication. Switching pools loads seven-day four-hour CoinGecko candles, "
            "computes exact log-return annualized volatility, and calibrates our one-sigma range."
        ),
    },
    {
        "id": "seg3",
        "title": "Exact CLMM Payoff Curve, Black-Swan Shock and 7d Net LP PnL",
        "text": (
            "Now let's switch to the concentrated payoff and impermanent loss curve. "
            "Applying a minus twenty-five percent shock instantly solves exact concentrated liquidity math: "
            "the position shifts one hundred percent into Solana below the lower bound, and our seven-day "
            "Net L-P profit strip flips from net positive to impermanent loss exceeding fees, showing exact "
            "dollar divergence loss against market-implied fee yield and minimum breakeven A-P-R."
        ),
    },
    {
        "id": "seg4",
        "title": "Docked Solana Devnet Wire Transaction Inspector",
        "text": (
            "Before deploying capital, disciplined desks anchor risk limits on-chain. "
            "Inspect Transaction Bytes fetches a live Solana Devnet blockhash and compiles "
            "our three-instruction packet: compute unit limit, priority fee pricing, and a structured "
            "S-P-L Memo locking our bounds, volatility, and stressed impermanent loss."
        ),
    },
    {
        "id": "seg5",
        "title": "Instant Judge Burner, On-Chain Mandate Attestation and Solscan Audit",
        "text": (
            "To test without browser extensions, we activate Instant Judge Burner "
            "and click Anchor Risk Mandate on Solana. RangeGuard signs against the live blockhash, "
            "verifies the cryptographic proof, and pins the Verified Risk Mandate Attestation "
            "above live Devnet transactions with direct Solscan links. "
            "Exact math, real risk discipline. Thanks for watching RangeGuard."
        ),
    },
]

BASE58_HASH_RE = re.compile(r"\b[1-9A-HJ-NP-Za-km-z]{28,}\b")
ENV_VAR_RE = re.compile(r"\b[A-Z]{2,}_[A-Z0-9_]+\b")


def validate_spoken_script(scene_id: str, text: str) -> None:
    if "/" in text or "\\" in text:
        raise ValueError(f"Scene '{scene_id}' contains slash characters not suitable for TTS: {text}")
    if "_" in text:
        raise ValueError(f"Scene '{scene_id}' contains underscore characters not suitable for TTS: {text}")
    if ENV_VAR_RE.search(text):
        raise ValueError(f"Scene '{scene_id}' contains an env var identifier not suitable for TTS: {text}")
    if BASE58_HASH_RE.search(text):
        raise ValueError(f"Scene '{scene_id}' contains a raw Base58 hash not suitable for TTS: {text}")


def probe_duration_ms(audio_path: Path) -> int:
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        str(audio_path),
    ]
    raw = subprocess.check_output(cmd, text=True).strip()
    return int(round(float(raw) * 1000))


def detect_system_proxy() -> str | None:
    for key in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"):
        val = os.environ.get(key, "").strip()
        if val:
            return val if "://" in val else f"http://{val}"

    if sys.platform == "win32":
        try:
            import winreg

            with winreg.OpenKey(
                winreg.HKEY_CURRENT_USER,
                r"Software\Microsoft\Windows\CurrentVersion\Internet Settings",
            ) as key:
                enabled, _ = winreg.QueryValueEx(key, "ProxyEnable")
                if int(enabled) == 1:
                    server, _ = winreg.QueryValueEx(key, "ProxyServer")
                    server = str(server).strip()
                    if server:
                        if "=" in server:
                            parts = dict(
                                item.split("=", 1) for item in server.split(";") if "=" in item
                            )
                            server = parts.get("https") or parts.get("http") or server
                        return server if "://" in server else f"http://{server}"
        except OSError:
            return None

    return None


async def synthesize(text: str, output: Path, voice: str, rate: str) -> None:
    output.parent.mkdir(parents=True, exist_ok=True)
    proxy = detect_system_proxy()
    candidates = [proxy, None, proxy, None] if proxy else [None, None, None]
    last_error: Exception | None = None

    for attempt, candidate_proxy in enumerate(candidates, start=1):
        try:
            communicator = edge_tts.Communicate(
                text=text,
                voice=voice,
                rate=rate,
                proxy=candidate_proxy,
                connect_timeout=25,
                receive_timeout=60,
            )
            await communicator.save(str(output))
            return
        except Exception as exc:
            last_error = exc
            if attempt < len(candidates):
                await asyncio.sleep(1.5)
            continue

    raise RuntimeError(f"edge-tts synthesis failed: {repr(last_error)}")


async def generate_batch(
    scenes: list[dict[str, str]],
    output_dir: Path,
    voice: str,
    rate: str,
    pause_ms: int,
) -> dict[str, object]:
    output_dir.mkdir(parents=True, exist_ok=True)
    manifest_segments = []
    cursor_ms = 0

    for scene in scenes:
        scene_id = scene["id"]
        text = scene["text"].strip()
        validate_spoken_script(scene_id, text)

        mp3_path = output_dir / f"{scene_id}.mp3"
        await synthesize(text, mp3_path, voice, rate)
        duration_ms = probe_duration_ms(mp3_path)
        slot_ms = duration_ms + pause_ms

        manifest_segments.append(
            {
                "id": scene_id,
                "title": scene.get("title", scene_id),
                "file": str(mp3_path.resolve()),
                "durationMs": duration_ms,
                "pauseMs": pause_ms,
                "slotMs": slot_ms,
                "startMs": cursor_ms,
                "endMs": cursor_ms + slot_ms,
                "text": text,
            }
        )
        cursor_ms += slot_ms

    manifest = {
        "voice": voice,
        "rate": rate,
        "pauseMs": pause_ms,
        "totalDurationMs": cursor_ms,
        "segments": manifest_segments,
    }
    manifest_path = output_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate institutional quant narration via edge-tts")
    parser.add_argument("--batch", action="store_true", help="Generate segmented MP3s + manifest.json")
    parser.add_argument("--scenes-file", help="Optional custom JSON file listing scenes")
    parser.add_argument("--output-dir", default="artifacts/audio", help="Output directory for batch mode")
    parser.add_argument("--pause-ms", type=int, default=450, help="Inter-segment pause in milliseconds")
    parser.add_argument("--text", help="Single-clip narration text")
    parser.add_argument("--output", default="artifacts/demo-narration.mp3")
    parser.add_argument("--voice", default=DEFAULT_VOICE)
    parser.add_argument("--rate", default=DEFAULT_RATE)
    args = parser.parse_args()

    if args.batch:
        scenes = DEFAULT_SCENES
        if args.scenes_file:
            scenes = json.loads(Path(args.scenes_file).read_text(encoding="utf-8"))
        manifest = asyncio.run(
            generate_batch(scenes, Path(args.output_dir), args.voice, args.rate, args.pause_ms)
        )
        print(json.dumps(manifest, indent=2))
        return

    if not args.text:
        parser.error("Provide --batch or --text")

    validate_spoken_script("single", args.text)
    asyncio.run(synthesize(args.text, Path(args.output), args.voice, args.rate))
    duration_ms = probe_duration_ms(Path(args.output))
    print(f"Saved narration audio to {args.output} ({duration_ms} ms)")


if __name__ == "__main__":
    main()
