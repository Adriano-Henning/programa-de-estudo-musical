"""API REST do Programa de Estudo Musical."""
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from . import db, services
from .routes import chats, folders, projects, system, tabs

app = FastAPI(title="Programa de Estudo Musical")
db.init()
for r in (system, folders, projects, tabs, chats):
    app.include_router(r.router)


# Erros de domínio viram respostas HTTP com a mensagem em "detail".
@app.exception_handler(services.NotFound)
async def _nf(_, e):
    return JSONResponse({"detail": str(e)}, status_code=404)


@app.exception_handler(ValueError)
async def _ve(_, e):
    return JSONResponse({"detail": str(e)}, status_code=400)


# Em produção, serve o frontend compilado na mesma porta.
_dist = Path(__file__).resolve().parents[2] / "frontend" / "dist"
if _dist.exists():
    app.mount("/", StaticFiles(directory=_dist, html=True), name="ui")
