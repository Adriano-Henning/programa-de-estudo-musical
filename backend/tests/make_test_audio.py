"""Synthesizes a short guitar-like test song (Karplus-Strong) with a known tempo and chord progression."""
import sys
import numpy as np
import soundfile as sf

SR = 44100
BPM = 110
beat = 60 / BPM
rng = np.random.default_rng(0)


def pluck(freq, dur, amp=0.5):
    n = int(SR * dur)
    period = int(SR / freq)
    buf = rng.uniform(-1, 1, period)
    out = np.zeros(n)
    for i in range(n):
        out[i] = buf[i % period]
        buf[i % period] = 0.996 * 0.5 * (buf[i % period] + buf[(i + 1) % period])
    return out * amp


def midi_hz(m):
    return 440 * 2 ** ((m - 69) / 12)


# Am - F - C - G, arpeggiated eighth notes, plus kick on beat 1 and 3.
chords = [[45, 52, 57, 60, 64], [41, 48, 53, 57, 60], [48, 52, 55, 60, 64], [43, 47, 50, 55, 59]]
bars = 8
y = np.zeros(int(SR * beat * 4 * bars + SR * 2))
for b in range(bars):
    ch = chords[b % 4]
    for k in range(8):
        t = (b * 4 + k * 0.5) * beat
        m = ch[[0, 2, 3, 4, 3, 2, 1, 2][k]]
        s = pluck(midi_hz(m), 1.0, 0.35 if k else 0.5)
        i = int(t * SR)
        y[i:i + len(s)] += s
    for kb in (0, 2):
        i = int((b * 4 + kb) * beat * SR)
        tt = np.arange(int(0.15 * SR)) / SR
        y[i:i + len(tt)] += 0.8 * np.sin(2 * np.pi * (60 + 60 * np.exp(-tt * 30)) * tt) * np.exp(-tt * 25)
    for kb in range(8):  # hi-hat
        i = int((b * 4 + kb * 0.5) * beat * SR)
        y[i:i + 2000] += rng.normal(0, 0.05, 2000) * np.exp(-np.arange(2000) / 300)
y /= np.abs(y).max() * 1.1
sf.write(sys.argv[1], y, SR)
print("ok", len(y) / SR)
