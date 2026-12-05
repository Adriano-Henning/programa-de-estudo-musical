"""Operações sobre o JSON da tab: redigitar, transpor, reafinar, simplificar, versão de baixo, acordes, ASCII."""
import copy

import numpy as np

from . import fretting
from .theory import MAX_FRET, NOTE_NAMES, TUNINGS, midi_name, name_pitch_set


def tpm(tab) -> int:
    """Ticks por compasso."""
    return tab["timeSig"][0] * tab["subdivision"]


def note_midi(tab, n) -> int:
    """Altura MIDI que a nota soa (afinação + capo + casa)."""
    return tab["tuning"][n["s"]] + tab.get("capo", 0) + n["f"]


def human_string(tab, s: int) -> int:
    """Índice interno (0 = mais grave) -> numeração do músico (1 = mais aguda)."""
    return len(tab["tuning"]) - s


def index_string(tab, human: int) -> int:
    """Inverso de human_string."""
    return len(tab["tuning"]) - human


def _range(tab, start, end):
    """Índices dos compassos start..end (1-based, inclusivo); None = até a ponta."""
    n = len(tab["measures"])
    s = max(0, (start or 1) - 1)
    e = min(n, end or n)
    return range(s, e)


def refret(tab: dict, start=None, end=None, prefer_low=False, pitch_shift=0) -> dict:
    """Recalcula cordas/casas no trecho mantendo as alturas (com deslocamento opcional)."""
    capo = tab.get("capo", 0)
    max_fret = MAX_FRET.get(tab["instrument"], 22)
    refs, pitch_lists = [], []
    for mi in _range(tab, start, end):
        for e in sorted(tab["measures"][mi]["events"], key=lambda e: e["tick"]):
            if not e["notes"]:
                continue
            ns = sorted(e["notes"], key=lambda n: n["_p"] if "_p" in n else note_midi(tab, n))
            # "_p" é a altura guardada antes de mudar afinação/capo.
            ps = [(n.pop("_p") if "_p" in n else note_midi(tab, n)) + pitch_shift for n in ns]
            refs.append((e, ns, ps))
            pitch_lists.append(ps)
    fings = fretting.assign(pitch_lists, tab["tuning"], capo, max_fret, prefer_low=prefer_low)
    for (e, ns, ps), fing in zip(refs, fings):
        folded = [fretting.fold(p, tab["tuning"], capo, max_fret) for p in ps]
        new_notes = []
        for (s, f) in fing:
            p = tab["tuning"][s] + capo + f
            src = ns[folded.index(p)] if p in folded else {}  # preserva os efeitos da nota original
            new_notes.append({"s": s, "f": f, "fx": dict(src.get("fx", {}))})
        e["notes"] = new_notes
    for mi in _range(tab, start, end):
        tab["measures"][mi]["events"] = [e for e in tab["measures"][mi]["events"] if e["notes"]]
    return tab


def transpose(tab, semitones: int, start=None, end=None) -> dict:
    return refret(tab, start, end, pitch_shift=int(semitones))


def retune(tab, new_tuning: list[int]) -> dict:
    """Muda a afinação mantendo as notas que soam."""
    for m in tab["measures"]:
        for e in m["events"]:
            for n in e["notes"]:
                n["_p"] = note_midi(tab, n)
    tab["tuning"] = list(new_tuning)
    return refret(tab)


def fill_durations(tab):
    """Cada evento dura até o próximo (no máximo uma mínima)."""
    T = tpm(tab)
    for m in tab["measures"]:
        ev = sorted(m["events"], key=lambda e: e["tick"])
        for i, e in enumerate(ev):
            nxt = ev[i + 1]["tick"] if i + 1 < len(ev) else T
            e["dur"] = max(1, min(nxt - e["tick"], T - e["tick"], 2 * tab["subdivision"]))
        m["events"] = ev


