"""Estado do app, configurações, YouTube, busca e painel inicial."""

from fastapi import APIRouter, Body, HTTPException

from .. import db, search, youtube
from ..audio import separation
from ..config import api_key, credentials, load_settings, save_settings
from ..music import theory
from .chats import chats as list_chats
from .projects import project_out

router = APIRouter(prefix="/api")


@router.get("/health")
def health():
    ok, err = separation.available()
    return {"ok": True, "separation": ok, "separation_error": err, "ai_configured": bool(api_key())}


@router.get("/settings")
def get_settings():
    s = load_settings()
    provider, k = credentials()
    hint = lambda v: f"…{v[-4:]}" if v else ""  # nunca devolve a chave completa ao navegador
    return {"model": s["model"], "effort": s["effort"], "provider": s["provider"], "active_provider": provider if k else "",
            "api_key_set": bool(k), "api_key_hint": hint(k),
            "anthropic_key_hint": hint(s["anthropic_api_key"]), "gateway_key_hint": hint(s["ai_gateway_api_key"])}


@router.put("/settings")
def put_settings(body: dict = Body(...)):
    patch = {k: v for k, v in body.items() if k in ("model", "effort", "provider", "anthropic_api_key", "ai_gateway_api_key")}
    if patch.get("provider") and patch["provider"] not in ("anthropic", "gateway"):
        raise HTTPException(400, "Provedor inválido.")
    if patch.get("effort") and patch["effort"] not in ("low", "medium", "high", "xhigh", "max"):
        raise HTTPException(400, "Esforço inválido.")
    save_settings(patch)
    return get_settings()


@router.get("/youtube/info")
def youtube_info(url: str):
    """Valida o link e devolve título, artista, canal, miniatura e o aviso sobre o áudio."""
    try:
        return youtube.info(url)
    except youtube.Unavailable as e:
        raise HTTPException(404, str(e))
    except youtube.Restricted as e:
        raise HTTPException(403, str(e))
    except ConnectionError as e:
        raise HTTPException(502, str(e))


@router.get("/tunings")
def tunings():
    return {k: v for k, v in theory.TUNINGS.items()}


@router.get("/search")
def do_search(title: str, artist: str = ""):
    return search.search(title, artist)


@router.get("/dashboard")
def dashboard():
    """Tudo o que a tela inicial mostra, numa só chamada."""
    return {
        "projects": [project_out(p) for p in db.q("SELECT * FROM projects ORDER BY updated DESC LIMIT 8")],
        "tabs": db.q("""SELECT t.id,t.name,t.instrument,t.favorite,t.project_id,t.updated,p.name AS project
                        FROM tabs t LEFT JOIN projects p ON p.id=t.project_id ORDER BY t.updated DESC LIMIT 8"""),
        "uploads": db.q("""SELECT id,name,artist,audio_name,created FROM projects WHERE audio_file IS NOT NULL
                           ORDER BY created DESC LIMIT 8"""),
        "favorites": db.q("""SELECT 'project' AS kind,id,name,updated FROM projects WHERE favorite=1
                             UNION ALL SELECT 'tab',id,name,updated FROM tabs WHERE favorite=1
                             ORDER BY updated DESC LIMIT 10"""),
        "chats": list_chats()[:8],
        "folders": db.q("""SELECT f.*, (SELECT COUNT(*) FROM projects WHERE folder_id=f.id) AS projects
                           FROM folders f ORDER BY name"""),
        "counts": {"projects": db.q1("SELECT COUNT(*) AS n FROM projects")["n"],
                   "tabs": db.q1("SELECT COUNT(*) AS n FROM tabs")["n"],
                   "chats": db.q1("SELECT COUNT(*) AS n FROM chats")["n"]},
    }
