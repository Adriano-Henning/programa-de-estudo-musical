"""Importação do YouTube: valida links e lê metadados pela API oEmbed pública do YouTube.

O áudio do vídeo não é baixado: os termos do YouTube só permitem reproduzir o conteúdo no
próprio player (que o app incorpora para comparação). A análise usa um arquivo enviado pelo usuário.
"""
import re
from urllib.parse import parse_qs, urlparse

import httpx

from . import search

HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be",
         "youtube-nocookie.com", "www.youtube-nocookie.com"}
ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
AUDIO_NOTICE = ("O YouTube não autoriza baixar o áudio dos vídeos fora do próprio player. "
                "Para analisar, envie um arquivo de áudio desta música que você tenha direito de usar "
                "(sua gravação, uma compra ou um arquivo licenciado). O vídeo fica vinculado ao projeto para comparação.")

# Trechos entre parênteses/colchetes que não fazem parte do nome da música.
_NOISE = re.compile(r"\s*[(\[][^)\]]*\b(official|oficial|video|vídeo|clipe|clip|audio|áudio|lyrics?|letra|"
                    r"visualizer|hd|hq|4k|mv|music video)\b[^)\]]*[)\]]", re.I)
_CHANNEL_NOISE = re.compile(r"\s*(- topic|vevo|official|oficial|tv)$", re.I)


class Unavailable(Exception):
    """Vídeo inexistente, removido ou privado."""


class Restricted(Exception):
    """O YouTube não fornece os dados do vídeo (restrito ou com incorporação desativada)."""


def video_id(url: str) -> str:
    """Extrai o id de 11 caracteres de qualquer formato comum de link do YouTube."""
    url = (url or "").strip()
    if not url:
        raise ValueError("Cole o link de um vídeo do YouTube.")
    if not re.match(r"^https?://", url, re.I):
        url = "https://" + url
    u = urlparse(url)
    host = (u.hostname or "").lower()
    if host not in HOSTS:
        raise ValueError("Esse link não é do YouTube.")
    q = parse_qs(u.query)
    if host == "youtu.be":
        vid = u.path.strip("/").split("/")[0]
    elif u.path.rstrip("/") == "/watch":
        vid = q.get("v", [""])[0]
    else:
        m = re.match(r"^/(shorts|embed|live|v)/([^/?#]+)", u.path)
        vid = m.group(2) if m else ""
    if not vid and "list" in q:
        raise ValueError("Esse é um link de playlist. Abra o vídeo da música e copie o link dele.")
    if not ID_RE.match(vid or ""):
        raise ValueError("O link não aponta para um vídeo válido (ex.: youtube.com/watch?v=…).")
    return vid


def split_title(video_title: str, channel: str) -> tuple[str, str]:
    """'Artista - Música (Official Video)' -> ('Música', 'Artista'); sem traço, o artista vem do canal."""
    t = _NOISE.sub("", video_title).split(" | ")[0].strip()  # "… | Canal" costuma ser sufixo
    for sep in (" - ", " – ", " — ", " -- "):
        if sep in t:
            artist, title = t.split(sep, 1)
            return title.strip(" \"'“”"), artist.strip()
    return t.strip(" \"'“”"), _CHANNEL_NOISE.sub("", channel or "").strip()


def info(url: str) -> dict:
    """Metadados do vídeo (oEmbed) + identificação da música no MusicBrainz, quando possível."""
    vid = video_id(url)
    canonical = f"https://www.youtube.com/watch?v={vid}"
    try:
        r = httpx.get("https://www.youtube.com/oembed", params={"url": canonical, "format": "json"},
                      headers={"User-Agent": search.UA}, timeout=10)
    except httpx.HTTPError:
        raise ConnectionError("Não foi possível consultar o YouTube agora. Verifique sua conexão.")
    if r.status_code in (400, 404):
        raise Unavailable("Vídeo não encontrado: ele pode ter sido removido, ser privado ou o link está incompleto.")
    if r.status_code in (401, 403):
        raise Restricted("O YouTube não fornece os dados deste vídeo (restrito por idade, região ou com "
                         "incorporação desativada). Você ainda pode enviar o áudio e informar título e artista.")
    if r.status_code >= 400:
        raise ConnectionError(f"O YouTube respondeu com erro {r.status_code}.")
    j = r.json()
    title, artist = split_title(j.get("title", ""), j.get("author_name", ""))

    # Confirma a música no MusicBrainz (também dá a duração esperada da gravação).
    identified, errors = [], []
    try:
        identified = search._musicbrainz(title, artist)[:3]
    except Exception as e:
        errors.append(f"MusicBrainz indisponível: {e}")
    best = identified[0] if identified and (identified[0].get("score") or 0) >= 90 else None
    return {
        "video_id": vid,
        "url": canonical,
        "video_title": j.get("title", ""),
        "channel": j.get("author_name", ""),
        "channel_url": j.get("author_url", ""),
        "thumbnail": f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
        "title": best["title"] if best else title,
        "artist": best["artist"] if best else artist,
        "duration": best.get("typical_length_s") if best else None,
        "identified": identified,
        "errors": errors,
        "audio": {"available": False, "notice": AUDIO_NOTICE},
    }


def clean_source(s: dict) -> dict:
    """Valida o vínculo com o YouTube enviado no upload e guarda só os campos conhecidos."""
    vid = video_id(s.get("url") or f"https://youtu.be/{s.get('video_id', '')}")
    keep = {k: s[k] for k in ("video_title", "channel", "channel_url", "duration", "settings") if k in s}
    return {"type": "youtube", "video_id": vid, "url": f"https://www.youtube.com/watch?v={vid}",
            "thumbnail": f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg", **keep}
