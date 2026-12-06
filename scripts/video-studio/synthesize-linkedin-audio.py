#!/usr/bin/env python3
"""
LinkedIn & GitHub Intro Trailer Audio, Timeline, SRT & WebVTT Generator
for Heterogeneous Multi-Model Routing on Azure.

Synthesizes crisp neural voiceover stems via edge-tts, captures exact
word-boundary timestamps for kinetic typography and burned-in mobile captions,
mixes a clean 48 kHz stereo keynote score with lookahead sidechain ducking
and scene transition SFX, and writes:
  - cache/linkedin-video-build/master_audio.wav
  - cache/linkedin-video-build/timeline.json
  - docs/public/video/heterogeneous-model-routing-intro.srt
  - docs/public/video/heterogeneous-model-routing-intro.vtt
"""

from __future__ import annotations

import asyncio
import json
import math
import os
import re
import shutil
import subprocess
import sys
import wave
from pathlib import Path

import edge_tts
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
BUILD_DIR = ROOT / "cache" / "linkedin-video-build"
PUBLIC_VIDEO_DIR = ROOT / "docs" / "public" / "video"

SAMPLE_RATE = 48_000
VOICE_NAME = os.environ.get("LINKEDIN_VIDEO_VOICE", "en-US-BrianMultilingualNeural")
VOICE_RATE = "+8%"
VOICE_PITCH = "+0Hz"

STUDIO_VOCAL_CHAIN = (
    "highpass=f=80,"
    "equalizer=f=135:t=q:w=1.15:g=2.8,"
    "equalizer=f=310:t=q:w=1.50:g=-2.6,"
    "equalizer=f=3350:t=q:w=1.20:g=2.6,"
    "equalizer=f=8200:t=q:w=0.95:g=2.0,"
    "acompressor=threshold=-20dB:ratio=2.8:attack=10:release=160:makeup=3.4dB"
)

SCENES = [
    {
        "id": "01-trap",
        "chapter": "01 · Why Single-Model Gateways Break",
        "shortLabel": "01 · The Trap",
        "kicker": "AZURE APIM + MICROSOFT FOUNDRY · MULTI-MODEL REALITY",
        "title": "No Single Model Fits All — Yet Naive Gateways Break at Frontier Scale.",
        "narration": (
            "No single LLM fits every enterprise prompt. "
            "Production AI systems mix nano routers, PTU workhorses, Responses-only frontier models like GPT-6.2 Sol, "
            "and legacy deployments across regions. "
            "Naive gateways break fast—tripping sibling models on four-twenty-nine bursts, "
            "failing GPT-5.6 PTU cache breakpoints, or breaking failover on stateful threads."
        ),
    },
    {
        "id": "02-architecture",
        "chapter": "02 · One Spec, Three Regions, Eight Models",
        "shortLabel": "02 · Architecture",
        "kicker": "SPEC-DRIVEN AI GATEWAY · ZERO UPSTREAM API KEYS",
        "title": "Heterogeneous Multi-Model Routing in One Declarative Gateway",
        "narration": (
            "Heterogeneous Multi-Model Routing on Azure turns one declarative routes dot JSON file "
            "into verified APIM policy XML, OpenAPI three, and keyless Managed Identity Bicep—"
            "covering eight models, six serving accounts across three regions, "
            "classic Azure OpenAI alongside modern Foundry AI Services, and zero upstream API keys."
        ),
    },
    {
        "id": "03-simulator",
        "chapter": "03 · Live Browser Route & Failover Simulator",
        "shortLabel": "03 · Live Sim",
        "kicker": "LIVE PRODUCT PROOF · ZERO-TELEMETRY ROUTE SIMULATOR",
        "title": "Trace Capability Guards, SKU Cache Rewrites & 429 Failover Live",
        "narration": (
            "Inside the zero-telemetry browser simulator, trace every request path live. "
            "On GPT-5.6 Terra, attempt one strips unsupported cache breakpoints on PTU, "
            "and four-twenty-nine spillover restores them intact on Standard PAYG. "
            "On GPT-6.2 Sol, invalid Chat Completions and stateful threads are blocked at the edge—"
            "while priority pools fail over cleanly across accounts on Retry-After."
        ),
    },
    {
        "id": "04-local-lab",
        "chapter": "04 · Zero-Spend Local Lab & Keyless Bicep",
        "shortLabel": "04 · Local Lab",
        "kicker": "TEST BEFORE DEPLOY · 48 AUTOMATED TESTS + COMPILED BICEP",
        "title": "Verify Every Failover Path Locally Before Spending a Dollar in Azure",
        "narration": (
            "Verify every failover path offline with zero Azure credentials or cloud cost. "
            "One command checks policy drift against routes dot JSON, "
            "runs forty Python unit and loopback SSE tests, "
            "validates eight mocked deployment preflight checks, "
            "and compiles keyless Managed Identity Bicep before you ever run what-if."
        ),
    },
    {
        "id": "05-cta",
        "chapter": "05 · Open Source · Run Locally Today",
        "shortLabel": "05 · Try It Live",
        "kicker": "OPEN SOURCE · MIT & CC BY 4.0 · ZERO TELEMETRY",
        "title": "Declare Once. Simulate Locally. Fail Over Cleanly.",
        "narration": (
            "Open-source under MIT and CC BY four-point-zero, with zero telemetry. "
            "Run the local failover lab in ten seconds, inspect the generated APIM policy, "
            "and star the repo on GitHub today."
        ),
    },
]

