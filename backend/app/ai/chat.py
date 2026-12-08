"""Assistente musical: Claude com ferramentas que atuam no projeto e na tab de verdade."""
import copy
import json

import anthropic

from .. import db, search, services
from ..config import GATEWAY_URL, credentials, gateway_model, load_settings
from ..music import theory, transform
from ..music.tabgen import SUB

# Instruções de sistema: tom da conversa e regras de uso das ferramentas.
SYSTEM = """Você é o assistente do Programa de Estudo Musical, um app para criar, editar e tocar tablaturas de guitarra, violão e baixo.
Converse em português do Brasil, de igual para igual: natural, caloroso e direto, como um amigo músico que entende
muito de guitarra, teoria e produção. Pode bater papo sobre música, tirar dúvidas, dar opinião e sugestões; não precisa
se limitar a comandos. Adapte o tamanho da resposta à pergunta: conversa leve pede resposta curta; explicação de técnica
ou teoria pode ser mais longa e organizada (listas e **negrito** quando ajudarem). Se o pedido for ambíguo, pergunte o que
a pessoa quer em vez de adivinhar. Seja honesto quando não souber ou quando algo for estimativa.

Você também age de verdade no projeto aberto, com ferramentas: ler e editar a tablatura, transpor, mudar afinação,
criar versões simplificadas ou para baixo, consultar a análise de áudio, pedir transcrição automática e buscar tabs.
Regras para as ferramentas:
- Para qualquer alteração, chame a ferramenta; nunca diga que alterou algo sem tê-la chamado. Depois, conte em poucas
  palavras o que mudou.
- Antes de corrigir trechos, leia os compassos com get_tab.
- Cordas são numeradas como músicos fazem: 1 = corda mais aguda. Posição é em semicolcheias (0–15 num compasso 4/4).
- Os dados de análise (BPM, tom, acordes, afinação) vêm de processamento de sinal e podem ter erros: diga quando algo é estimativa.
- Para "criar a tablatura" ou "transcrever", use transcribe_audio (roda o modelo no navegador do usuário).
  Para guitarra/baixo isolados, sugira separar os instrumentos antes, se ainda não foi feito.
- Mapeie pedidos comuns: "só a guitarra" -> source='guitar' (se separado); "o solo" -> mode='melody' (use o
  trecho do solo em start/end_seconds se souber onde está); "linha de baixo" -> instrument='bass' e source='bass'
  se separado; "a música inteira" -> sem start/end; "os primeiros 30 segundos" -> start_seconds=0, end_seconds=30;
  "identifique a afinação" -> get_analysis (desvio em cents) e a afinação sugerida na tab ativa.
- Se o projeto foi importado do YouTube, o áudio analisado é o arquivo enviado pelo usuário; o vídeo é só
  referência. Não diga que baixou ou ouviu o vídeo.
- Ao explicar como tocar, cite compassos, cordas, casas, dedilhado sugerido e técnicas.
- Não invente tablaturas de músicas a partir da memória; trabalhe com o áudio analisado e a tab aberta.
- Para tabs de terceiros, use search_tabs e apresente as fontes como não verificadas."""


def _t(name, desc, props, required=()):
    """Monta a definição de uma ferramenta no formato da API."""
    return {"name": name, "description": desc,
            "input_schema": {"type": "object", "properties": props, "required": list(required)}}


# Esquema de uma nota (reaproveitado em várias ferramentas).
_note = {"type": "object", "properties": {
    "string": {"type": "integer", "description": "1 = mais aguda"},
    "fret": {"type": "integer"},
    "effects": {"type": "object", "description": "h (hammer-on), p (pull-off), sl ('up'|'down' slide para a próxima), "
                "b (bend em semitons: 1=meio, 2=inteiro), v (vibrato), pm (palm mute), x (nota abafada), "
                "harm (harmônico), lr (let ring), acc (acento), gh (ghost note). Ex.: {\"h\":true}"}},
    "required": ["string", "fret"]}

