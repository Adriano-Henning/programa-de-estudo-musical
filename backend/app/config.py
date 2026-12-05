"""Caminhos de dados e configurações do usuário."""
import json
import os
from pathlib import Path

# Pasta de dados (banco, áudios, stems); pode ser trocada pela variável ATS_DATA_DIR.
DATA_DIR = Path(os.environ.get("ATS_DATA_DIR", Path(__file__).resolve().parent.parent / "data"))
DATA_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = DATA_DIR / "studio.db"
FILES_DIR = DATA_DIR / "files"
FILES_DIR.mkdir(exist_ok=True)
SETTINGS_PATH = DATA_DIR / "settings.json"

# Valores padrão; chaves desconhecidas no settings.json são ignoradas ao salvar.
DEFAULT_SETTINGS = {"provider": "anthropic", "anthropic_api_key": "", "ai_gateway_api_key": "",
                    "model": "claude-opus-5-5", "effort": "medium"}
GATEWAY_URL = "https://ai-gateway.vercel.sh"  # Vercel AI Gateway (API Messages compatível com a Anthropic)


def load_settings() -> dict:
    """Padrões + o que estiver salvo em settings.json."""
    s = dict(DEFAULT_SETTINGS)
    if SETTINGS_PATH.exists():
        s.update(json.loads(SETTINGS_PATH.read_text("utf-8")))
    return s


def save_settings(patch: dict) -> dict:
    """Mescla e grava apenas as chaves conhecidas."""
    s = load_settings()
    s.update({k: v for k, v in patch.items() if k in DEFAULT_SETTINGS})
    SETTINGS_PATH.write_text(json.dumps(s, indent=2), "utf-8")
    return s


def credentials() -> tuple[str, str]:
    """(provedor, chave) do chat: primeiro o provedor escolhido, depois qualquer outro que tenha chave.
    Chaves salvas têm prioridade sobre ANTHROPIC_API_KEY / AI_GATEWAY_API_KEY."""
    s = load_settings()
    keys = {"anthropic": s["anthropic_api_key"] or os.environ.get("ANTHROPIC_API_KEY", ""),
            "gateway": s["ai_gateway_api_key"] or os.environ.get("AI_GATEWAY_API_KEY", "")}
    first = s["provider"] if s["provider"] in keys else "anthropic"
    for p in (first, *(k for k in keys if k != first)):
        if keys[p]:
            return p, keys[p]
    return first, ""


def api_key() -> str:
    return credentials()[1]


def gateway_model(model: str) -> str:
    """claude-opus-5-5 -> anthropic/claude-opus-5.5 (formato criador/modelo do gateway)."""
    if model.startswith("anthropic/"):
        return model
    parts = model.split("-")
    i = next((k for k, p in enumerate(parts) if p.isdigit()), len(parts))
    return "anthropic/" + "-".join(parts[:i]) + ("-" + ".".join(parts[i:]) if i < len(parts) else "")