CAPTION_REPLACEMENTS = [
    (r"\bfour-twenty-nine\b", "429"),
    (r"\broutes dot JSON\b", "routes.json"),
    (r"\bOpenAPI three\b", "OpenAPI 3.0.3"),
    (r"\bfour-point-zero\b", "4.0"),
    (r"\beight models\b", "8 models"),
    (r"\bsix serving accounts\b", "6 serving accounts"),
    (r"\bthree regions\b", "3 regions"),
    (r"\bforty Python\b", "40 Python"),
    (r"\beight mocked\b", "8 mocked"),
    (r"\bten seconds\b", "10 seconds"),
]


def find_ffmpeg() -> str:
    env_bin = os.environ.get("FFMPEG_PATH")
    if env_bin and Path(env_bin).exists():
        return env_bin
    which_bin = shutil.which("ffmpeg")
    if which_bin:
        return which_bin
    local_app_data = os.environ.get("LOCALAPPDATA", "")
    if local_app_data:
        base = Path(local_app_data)
        candidates = list(base.glob("uv/cache/**/imageio_ffmpeg/binaries/ffmpeg*.exe")) + list(
            base.glob("ms-playwright/ffmpeg-*/ffmpeg*.exe")
        )
        candidates.sort(key=lambda p: ("imageio_ffmpeg" not in str(p), str(p)))
        if candidates:
            return str(candidates[0])
    raise RuntimeError("FFmpeg executable not found. Set FFMPEG_PATH or install ffmpeg.")


def polish_caption_text(text: str) -> str:
    out = text
    for pat, repl in CAPTION_REPLACEMENTS:
        out = re.sub(pat, repl, out, flags=re.IGNORECASE)
    return out


async def synthesize_stem(scene: dict, mp3_path: Path) -> list[dict]:
    meta_path = mp3_path.with_suffix(".words.json")
    if mp3_path.exists() and mp3_path.stat().st_size > 1024 and meta_path.exists():
        cached = json.loads(meta_path.read_text(encoding="utf-8"))
        if (
            cached.get("narration") == scene["narration"]
            and cached.get("voice") == VOICE_NAME
            and cached.get("rate") == VOICE_RATE
            and cached.get("pitch") == VOICE_PITCH
        ):
            return cached["words"]

    last_err: Exception | None = None
    for attempt in range(4):
        try:
            comm = edge_tts.Communicate(
                scene["narration"],
                VOICE_NAME,
                rate=VOICE_RATE,
                pitch=VOICE_PITCH,
                boundary="WordBoundary",
            )
            words: list[dict] = []
            with open(mp3_path, "wb") as f:
                async for chunk in comm.stream():
                    if chunk["type"] == "audio":
                        f.write(chunk["data"])
                    elif chunk["type"] == "WordBoundary":
                        words.append(
                            {
                                "text": chunk["text"],
                                "offset": chunk["offset"] / 10_000_000.0,
                                "duration": chunk["duration"] / 10_000_000.0,
                            }
                        )
            meta_path.write_text(
                json.dumps(
                    {
                        "narration": scene["narration"],
                        "voice": VOICE_NAME,
                        "rate": VOICE_RATE,
                        "pitch": VOICE_PITCH,
                        "words": words,
                    }
                ),
                encoding="utf-8",
            )
            await asyncio.sleep(0.3)
            return words
        except Exception as err:
            last_err = err
            await asyncio.sleep(1.2 * (attempt + 1))
    raise RuntimeError(f"Failed to synthesize {scene['id']}: {last_err}")


