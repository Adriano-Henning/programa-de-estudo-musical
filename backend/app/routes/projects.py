"""Projetos: upload, análise, separação e identificação de instrumentos."""
import json
import shutil
import subprocess
from pathlib import Path

from fastapi import APIRouter, Body, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse

from .. import db, jobs, services, youtube
from ..audio import analysis, instruments, separation
from ..audio.loader import SUPPORTED
from ..config import FILES_DIR
from ..music import tabgen, theory
from .common import BROWSER_PLAYABLE, LABELS, project_dir, project_or_404

router = APIRouter(prefix="/api")


def project_out(p, full=False):
    """Projeto para a resposta: resumo da análise (ou completa), tabs e jobs ativos."""
    p = dict(p)
    a = p.get("analysis")
    if a and not full:
        p["analysis"] = {k: a[k] for k in ("duration", "bpm", "key", "tuning_cents") if k in a}
    p["tabs"] = db.q("SELECT id,name,instrument,favorite,created,updated FROM tabs WHERE project_id=? ORDER BY updated DESC",
                     (p["id"],))
    p["jobs"] = jobs.for_project(p["id"])
    return p


@router.get("/projects")
def projects():
    return [project_out(p) for p in db.q("SELECT * FROM projects ORDER BY updated DESC")]


def _run_analysis(pid):
    """Agenda a análise do áudio em segundo plano."""
    p = project_or_404(pid)
    path = project_dir(pid) / p["audio_file"]

    def work(progress):
        a = analysis.analyze(path, progress)
        db.ex("UPDATE projects SET analysis=?, updated=? WHERE id=?", (db.dumps(a), db.now(), pid))

    return jobs.start("analysis", pid, work)


@router.post("/projects")
async def upload_project(file: UploadFile = File(...), name: str = Form(""), artist: str = Form(""),
                         folder_id: str = Form(""), source: str = Form("")):
    origin = None
    if source:  # vínculo opcional com um vídeo do YouTube (só metadados; o áudio vem do arquivo)
        try:
            origin = youtube.clean_source(json.loads(source))
        except (json.JSONDecodeError, AttributeError):
            raise HTTPException(400, "Origem do projeto inválida.")
    ext = Path(file.filename or "").suffix.lower()
    if ext not in SUPPORTED:
        raise HTTPException(400, f"Formato não suportado ({ext or 'sem extensão'}). Use MP3, WAV, FLAC, OGG, M4A…")
    pid = db.new_id()
    d = project_dir(pid)
    dest = d / f"original{ext}"
    with dest.open("wb") as f:
        shutil.copyfileobj(file.file, f)
    if dest.stat().st_size == 0:
        shutil.rmtree(d, ignore_errors=True)
        raise HTTPException(400, "Arquivo vazio.")
    audio_file = dest.name
    if ext not in BROWSER_PLAYABLE:  # converte para o navegador conseguir tocar
        import imageio_ffmpeg
        out = d / "original.wav"
        r = subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-v", "error", "-y", "-i", str(dest), str(out)],
                           capture_output=True)
        if r.returncode != 0:
            shutil.rmtree(d, ignore_errors=True)
            raise HTTPException(400, "Não foi possível decodificar o arquivo de áudio.")
        audio_file = out.name
    title = name.strip() or Path(file.filename).stem
    db.ex("""INSERT INTO projects(id,name,artist,folder_id,audio_file,audio_name,source,created,updated)
             VALUES(?,?,?,?,?,?,?,?,?)""",
          (pid, title, artist.strip(), folder_id or None, audio_file, file.filename,
           db.dumps(origin) if origin else None, db.now(), db.now()))
    job = _run_analysis(pid)
    return {"project": project_out(project_or_404(pid)), "job": job}


@router.post("/projects/blank")
def blank_project(body: dict = Body(...)):
    """Projeto sem áudio com uma tab vazia."""
    pid = db.new_id()
    db.ex("INSERT INTO projects(id,name,artist,folder_id,created,updated) VALUES(?,?,?,?,?,?)",
          (pid, body.get("name") or "Novo projeto", body.get("artist", ""), body.get("folder_id"), db.now(), db.now()))
    inst = body.get("instrument", "guitar")
    tuning = list(theory.TUNINGS["bass" if inst == "bass" else "guitar"].values())[0]
    data = tabgen.empty_tab(inst, tuning, float(body.get("bpm") or 100), int(body.get("measures") or 16))
    tab = services.create_tab(pid, f"{body.get('name') or 'Nova tab'} — {LABELS.get(inst, inst)}", data)
    return {"project": project_out(project_or_404(pid)), "tab": tab}


@router.get("/projects/{pid}")
def get_project(pid: str):
    p = project_out(project_or_404(pid), full=True)
    p["chats"] = db.q("SELECT id,title,updated FROM chats WHERE project_id=? ORDER BY updated DESC", (pid,))
    return p


@router.patch("/projects/{pid}")
def patch_project(pid: str, body: dict = Body(...)):
    project_or_404(pid)
    for k in ("name", "artist", "folder_id"):
        if k in body:
            db.ex(f"UPDATE projects SET {k}=?, updated=? WHERE id=?", (body[k] or None if k == "folder_id" else body[k],
                                                                       db.now(), pid))
    if "favorite" in body:
        db.ex("UPDATE projects SET favorite=? WHERE id=?", (int(bool(body["favorite"])), pid))
    return project_out(project_or_404(pid))


