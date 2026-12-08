"""Identificação dos instrumentos presentes num trecho a partir das faixas separadas pelo Demucs.

O Demucs (htdemucs_6s) entrega guitarra, baixo, piano, bateria, voz e "outros". Aqui medimos quais
deles realmente soam no trecho escolhido e estimamos o timbre da guitarra (limpa, distorcida ou
violão) por características do espectro. A estimativa de timbre é heurística e vem com confiança.
"""
from pathlib import Path

import numpy as np

from .loader import load

SR = 22050
N_FFT = 2048
HOP = 512

# Instrumentos que viram tablatura automaticamente e os que só são sugeridos.
TAB_STEMS = ("guitar", "bass")
OPTIONAL_STEMS = {"piano": "Piano/teclado", "other": "Outros instrumentos"}


def _slice(y: np.ndarray, start: float | None, end: float | None) -> np.ndarray:
    a = int(max(0.0, start or 0.0) * SR)
    b = int(end * SR) if end else len(y)
    return y[a:max(a, b)]


def presence(y: np.ndarray, mix_rms: float) -> dict:
    """Nível relativo ao mix e fração do tempo em que o instrumento soa (janelas de 0,5 s)."""
    frame = SR // 2
    k = len(y) // frame
    if k == 0:
        return {"level_db": -120.0, "activity": 0.0, "present": False}
    fr = np.sqrt((y[: k * frame].reshape(k, frame) ** 2).mean(1))
    level = 20 * np.log10(float(np.sqrt((y ** 2).mean())) / mix_rms + 1e-9)
    active = float((20 * np.log10(fr / mix_rms + 1e-9) > -20).mean())
    return {"level_db": round(float(level), 1), "activity": round(active, 2),
            "present": bool(level > -24 and active > 0.08)}


def timbre_features(y: np.ndarray) -> dict | None:
    """Medidas de timbre nos quadros em que o instrumento soa."""
    import librosa

    if len(y) < SR:
        return None
    S = np.abs(librosa.stft(y, n_fft=N_FFT, hop_length=HOP))
    rms = np.sqrt((S ** 2).mean(0))
    if rms.max() <= 1e-6:
        return None
    act = rms > rms.max() * 0.1
    if act.sum() < 20:
        return None
    E = S[:, act] ** 2
    freqs = librosa.fft_frequencies(sr=SR, n_fft=N_FFT)
    tot = E.sum(0) + 1e-12
    hf = E[freqs > 2500].sum(0) / tot            # brilho/saturação acima de 2,5 kHz
    air = E[freqs > 5000].sum(0) / tot           # ataque de palheta e corda de aço
    flat = librosa.feature.spectral_flatness(S=S[:, act])[0]
    db = 20 * np.log10(rms[act] + 1e-9)
    dyn = float(np.percentile(db, 90) - np.percentile(db, 10))  # distorção comprime a dinâmica
    return {"hf": float(np.median(hf)), "air": float(np.median(air)), "flatness": float(np.median(flat)),
            "dynamics_db": dyn}


def classify_guitar(f: dict | None) -> tuple[str, float, str]:
    """(tipo, confiança 0-1, explicação). tipo: distorted | clean | acoustic."""
    if not f:
        return "clean", 0.2, "pouco sinal para avaliar o timbre"
    # Distorção: muita energia acima de 2,5 kHz e espectro "cheio" (harmônicos densos da saturação).
    dist_score = 0.6 * min(f["hf"] / 0.045, 2) + 0.4 * min(f["flatness"] / 0.0006, 2)
    if dist_score >= 1.0:
        conf = min(0.8, 0.45 + 0.25 * (dist_score - 1))
        return "distorted", round(conf, 2), "timbre saturado (harmônicos agudos densos)"
    # Violão: brilho moderado sem saturação. Uma guitarra limpa brilhante pode cair aqui: confiança baixa.
    if f["hf"] >= 0.02:
        return "acoustic", 0.35, "timbre brilhante sem saturação, parecido com violão de aço"
    return "clean", 0.5, "timbre sem saturação"


GUITAR_KINDS = {
    "distorted": {"label": "Guitarra distorcida", "instrument": "guitar", "sound": "distortion"},
    "clean": {"label": "Guitarra limpa", "instrument": "guitar", "sound": "clean"},
    "acoustic": {"label": "Violão", "instrument": "acoustic", "sound": "steel"},
}


def detect(stems_dir: Path, stems: dict, mix_path: Path, start: float | None, end: float | None) -> list[dict]:
    """Partes encontradas no trecho, na ordem das faixas do editor (guitarras, baixo, opcionais)."""
    mix = _slice(load(mix_path, SR), start, end)
    mix_rms = float(np.sqrt((mix ** 2).mean()) + 1e-9)
    parts = []
    for name in ("guitar", "bass", "piano", "other"):
        meta = stems.get(name)
        if not meta:
            continue
        y = _slice(load(stems_dir / meta["file"], SR), start, end)
        pr = presence(y, mix_rms)
        if not pr["present"]:
            continue
        base = {"stem": name, **pr}
        if name == "guitar":
            kind, conf, why = classify_guitar(timbre_features(y))
            g = GUITAR_KINDS[kind]
            parts.append({**base, **g, "kind": kind, "mode": "auto", "transcribe": True,
                          "confidence": conf, "note": why})
        elif name == "bass":
            parts.append({**base, "label": "Baixo", "instrument": "bass", "sound": "bass-finger", "kind": "bass",
                          "mode": "bass", "transcribe": True, "confidence": 0.7, "note": "linha grave isolada"})
        else:
            # Piano e "outros" podem conter uma segunda guitarra ou teclados: só sugerimos.
            parts.append({**base, "label": OPTIONAL_STEMS[name], "instrument": "guitar", "sound": "clean",
                          "kind": name, "mode": "melody", "transcribe": False, "confidence": 0.3,
                          "note": "pode ser teclado, sintetizador ou outra guitarra; transcreva só se quiser"})
    return parts


def fallback_parts() -> list[dict]:
    """Sem separação disponível: tenta guitarra e baixo direto do mix, com confiança baixa."""
    common = {"stem": "mix", "level_db": 0.0, "activity": 1.0, "present": True, "transcribe": True, "confidence": 0.2,
              "note": "sem separação de instrumentos: notas de outros instrumentos podem aparecer"}
    return [
        {**common, "label": "Guitarra (mix completo)", "instrument": "guitar", "sound": "clean", "kind": "clean",
         "mode": "auto"},
        {**common, "label": "Baixo (mix completo)", "instrument": "bass", "sound": "bass-finger", "kind": "bass",
         "mode": "bass"},
    ]