def decode_and_master_vocal_stem(ffmpeg_bin: str, mp3_path: Path, wav_path: Path) -> np.ndarray:
    subprocess.run(
        [
            ffmpeg_bin, "-y", "-loglevel", "error", "-i", str(mp3_path),
            "-af", STUDIO_VOCAL_CHAIN, "-ac", "2", "-ar", str(SAMPLE_RATE),
            "-sample_fmt", "s16", str(wav_path),
        ],
        check=True,
    )
    with wave.open(str(wav_path), "rb") as wf:
        raw = wf.readframes(wf.getnframes())
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32).reshape(-1, 2) / 32768.0


def trim_silence_stereo(stereo: np.ndarray, threshold: float = 0.004) -> tuple[np.ndarray, float]:
    mono_abs = np.max(np.abs(stereo), axis=1)
    idx = np.where(mono_abs > threshold)[0]
    if len(idx) == 0:
        return stereo, 0.0
    pad_head = int(0.025 * SAMPLE_RATE)
    pad_tail = int(0.07 * SAMPLE_RATE)
    start = max(0, int(idx[0]) - pad_head)
    end = min(len(stereo), int(idx[-1]) + pad_tail)
    return stereo[start:end], start / SAMPLE_RATE


def format_ts(seconds: float, sep: str) -> str:
    ms_total = max(0, int(round(seconds * 1000)))
    hh = ms_total // 3_600_000
    rem = ms_total % 3_600_000
    mm = rem // 60_000
    rem = rem % 60_000
    ss = rem // 1000
    ms = rem % 1000
    return f"{hh:02d}:{mm:02d}:{ss:02d}{sep}{ms:03d}"


def build_mobile_caption_cues(narration: str, words: list[dict], voice_start: float, voice_end: float) -> list[dict]:
    polished = polish_caption_text(narration)
    raw_clauses = re.split(r"(?<=[.!?;:])\s+|(?<=—)\s*|(?<=,)\s+", polished)
    clauses: list[str] = []
    buf = ""
    for part in raw_clauses:
        part = part.strip()
        if not part:
            continue
        candidate = f"{buf} {part}".strip() if buf else part
        if buf and len(candidate.split()) > 10:
            clauses.append(buf)
            buf = part
        else:
            buf = candidate
        if buf.endswith((".", "!", "?", ";", ":", "—")) and len(buf.split()) >= 5:
            clauses.append(buf)
            buf = ""
    if buf:
        if clauses and len(buf.split()) < 3:
            clauses[-1] = f"{clauses[-1]} {buf}"
        else:
            clauses.append(buf)

    final_clauses: list[str] = []
    for cl in clauses:
        tokens = cl.split()
        if len(tokens) > 11:
            mid = len(tokens) // 2
            final_clauses.append(" ".join(tokens[:mid]))
            final_clauses.append(" ".join(tokens[mid:]))
        else:
            final_clauses.append(cl)
    clauses = final_clauses

    if not words:
        dur = max(0.5, voice_end - voice_start)
        step = dur / max(1, len(clauses))
        return [
            {"start": round(voice_start + i * step, 3), "end": round(voice_start + (i + 1) * step, 3), "text": cl}
            for i, cl in enumerate(clauses)
        ]

    total_chars = sum(max(1, len(c)) for c in clauses)
    cues: list[dict] = []
    w_idx = 0
    n_words = len(words)
    acc_chars = 0
    for i, cl in enumerate(clauses):
        start_w = min(w_idx, n_words - 1)
        acc_chars += max(1, len(cl))
        target_w = round((acc_chars / total_chars) * n_words) - 1
        end_w = min(n_words - 1, max(start_w, target_w))
        if i == len(clauses) - 1:
            end_w = n_words - 1
        c_start = words[start_w]["start"]
        c_end = words[end_w]["end"] + 0.08
        cues.append(
            {
                "start": round(max(voice_start, c_start), 3),
                "end": round(min(voice_end + 0.16, c_end), 3),
                "text": cl,
            }
        )
        w_idx = end_w + 1

    for i in range(len(cues) - 1):
        if cues[i]["end"] > cues[i + 1]["start"]:
            cues[i]["end"] = cues[i + 1]["start"]
    return cues


