"""Decodificação de áudio nos formatos mais comuns."""
import subprocess
from pathlib import Path

import numpy as np
import soundfile as sf

SUPPORTED = {".mp3", ".wav", ".flac", ".ogg", ".oga", ".m4a", ".aac", ".opus", ".aiff", ".aif", ".wma", ".webm"}


class AudioError(Exception):
    pass


def _ffmpeg_decode(path: Path, sr: int, mono: bool) -> np.ndarray:
    """Plano B via ffmpeg para formatos que o soundfile não lê (MP3, M4A…)."""
    import imageio_ffmpeg

    ch = 1 if mono else 2
    cmd = [imageio_ffmpeg.get_ffmpeg_exe(), "-v", "error", "-i", str(path), "-f", "f32le",
           "-acodec", "pcm_f32le", "-ac", str(ch), "-ar", str(sr), "-"]
    p = subprocess.run(cmd, capture_output=True)
    if p.returncode != 0 or not p.stdout:
        print("ffmpeg:", p.stderr.decode(errors="ignore")[:500])  # detalhe técnico só no log do servidor
        raise AudioError("O arquivo não é um áudio válido ou está corrompido. Envie um MP3, WAV, FLAC, OGG ou M4A.")
    y = np.frombuffer(p.stdout, dtype=np.float32)
    return y if mono else y.reshape(-1, 2).T


def load(path: Path, sr: int = 22050, mono: bool = True) -> np.ndarray:
    """Áudio float32: (n,) se mono, senão (2, n), reamostrado para sr."""
    import librosa

    try:
        y, file_sr = sf.read(str(path), dtype="float32", always_2d=True)
        y = y.T  # (ch, n)
        if mono:
            y = y.mean(0)
        elif y.shape[0] == 1:
            y = np.vstack([y, y])
        else:
            y = y[:2]
        if file_sr != sr:
            y = librosa.resample(y, orig_sr=file_sr, target_sr=sr)
        return np.ascontiguousarray(y, dtype=np.float32)
    except Exception:
        return _ffmpeg_decode(path, sr, mono)


def write_wav(path: Path, y: np.ndarray, sr: int):
    """Grava WAV 16 bits, cortando picos acima de ±1."""
    data = y.T if y.ndim == 2 else y
    sf.write(str(path), np.clip(data, -1, 1), sr, subtype="PCM_16")
