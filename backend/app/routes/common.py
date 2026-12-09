"""Utilidades compartilhadas pelas rotas."""
from pathlib import Path

from fastapi import HTTPException

from .. import db
from ..config import FILES_DIR

LABELS = {"guitar": "Guitarra", "acoustic": "Violão", "bass": "Baixo"}
SOURCE_LABELS = {"mix": "mix completo", "guitar": "guitarra isolada", "bass": "baixo isolado",
                 "other": "outros", "piano": "piano", "vocals": "voz"}
# Formatos que o navegador toca direto; os demais são convertidos para WAV no upload.
BROWSER_PLAYABLE = {".mp3", ".wav", ".ogg", ".oga", ".flac", ".m4a", ".aac", ".opus", ".webm"}


def project_or_404(pid):
    p = db.q1("SELECT * FROM projects WHERE id=?", (pid,))
    if not p:
        raise HTTPException(404, "Projeto não encontrado.")
    return p


def project_dir(pid) -> Path:
    d = FILES_DIR / pid
    d.mkdir(exist_ok=True)
    return d
