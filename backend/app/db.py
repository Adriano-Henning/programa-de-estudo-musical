"""Armazenamento SQLite: pastas, projetos, tabs (+versões) e conversas."""
import json
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager

from .config import DB_PATH

_lock = threading.Lock()  # serializa o acesso entre threads (API + jobs)

# Colunas JSON (analysis, stems, data, messages, display) são guardadas como texto.
SCHEMA = """
CREATE TABLE IF NOT EXISTS folders(id TEXT PRIMARY KEY, name TEXT NOT NULL, created REAL);
CREATE TABLE IF NOT EXISTS projects(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, artist TEXT DEFAULT '', folder_id TEXT,
  audio_file TEXT, audio_name TEXT, analysis TEXT, stems TEXT, source TEXT,
  favorite INTEGER DEFAULT 0, created REAL, updated REAL);
CREATE TABLE IF NOT EXISTS tabs(
  id TEXT PRIMARY KEY, project_id TEXT, name TEXT NOT NULL, instrument TEXT,
  data TEXT NOT NULL, favorite INTEGER DEFAULT 0, folder_id TEXT, created REAL, updated REAL);
CREATE TABLE IF NOT EXISTS tab_versions(
  id INTEGER PRIMARY KEY AUTOINCREMENT, tab_id TEXT, data TEXT, label TEXT, created REAL);
CREATE TABLE IF NOT EXISTS chats(
  id TEXT PRIMARY KEY, project_id TEXT, title TEXT, messages TEXT, display TEXT,
  created REAL, updated REAL);
"""


@contextmanager
def conn():
    """Conexão exclusiva com commit automático ao sair do bloco."""
    with _lock:
        c = sqlite3.connect(DB_PATH)
        c.row_factory = sqlite3.Row
        try:
            yield c
            c.commit()
        finally:
            c.close()


def init():
    with conn() as c:
        c.executescript(SCHEMA)
        # Migração: bancos antigos não têm a coluna source (origem do projeto, ex.: link do YouTube).
        if "source" not in {r[1] for r in c.execute("PRAGMA table_info(projects)")}:
            c.execute("ALTER TABLE projects ADD COLUMN source TEXT")


def new_id() -> str:
    return uuid.uuid4().hex[:12]


def now() -> float:
    return time.time()


def row(r):
    """Linha do SQLite -> dict, decodificando JSON e booleanos."""
    if r is None:
        return None
    d = dict(r)
    for k in ("analysis", "stems", "source", "data", "messages", "display"):
        if k in d and isinstance(d[k], str):
            d[k] = json.loads(d[k])
    for k in ("favorite",):
        if k in d:
            d[k] = bool(d[k])
    return d


def q(sql: str, args=()):
    """SELECT que retorna todas as linhas como dicts."""
    with conn() as c:
        return [row(r) for r in c.execute(sql, args).fetchall()]


def q1(sql: str, args=()):
    """SELECT que retorna só a primeira linha (ou None)."""
    r = q(sql, args)
    return r[0] if r else None


def ex(sql: str, args=()):
    """Executa um comando de escrita."""
    with conn() as c:
        c.execute(sql, args)


def dumps(v) -> str:
    return json.dumps(v, ensure_ascii=False)
