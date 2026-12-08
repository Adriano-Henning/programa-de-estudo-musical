"""Tarefas em segundo plano com progresso (análise, separação)."""
import threading
import time
import traceback
import uuid

_jobs: dict[str, dict] = {}  # em memória: some ao reiniciar o servidor
_heavy = threading.Lock()  # uma tarefa pesada de CPU por vez


def start(kind: str, project_id: str, fn, heavy=False) -> dict:
    """Roda fn(progress) numa thread e devolve o registro do job para acompanhamento."""
    jid = uuid.uuid4().hex[:10]
    job = {"id": jid, "kind": kind, "project_id": project_id, "status": "queued", "progress": 0.0,
           "message": "Na fila", "error": None, "result": None, "started": time.time()}
    _jobs[jid] = job

    def progress(p, msg):
        job["progress"], job["message"] = round(float(p), 3), msg

    def run():
        lock = _heavy if heavy else threading.Lock()
        with lock:
            job["status"] = "running"
            try:
                job["result"] = fn(progress)  # resultado opcional devolvido ao frontend
                job["status"], job["progress"], job["message"] = "done", 1.0, "Concluído"
            except Exception as e:
                traceback.print_exc()
                job["status"], job["error"] = "error", str(e) or e.__class__.__name__
                job["message"] = "Falhou"

    threading.Thread(target=run, daemon=True).start()
    return job


def get(jid: str):
    return _jobs.get(jid)


def for_project(pid: str):
    """Jobs ainda ativos de um projeto (sem o resultado, que pode ser grande)."""
    return [{k: v for k, v in j.items() if k != "result"} for j in _jobs.values()
            if j["project_id"] == pid and j["status"] in ("queued", "running")]