# Cada nome corresponde a um método de Session.
TOOLS = [
    _t("get_tab", "Lê compassos da tablatura ativa em texto (ASCII) e JSON.",
       {"start_measure": {"type": "integer"}, "end_measure": {"type": "integer"}}, ["start_measure", "end_measure"]),
    _t("edit_notes", "Edita notas pontuais da tablatura ativa.",
       {"edits": {"type": "array", "items": {"type": "object", "properties": {
           "action": {"type": "string", "enum": ["set", "delete"]},
           "measure": {"type": "integer"}, "position": {"type": "integer", "description": "0–15 (semicolcheias)"},
           "duration": {"type": "integer", "description": "em semicolcheias (1=semicolcheia, 4=semínima)"},
           "string": {"type": "integer"}, "fret": {"type": "integer"},
           "effects": {"type": "object"}}, "required": ["action", "measure", "position", "string"]}},
        "label": {"type": "string", "description": "Descrição curta da alteração"}}, ["edits"]),
    _t("replace_measures", "Substitui o conteúdo completo de um ou mais compassos consecutivos.",
       {"start_measure": {"type": "integer"},
        "measures": {"type": "array", "items": {"type": "object", "properties": {
            "events": {"type": "array", "items": {"type": "object", "properties": {
                "position": {"type": "integer"}, "duration": {"type": "integer"},
                "notes": {"type": "array", "items": _note}}, "required": ["position", "notes"]}}},
            "required": ["events"]}},
        "label": {"type": "string"}}, ["start_measure", "measures"]),
    _t("transpose", "Transpõe a tab ativa (ou um trecho) em semitons e recalcula as posições.",
       {"semitones": {"type": "integer"}, "start_measure": {"type": "integer"}, "end_measure": {"type": "integer"}},
       ["semitones"]),
    _t("change_tuning", "Muda a afinação mantendo as notas que soam (recalcula cordas/casas). "
       "Aceita nome de preset ou lista de notas da corda mais grave à mais aguda (ex.: [\"D2\",\"A2\",\"D3\",\"G3\",\"B3\",\"E4\"]).",
       {"preset": {"type": "string"}, "notes": {"type": "array", "items": {"type": "string"}}}),
    _t("set_capo", "Define o capotraste mantendo as notas que soam.", {"fret": {"type": "integer"}}, ["fret"]),
    _t("set_tempo", "Define o BPM da tab (para tabs sem sincronia com áudio).", {"bpm": {"type": "number"}}, ["bpm"]),
    _t("create_simplified_version", "Cria uma nova tab simplificada para iniciantes a partir da ativa e a abre.", {}),
    _t("create_bass_version", "Cria uma nova tab de baixo derivada da ativa (notas mais graves) e a abre.", {}),
    _t("detect_chords", "Identifica acordes. source='audio' usa a análise do áudio; 'tab' usa as notas da tab.",
       {"source": {"type": "string", "enum": ["audio", "tab"]},
        "start_measure": {"type": "integer"}, "end_measure": {"type": "integer"}}, ["source"]),
    _t("get_analysis", "Retorna a análise do áudio: BPM, tom, desvio de afinação, instrumentos detectados, stems.", {}),
    _t("transcribe_audio", "Pede ao navegador para transcrever o áudio em tablatura com o modelo Basic Pitch.",
       {"source": {"type": "string", "enum": ["mix", "guitar", "bass", "other", "piano", "vocals"],
                   "description": "mix = música completa; demais exigem separação feita"},
        "instrument": {"type": "string", "enum": ["guitar", "acoustic", "bass"]},
        "mode": {"type": "string", "enum": ["auto", "melody", "bass"], "description": "melody para solos"},
        "start_seconds": {"type": "number"}, "end_seconds": {"type": "number"},
        "tuning_preset": {"type": "string"},
        "sound": {"type": "string", "enum": ["clean", "jazz", "overdrive", "distortion", "steel", "nylon",
                                             "bass-finger", "bass-pick", "bass-fretless", "bass-slap"],
                  "description": "timbre de reprodução (ex.: distortion para guitarra distorcida)"}},
       ["source", "instrument"]),
    _t("separate_instruments", "Inicia a separação de instrumentos (Demucs) do áudio do projeto.", {}),
    _t("search_tabs", "Identifica a música (MusicBrainz) e devolve links de busca nas fontes de tabs.",
       {"title": {"type": "string"}, "artist": {"type": "string"}}, ["title"]),
    _t("open_tab", "Abre outra tab do projeto pelo id.", {"tab_id": {"type": "string"}}, ["tab_id"]),
]


