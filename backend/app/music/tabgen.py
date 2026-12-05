"""Converte notas transcritas numa tablatura alinhada à grade de batidas detectada."""
import numpy as np

from . import fretting
from .theory import MAX_FRET

SUB = 4  # ticks por tempo (semicolcheias)


def empty_tab(instrument: str, tuning: list[int], tempo: float, n_measures: int, beat_times=None) -> dict:
    """Tab vazia; com beat_times, cada compasso fica sincronizado ao áudio."""
    return {
        "instrument": instrument, "tuning": list(tuning), "capo": 0, "tempo": round(float(tempo), 1),
        "timeSig": [4, 4], "subdivision": SUB,
        "measures": [{"beatTimes": beat_times[i] if beat_times else None, "chords": [], "events": []}
                     for i in range(n_measures)],
    }


def _beat_axis(measures):
    """Lista contínua com o tempo (s) de cada batida da música."""
    B = []
    for m in measures:
        B.extend(m[:4])
    B.append(measures[-1][4])
    return np.array(B)


def _to_beats(t, B):
    """Segundos -> índice fracionário da batida (extrapolação linear nas pontas)."""
    idx = np.arange(len(B))
    if t < B[0]:
        return (t - B[0]) / (B[1] - B[0])
    if t > B[-1]:
        return len(B) - 1 + (t - B[-1]) / (B[-1] - B[-2])
    return float(np.interp(t, B, idx))


def _bend_info(bends, dur):
    """Contornos do basic-pitch (3 divisões por semitom) -> (bend em semitons, vibrato, variação final)."""
    if not bends or len(bends) < 4:
        return 0.0, False, 0.0
    b = np.convolve(np.asarray(bends, float) / 3.0, np.ones(3) / 3, mode="same")  # suaviza em semitons
    base = float(np.median(b[:2]))
    peak_i = int(np.argmax(b))
    bend = 0.0
    if b[peak_i] - base >= 0.8 and peak_i >= 2:
        bend = float(min(3.0, round((b[peak_i] - base) * 2) / 2))
    # Vibrato = oscilação em torno da média móvel com cruzamentos suficientes.
    centred = b - np.convolve(b, np.ones(7) / 7, mode="same")
    crossings = int(np.sum(np.diff(np.sign(centred[3:-3])) != 0)) if len(b) > 8 else 0
    vibrato = dur >= 0.25 and crossings >= 4 and float(np.std(centred)) >= 0.1
    tail = float(np.mean(b[-3:]) - base)
    return bend, vibrato, tail


