"""API REST do Programa de Estudo Musical."""
import json
import shutil
import subprocess
from pathlib import Path

import numpy as np
from fastapi import Body, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from . import db, jobs, search, services, youtube
from .ai import chat as ai_chat
from .audio import analysis, instruments, separation
from .audio.loader import SUPPORTED
from .config import FILES_DIR, api_key, credentials, load_settings, save_settings
from .music import tabgen, theory, transform

app = FastAPI(title="Programa de Estudo Musical")
db.init()

LABELS = {"guitar": "Guitarra", "acoustic": "Violão", "bass": "Baixo"}
SOURCE_LABELS = {"mix": "mix completo", "guitar": "guitarra isolada", "bass": "baixo isolado",
                 "other": "outros", "piano": "piano", "vocals": "voz"}
# Formatos que o navegador toca direto; os demais são convertidos para WAV no upload.
BROWSER_PLAYABLE = {".mp3", ".wav", ".ogg", ".oga", ".flac", ".m4a", ".aac", ".opus", ".webm"}


# Erros de domínio viram respostas HTTP com a mensagem em "detail".
@app.exception_handler(services.NotFound)
async def _nf(_, e):
    return JSONResponse({"detail": str(e)}, status_code=404)


@app.exception_handler(ValueError)
async def _ve(_, e):
    return JSONResponse({"detail": str(e)}, status_code=400)


def _project(pid):
    """Busca o projeto ou responde 404."""
    p = db.q1("SELECT * FROM projects WHERE id=?", (pid,))
    if not p:
        raise HTTPException(404, "Projeto não encontrado.")
    return p


def _pdir(pid) -> Path:
    """Pasta de arquivos do projeto (criada se faltar)."""
    d = FILES_DIR / pid
    d.mkdir(exist_ok=True)
    return d


# ---------- sistema ----------
@app.get("/api/health")
def health():
    ok, err = separation.available()
    return {"ok": True, "separation": ok, "separation_error": err, "ai_configured": bool(api_key())}


@app.get("/api/settings")
def get_settings():
    s = load_settings()
    provider, k = credentials()
    hint = lambda v: f"…{v[-4:]}" if v else ""  # nunca devolve a chave completa ao navegador
    return {"model": s["model"], "effort": s["effort"], "provider": s["provider"], "active_provider": provider if k else "",
            "api_key_set": bool(k), "api_key_hint": hint(k),
            "anthropic_key_hint": hint(s["anthropic_api_key"]), "gateway_key_hint": hint(s["ai_gateway_api_key"])}


@app.put("/api/settings")
def put_settings(body: dict = Body(...)):
    patch = {k: v for k, v in body.items() if k in ("model", "effort", "provider", "anthropic_api_key", "ai_gateway_api_key")}
    if patch.get("provider") and patch["provider"] not in ("anthropic", "gateway"):
        raise HTTPException(400, "Provedor inválido.")
    if patch.get("effort") and patch["effort"] not in ("low", "medium", "high", "xhigh", "max"):
        raise HTTPException(400, "Esforço inválido.")
    save_settings(patch)
    return get_settings()


@app.get("/api/youtube/info")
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


@app.get("/api/tunings")
def tunings():
    return {k: v for k, v in theory.TUNINGS.items()}


# ---------- pastas ----------
@app.get("/api/folders")
def folders():
    return db.q("SELECT * FROM folders ORDER BY name")


@app.post("/api/folders")
def create_folder(body: dict = Body(...)):
    name = (body.get("name") or "").strip()
    if not name:
        raise HTTPException(400, "Nome da pasta é obrigatório.")
    fid = db.new_id()
    db.ex("INSERT INTO folders VALUES(?,?,?)", (fid, name, db.now()))
    return db.q1("SELECT * FROM folders WHERE id=?", (fid,))


@app.delete("/api/folders/{fid}")
def delete_folder(fid: str):
    # Itens da pasta não são apagados, só ficam sem pasta.
    db.ex("UPDATE projects SET folder_id=NULL WHERE folder_id=?", (fid,))
    db.ex("UPDATE tabs SET folder_id=NULL WHERE folder_id=?", (fid,))
    db.ex("DELETE FROM folders WHERE id=?", (fid,))
    return {"ok": True}