def synthesize_trailer_score(total_samples: int, voice_stereo: np.ndarray, scene_records: list[dict]) -> np.ndarray:
    rng = np.random.default_rng(202612)
    t = np.arange(total_samples, dtype=np.float32) / SAMPLE_RATE
    left = np.zeros(total_samples, dtype=np.float32)
    right = np.zeros(total_samples, dtype=np.float32)

    bass_roots = [73.42, 65.41, 55.00, 61.74]
    air_notes = [(587.33, 880.00), (523.25, 783.99), (440.00, 659.25), (493.88, 739.99)]
    bar_sec = 3.84
    xfade = 0.85
    n_bars = int(math.ceil((total_samples / SAMPLE_RATE) / bar_sec)) + 1

    for b in range(n_bars):
        c_start = b * bar_sec - (xfade if b > 0 else 0.0)
        c_end = (b + 1) * bar_sec
        s_i = max(0, int(c_start * SAMPLE_RATE))
        e_i = min(total_samples, int(c_end * SAMPLE_RATE))
        if e_i <= s_i:
            continue
        seg_len = e_i - s_i
        st = t[s_i:e_i]
        env = np.ones(seg_len, dtype=np.float32)
        fn = min(seg_len // 2, int(xfade * SAMPLE_RATE))
        if b > 0 and fn > 0:
            env[:fn] = 0.5 * (1.0 - np.cos(np.linspace(0.0, math.pi, fn, dtype=np.float32)))
        if fn > 0:
            env[-fn:] *= 0.5 * (1.0 + np.cos(np.linspace(0.0, math.pi, fn, dtype=np.float32)))

        f_sub = bass_roots[b % len(bass_roots)]
        f_air1, f_air2 = air_notes[b % len(air_notes)]
        sub = 0.44 * np.sin(2.0 * math.pi * f_sub * st) + 0.14 * np.sin(2.0 * math.pi * (f_sub * 2.0) * st)
        air_l = 0.075 * np.sin(2.0 * math.pi * (f_air1 * 0.9985) * st) + 0.045 * np.sin(2.0 * math.pi * (f_air2 * 1.0015) * st)
        air_r = 0.075 * np.sin(2.0 * math.pi * (f_air1 * 1.0015) * st) + 0.045 * np.sin(2.0 * math.pi * (f_air2 * 0.9985) * st)
        left[s_i:e_i] += (sub + air_l) * env
        right[s_i:e_i] += (sub + air_r) * env

    beat_sec = 0.48
    n_beats = int((total_samples / SAMPLE_RATE) / beat_sec)
    for bi in range(1, max(1, n_beats - 6)):
        bp = int(bi * beat_sec * SAMPLE_RATE)
        blen = min(int(0.20 * SAMPLE_RATE), total_samples - bp)
        if blen <= 0:
            continue
        bt = np.arange(blen, dtype=np.float32) / SAMPLE_RATE
        f_glide = 48.0 + 54.0 * np.exp(-bt * 40.0)
        phase = 2.0 * math.pi * np.cumsum(f_glide) / SAMPLE_RATE
        kick = 0.28 * np.sin(phase) * np.exp(-bt * 16.5)
        left[bp : bp + blen] += kick
        right[bp : bp + blen] += kick

        if bi % 2 == 1:
            hlen = min(int(0.032 * SAMPLE_RATE), total_samples - bp)
            ht = np.arange(hlen, dtype=np.float32) / SAMPLE_RATE
            tick = 0.042 * np.sin(2.0 * math.pi * 6800.0 * ht) * np.exp(-ht * 135.0)
            left[bp : bp + hlen] += tick * 0.85
            right[bp : bp + hlen] += tick * 1.15

    music_peak = float(max(np.max(np.abs(left)), np.max(np.abs(right)), 1e-6))
    left /= music_peak
    right /= music_peak

    def fast_moving_avg(arr: np.ndarray, win: int) -> np.ndarray:
        if win <= 1:
            return arr
        csum = np.cumsum(np.insert(arr.astype(np.float64), 0, 0.0))
        pad_l = win // 2
        pad_r = win - 1 - pad_l
        idx_hi = np.minimum(len(arr), np.arange(len(arr)) + pad_r + 1)
        idx_lo = np.maximum(0, np.arange(len(arr)) - pad_l)
        return ((csum[idx_hi] - csum[idx_lo]) / np.maximum(1, idx_hi - idx_lo)).astype(np.float32)

    voice_mono_env = np.max(np.abs(voice_stereo), axis=1)
    smooth1 = fast_moving_avg(voice_mono_env, int(0.10 * SAMPLE_RATE))
    speaking = np.clip(smooth1 / 0.025, 0.0, 1.0)
    speaking = fast_moving_avg(speaking, int(0.24 * SAMPLE_RATE))

    bed_gain = 0.12 - 0.088 * speaking
    in_n = min(total_samples, int(0.45 * SAMPLE_RATE))
    out_n = min(total_samples, int(1.8 * SAMPLE_RATE))
    bed_gain[:in_n] *= np.linspace(0.0, 1.0, in_n, dtype=np.float32)
    bed_gain[-out_n:] *= np.linspace(1.0, 0.0, out_n, dtype=np.float32) ** 1.5

    sfx_l = np.zeros(total_samples, dtype=np.float32)
    sfx_r = np.zeros(total_samples, dtype=np.float32)

    for idx, sc in enumerate(scene_records):
        b_time = sc["start"]
        if idx in (0, 1, 2, len(scene_records) - 1):
            dp = int(max(0.0, b_time + 0.01) * SAMPLE_RATE)
            dlen = min(int(1.05 * SAMPLE_RATE), total_samples - dp)
            if dlen > 0:
                dt = np.arange(dlen, dtype=np.float32) / SAMPLE_RATE
                df = 38.0 + 62.0 * np.exp(-dt * 6.0)
                dphase = 2.0 * math.pi * np.cumsum(df) / SAMPLE_RATE
                drop = 0.16 * np.sin(dphase) * np.exp(-dt * 3.0) * (1.0 - np.exp(-dt * 90.0))
                sfx_l[dp : dp + dlen] += drop
                sfx_r[dp : dp + dlen] += drop

        if idx > 0:
            wp = int(max(0.0, b_time - 0.22) * SAMPLE_RATE)
            wlen = min(int(0.50 * SAMPLE_RATE), total_samples - wp)
            if wlen > 0:
                wt = np.arange(wlen, dtype=np.float32) / SAMPLE_RATE
                bell_env = np.sin(math.pi * (wt / (wlen / SAMPLE_RATE))) ** 2.0
                noise = rng.standard_normal(wlen).astype(np.float32)
                noise = np.convolve(noise, np.ones(12, dtype=np.float32) / 12.0, mode="same")
                pan = np.linspace(0.18, 0.82, wlen, dtype=np.float32)
                sfx_l[wp : wp + wlen] += noise * bell_env * (1.0 - pan) * 0.06
                sfx_r[wp : wp + wlen] += noise * bell_env * pan * 0.06

            cp = int(max(0.0, b_time) * SAMPLE_RATE)
            clen = min(int(0.95 * SAMPLE_RATE), total_samples - cp)
            if clen > 0:
                ct = np.arange(clen, dtype=np.float32) / SAMPLE_RATE
                c_env = np.exp(-ct * 4.5) * (1.0 - np.exp(-ct * 150.0))
                chime = 0.045 * np.sin(2.0 * math.pi * 587.33 * ct) + 0.032 * np.sin(2.0 * math.pi * 880.0 * ct)
                sfx_l[cp : cp + clen] += chime * c_env * 1.05
                sfx_r[cp : cp + clen] += chime * c_env * 0.85

    return np.stack([left * bed_gain + sfx_l, right * bed_gain + sfx_r], axis=1)


async def main() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    BUILD_DIR.mkdir(parents=True, exist_ok=True)
    PUBLIC_VIDEO_DIR.mkdir(parents=True, exist_ok=True)
    ffmpeg_bin = find_ffmpeg()

    intro_lead = 0.65
    inter_scene_gap = 0.72
    outro_hold = 2.60

    print(f"🎙️  Synthesizing & studio-mastering {len(SCENES)} trailer stems ({VOICE_NAME}, rate={VOICE_RATE})...")
    prepared_stems: list[tuple[dict, list[dict], np.ndarray, float]] = []
    for scene in SCENES:
        mp3_path = BUILD_DIR / f"{scene['id']}.mp3"
        wav_path = BUILD_DIR / f"{scene['id']}_studio.wav"
        words = await synthesize_stem(scene, mp3_path)
        mastered_stereo = decode_and_master_vocal_stem(ffmpeg_bin, mp3_path, wav_path)
        trimmed, trim_offset = trim_silence_stereo(mastered_stereo)

        rms = float(np.sqrt(np.mean(trimmed**2)) + 1e-8)
        trimmed = trimmed * (0.22 / rms)
        peak_s = float(np.max(np.abs(trimmed)) + 1e-8)
        if peak_s > 0.88:
            trimmed = np.tanh(trimmed * 1.15) * 0.84
        prepared_stems.append((scene, words, trimmed, trim_offset))

    total_voice_sec = sum(len(seg) / SAMPLE_RATE for _, _, seg, _ in prepared_stems)
    n_gaps = max(1, len(SCENES) - 1)
    total_duration = round(intro_lead + total_voice_sec + n_gaps * inter_scene_gap + outro_hold, 2)
    print(f"   ⏱️  Trailer duration: {total_duration:.2f}s (voice={total_voice_sec:.2f}s)")

    cursor = intro_lead
    scene_records = []
    voice_segments: list[tuple[int, np.ndarray]] = []
    all_cues: list[dict] = []

    for idx, (scene, words, trimmed, trim_offset) in enumerate(prepared_stems):
        scene_start = 0.0 if idx == 0 else cursor - (inter_scene_gap * 0.45)
        voice_start = cursor
        voice_dur = len(trimmed) / SAMPLE_RATE
        voice_end = voice_start + voice_dur
        scene_end = total_duration if idx == len(SCENES) - 1 else voice_end + inter_scene_gap * 0.55

        adjusted_words = []
        for w in words:
            w_start = max(voice_start, voice_start + (w["offset"] - trim_offset))
            adjusted_words.append(
                {"text": w["text"], "start": round(w_start, 3), "end": round(w_start + w["duration"], 3)}
            )

        cues = build_mobile_caption_cues(scene["narration"], adjusted_words, voice_start, voice_end)
        all_cues.extend(cues)

        start_sample = int(round(voice_start * SAMPLE_RATE))
        voice_segments.append((start_sample, trimmed))

        scene_records.append(
            {
                "index": idx,
                "id": scene["id"],
                "chapter": scene["chapter"],
                "shortLabel": scene["shortLabel"],
                "kicker": scene["kicker"],
                "title": scene["title"],
                "start": round(scene_start, 3),
                "end": round(scene_end, 3),
                "duration": round(scene_end - scene_start, 3),
                "voiceStart": round(voice_start, 3),
                "voiceEnd": round(voice_end, 3),
                "narration": polish_caption_text(scene["narration"]),
                "cues": cues,
                "words": adjusted_words,
            }
        )
        print(f"   ✓ {scene['id']}: {scene_start:5.2f}s → {scene_end:5.2f}s (voice {voice_dur:4.1f}s, {len(cues)} cues)")
        cursor = voice_end + inter_scene_gap

    total_samples = int(round(total_duration * SAMPLE_RATE))
    voice_stereo = np.zeros((total_samples, 2), dtype=np.float32)
    for start_sample, seg in voice_segments:
        end_sample = min(total_samples, start_sample + len(seg))
        voice_stereo[start_sample:end_sample] += seg[: end_sample - start_sample]

    score_stereo = synthesize_trailer_score(total_samples, voice_stereo, scene_records)
    raw_mix = voice_stereo + score_stereo
    peak = float(np.max(np.abs(raw_mix)) + 1e-8)
    if peak > 0.94:
        raw_mix = np.tanh(raw_mix * 1.08) * 0.91

    pre_wav = BUILD_DIR / "pre_master.wav"
    pcm16 = np.clip(raw_mix * 32767.0, -32768, 32767).astype(np.int16)
    with wave.open(str(pre_wav), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(pcm16.tobytes())

    master_wav = BUILD_DIR / "master_audio.wav"
    pass1 = subprocess.run(
        [
            ffmpeg_bin, "-hide_banner", "-i", str(pre_wav),
            "-af", "loudnorm=I=-14:TP=-1.0:LRA=11:print_format=json", "-f", "null", "-",
        ],
        capture_output=True, text=True, check=True,
    )
    json_match = re.search(r"\{\s*\"input_i\"[\s\S]*?\}", pass1.stderr)
    if json_match:
        ln = json.loads(json_match.group(0))
        af_master = (
            f"loudnorm=I=-14:TP=-1.0:LRA=11:linear=true:"
            f"measured_I={ln['input_i']}:measured_TP={ln['input_tp']}:"
            f"measured_LRA={ln['input_lra']}:measured_thresh={ln['input_thresh']}:"
            f"offset={ln['target_offset']},alimiter=limit=0.89:attack=5:release=80:level=disabled"
        )
    else:
        af_master = "alimiter=limit=0.89:attack=5:release=80:level=disabled"

    subprocess.run(
        [
            ffmpeg_bin, "-y", "-loglevel", "error", "-i", str(pre_wav),
            "-af", af_master, "-ar", str(SAMPLE_RATE), "-ac", "2",
            "-sample_fmt", "s16", str(master_wav),
        ],
        check=True,
    )

    timeline = {"totalDuration": total_duration, "voice": VOICE_NAME, "scenes": scene_records, "cues": all_cues}
    (BUILD_DIR / "timeline.json").write_text(json.dumps(timeline, indent=2), encoding="utf-8")

    srt_lines: list[str] = []
    vtt_lines: list[str] = ["WEBVTT", ""]
    for idx, cue in enumerate(all_cues, start=1):
        srt_lines.append(str(idx))
        srt_lines.append(f"{format_ts(cue['start'], ',')} --> {format_ts(cue['end'], ',')}")
        srt_lines.append(cue["text"])
        srt_lines.append("")

        vtt_lines.append(f"{format_ts(cue['start'], '.')} --> {format_ts(cue['end'], '.')}")
        vtt_lines.append(cue["text"])
        vtt_lines.append("")

    srt_out = PUBLIC_VIDEO_DIR / "heterogeneous-model-routing-intro.srt"
    vtt_out = PUBLIC_VIDEO_DIR / "heterogeneous-model-routing-intro.vtt"
    srt_out.write_text("\n".join(srt_lines), encoding="utf-8")
    vtt_out.write_text("\n".join(vtt_lines), encoding="utf-8")

    print(f"✅ Audio mastered ({total_duration:.2f}s) + captions written: {srt_out.name}, {vtt_out.name}")


if __name__ == "__main__":
    asyncio.run(main())