def notes_to_tab(notes: list[dict], measures: list[list[float]], instrument: str, tuning: list[int],
                 tempo: float, mode: str = "auto", min_amp: float = 0.25,
                 t_start: float | None = None, t_end: float | None = None) -> dict:
    """notes: [{start, dur, midi, amp, bends}] vindas do basic-pitch.

    mode: auto (polifônico), melody (linha mais aguda, para solos), bass (linha mais grave).
    """
    max_fret = MAX_FRET.get(instrument, 22)
    capo = 0
    B = _beat_axis(measures)
    tab = empty_tab(instrument, tuning, tempo, len(measures), measures)
    if instrument == "bass" and mode == "auto":
        mode = "bass"

    # 1. Filtra e quantiza os ataques na grade de semicolcheias.
    by_tick: dict[int, list[dict]] = {}
    for n in notes:
        if n["amp"] < min_amp or n["dur"] < 0.05:
            continue
        if t_start is not None and n["start"] < t_start:
            continue
        if t_end is not None and n["start"] > t_end:
            continue
        tick = int(round(_to_beats(n["start"], B) * SUB))
        if tick < 0 or tick >= len(measures) * 4 * SUB:
            continue
        end_tick = _to_beats(n["start"] + n["dur"], B) * SUB
        p = fretting.fold(int(n["midi"]), tuning, capo, max_fret)
        by_tick.setdefault(tick, []).append({**n, "raw": int(n["midi"]), "midi": p, "end_tick": end_tick})

    ticks = sorted(by_tick)
    groups = []
    for t in ticks:
        g = {}
        for n in sorted(by_tick[t], key=lambda x: -x["amp"]):
            g.setdefault(n["midi"], n)  # mesma nota repetida: fica a mais forte
        g = list(g.values())
        # Remove harmônicos "fantasma": oitava/12ª/2 oitavas acima de uma nota bem mais forte no mesmo ataque.
        g = [x for x in g if not any(x["raw"] - y["raw"] in (12, 19, 24) and x["amp"] < 0.6 * y["amp"] for y in g)]
        if mode == "melody":
            g = [max(g, key=lambda x: x["midi"])]
        elif mode == "bass":
            g = [min(g, key=lambda x: x["midi"])]
        else:
            g = sorted(g, key=lambda x: -x["amp"])[: len(tuning)]
        groups.append((t, sorted(g, key=lambda x: x["midi"])))

    # 2. Digitação.
    fingerings = fretting.assign([[n["midi"] for n in g] for _, g in groups], tuning, capo, max_fret)

    # 3. Monta os eventos com técnicas.
    tpm = 4 * SUB
    prev_single = None  # (nota, corda, casa, nota_do_evento) da nota isolada anterior
    for gi, ((tick, g), fing) in enumerate(zip(groups, fingerings)):
        if not fing:
            continue
        m_idx, local = divmod(tick, tpm)
        nxt = groups[gi + 1][0] if gi + 1 < len(groups) else tick + SUB * 4
        longest = max(n["end_tick"] for n in g) - tick
        # Duração limitada pelo próximo evento e pelo fim do compasso.
        dur = int(max(1, min(round(longest), nxt - tick, tpm - local)))
        evnotes = []
        placed = {fretting.fold(n["midi"], tuning, capo, max_fret): n for n in g}
        for s, f in fing:
            src = placed.get(tuning[s] + capo + f)
            fx = {}
            if src is not None:
                bend, vib, tail = _bend_info(src.get("bends"), src["dur"])
                if bend and f > 0:  # corda solta não faz bend
                    fx["b"] = bend
                if vib:
                    fx["v"] = True
            evnotes.append({"s": s, "f": f, "fx": fx, "_src": src})

        # Detecta legato/slide entre notas isoladas seguidas na mesma corda.
        if len(evnotes) == 1 and prev_single is not None:
            pn, ps, pf, pnote = prev_single
            cur = evnotes[0]
            src = cur["_src"]
            if src is not None and cur["s"] == ps and cur["f"] != pf:
                gap = src["start"] - (pn["start"] + pn["dur"])
                d = cur["f"] - pf
                if gap < 0.05 and src["start"] - pn["start"] < 0.6 and abs(d) <= 5:
                    _, _, tail = _bend_info(pn.get("bends"), pn["dur"])
                    if abs(tail) >= 0.7 and np.sign(tail) == np.sign(d) and "b" not in pnote["fx"]:
                        pnote["fx"]["sl"] = "up" if d > 0 else "down"
                    elif src["amp"] < pn["amp"] * 0.85:
                        cur["fx"]["h" if d > 0 else "p"] = True
        prev_single = None
        if len(evnotes) == 1 and evnotes[0]["_src"] is not None:
            prev_single = (evnotes[0]["_src"], evnotes[0]["s"], evnotes[0]["f"], evnotes[0])

        tab["measures"][m_idx]["events"].append({"tick": local, "dur": dur, "notes": evnotes})

    # Remove a referência interna à nota de origem.
    for m in tab["measures"]:
        for e in m["events"]:
            for n in e["notes"]:
                n.pop("_src", None)
    return tab


def attach_chords(tab: dict, chords: list[dict]):
    """Coloca os acordes detectados na batida em que cada um começa."""
    ms = [m["beatTimes"] for m in tab["measures"] if m.get("beatTimes")]
    if not ms or len(ms) != len(tab["measures"]):
        return
    B = _beat_axis(ms)
    last = None
    for m in tab["measures"]:
        m["chords"] = []
    for c in chords:
        b = int(round(_to_beats(c["time"], B)))
        mi, beat = divmod(b, 4)
        if 0 <= mi < len(tab["measures"]) and c["name"] != last:
            tab["measures"][mi]["chords"].append({"beat": beat, "name": c["name"]})
            last = c["name"]