@router.delete("/projects/{pid}")
def delete_project(pid: str):
    project_or_404(pid)
    for t in db.q("SELECT id FROM tabs WHERE project_id=?", (pid,)):
        db.ex("DELETE FROM tab_versions WHERE tab_id=?", (t["id"],))
    db.ex("DELETE FROM tabs WHERE project_id=?", (pid,))
    db.ex("DELETE FROM chats WHERE project_id=?", (pid,))
    db.ex("DELETE FROM projects WHERE id=?", (pid,))
    shutil.rmtree(FILES_DIR / pid, ignore_errors=True)
    return {"ok": True}


@router.get("/projects/{pid}/audio")
def project_audio(pid: str, stem: str = "mix"):
    """Serve o áudio original ou uma faixa separada."""
    p = project_or_404(pid)
    if stem == "mix":
        if not p.get("audio_file"):
            raise HTTPException(404, "Projeto sem áudio.")
        return FileResponse(project_dir(pid) / p["audio_file"])
    st = (p.get("stems") or {}).get("stems", {}).get(stem)
    if not st:
        raise HTTPException(404, "Faixa separada não encontrada.")
    return FileResponse(project_dir(pid) / "stems" / st["file"])


@router.post("/projects/{pid}/analyze")
def reanalyze(pid: str):
    if not project_or_404(pid).get("audio_file"):
        raise HTTPException(400, "Projeto sem áudio.")
    return _run_analysis(pid)


def start_separation(pid: str):
    """Valida e agenda a separação de instrumentos (usada pela API e pelo chat)."""
    p = project_or_404(pid)
    if not p.get("audio_file"):
        raise HTTPException(400, "Projeto sem áudio.")
    ok, err = separation.available()
    if not ok:
        raise HTTPException(503, err)
    if any(j["kind"] == "separation" for j in jobs.for_project(pid)):
        raise HTTPException(409, "A separação já está em andamento.")
    path = project_dir(pid) / p["audio_file"]

    def work(progress):
        res = separation.separate(path, project_dir(pid) / "stems", progress)
        db.ex("UPDATE projects SET stems=?, updated=? WHERE id=?", (db.dumps(res), db.now(), pid))

    return jobs.start("separation", pid, work, heavy=True)


def _range(body: dict, duration: float) -> tuple[float | None, float | None]:
    """Valida o trecho pedido (segundos); None = música inteira."""
    start, end = body.get("start"), body.get("end")
    start = float(start) if start not in (None, "") else None
    end = float(end) if end not in (None, "") else None
    if start is not None and start <= 0.05:
        start = None
    if end is not None and end >= duration - 0.05:
        end = None
    if start is not None and end is not None and end - start < 2:
        raise HTTPException(400, "Selecione um trecho de pelo menos 2 segundos.")
    if start is not None and start >= duration:
        raise HTTPException(400, "O início do trecho está depois do fim da música.")
    return start, end


@router.post("/projects/{pid}/detect")
def detect_instruments(pid: str, body: dict = Body(default={})):
    """Separa (só o trecho, se houver) e identifica quais instrumentos tocam, para transcrever cada um."""
    p = project_or_404(pid)
    if not p.get("audio_file"):
        raise HTTPException(400, "Projeto sem áudio.")
    a = p.get("analysis")
    if not a:
        raise HTTPException(400, "Aguarde a análise do áudio terminar.")
    start, end = _range(body, a["duration"])
    if any(j["kind"] in ("separation", "detection") for j in jobs.for_project(pid)):
        raise HTTPException(409, "Já há uma separação em andamento neste projeto.")
    use_sep = body.get("separate", True)
    identify = body.get("identify", True)  # False: só garante a separação do trecho (retranscrição)
    ok, _ = separation.available()
    path = project_dir(pid) / p["audio_file"]

    def work(progress):
        stems = project_or_404(pid).get("stems")
        separated = False
        if use_sep and ok:
            if not separation.covers(stems, start, end, a["duration"]):
                stems = separation.separate(path, project_dir(pid) / "stems",
                                            lambda f, m: progress(0.9 * f, m), start, end, stems)
                db.ex("UPDATE projects SET stems=?, updated=? WHERE id=?", (db.dumps(stems), db.now(), pid))
            else:
                progress(0.9, "Instrumentos já separados neste trecho")
            separated = True
        if not identify:
            return {"parts": [], "separated": separated, "start": start, "end": end, "reason": ""}
        progress(0.92, "Identificando instrumentos")
        if separated:
            parts = instruments.detect(project_dir(pid) / "stems", stems["stems"], path, start, end)
        else:
            parts = instruments.fallback_parts()
        res = {"parts": parts, "separated": separated, "start": start, "end": end,
               "reason": "" if separated else ("separação desligada" if not use_sep else "Demucs indisponível")}
        # Guarda o resultado para o chat e o editor saberem o que foi identificado.
        cur = project_or_404(pid).get("stems") or {}
        if separated:
            cur["detection"] = res
            db.ex("UPDATE projects SET stems=? WHERE id=?", (db.dumps(cur), pid))
        progress(1.0, "Instrumentos identificados")
        return res

    return jobs.start("detection", pid, work, heavy=True)


@router.post("/projects/{pid}/separate")
def separate(pid: str):
    return start_separation(pid)


@router.get("/jobs/{jid}")
def job(jid: str):
    j = jobs.get(jid)
    if not j:
        raise HTTPException(404, "Tarefa não encontrada.")
    return j