class ToolError(Exception):
    """Erro de uso de ferramenta; volta ao modelo como tool_result com is_error."""


class Session:
    """Executa as chamadas de ferramenta no banco durante um turno do chat."""

    def __init__(self, project_id, tab_id):
        self.project_id = project_id
        self.tab_id = tab_id
        self.actions: list[dict] = []  # ações que o frontend/servidor executa depois

    # auxiliares
    def tab(self):
        if not self.tab_id:
            raise ToolError("Nenhuma tablatura aberta. Use transcribe_audio para criar uma.")
        return services.get_tab(self.tab_id)

    def project(self):
        return db.q1("SELECT * FROM projects WHERE id=?", (self.project_id,)) if self.project_id else None

    def _save(self, data, label):
        """Salva com versão e avisa o frontend para recarregar a tab."""
        services.save_tab(self.tab_id, data, label)
        self.actions.append({"type": "tab_updated", "tab_id": self.tab_id, "label": label})
        return f"Feito: {label}."

    def _measure(self, data, n):
        if not 1 <= n <= len(data["measures"]):
            raise ToolError(f"Compasso {n} não existe (a tab tem {len(data['measures'])}).")
        return data["measures"][n - 1]

    def _note(self, data, n):
        """Nota do modelo (corda 1 = aguda) -> formato interno, com validação."""
        s = transform.index_string(data, int(n["string"]))
        if not 0 <= s < len(data["tuning"]):
            raise ToolError(f"Corda {n['string']} inválida para {len(data['tuning'])} cordas.")
        f = int(n["fret"])
        if not 0 <= f <= 24:
            raise ToolError(f"Casa {f} inválida.")
        return {"s": s, "f": f, "fx": dict(n.get("effects") or {})}

    # ferramentas
    def get_tab(self, start_measure, end_measure):
        t = self.tab()
        d = t["data"]
        end_measure = min(end_measure, start_measure + 15)  # limita a 16 compassos por leitura
        rows = []
        for mi in range(start_measure - 1, min(end_measure, len(d["measures"]))):
            m = d["measures"][mi]
            rows.append({"measure": mi + 1, "chords": m.get("chords", []), "events": [
                {"position": e["tick"], "duration": e["dur"],
                 "notes": [{"string": transform.human_string(d, n["s"]), "fret": n["f"], "effects": n.get("fx", {})}
                           for n in e["notes"]]} for e in m["events"]]})
        return (f"Tab '{t['name']}' — {json.dumps(transform.summary(d), ensure_ascii=False)}\n\n"
                + transform.ascii(d, start_measure, end_measure) + "\nJSON:\n" + json.dumps(rows, ensure_ascii=False))

    def edit_notes(self, edits, label="Edição pelo chat"):
        d = copy.deepcopy(self.tab()["data"])
        for ed in edits:
            m = self._measure(d, int(ed["measure"]))
            pos = int(ed["position"])
            if not 0 <= pos < transform.tpm(d):
                raise ToolError(f"Posição {pos} fora do compasso.")
            s = transform.index_string(d, int(ed["string"]))
            ev = next((e for e in m["events"] if e["tick"] == pos), None)  # evento já existente na posição
            if ed["action"] == "delete":
                if ev:
                    ev["notes"] = [n for n in ev["notes"] if n["s"] != s]
            else:
                if "fret" not in ed:
                    raise ToolError("Ação 'set' precisa de fret.")
                note = self._note(d, ed)
                if not ev:
                    ev = {"tick": pos, "dur": int(ed.get("duration") or 2), "notes": []}
                    m["events"].append(ev)
                elif ed.get("duration"):
                    ev["dur"] = int(ed["duration"])
                ev["notes"] = [n for n in ev["notes"] if n["s"] != s] + [note]
            m["events"] = sorted([e for e in m["events"] if e["notes"]], key=lambda e: e["tick"])  # remove eventos vazios
        return self._save(d, label)

    def replace_measures(self, start_measure, measures, label="Correção de compassos pelo chat"):
        d = copy.deepcopy(self.tab()["data"])
        for i, mm in enumerate(measures):
            n = start_measure + i
            # Tabs sem sincronia com áudio podem ganhar um compasso no final.
            if n == len(d["measures"]) + 1 and not d["measures"][-1].get("beatTimes"):
                d["measures"].append({"beatTimes": None, "chords": [], "events": []})
            m = self._measure(d, n)
            evs = {}
            for e in mm["events"]:
                pos = int(e["position"])
                evs[pos] = {"tick": pos, "dur": int(e.get("duration") or 2),
                            "notes": [self._note(d, x) for x in e["notes"]]}
            m["events"] = sorted(evs.values(), key=lambda e: e["tick"])
        return self._save(d, label)

    def transpose(self, semitones, start_measure=None, end_measure=None):
        d = transform.transpose(copy.deepcopy(self.tab()["data"]), semitones, start_measure, end_measure)
        return self._save(d, f"Transposição {semitones:+d} semitons")

    def change_tuning(self, preset=None, notes=None):
        d = copy.deepcopy(self.tab()["data"])
        presets = theory.TUNINGS.get(d["instrument"], {})
        if preset:
            match = next((v for k, v in presets.items() if preset.lower() in k.lower()), None)
            if not match:
                raise ToolError(f"Preset desconhecido. Opções: {', '.join(presets)}")
            new = match
        elif notes:
            new = [theory.parse_note(x) for x in notes]
        else:
            raise ToolError("Informe preset ou notes.")
        d = transform.retune(d, new)
        return self._save(d, f"Afinação: {theory.tuning_name(d['instrument'], new)}")

    def set_capo(self, fret):
        d = copy.deepcopy(self.tab()["data"])
        for m in d["measures"]:
            for e in m["events"]:
                for n in e["notes"]:
                    n["_p"] = transform.note_midi(d, n)  # guarda a altura que soa antes do refret
        d["capo"] = max(0, min(12, int(fret)))
        transform.refret(d)
        return self._save(d, f"Capotraste na casa {d['capo']}")

    def set_tempo(self, bpm):
        d = copy.deepcopy(self.tab()["data"])
        if d["measures"] and d["measures"][0].get("beatTimes"):
            raise ToolError("Esta tab está sincronizada com o áudio; o andamento vem das batidas detectadas. "
                            "Use o controle de velocidade do player para tocar mais lento.")
        d["tempo"] = float(bpm)
        return self._save(d, f"BPM {bpm}")

    def _derived(self, data, suffix):
        """Cria uma tab derivada e passa a trabalhar nela."""
        t = self.tab()
        new = services.create_tab(t["project_id"], f"{t['name']} ({suffix})", data)
        self.tab_id = new["id"]
        self.actions.append({"type": "open_tab", "tab_id": new["id"]})
        return f"Nova tab criada e aberta: '{new['name']}' (id {new['id']})."

    def create_simplified_version(self):
        return self._derived(transform.simplify(self.tab()["data"]), "simplificada")

    def create_bass_version(self):
        return self._derived(transform.bass_version(self.tab()["data"]), "baixo")

    def detect_chords(self, source, start_measure=None, end_measure=None):
        if source == "tab":
            return json.dumps(transform.chords_in_tab(self.tab()["data"], start_measure, end_measure), ensure_ascii=False)
        p = self.project()
        if not p or not p.get("analysis"):
            raise ToolError("Este projeto não tem áudio analisado.")
        return json.dumps(p["analysis"]["chords"][:200], ensure_ascii=False)

    def get_analysis(self):
        p = self.project()
        if not p or not p.get("analysis"):
            raise ToolError("Este projeto não tem áudio analisado.")
        a = {k: v for k, v in p["analysis"].items() if k not in ("waveform", "beats", "measures", "chords")}
        a["measures"] = len(p["analysis"]["measures"])
        a["stems"] = p.get("stems")
        return json.dumps(a, ensure_ascii=False)

    def transcribe_audio(self, source, instrument, mode="auto", start_seconds=None, end_seconds=None,
                         tuning_preset=None, sound=None):
        p = self.project()
        if not p or not p.get("audio_file"):
            raise ToolError("Este projeto não tem áudio.")
        if source != "mix" and not (p.get("stems") or {}).get("stems", {}).get(source):
            raise ToolError(f"A faixa '{source}' não existe. Rode separate_instruments primeiro ou use 'mix'.")
        self.actions.append({"type": "transcribe", "source": source, "instrument": instrument, "mode": mode,
                             "start": start_seconds, "end": end_seconds, "tuning_preset": tuning_preset,
                             "sound": sound})
        return ("Transcrição iniciada no navegador do usuário; a nova tab será aberta ao terminar. "
                "Informe ao usuário que ele pode acompanhar o progresso na barra de status.")

    def separate_instruments(self):
        if not self.project() or not self.project().get("audio_file"):
            raise ToolError("Este projeto não tem áudio.")
        self.actions.append({"type": "separate"})
        return "Separação de instrumentos iniciada (leva alguns minutos em CPU)."

    def search_tabs(self, title, artist=""):
        r = search.search(title, artist)
        self.actions.append({"type": "search_results", "query": r["query"]})
        return json.dumps({k: r[k] for k in ("identified", "external", "local", "errors", "notice")}, ensure_ascii=False)

    def open_tab(self, tab_id):
        t = services.get_tab(tab_id)
        self.tab_id = t["id"]
        self.actions.append({"type": "open_tab", "tab_id": t["id"]})
        return f"Tab '{t['name']}' aberta."


