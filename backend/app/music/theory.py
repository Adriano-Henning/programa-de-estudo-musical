"""Nomes de notas, afinações, modelos de acordes e perfis de tonalidade."""
import re

import numpy as np

NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
FLAT_ALIASES = {"Db": "C#", "Eb": "D#", "Gb": "F#", "Ab": "G#", "Bb": "A#"}

# Notas MIDI das cordas soltas, da mais grave para a mais aguda.
TUNINGS = {
    "guitar": {
        "Standard (E A D G B E)": [40, 45, 50, 55, 59, 64],
        "Meio tom abaixo (Eb)": [39, 44, 49, 54, 58, 63],
        "Um tom abaixo (D)": [38, 43, 48, 53, 57, 62],
        "Drop D": [38, 45, 50, 55, 59, 64],
        "Drop C#": [37, 44, 49, 54, 58, 63],
        "Drop C": [36, 43, 48, 53, 57, 62],
        "Open G": [38, 43, 50, 55, 59, 62],
        "Open D": [38, 45, 50, 54, 57, 62],
        "DADGAD": [38, 45, 50, 55, 57, 62],
    },
    "bass": {
        "Standard (E A D G)": [28, 33, 38, 43],
        "Meio tom abaixo (Eb)": [27, 32, 37, 42],
        "Drop D": [26, 33, 38, 43],
        "5 cordas (B E A D G)": [23, 28, 33, 38, 43],
    },
}
TUNINGS["acoustic"] = TUNINGS["guitar"]
# Última casa utilizável por instrumento.
MAX_FRET = {"guitar": 22, "acoustic": 19, "bass": 20}


def midi_name(m: int) -> str:
    """MIDI -> nome com oitava (40 -> E2)."""
    return f"{NOTE_NAMES[m % 12]}{m // 12 - 1}"


def parse_note(s: str) -> int:
    """'E2' / 'Eb2' / 'F#3' -> MIDI."""
    m = re.fullmatch(r"\s*([A-Ga-g])([#b]?)(-?\d)\s*", s)
    if not m:
        raise ValueError(f"Nota inválida: {s}")
    name = m.group(1).upper() + m.group(2)
    name = FLAT_ALIASES.get(name, name)
    return NOTE_NAMES.index(name) + (int(m.group(3)) + 1) * 12


def tuning_name(instrument: str, tuning: list[int]) -> str:
    """Nome do preset, ou as notas por extenso se a afinação for personalizada."""
    for name, t in TUNINGS.get(instrument, {}).items():
        if t == list(tuning):
            return name
    return " ".join(midi_name(m) for m in tuning)


# Qualidades de acorde como conjuntos de intervalos (semitons a partir da tônica).
CHORD_QUALITIES = {"": (0, 4, 7), "m": (0, 3, 7), "7": (0, 4, 7, 10), "maj7": (0, 4, 7, 11),
                   "m7": (0, 3, 7, 10), "5": (0, 7), "sus4": (0, 5, 7), "sus2": (0, 2, 7),
                   "dim": (0, 3, 6)}


def chord_templates(qualities=("", "m")):
    """Vetores de 12 classes de altura normalizados, um por tônica e qualidade."""
    names, mats = [], []
    for root in range(12):
        for q in qualities:
            v = np.zeros(12)
            for i in CHORD_QUALITIES[q]:
                v[(root + i) % 12] = 1
            names.append(NOTE_NAMES[root] + q)
            mats.append(v / np.linalg.norm(v))
    return names, np.array(mats)


def name_pitch_set(pcs_weights: np.ndarray) -> str | None:
    """Melhor nome de acorde para um vetor de pesos das 12 classes de altura (notas da tab)."""
    if pcs_weights.sum() <= 0:
        return None
    present = np.count_nonzero(pcs_weights)
    quals = tuple(CHORD_QUALITIES) if present >= 2 else ("",)
    names, T = chord_templates(quals)
    v = pcs_weights / np.linalg.norm(pcs_weights)
    scores = T @ v
    # Penaliza modelos com notas não tocadas (em empate, prefere o acorde mais simples).
    best = int(np.argmax(scores - 0.02 * (T > 0).sum(1)))
    if present == 1:
        return NOTE_NAMES[int(np.argmax(pcs_weights))]
    return names[best]


# Perfis de tonalidade de Krumhansl-Schmuckler.
_MAJ = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
_MIN = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])


def estimate_key(chroma_mean: np.ndarray) -> tuple[str, float]:
    """Tom com maior correlação com o cromagrama médio, e essa correlação como confiança."""
    best, score = "", -2.0
    for r in range(12):
        for prof, suffix in ((_MAJ, " maior"), (_MIN, " menor")):
            c = np.corrcoef(np.roll(prof, r), chroma_mean)[0, 1]
            if c > score:
                best, score = NOTE_NAMES[r] + suffix, c
    return best, float(score)