# ---------- projetos ----------
def _project_out(p, full=False):
    """Projeto para a resposta: resumo da análise (ou completa), tabs e jobs ativos."""
    p = dict(p)
    a = p.get("analysis")
    if a and not full:
        p["analysis"] = {k: a[k] for k in ("duration", "bpm", "key", "tuning_cents") if k in a}
    p["tabs"] = db.q("SELECT id,name,instrument,favorite,created,updated FROM tabs WHERE project_id=? ORDER BY updated DESC",
                     (p["id"],))
    p["jobs"] = jobs.for_project(p["id"])
    return p


@app.get("/api/projects")
def projects():
    return [_project_out(p) for p in db.q("SELECT * FROM projects ORDER BY updated DESC")]


def _run_analysis(pid):
    """Agenda a análise do áudio em segundo plano."""
    p = _project(pid)
    path = _pdir(pid) / p["audio_file"]

    def work(progress):
        a = analysis.analyze(path, progress)
        db.ex("UPDATE projects SET analysis=?, updated=? WHERE id=?", (db.dumps(a), db.now(), pid))

    return jobs.start("analysis", pid, work)


# Upload de áudio: cria o projeto e já dispara a análise.
@app.post("/api/projects")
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
    d = _pdir(pid)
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
    return {"project": _project_out(_project(pid)), "job": job}


@app.post("/api/projects/blank")
def blank_project(body: dict = Body(...)):
    """Projeto sem áudio com uma tab vazia."""
    pid = db.new_id()
    db.ex("INSERT INTO projects(id,name,artist,folder_id,created,updated) VALUES(?,?,?,?,?,?)",
          (pid, body.get("name") or "Novo projeto", body.get("artist", ""), body.get("folder_id"), db.now(), db.now()))
    inst = body.get("instrument", "guitar")
    tuning = list(theory.TUNINGS["bass" if inst == "bass" else "guitar"].values())[0]
    data = tabgen.empty_tab(inst, tuning, float(body.get("bpm") or 100), int(body.get("measures") or 16))
    tab = services.create_tab(pid, f"{body.get('name') or 'Nova tab'} — {LABELS.get(inst, inst)}", data)
    return {"project": _project_out(_project(pid)), "tab": tab}


@app.get("/api/projects/{pid}")
def get_project(pid: str):
    p = _project_out(_project(pid), full=True)
    p["chats"] = db.q("SELECT id,title,updated FROM chats WHERE project_id=? ORDER BY updated DESC", (pid,))
    return p


@app.patch("/api/projects/{pid}")
def patch_project(pid: str, body: dict = Body(...)):
    _project(pid)
    for k in ("name", "artist", "folder_id"):
        if k in body:
            db.ex(f"UPDATE projects SET {k}=?, updated=? WHERE id=?", (body[k] or None if k == "folder_id" else body[k],
                                                                       db.now(), pid))
    if "favorite" in body:
        db.ex("UPDATE projects SET favorite=? WHERE id=?", (int(bool(body["favorite"])), pid))
    return _project_out(_project(pid))


@app.delete("/api/projects/{pid}")
def delete_project(pid: str):
    _project(pid)
    for t in db.q("SELECT id FROM tabs WHERE project_id=?", (pid,)):
        db.ex("DELETE FROM tab_versions WHERE tab_id=?", (t["id"],))
    db.ex("DELETE FROM tabs WHERE project_id=?", (pid,))
    db.ex("DELETE FROM chats WHERE project_id=?", (pid,))
    db.ex("DELETE FROM projects WHERE id=?", (pid,))
    shutil.rmtree(FILES_DIR / pid, ignore_errors=True)
    return {"ok": True}


@app.get("/api/projects/{pid}/audio")
def project_audio(pid: str, stem: str = "mix"):
    """Serve o áudio original ou uma faixa separada."""
    p = _project(pid)
    if stem == "mix":
        if not p.get("audio_file"):
            raise HTTPException(404, "Projeto sem áudio.")
        return FileResponse(_pdir(pid) / p["audio_file"])
    st = (p.get("stems") or {}).get("stems", {}).get(stem)
    if not st:
        raise HTTPException(404, "Faixa separada não encontrada.")
    return FileResponse(_pdir(pid) / "stems" / st["file"])


@app.post("/api/projects/{pid}/analyze")
def reanalyze(pid: str):
    if not _project(pid).get("audio_file"):
        raise HTTPException(400, "Projeto sem áudio.")
    return _run_analysis(pid)


