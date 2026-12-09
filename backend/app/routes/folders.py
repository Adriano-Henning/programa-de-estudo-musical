"""Pastas da biblioteca."""

from fastapi import APIRouter, Body, HTTPException

from .. import db

router = APIRouter(prefix="/api")


@router.get("/folders")
def folders():
    return db.q("SELECT * FROM folders ORDER BY name")


@router.post("/folders")
def create_folder(body: dict = Body(...)):
    name = (body.get("name") or "").strip()
    if not name:
        raise HTTPException(400, "Nome da pasta é obrigatório.")
    fid = db.new_id()
    db.ex("INSERT INTO folders VALUES(?,?,?)", (fid, name, db.now()))
    return db.q1("SELECT * FROM folders WHERE id=?", (fid,))


@router.delete("/folders/{fid}")
def delete_folder(fid: str):
    # Itens da pasta não são apagados, só ficam sem pasta.
    db.ex("UPDATE projects SET folder_id=NULL WHERE folder_id=?", (fid,))
    db.ex("UPDATE tabs SET folder_id=NULL WHERE folder_id=?", (fid,))
    db.ex("DELETE FROM folders WHERE id=?", (fid,))
    return {"ok": True}
