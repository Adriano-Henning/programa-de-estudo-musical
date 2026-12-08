"""Busca de tabs: identifica a música no MusicBrainz e gera links para os sites originais.

Nunca copiamos tabs de terceiros: os resultados apontam para a busca de cada site.
"""
import time
from urllib.parse import quote_plus

import httpx

from . import db

UA = "ProgramaDeEstudoMusical/0.1 (local desktop app)"
_last_call = 0.0


def _musicbrainz(title: str, artist: str) -> list[dict]:
    """Gravações candidatas, sem duplicatas de título/artista."""
    global _last_call
    q = f'recording:"{title}"' + (f' AND artist:"{artist}"' if artist else "")
    wait = 1.1 - (time.time() - _last_call)  # o MusicBrainz pede no máximo 1 requisição/segundo
    if wait > 0:
        time.sleep(wait)
    _last_call = time.time()
    for attempt in range(3):  # 503 = limite de requisições; tenta de novo com espera
        r = httpx.get("https://musicbrainz.org/ws/2/recording", params={"query": q, "fmt": "json", "limit": 25},
                      headers={"User-Agent": UA}, timeout=15)
        if r.status_code != 503:
            break
        time.sleep(1.5 * (attempt + 1))
    _last_call = time.time()
    r.raise_for_status()
    seen, out, lengths = set(), [], {}
    for rec in r.json().get("recordings", []):
        a = " & ".join(c.get("name", "") for c in rec.get("artist-credit", []) if isinstance(c, dict))
        key = (rec.get("title", "").lower(), a.lower())
        if rec.get("length"):  # todas as gravações com o mesmo nome entram na duração típica
            lengths.setdefault(key, []).append(rec["length"] / 1000)
        if key in seen:
            continue
        seen.add(key)
        rel = (rec.get("releases") or [{}])[0]
        out.append({
            "title": rec.get("title"), "artist": a, "album": rel.get("title"),
            "year": (rel.get("date") or "")[:4], "length_s": round((rec.get("length") or 0) / 1000),
            "score": rec.get("score"), "mbid": rec.get("id"),
            "musicbrainz_url": f"https://musicbrainz.org/recording/{rec.get('id')}",
        })
    for o in out:  # mediana: edições, remixes e trechos não distorcem a duração típica
        ls = sorted(lengths.get(((o["title"] or "").lower(), o["artist"].lower()), []))
        o["typical_length_s"] = round(ls[len(ls) // 2]) if ls else None
    return out[:8]


def source_links(title: str, artist: str) -> list[dict]:
    """Links para a página de busca de cada fonte de tabs."""
    q = quote_plus(f"{artist} {title}".strip())
    return [
        {"source": "Songsterr", "kind": "Guitarra, baixo e bateria (player interativo)",
         "url": f"https://www.songsterr.com/?pattern={q}"},
        {"source": "Ultimate Guitar", "kind": "Tabs, cifras e baixo (envios da comunidade)",
         "url": f"https://www.ultimate-guitar.com/search.php?search_type=title&value={q}"},
        {"source": "Cifra Club", "kind": "Cifras e tabs para violão/guitarra",
         "url": f"https://www.google.com/search?q=site%3Acifraclub.com.br+{q}"},
        {"source": "Guitar Pro (mySongBook)", "kind": "Tabs oficiais licenciadas (pagas)",
         "url": f"https://www.mysongbook.com/search?q={q}"},
    ]


def search(title: str, artist: str = "") -> dict:
    """Junta identificação, links externos e tabs locais numa só resposta."""
    title, artist = title.strip(), artist.strip()
    if not title:
        raise ValueError("Informe o nome da música.")
    errors = []
    try:
        recordings = _musicbrainz(title, artist)
    except Exception as e:
        recordings, errors = [], [f"MusicBrainz indisponível: {e}"]
    like = f"%{title}%"
    local = db.q("""SELECT t.id, t.name, t.instrument, p.name AS project, p.artist, t.project_id
                    FROM tabs t LEFT JOIN projects p ON p.id=t.project_id
                    WHERE t.name LIKE ? OR p.name LIKE ? ORDER BY t.updated DESC LIMIT 20""", (like, like))
    return {
        "query": {"title": title, "artist": artist},
        "identified": recordings,
        "external": source_links(title, artist),
        "local": local,
        "errors": errors,
        "notice": "Links externos levam à busca de cada site. O conteúdo não foi verificado pelo "
                  "Programa de Estudo Musical; tabs enviadas pela comunidade podem conter erros. Respeite os termos de uso de cada fonte.",
    }
