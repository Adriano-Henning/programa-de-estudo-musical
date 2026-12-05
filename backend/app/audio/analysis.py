"""Análise de sinal com librosa: andamento, batidas, compassos, tom, desvio de afinação e acordes."""
from collections import Counter
from pathlib import Path

import numpy as np

from ..music.theory import chord_templates, estimate_key
from .loader import load

SR = 22050
HOP = 512


def _measures_from_beats(beats: np.ndarray, phase: int, duration: float, per_measure: int = 4):
    """Agrupa batidas em compassos (listas de per_measure+1 limites), extrapolando as pontas."""
    period = float(np.median(np.diff(beats))) if len(beats) > 1 else 0.5
    b = list(beats)
    # Anacruse: adiciona batidas antes para o 1º compasso terminar no 1º tempo forte detectado.
    if phase > 0:
        b = [beats[0] - period * i for i in range(per_measure - phase, 0, -1)] + b
    while b[-1] < duration or (len(b) - 1) % per_measure != 0:
        b.append(b[-1] + period)
    out = []
    for i in range(0, len(b) - per_measure, per_measure):
        out.append([round(float(t), 4) for t in b[i:i + per_measure + 1]])
    return out


def _chords(y_harm: np.ndarray, beat_frames: np.ndarray, beat_times: np.ndarray, rms_beats: np.ndarray):
    """Um acorde por batida (cromagrama x modelos), suavizado e agrupado em trechos."""
    import librosa

    chroma = librosa.feature.chroma_cqt(y=y_harm, sr=SR, hop_length=HOP)
    sync = librosa.util.sync(chroma, beat_frames, aggregate=np.median)  # (12, nbeats+1)
    names, T = chord_templates(("", "m", "7"))
    labels = []
    silence = np.percentile(rms_beats, 20) * 0.5 if len(rms_beats) else 0
    for i in range(sync.shape[1]):
        v = sync[:, i]
        e = rms_beats[min(i, len(rms_beats) - 1)] if len(rms_beats) else 1
        if np.linalg.norm(v) < 1e-6 or e < silence:
            labels.append("N")
            continue
        s = T @ (v / np.linalg.norm(v))
        # Acordes com sétima precisam de margem clara sobre a tríade.
        best = int(np.argmax(s))
        if names[best].endswith("7"):
            tri = names.index(names[best][:-1])
            if s[best] - s[tri] < 0.04:
                best = tri
        labels.append(names[best])
    # Moda em janelas de 3 batidas elimina trocas de uma batida só.
    sm = [Counter(labels[max(0, i - 1):i + 2]).most_common(1)[0][0] for i in range(len(labels))]
    edges = np.concatenate([[0.0], beat_times, [beat_times[-1] + 1 if len(beat_times) else 1]])
    out = []
    for i, name in enumerate(sm):
        t0, t1 = float(edges[min(i, len(edges) - 2)]), float(edges[min(i + 1, len(edges) - 1)])
        if out and out[-1]["name"] == name:
            out[-1]["end"] = round(t1, 3)
        else:
            out.append({"time": round(t0, 3), "end": round(t1, 3), "name": name})
    return [c for c in out if c["name"] != "N"]


def analyze(path: Path, progress=lambda p, msg: None) -> dict:
    """Análise completa de um arquivo; o resultado é salvo no projeto."""
    import librosa

    progress(0.05, "Decodificando áudio")
    y = load(path, SR, mono=True)
    if y.size < SR:
        raise ValueError("Áudio muito curto para análise (mínimo 1 segundo).")
    duration = len(y) / SR

    progress(0.15, "Separando componentes harmônicos e percussivos")
    y_harm, y_perc = librosa.effects.hpss(y)

    progress(0.35, "Detectando andamento e batidas")
    onset = librosa.onset.onset_strength(y=y_perc, sr=SR, hop_length=HOP)
    tempo, beat_frames = librosa.beat.beat_track(onset_envelope=onset, sr=SR, hop_length=HOP, trim=False)
    tempo = float(np.atleast_1d(tempo)[0])
    beat_times = librosa.frames_to_time(beat_frames, sr=SR, hop_length=HOP)
    if len(beat_times) < 4:
        raise ValueError("Não foi possível detectar batidas suficientes nesta gravação.")

    progress(0.5, "Detectando tempos fortes (compassos)")
    S = librosa.feature.melspectrogram(y=y, sr=SR, hop_length=HOP, fmax=160, n_mels=16)
    low_onset = librosa.onset.onset_strength(S=librosa.power_to_db(S), sr=SR, hop_length=HOP)
    bf = np.clip(beat_frames, 0, len(low_onset) - 1)
    # Pistas do tempo forte: ataques graves (bumbo/baixo) e mudança harmônica (acordes mudam no tempo 1).
    cs = librosa.util.sync(librosa.feature.chroma_cqt(y=y_harm, sr=SR, hop_length=HOP), beat_frames,
                           aggregate=np.median)
    cs = cs / (np.linalg.norm(cs, axis=0, keepdims=True) + 1e-9)
    novelty = 1 - np.sum(cs[:, 1:] * cs[:, :-1], axis=0)[: len(beat_frames)]
    novelty = np.pad(novelty, (0, len(beat_frames) - len(novelty)))
    low = low_onset[bf]
    strength = low / (low.mean() + 1e-9) + 1.5 * novelty / (novelty.mean() + 1e-9)
    # Fase do compasso = deslocamento (0–3) com mais força média.
    phase = int(np.argmax([strength[p::4].mean() for p in range(4)]))
    measures = _measures_from_beats(beat_times, phase, duration)

    progress(0.65, "Estimando tom e afinação")
    chroma_mean = librosa.feature.chroma_cqt(y=y_harm, sr=SR, hop_length=HOP * 4).mean(1)
    key, key_conf = estimate_key(chroma_mean)
    tuning_frac = float(librosa.estimate_tuning(y=y_harm, sr=SR))

    progress(0.8, "Reconhecendo acordes")
    rms = librosa.feature.rms(y=y, hop_length=HOP)[0]
    rms_beats = librosa.util.sync(rms[None, :], beat_frames, aggregate=np.mean)[0]
    chords = _chords(y_harm, beat_frames, beat_times, rms_beats)

    progress(0.95, "Gerando forma de onda")
    n = 1200  # nº de barras da forma de onda exibida
    hop = max(1, len(y) // n)
    peaks = np.abs(y[: hop * n].reshape(-1, hop)).max(1)
    peaks = (peaks / (peaks.max() or 1)).round(3).tolist()

    return {
        "duration": round(duration, 3),
        "bpm": round(tempo, 1),
        "beats": [round(float(t), 4) for t in beat_times],
        "measures": measures,
        "time_signature": [4, 4],
        "key": key,
        "key_confidence": round(float(key_conf), 2),
        "tuning_cents": round(tuning_frac * 100, 1),
        "chords": chords,
        "waveform": peaks,
    }