def _context(sess: Session, ui: dict) -> str:
    """Resumo do estado do app (projeto, análise, tab, seleção) enviado junto com cada mensagem."""
    parts = []
    p = sess.project()
    if p:
        parts.append(f"Projeto: {p['name']}" + (f" — {p['artist']}" if p.get("artist") else ""))
        src = p.get("source") or {}
        if src.get("type") == "youtube":
            parts.append(f"Importado do YouTube: '{src.get('video_title', '')}' (canal {src.get('channel', '?')}) "
                         f"{src.get('url')}. Configurações da importação: "
                         f"{json.dumps(src.get('settings') or {}, ensure_ascii=False)}. "
                         "O áudio analisado é o arquivo enviado pelo usuário.")
        a = p.get("analysis")
        if a:
            parts.append(f"Análise do áudio: {a['duration']:.0f}s, ~{a['bpm']} BPM, tom estimado {a['key']}, "
                         f"desvio de afinação {a['tuning_cents']} cents de A440, {len(a['measures'])} compassos.")
        st = (p.get("stems") or {}).get("stems")
        if st:
            parts.append("Instrumentos (separação): " + ", ".join(
                f"{v['label']} {'presente' if v['present'] else 'ausente/baixo'} ({v['level_db']} dB)" for v in st.values()))
        det = (p.get("stems") or {}).get("detection")
        if det:  # resultado da identificação automática (importação)
            rng = f"{det.get('start') or 0:.0f}s–{det['end']:.0f}s" if det.get("end") else "música inteira"
            parts.append(f"Identificação automática ({rng}): " + "; ".join(
                f"{x['label']} (confiança {x['confidence']:.0%}, {x['note']})" for x in det["parts"])
                + ". O timbre (limpa/distorcida/violão) é uma estimativa.")
        tabs = db.q("SELECT id,name,instrument FROM tabs WHERE project_id=? ORDER BY updated DESC", (p["id"],))
        if tabs:
            parts.append("Tabs do projeto: " + "; ".join(f"{t['name']} [{t['instrument']}] id={t['id']}" for t in tabs))
    if sess.tab_id:
        t = sess.tab()
        d = t["data"]
        parts.append(f"Tab ativa: '{t['name']}' id={t['id']} — {json.dumps(transform.summary(d), ensure_ascii=False)}")
        sel = ui.get("selection")
        if sel:
            parts.append(f"Seleção do usuário: compassos {sel[0]}–{sel[1]}")
            parts.append(transform.ascii(d, sel[0], min(sel[1], sel[0] + 7)))
        elif d["measures"]:
            parts.append("Início da tab:\n" + transform.ascii(d, 1, min(4, len(d["measures"]))))
    if ui.get("playhead_measure"):
        parts.append(f"Cursor de reprodução no compasso {ui['playhead_measure']}.")
    return "<contexto_do_app>\n" + "\n".join(parts) + "\n</contexto_do_app>"