def start_separation(pid: str):
    """Valida e agenda a separação de instrumentos (usada pela API e pelo chat)."""
    p = _project(pid)
    if not p.get("audio_file"):
        raise HTTPException(400, "Projeto sem áudio.")
    ok, err = separation.available()
    if not ok:
        raise HTTPException(503, err)
    if any(j["kind"] == "separation" for j in jobs.for_project(pid)):
        raise HTTPException(409, "A separação já está em andamento.")
    path = _pdir(pid) / p["audio_file"]

    def work(progress):
        res = separation.separate(path, _pdir(pid) / "stems", progress)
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


@app.post("/api/projects/{pid}/detect")
def detect_instruments(pid: str, body: dict = Body(default={})):
    """Separa (só o trecho, se houver) e identifica quais instrumentos tocam, para transcrever cada um."""
    p = _project(pid)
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
    path = _pdir(pid) / p["audio_file"]

    def work(progress):
        stems = _project(pid).get("stems")
        separated = False
        if use_sep and ok:
            if not separation.covers(stems, start, end, a["duration"]):
                stems = separation.separate(path, _pdir(pid) / "stems",
                                            lambda f, m: progress(0.9 * f, m), start, end, stems)
                db.ex("UPDATE projects SET stems=?, updated=? WHERE id=?", (db.dumps(stems), db.now(), pid))
            else:
                progress(0.9, "Instrumentos já separados neste trecho")
            separated = True
        if not identify:
            return {"parts": [], "separated": separated, "start": start, "end": end, "reason": ""}
        progress(0.92, "Identificando instrumentos")
        if separated:
            parts = instruments.detect(_pdir(pid) / "stems", stems["stems"], path, start, end)
        else:
            parts = instruments.fallback_parts()
        res = {"parts": parts, "separated": separated, "start": start, "end": end,
               "reason": "" if separated else ("separação desligada" if not use_sep else "Demucs indisponível")}
        # Guarda o resultado para o chat e o editor saberem o que foi identificado.
        cur = _project(pid).get("stems") or {}
        if separated:
            cur["detection"] = res
            db.ex("UPDATE projects SET stems=? WHERE id=?", (db.dumps(cur), pid))
        progress(1.0, "Instrumentos identificados")
        return res

    return jobs.start("detection", pid, work, heavy=True)


@app.post("/api/projects/{pid}/separate")
def separate(pid: str):
    return start_separation(pid)


@app.get("/api/jobs/{jid}")
def job(jid: str):
    j = jobs.get(jid)
    if not j:
        raise HTTPException(404, "Tarefa não encontrada.")
    return j


# ---------- tabs ----------
def _suggest_tuning(notes, instrument):
    """Sugere a afinação pela nota mais grave tocada com confiança."""
    strong = sorted(n["midi"] for n in notes if n["amp"] >= 0.4)
    if len(strong) < 10:
        return None, "notas insuficientes para inferir a afinação"
    # A nota mais grave precisa se repetir (3% das notas fortes, mínimo 3): uma ou duas notas
    # falsas graves, comuns em guitarra distorcida, não podem baixar a afinação da tab inteira.
    from collections import Counter
    count = Counter(strong)
    need = max(3, int(0.03 * len(strong)))
    low = min((m for m, c in count.items() if c >= need), default=int(np.percentile(strong, 5)))
    T = theory.TUNINGS["bass" if instrument == "bass" else "guitar"]
    if instrument == "bass":
        table = [(28, "Standard (E A D G)"), (27, "Meio tom abaixo (Eb)"), (26, "Drop D"), (0, "5 cordas (B E A D G)")]
    else:
        table = [(40, "Standard (E A D G B E)"), (39, "Meio tom abaixo (Eb)"), (38, "Drop D"),
                 (37, "Drop C#"), (0, "Drop C")]
    for lim, name in table:
        if low >= lim:
            return T[name], f"nota mais grave detectada: {theory.midi_name(low)}"
    return None, ""