def simplify(tab: dict) -> dict:
    """Versão para iniciantes: grade de colcheias, até 3 notas por acorde, sem técnicas avançadas, casas baixas."""
    t = copy.deepcopy(tab)
    sub = t["subdivision"]
    for m in t["measures"]:
        kept = {}
        for e in sorted(m["events"], key=lambda e: e["tick"]):
            tick = e["tick"] - (e["tick"] % (sub // 2 or 1))
            if tick in kept:
                continue
            ns = sorted(e["notes"], key=lambda n: note_midi(t, n))
            if len(ns) > 3:
                ns = [ns[0]] + ns[-2:]  # baixo + as duas mais agudas
            for n in ns:
                n["fx"] = {k: v for k, v in n.get("fx", {}).items() if k in ("h", "p", "sl")}
            kept[tick] = {"tick": tick, "dur": e["dur"], "notes": ns}
        m["events"] = list(kept.values())
    refret(t, prefer_low=True)
    fill_durations(t)
    return t


def bass_version(tab: dict) -> dict:
    """Linha de baixo a partir da nota mais grave de cada tempo, uma oitava abaixo, em baixo de 4 cordas."""
    t = copy.deepcopy(tab)
    if tab["instrument"] == "bass":
        return t
    gt = tab["tuning"]
    bass_tuning = [p - 12 for p in gt[:4]] if len(gt) == 6 else TUNINGS["bass"]["Standard (E A D G)"]
    sub = t["subdivision"]
    low_open = bass_tuning[0]
    for m in t["measures"]:
        new = []
        # Uma nota por tempo: a mais grave tocada nele, levada para a região grave do baixo.
        for beat in range(t["timeSig"][0]):
            ps = [note_midi(tab, n) for e in m["events"] if beat * sub <= e["tick"] < (beat + 1) * sub
                  for n in e["notes"] if not n.get("fx", {}).get("x")]
            if not ps:
                continue
            p = min(ps) - 12
            while p - 12 >= low_open:
                p -= 12
            while p < low_open:
                p += 12
            new.append({"tick": beat * sub, "dur": sub, "notes": [{"s": 0, "f": 0, "fx": {}, "_p": p}]})
        m["events"] = new
    t["instrument"] = "bass"
    t["tuning"] = bass_tuning
    t["capo"] = 0
    refret(t)
    fill_durations(t)
    return t


def chords_in_tab(tab, start=None, end=None) -> list[dict]:
    """Nomeia acordes por meio compasso a partir das notas da tab (classes de altura pesadas pela duração)."""
    T = tpm(tab)
    out = []
    for mi in _range(tab, start, end):
        m = tab["measures"][mi]
        for half in (0, 1):
            w = np.zeros(12)
            for e in m["events"]:
                if half * T / 2 <= e["tick"] < (half + 1) * T / 2:
                    for n in e["notes"]:
                        w[note_midi(tab, n) % 12] += e["dur"]
            name = name_pitch_set(w)
            if name and (not out or out[-1]["name"] != name):
                out.append({"measure": mi + 1, "beat": half * 2 + 1, "name": name})
    return out


# Símbolo de cada efeito no texto ASCII.
FX_ASCII = {"h": "h", "p": "p", "v": "~", "pm": "", "x": "x", "harm": "<>"}


def ascii(tab, start=None, end=None) -> str:
    """Tab em texto puro (uma coluna por semicolcheia), cordas com a numeração do músico."""
    T = tpm(tab)
    rng = list(_range(tab, start, end))
    names = [NOTE_NAMES[p % 12] for p in tab["tuning"]]
    lines = []
    for block in range(0, len(rng), 4):
        ms = rng[block:block + 4]
        header = "     " + "".join(f"{('c.' + str(mi + 1)):<{T * 3 + 1}}" for mi in ms)
        chord_line = "     " + "".join(
            "".join(_chord_cells(tab["measures"][mi], T)) + " " for mi in ms)
        rows = []
        for s in reversed(range(len(tab["tuning"]))):
            row = f"{human_string(tab, s)}{names[s]:<2}|"
            for mi in ms:
                cells = ["---"] * T
                for e in tab["measures"][mi]["events"]:
                    for n in e["notes"]:
                        if n["s"] == s and e["tick"] < T:
                            cells[e["tick"]] = _cell(n).ljust(3, "-")[:3]
                row += "".join(cells) + "|"
            rows.append(row)
        lines += [header, chord_line.rstrip()] + rows + [""]
    return "\n".join(lines)


def _chord_cells(m, T):
    """Linha de acordes acima da pauta."""
    cells = ["   "] * T
    for c in m.get("chords", []):
        i = min(T - 1, c["beat"] * (T // 4))
        cells[i] = c["name"][:3].ljust(3)
    return cells


def _cell(n) -> str:
    """Texto de uma nota com seus efeitos (h5, 7b, 3/ …)."""
    fx = n.get("fx", {})
    s = "x" if fx.get("x") else str(n["f"])
    if fx.get("h"):
        s = "h" + s
    elif fx.get("p"):
        s = "p" + s
    if fx.get("b"):
        s += "b"
    if fx.get("sl"):
        s += "/" if fx["sl"] == "up" else "\\"
    if fx.get("v"):
        s += "~"
    return s


def summary(tab) -> dict:
    """Resumo da tab para o contexto do chat."""
    notes = [(mi, e, n) for mi, m in enumerate(tab["measures"]) for e in m["events"] for n in e["notes"]]
    pitches = [note_midi(tab, n) for _, _, n in notes]
    return {
        "instrument": tab["instrument"],
        "tuning": " ".join(midi_name(p) for p in tab["tuning"]),
        "capo": tab.get("capo", 0),
        "tempo": tab["tempo"],
        "measures": len(tab["measures"]),
        "notes": len(notes),
        "range": f"{midi_name(min(pitches))}–{midi_name(max(pitches))}" if pitches else "—",
        "synced_to_audio": bool(tab["measures"] and tab["measures"][0].get("beatTimes")),
    }
