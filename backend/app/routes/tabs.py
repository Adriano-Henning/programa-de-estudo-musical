"""Tablaturas: criação, edição, versões, transformações e exportação."""
import json

import numpy as np
from fastapi import APIRouter, Body, HTTPException
from fastapi.responses import Response

from .. import db, services
from ..ai import chat as ai_chat
from ..music import tabgen, theory, transform
from .common import LABELS, SOURCE_LABELS, project_or_404

router = APIRouter(prefix="/api")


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


@router.post("/projects/{pid}/tabs/from-notes")
def tab_from_notes(pid: str, body: dict = Body(...)):
    """Gera uma tab a partir das notas transcritas no navegador (Basic Pitch)."""
    p = project_or_404(pid)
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


@router.post("/tabs")
def create_blank_tab(body: dict = Body(...)):
    inst = body.get("instrument", "guitar")
    tuning = body.get("tuning") or list(theory.TUNINGS["bass" if inst == "bass" else "guitar"].values())[0]
    data = tabgen.empty_tab(inst, tuning, float(body.get("bpm") or 100), int(body.get("measures") or 16))
    return services.create_tab(body.get("project_id"), body.get("name") or "Nova tab", data, body.get("folder_id"))


@router.get("/tabs")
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


@router.get("/tabs/{tid}")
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


@router.put("/tabs/{tid}")
def put_tab(tid: str, body: dict = Body(...)):
    _validate(body["data"])
    t = services.save_tab(tid, body["data"], body.get("label", "Edição manual"))
    t["versions"] = len(services.versions(tid))
    return t


@router.patch("/tabs/{tid}")
def patch_tab(tid: str, body: dict = Body(...)):
    services.get_tab(tid)
    if "name" in body:
        db.ex("UPDATE tabs SET name=?, updated=? WHERE id=?", (body["name"], db.now(), tid))
    if "favorite" in body:
        db.ex("UPDATE tabs SET favorite=? WHERE id=?", (int(bool(body["favorite"])), tid))
    if "folder_id" in body:
        db.ex("UPDATE tabs SET folder_id=? WHERE id=?", (body["folder_id"] or None, tid))
    return get_tab(tid)


@router.delete("/tabs/{tid}")
def delete_tab(tid: str):
    services.get_tab(tid)
    db.ex("DELETE FROM tab_versions WHERE tab_id=?", (tid,))
    db.ex("DELETE FROM tabs WHERE id=?", (tid,))
    return {"ok": True}


@router.post("/tabs/{tid}/undo")
def undo(tid: str):
    t = services.undo(tid)
    t["versions"] = len(services.versions(tid))
    return t


@router.post("/tabs/{tid}/transform")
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


@router.get("/tabs/{tid}/export")
def export(tid: str, fmt: str = "txt"):
    # O MIDI é exportado pelo frontend (audio/midiFile.ts), a partir da mesma execução do player.
    t = services.get_tab(tid)
    safe = "".join(c for c in t["name"] if c.isalnum() or c in " -_()").strip() or "tab"
    if fmt == "txt":
        return Response(transform.ascii(t["data"]), media_type="text/plain; charset=utf-8",
                        headers={"Content-Disposition": f'attachment; filename="{safe}.txt"'})
    raise HTTPException(400, "Formato inválido.")
