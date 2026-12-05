"""Persistência de tabs com histórico de versões (usada pela API REST e pelo chat)."""
from . import db


class NotFound(Exception):
    pass


def get_tab(tab_id: str) -> dict:
    t = db.q1("SELECT * FROM tabs WHERE id=?", (tab_id,))
    if not t:
        raise NotFound("Tablatura não encontrada.")
    return t


def create_tab(project_id: str | None, name: str, data: dict, folder_id=None) -> dict:
    tid = db.new_id()
    db.ex("INSERT INTO tabs(id,project_id,name,instrument,data,folder_id,created,updated) VALUES(?,?,?,?,?,?,?,?)",
          (tid, project_id, name, data["instrument"], db.dumps(data), folder_id, db.now(), db.now()))
    if project_id:
        db.ex("UPDATE projects SET updated=? WHERE id=?", (db.now(), project_id))
    return get_tab(tid)


def save_tab(tab_id: str, data: dict, label: str = "Edição") -> dict:
    """Guarda o estado anterior como versão e depois salva o novo."""
    old = get_tab(tab_id)
    db.ex("INSERT INTO tab_versions(tab_id,data,label,created) VALUES(?,?,?,?)",
          (tab_id, db.dumps(old["data"]), label, db.now()))
    # Mantém só as 50 versões mais recentes.
    db.ex("""DELETE FROM tab_versions WHERE tab_id=? AND id NOT IN
             (SELECT id FROM tab_versions WHERE tab_id=? ORDER BY id DESC LIMIT 50)""", (tab_id, tab_id))
    db.ex("UPDATE tabs SET data=?, instrument=?, updated=? WHERE id=?",
          (db.dumps(data), data["instrument"], db.now(), tab_id))
    return get_tab(tab_id)


def undo(tab_id: str) -> dict:
    """Restaura a última versão e a remove do histórico."""
    v = db.q1("SELECT * FROM tab_versions WHERE tab_id=? ORDER BY id DESC LIMIT 1", (tab_id,))
    if not v:
        raise NotFound("Não há versões anteriores para desfazer.")
    db.ex("UPDATE tabs SET data=?, updated=? WHERE id=?", (db.dumps(v["data"]), db.now(), tab_id))
    db.ex("DELETE FROM tab_versions WHERE id=?", (v["id"],))
    return get_tab(tab_id)


def versions(tab_id: str):
    return db.q("SELECT id,label,created FROM tab_versions WHERE tab_id=? ORDER BY id DESC", (tab_id,))