@app.post("/api/projects/{pid}/tabs/from-notes")
def tab_from_notes(pid: str, body: dict = Body(...)):
    """Gera uma tab a partir das notas transcritas no navegador (Basic Pitch)."""
    p = _project(pid)
    a = p.get("analysis")
    if not a:
        raise HTTPException(400, "Analise o áudio antes de gerar a tablatura.")
    notes = body.get("notes") or []
    if not notes:
        raise HTTPException(400, "Nenhuma nota foi detectada nessa faixa.")
    inst = body.get("instrument", "guitar")
    if inst not in LABELS:
        raise HTTPException(400, "Instrumento inválido.")
    tuning = body.get("tuning")
    reason = "escolhida pelo usuário"
    if isinstance(tuning, str):  # nome de preset
        tuning = theory.TUNINGS["bass" if inst == "bass" else "guitar"].get(tuning)
    if not tuning:
        tuning, reason = _suggest_tuning(notes, inst)
        tuning = tuning or list(theory.TUNINGS["bass" if inst == "bass" else "guitar"].values())[0]
        reason = f"sugerida automaticamente ({reason})"
    data = tabgen.notes_to_tab(notes, a["measures"], inst, tuning, a["bpm"], mode=body.get("mode", "auto"),
                               t_start=body.get("start"), t_end=body.get("end"))
    tabgen.attach_chords(data, a.get("chords", []))
    src = body.get("source", "mix")
    if body.get("sound"):
        data["sound"] = str(body["sound"])  # timbre escolhido (ex.: guitarra distorcida)
    data["source"] = {"type": "transcription", "model": "Basic Pitch (Spotify)", "stem": src,
                      "start": body.get("start"), "end": body.get("end"),
                      "mode": body.get("mode", "auto"), "tuning_reason": reason,
                      "notes_detected": len(notes)}
    for k in ("batch", "part", "kind", "confidence"):  # identificação automática da faixa
        if body.get(k) is not None:
            data["source"][k] = body[k]
    if body.get("replace_tab_id"):
        return _replace_range(body["replace_tab_id"], data, body.get("start"), body.get("end"))
    name = body.get("name") or f"{p['name']} — {LABELS[inst]} ({SOURCE_LABELS.get(src, src)})"
    return services.create_tab(pid, name, data)


def _replace_range(tid: str, new: dict, start, end):
    """Troca só os compassos do trecho numa tab existente pelos da nova transcrição (vira uma versão)."""
    old = services.get_tab(tid)["data"]
    if start is None and end is None:
        raise HTTPException(400, "Informe o trecho a transcrever novamente.")
    if len(old["measures"]) != len(new["measures"]) or not all(m.get("beatTimes") for m in old["measures"]):
        raise HTTPException(400, "Essa tab não está sincronizada com o áudio; gere uma tab nova para o trecho.")
    a, b = start or 0.0, end or float("inf")
    data = json.loads(json.dumps(old))
    changed = 0
    for i, m in enumerate(new["measures"]):
        t0, t1 = m["beatTimes"][0], m["beatTimes"][-1]
        # Compasso entra se pelo menos metade dele está dentro do trecho.
        if min(t1, b) - max(t0, a) >= (t1 - t0) * 0.5:
            data["measures"][i]["events"] = m["events"]
            changed += 1
    if not changed:
        raise HTTPException(400, "O trecho é curto demais: selecione pelo menos meio compasso.")
    src = data.setdefault("source", {})
    src["retranscribed"] = (src.get("retranscribed") or []) + [[round(a, 2), None if b == float("inf") else round(b, 2)]]
    return services.save_tab(tid, data, f"Trecho transcrito novamente ({changed} compassos)")


@app.post("/api/tabs")
def create_blank_tab(body: dict = Body(...)):
    inst = body.get("instrument", "guitar")
    tuning = body.get("tuning") or list(theory.TUNINGS["bass" if inst == "bass" else "guitar"].values())[0]
    data = tabgen.empty_tab(inst, tuning, float(body.get("bpm") or 100), int(body.get("measures") or 16))
    return services.create_tab(body.get("project_id"), body.get("name") or "Nova tab", data, body.get("folder_id"))


# Biblioteca: lista com filtros opcionais.
@app.get("/api/tabs")
def list_tabs(instrument: str = "", folder_id: str = "", favorite: bool = False, q: str = ""):
    sql = """SELECT t.id,t.name,t.instrument,t.favorite,t.folder_id,t.project_id,t.updated,t.created,
             p.name AS project, p.artist, p.source FROM tabs t LEFT JOIN projects p ON p.id=t.project_id WHERE 1=1"""
    args = []
    if instrument:
        sql += " AND t.instrument=?"
        args.append(instrument)
    if folder_id:
        sql += " AND (t.folder_id=? OR p.folder_id=?)"
        args += [folder_id, folder_id]
    if favorite:
        sql += " AND t.favorite=1"
    if q:
        sql += " AND (t.name LIKE ? OR p.name LIKE ? OR p.artist LIKE ?)"
        args += [f"%{q}%"] * 3
    return db.q(sql + " ORDER BY t.updated DESC", args)


