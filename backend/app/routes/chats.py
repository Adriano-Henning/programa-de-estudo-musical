"""Conversas com o assistente."""

from fastapi import APIRouter, Body, HTTPException

from .. import db
from ..ai import chat as ai_chat
from .projects import start_separation

router = APIRouter(prefix="/api")


@router.get("/chats")
def chats(project_id: str = ""):
    if project_id:
        return db.q("SELECT id,title,project_id,updated FROM chats WHERE project_id=? ORDER BY updated DESC",
                    (project_id,))
    return db.q("""SELECT c.id,c.title,c.project_id,c.updated,p.name AS project FROM chats c
                   LEFT JOIN projects p ON p.id=c.project_id ORDER BY c.updated DESC LIMIT 50""")


@router.get("/chats/{cid}")
def get_chat(cid: str):
    c = db.q1("SELECT id,title,project_id,display,updated FROM chats WHERE id=?", (cid,))
    if not c:
        raise HTTPException(404, "Conversa não encontrada.")
    return c


@router.delete("/chats/{cid}")
def delete_chat(cid: str):
    db.ex("DELETE FROM chats WHERE id=?", (cid,))
    return {"ok": True}


@router.post("/chat")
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
