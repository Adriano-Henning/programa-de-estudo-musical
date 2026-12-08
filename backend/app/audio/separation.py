"""Separação de instrumentos com Demucs (htdemucs_6s) e detecção de presença de cada um."""
from pathlib import Path

import numpy as np

from .loader import load, write_wav

MODEL_NAME = "htdemucs_6s"
LABELS = {"guitar": "Guitarra", "bass": "Baixo", "drums": "Bateria", "vocals": "Voz",
          "piano": "Piano/Teclado", "other": "Outros"}
_model = None  # carregado sob demanda e reaproveitado


def available() -> tuple[bool, str]:
    """Indica se o Demucs está instalado (e o motivo, se não estiver)."""
    try:
        import demucs.apply  # noqa: F401
        import demucs.pretrained  # noqa: F401
        return True, ""
    except Exception as e:  # pragma: no cover
        return False, f"Demucs indisponível: {e}"


def _get_model():
    global _model
    if _model is None:
        from demucs.pretrained import get_model
        _model = get_model(MODEL_NAME)
        _model.eval()
    return _model


def covers(stems: dict | None, start: float | None, end: float | None, duration: float) -> bool:
    """A separação já feita cobre o trecho pedido? (separações antigas cobrem a música inteira)."""
    if not stems:
        return False
    a, b = start or 0.0, end or duration
    for s, e in stems.get("covered") or [[0.0, float("inf")]]:
        if s <= a + 0.05 and e >= b - 0.05:
            return True
    return False


def _merge(ranges: list[list[float]]) -> list[list[float]]:
    out = []
    for s, e in sorted(ranges):
        if out and s <= out[-1][1] + 0.01:
            out[-1][1] = max(out[-1][1], e)
        else:
            out.append([s, e])
    return [[round(s, 3), round(e, 3)] for s, e in out]


def separate(path: Path, out_dir: Path, progress=lambda p, msg: None, start: float | None = None,
             end: float | None = None, previous: dict | None = None) -> dict:
    """Separa as faixas, grava um WAV por instrumento e mede nível e atividade de cada uma.

    Com start/end, só o trecho é processado (bem mais rápido); o restante das faixas fica como estava
    numa separação anterior, ou em silêncio. As faixas sempre têm a duração da música, para continuarem
    alinhadas ao original no player.
    """
    import torch
    from demucs.apply import apply_model

    progress(0.02, "Carregando modelo Demucs (primeira vez baixa ~80 MB)")
    model = _get_model()
    sr = model.samplerate
    progress(0.06, "Decodificando áudio")
    wav = torch.from_numpy(load(path, sr, mono=False))
    ref = wav.mean(0)
    mean, std = ref.mean(), ref.std() + 1e-8
    x = (wav - mean) / std  # normalização esperada pelo modelo
    n = x.shape[1]
    duration = n / sr
    a = max(0, int(((start or 0.0) - 1.0) * sr))           # 1 s de margem para o modelo ter contexto
    b = min(n, int(((end or duration) + 1.0) * sr)) if end else n

    # Base: faixas de uma separação anterior (mesma duração) ou silêncio.
    out = torch.zeros(len(model.sources), 2, n)
    if previous and previous.get("stems"):
        for i, name in enumerate(model.sources):
            f = out_dir / f"{name}.wav"
            if f.exists():
                y = torch.from_numpy(load(f, sr, mono=False))
                k = min(n, y.shape[1])
                out[i, :, :k] = y[:, :k]

    # Processa em blocos para ter progresso real; os blocos se sobrepõem com crossfade.
    chunk, ov = sr * 8, sr * 1  # blocos curtos: o progresso anda com mais frequência
    seg = torch.zeros(len(model.sources), 2, b - a)
    weight = torch.zeros(b - a)
    starts = list(range(0, max(1, (b - a) - ov), chunk - ov))
    torch.set_num_threads(max(1, torch.get_num_threads()))
    for i, s in enumerate(starts):
        e = min(b - a, s + chunk)
        progress(0.08 + 0.82 * i / len(starts), f"Separando instrumentos (bloco {i + 1} de {len(starts)})")
        with torch.no_grad():
            y = apply_model(model, x[None, :, a + s:a + e], device="cpu", split=True, overlap=0.25, progress=False)[0]
        w = torch.ones(e - s)
        fade = min(ov, (e - s) // 2)
        if s > 0:
            w[:fade] = torch.linspace(0, 1, fade)
        if e < b - a:
            w[-fade:] = torch.linspace(1, 0, fade)
        seg[:, :, s:e] += y * w
        weight[s:e] += w
        progress(0.08 + 0.82 * (i + 1) / len(starts), f"Separando instrumentos ({i + 1}/{len(starts)})")
    out[:, :, a:b] = seg / weight.clamp(min=1e-6) * std + mean

    covered = list((previous or {}).get("covered") or ([[0.0, duration]] if previous and previous.get("stems") else []))
    covered = _merge(covered + [[a / sr, b / sr]])

    progress(0.92, "Salvando faixas e medindo presença de cada instrumento")
    out_dir.mkdir(parents=True, exist_ok=True)
    mix_rms = float(np.sqrt((wav.numpy() ** 2).mean()) + 1e-9)
    mask = np.zeros(n, bool)  # presença medida só no que já foi separado
    for s, e in covered:
        mask[int(s * sr):int(e * sr)] = True
    stems = {}
    frame = sr // 2
    for i, name in enumerate(model.sources):
        y = out[i].numpy()
        write_wav(out_dir / f"{name}.wav", y, sr)
        mono = y.mean(0)[mask]
        k = len(mono) // frame
        fr = np.sqrt((mono[: k * frame].reshape(k, frame) ** 2).mean(1)) if k else np.array([0.0])
        # Nível relativo ao mix e fração do tempo em que o instrumento soa.
        rel_db = 20 * np.log10(float(np.sqrt((mono ** 2).mean() if len(mono) else 0)) / mix_rms + 1e-9)
        active = float((20 * np.log10(fr / mix_rms + 1e-9) > -20).mean())
        stems[name] = {
            "label": LABELS.get(name, name),
            "file": f"{name}.wav",
            "level_db": round(rel_db, 1),
            "activity": round(active, 2),
            "present": bool(rel_db > -24 and active > 0.08),
        }
    progress(1.0, "Separação concluída")
    return {"model": MODEL_NAME, "stems": stems, "covered": covered, "duration": round(duration, 3)}