@app.get("/api/tabs/{tid}")
def get_tab(tid: str):
    t = services.get_tab(tid)
    t["versions"] = len(services.versions(tid))
    return t


def _validate(data):
    """Rejeita tabs malformadas antes de salvar."""
    if not isinstance(data, dict) or data.get("instrument") not in LABELS or not data.get("measures"):
        raise HTTPException(400, "Tablatura inválida.")
    n = len(data["tuning"])
    T = transform.tpm(data)
    for m in data["measures"]:
        for e in m["events"]:
            if not 0 <= e["tick"] < T:
                raise HTTPException(400, "Nota fora do compasso.")
            for x in e["notes"]:
                if not (0 <= x["s"] < n and 0 <= x["f"] <= 24):
                    raise HTTPException(400, "Corda ou casa inválida.")


@app.put("/api/tabs/{tid}")
def put_tab(tid: str, body: dict = Body(...)):
    _validate(body["data"])
    t = services.save_tab(tid, body["data"], body.get("label", "Edição manual"))
    t["versions"] = len(services.versions(tid))
    return t


@app.patch("/api/tabs/{tid}")
def patch_tab(tid: str, body: dict = Body(...)):
    services.get_tab(tid)
    if "name" in body:
        db.ex("UPDATE tabs SET name=?, updated=? WHERE id=?", (body["name"], db.now(), tid))
    if "favorite" in body:
        db.ex("UPDATE tabs SET favorite=? WHERE id=?", (int(bool(body["favorite"])), tid))
    if "folder_id" in body:
        db.ex("UPDATE tabs SET folder_id=? WHERE id=?", (body["folder_id"] or None, tid))
    return get_tab(tid)


@app.delete("/api/tabs/{tid}")
def delete_tab(tid: str):
    services.get_tab(tid)
    db.ex("DELETE FROM tab_versions WHERE tab_id=?", (tid,))
    db.ex("DELETE FROM tabs WHERE id=?", (tid,))
    return {"ok": True}


@app.post("/api/tabs/{tid}/undo")
def undo(tid: str):
    t = services.undo(tid)
    t["versions"] = len(services.versions(tid))
    return t


@app.post("/api/tabs/{tid}/transform")
def tab_transform(tid: str, body: dict = Body(...)):
    """Executa as mesmas operações do chat; versões derivadas viram tabs novas."""
    sess = ai_chat.Session(services.get_tab(tid)["project_id"], tid)
    op = body.get("op")
    try:
        if op == "transpose":
            msg = sess.transpose(int(body["semitones"]), body.get("start"), body.get("end"))
        elif op == "retune":
            msg = sess.change_tuning(notes=[theory.midi_name(x) for x in body["tuning"]])
        elif op == "capo":
            msg = sess.set_capo(int(body["fret"]))
        elif op == "simplify":
            msg = sess.create_simplified_version()
        elif op == "bass":
            msg = sess.create_bass_version()
        elif op == "chords":
            return {"chords": transform.chords_in_tab(services.get_tab(tid)["data"])}
        else:
            raise HTTPException(400, "Operação desconhecida.")
    except ai_chat.ToolError as e:
        raise HTTPException(400, str(e))
    return {"message": msg, "tab_id": sess.tab_id, "actions": sess.actions}


@app.get("/api/tabs/{tid}/export")
def export(tid: str, fmt: str = "txt"):
    # O MIDI é exportado pelo frontend (audio/midiFile.ts), a partir da mesma execução do player.
    t = services.get_tab(tid)
    safe = "".join(c for c in t["name"] if c.isalnum() or c in " -_()").strip() or "tab"
    if fmt == "txt":
        return Response(transform.ascii(t["data"]), media_type="text/plain; charset=utf-8",
                        headers={"Content-Disposition": f'attachment; filename="{safe}.txt"'})
    raise HTTPException(400, "Formato inválido.")


