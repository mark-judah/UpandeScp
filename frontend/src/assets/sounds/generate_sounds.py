"""Synthesises the SCP notification sounds from scratch (sine/triangle tones with a
soft attack and an exponential decay). Nothing is sampled or downloaded, so the
files are ours and carry no third-party licence.

    python3 generate_sounds.py        # rewrites the four .wav files next to it

Mono, 16-bit, 22.05 kHz; each file is well under 30 KB.
"""
import math
import struct
import wave
from pathlib import Path

RATE = 22050
OUT = Path(__file__).resolve().parent


def tone(freq, dur, *, shape="sine", attack=0.008, decay=7.0, gain=0.5, overtone=0.0):
    n = int(RATE * dur)
    out = []
    for i in range(n):
        t = i / RATE
        env = min(1.0, t / attack) * math.exp(-decay * t)
        if shape == "tri":
            ph = (t * freq) % 1.0
            s = 4 * abs(ph - 0.5) - 1
        else:
            s = math.sin(2 * math.pi * freq * t)
        if overtone:
            s += overtone * math.sin(2 * math.pi * freq * 2 * t)
        out.append(gain * env * s)
    # short fade-out so a clip never ends on a click
    fade = int(RATE * 0.012)
    for i in range(fade):
        out[n - 1 - i] *= i / fade
    return out


def mix(parts, total):
    buf = [0.0] * int(RATE * total)
    for start, samples in parts:
        o = int(RATE * start)
        for i, v in enumerate(samples):
            if o + i < len(buf):
                buf[o + i] += v
    peak = max(1e-9, max(abs(v) for v in buf))
    scale = min(1.0, 0.85 / peak)
    return [v * scale for v in buf]


def save(name, samples):
    with wave.open(str(OUT / f"{name}.wav"), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(b"".join(struct.pack("<h", int(max(-1, min(1, v)) * 32767)) for v in samples))


# success: a soft rising pair (E6 then A6), like a light chime
save("success", mix([(0.0, tone(1318.5, 0.28, decay=9, overtone=0.15)),
                     (0.09, tone(1760.0, 0.32, decay=8, overtone=0.15))], 0.42))
# error: a low, falling pair (G4 then D4), muted triangle so it is firm but not harsh
save("error", mix([(0.0, tone(392.0, 0.26, shape="tri", decay=7, gain=0.55)),
                   (0.13, tone(293.7, 0.34, shape="tri", decay=6, gain=0.55))], 0.5))
# warning: the same mid note twice, a gentle double tap
save("warning", mix([(0.0, tone(659.3, 0.18, shape="tri", decay=14, gain=0.5)),
                     (0.15, tone(659.3, 0.2, shape="tri", decay=14, gain=0.5))], 0.4))
# info: one short, high, soft bell
save("info", mix([(0.0, tone(988.0, 0.3, decay=11, overtone=0.2, gain=0.45))], 0.32))
