"""Escolha de corda/casa: busca de Viterbi sobre digitações tocáveis.

Cada evento (notas simultâneas) recebe digitações candidatas; o caminho escolhido minimiza
a abertura da mão dentro do acorde e o deslocamento da mão entre eventos.
"""
from itertools import product

Fingering = tuple[tuple[int, int], ...]  # ((corda, casa), ...) na ordem das notas ordenadas


def positions(pitch: int, tuning: list[int], capo: int, max_fret: int):
    """Todas as (corda, casa) onde a nota pode ser tocada."""
    out = []
    for s, open_p in enumerate(tuning):
        f = pitch - open_p - capo
        if 0 <= f <= max_fret:
            out.append((s, f))
    return out


def fold(pitch: int, tuning: list[int], capo: int, max_fret: int) -> int:
    """Desloca a nota por oitavas até caber na extensão do instrumento."""
    lo, hi = tuning[0] + capo, tuning[-1] + capo + max_fret
    while pitch < lo:
        pitch += 12
    while pitch > hi:
        pitch -= 12
    return pitch


def _candidates(pitches, tuning, capo, max_fret, limit=40):
    """Combinações sem corda repetida, das mais confortáveis para as menos."""
    opts = [positions(p, tuning, capo, max_fret) for p in pitches]
    if any(not o for o in opts):
        return []
    res = []
    for combo in product(*opts):
        strings = [s for s, _ in combo]
        if len(set(strings)) != len(strings):
            continue
        res.append(tuple(combo))
    res.sort(key=lambda c: shape_cost(c, False))
    return res[:limit]


def shape_cost(c: Fingering, prefer_low: bool) -> float:
    """Custo de um formato: abertura entre casas, altura no braço e cordas puladas."""
    fretted = [f for _, f in c if f > 0]
    cost = 0.0
    if fretted:
        span = max(fretted) - min(fretted)
        cost += span * 0.3 + max(0, span - 3) * 3.0
        cost += (sum(fretted) / len(fretted)) * (0.35 if prefer_low else 0.12)
    if len(c) > 1:
        ss = sorted(s for s, _ in c)
        cost += ((ss[-1] - ss[0] + 1) - len(ss)) * 0.4  # cordas puladas dentro do acorde
    return cost


def _hand(c: Fingering):
    """Posição média da mão (None se só cordas soltas)."""
    fretted = [f for _, f in c if f > 0]
    return sum(fretted) / len(fretted) if fretted else None


def _move(a: Fingering, b: Fingering) -> float:
    """Custo de mover a mão entre dois formatos; saltos grandes pesam mais."""
    pa, pb = _hand(a), _hand(b)
    if pa is None or pb is None:
        return 0.2
    d = abs(pa - pb)
    return d * 0.4 + (1.5 if d > 5 else 0.0)


def assign(events: list[list[int]], tuning: list[int], capo: int, max_fret: int,
           prefer_low: bool = False, beam: int = 30) -> list[Fingering]:
    """events: listas de notas ordenadas. Devolve uma digitação por evento (alinhada às notas).

    Se as notas não couberem juntas, descarta as mais agudas até existir uma digitação.
    """
    cands: list[list[Fingering]] = []
    for ps in events:
        ps = sorted(set(fold(p, tuning, capo, max_fret) for p in ps))[: len(tuning)]
        c = _candidates(ps, tuning, capo, max_fret)
        while not c and len(ps) > 1:
            ps = ps[:-1]
            c = _candidates(ps, tuning, capo, max_fret)
        cands.append(c or [()])

    if not cands:
        return []
    # Viterbi com poda (beam) e ponteiros de volta: alive = [(custo, índice_candidato)].
    alive = sorted(((shape_cost(c, prefer_low), i) for i, c in enumerate(cands[0])))[:beam]
    back: list[dict[int, int]] = [{}]
    for k in range(1, len(cands)):
        cur, bp = [], {}
        for j, c in enumerate(cands[k]):
            cost, i = min(((pc + _move(cands[k - 1][pi], c), pi) for pc, pi in alive))
            cur.append((cost + shape_cost(c, prefer_low), j))
            bp[j] = i
        cur.sort()
        alive = cur[:beam]
        back.append(bp)
    # Reconstrói o melhor caminho de trás para frente.
    j = min(alive)[1]
    path = [j]
    for k in range(len(cands) - 1, 0, -1):
        j = back[k][j]
        path.append(j)
    path.reverse()
    return [cands[k][j] for k, j in enumerate(path)]