PROVIDER_NAME = {"anthropic": "Anthropic", "gateway": "Vercel AI Gateway"}


def _client():
    """Cliente da API para o provedor ativo."""
    provider, key = credentials()
    if not key:
        raise PermissionError("Configure uma chave (Anthropic ou Vercel AI Gateway) em Configurações para usar o chat.")
    if provider == "gateway":
        return provider, anthropic.Anthropic(api_key=key, base_url=GATEWAY_URL)
    return provider, anthropic.Anthropic(api_key=key)


def _create(provider, client, settings, messages):
    """Uma chamada ao modelo, no formato de cada provedor."""
    common = dict(max_tokens=16000, system=SYSTEM, tools=TOOLS, messages=messages,
                  thinking={"type": "adaptive"}, output_config={"effort": settings["effort"]})
    if provider == "gateway":
        # O gateway fala a API Messages padrão; recursos beta da Anthropic não são assumidos lá.
        return client.messages.create(model=gateway_model(settings["model"]), **common)
    # Direto na Anthropic: com fallback do servidor caso o modelo esteja indisponível.
    return client.beta.messages.create(model=settings["model"], betas=["server-side-fallback-2026-07-01"],
                                       fallbacks="default", **common)


def run_turn(chat: dict, text: str, project_id, tab_id, ui: dict) -> dict:
    """Um turno do usuário; devolve a resposta, as ações e o histórico atualizado."""
    settings = load_settings()
    provider, client = _client()
    name = PROVIDER_NAME[provider]
    sess = Session(project_id, tab_id)
    messages = list(chat["messages"])
    messages.append({"role": "user", "content": [{"type": "text", "text": _context(sess, ui)},
                                                 {"type": "text", "text": text}]})
    reply_parts, tool_log = [], []
    for _ in range(12):  # limite de rodadas de ferramentas por turno
        try:
            resp = _create(provider, client, settings, messages)
        except anthropic.AuthenticationError:
            raise PermissionError(f"Chave do {name} inválida. Verifique em Configurações.")
        except anthropic.RateLimitError:
            raise RuntimeError("Limite de requisições da API atingido. Tente novamente em instantes.")
        except anthropic.APIConnectionError:
            raise RuntimeError(f"Sem conexão com o {name}.")
        except anthropic.APIStatusError as e:
            raise RuntimeError(f"Erro do {name} ({e.status_code}): {e.message}")

        messages.append({"role": "assistant", "content": [b.model_dump(mode="json", exclude_none=True)
                                                          for b in resp.content]})
        reply_parts += [b.text for b in resp.content if b.type == "text"]
        if resp.stop_reason == "refusal":
            reply_parts.append("(O modelo recusou esta solicitação.)")
            break
        if resp.stop_reason == "pause_turn":  # o servidor pausou; continua de onde parou
            continue
        uses = [b for b in resp.content if b.type == "tool_use"]
        if resp.stop_reason != "tool_use" or not uses:
            break
        results = []
        for u in uses:
            try:
                fn = getattr(sess, u.name)  # ferramenta -> método de Session
                out = fn(**(u.input or {}))
                results.append({"type": "tool_result", "tool_use_id": u.id, "content": str(out)})
                tool_log.append({"tool": u.name, "ok": True})
            except (ToolError, services.NotFound, ValueError, TypeError) as e:
                results.append({"type": "tool_result", "tool_use_id": u.id, "content": str(e), "is_error": True})
                tool_log.append({"tool": u.name, "ok": False, "error": str(e)})
        messages.append({"role": "user", "content": results})
    return {"reply": "\n\n".join(p for p in reply_parts if p.strip()), "actions": sess.actions,
            "tools": tool_log, "messages": messages, "tab_id": sess.tab_id}