# ---------- conversas ----------
@app.get("/api/chats")
def chats(project_id: str = ""):
    if project_id:
        return db.q("SELECT id,title,project_id,updated FROM chats WHERE project_id=? ORDER BY updated DESC",
                    (project_id,))
    return db.q("""SELECT c.id,c.title,c.project_id,c.updated,p.name AS project FROM chats c
                   LEFT JOIN projects p ON p.id=c.project_id ORDER BY c.updated DESC LIMIT 50""")


@app.get("/api/chats/{cid}")
def get_chat(cid: str):
    c = db.q1("SELECT id,title,project_id,display,updated FROM chats WHERE id=?", (cid,))
    if not c:
        raise HTTPException(404, "Conversa não encontrada.")
    return c


@app.delete("/api/chats/{cid}")
def delete_chat(cid: str):
    db.ex("DELETE FROM chats WHERE id=?", (cid,))
    return {"ok": True}


@app.post("/api/chat")
def chat(body: dict = Body(...)):
    """Uma mensagem do usuário: roda o assistente, salva o histórico e executa ações do servidor."""
    text = (body.get("text") or "").strip()
    if not text:
        raise HTTPException(400, "Mensagem vazia.")
    cid = body.get("chat_id")
    c = db.q1("SELECT * FROM chats WHERE id=?", (cid,)) if cid else None
    if not c:
        cid = db.new_id()
        c = {"id": cid, "project_id": body.get("project_id"), "title": text[:60], "messages": [], "display": []}
        db.ex("INSERT INTO chats VALUES(?,?,?,?,?,?,?)",
              (cid, c["project_id"], c["title"], "[]", "[]", db.now(), db.now()))
    try:
        res = ai_chat.run_turn(c, text, body.get("project_id"), body.get("tab_id"), body.get("ui") or {})
    except PermissionError as e:
        raise HTTPException(401, str(e))
    except RuntimeError as e:
        raise HTTPException(502, str(e))
    display = c["display"] + [{"role": "user", "text": text},
                              {"role": "assistant", "text": res["reply"], "tools": res["tools"]}]
    db.ex("UPDATE chats SET messages=?, display=?, updated=? WHERE id=?",
          (db.dumps(res["messages"]), db.dumps(display), db.now(), cid))
    actions = res["actions"]
    for a in actions:  # ações que rodam no servidor
        if a["type"] == "separate":
            try:
                a["job"] = start_separation(body.get("project_id"))
            except HTTPException as e:
                a["error"] = e.detail
    return {"chat_id": cid, "reply": res["reply"], "actions": actions, "tools": res["tools"],
            "tab_id": res["tab_id"]}


# ---------- busca e painel ----------
@app.get("/api/search")
def do_search(title: str, artist: str = ""):
    return search.search(title, artist)


@app.get("/api/dashboard")
def dashboard():
    """Tudo o que a tela inicial mostra, numa só chamada."""
    return {
        "projects": [_project_out(p) for p in db.q("SELECT * FROM projects ORDER BY updated DESC LIMIT 8")],
        "tabs": db.q("""SELECT t.id,t.name,t.instrument,t.favorite,t.project_id,t.updated,p.name AS project
                        FROM tabs t LEFT JOIN projects p ON p.id=t.project_id ORDER BY t.updated DESC LIMIT 8"""),
        "uploads": db.q("""SELECT id,name,artist,audio_name,created FROM projects WHERE audio_file IS NOT NULL
                           ORDER BY created DESC LIMIT 8"""),
        "favorites": db.q("""SELECT 'project' AS kind,id,name,updated FROM projects WHERE favorite=1
                             UNION ALL SELECT 'tab',id,name,updated FROM tabs WHERE favorite=1
                             ORDER BY updated DESC LIMIT 10"""),
        "chats": chats()[:8],
        "folders": db.q("""SELECT f.*, (SELECT COUNT(*) FROM projects WHERE folder_id=f.id) AS projects
                           FROM folders f ORDER BY name"""),
        "counts": {"projects": db.q1("SELECT COUNT(*) AS n FROM projects")["n"],
                   "tabs": db.q1("SELECT COUNT(*) AS n FROM tabs")["n"],
                   "chats": db.q1("SELECT COUNT(*) AS n FROM chats")["n"]},
    }


# Em produção, serve o frontend compilado na mesma porta.
_dist = Path(__file__).resolve().parents[2] / "frontend" / "dist"
if _dist.exists():
    app.mount("/", StaticFiles(directory=_dist, html=True), name="ui")
