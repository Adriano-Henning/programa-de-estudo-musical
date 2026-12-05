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


def separate(path: Path, out_dir: Path, progress=lambda p, msg: None) -> dict:
    """Separa as faixas, grava um WAV por instrumento e mede nível e atividade de cada uma."""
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

    # Processa em blocos para ter progresso real; os blocos se sobrepõem com crossfade.
    n = x.shape[1]
    chunk, ov = sr * 20, sr * 1
    out = torch.zeros(len(model.sources), 2, n)
    weight = torch.zeros(n)
    starts = list(range(0, max(1, n - ov), chunk - ov))
    torch.set_num_threads(max(1, torch.get_num_threads()))
    for i, s in enumerate(starts):
        e = min(n, s + chunk)
        with torch.no_grad():
            y = apply_model(model, x[None, :, s:e], device="cpu", split=True, overlap=0.25, progress=False)[0]
        w = torch.ones(e - s)
        fade = min(ov, (e - s) // 2)
        if s > 0:
            w[:fade] = torch.linspace(0, 1, fade)
        if e < n:
            w[-fade:] = torch.linspace(1, 0, fade)
        out[:, :, s:e] += y * w
        weight[s:e] += w
        progress(0.08 + 0.82 * (i + 1) / len(starts), f"Separando instrumentos ({i + 1}/{len(starts)})")
    out = out / weight.clamp(min=1e-6) * std + mean

    progress(0.92, "Salvando faixas e medindo presença de cada instrumento")
    out_dir.mkdir(parents=True, exist_ok=True)
    mix_rms = float(np.sqrt((wav.numpy() ** 2).mean()) + 1e-9)
    stems = {}
    frame = sr // 2
    for i, name in enumerate(model.sources):
        y = out[i].numpy()
        write_wav(out_dir / f"{name}.wav", y, sr)
        mono = y.mean(0)
        k = len(mono) // frame
        fr = np.sqrt((mono[: k * frame].reshape(k, frame) ** 2).mean(1)) if k else np.array([0.0])
        # Nível relativo ao mix e fração do tempo em que o instrumento soa.
        rel_db = 20 * np.log10(float(np.sqrt((mono ** 2).mean())) / mix_rms + 1e-9)
        active = float((20 * np.log10(fr / mix_rms + 1e-9) > -20).mean())
        stems[name] = {
            "label": LABELS.get(name, name),
            "file": f"{name}.wav",
            "level_db": round(rel_db, 1),
            "activity": round(active, 2),
            "present": bool(rel_db > -24 and active > 0.08),
        }
    progress(1.0, "Separação concluída")
    return {"model": MODEL_NAME, "stems": stems}
