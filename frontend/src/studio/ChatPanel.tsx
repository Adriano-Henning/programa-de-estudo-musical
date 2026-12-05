import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Plus, Send, Sparkles, X } from 'lucide-react'
import { api } from '../lib/api'
import type { ChatAction, ChatMsg } from '../lib/types'

// Atalhos de pedidos mostrados quando a conversa está vazia.
const SUGGESTIONS = [
  'Crie a tablatura dessa música',
  'Transcreva apenas a guitarra',
  'Faça a tablatura do solo',
  'Qual é a afinação utilizada?',
  'Identifique os acordes dessa música',
  'Simplifique essa música para iniciantes',
  'Crie uma versão para baixo',
  'Explique como tocar o trecho selecionado',
]

const TOOL_LABEL: Record<string, string> = {
  get_tab: 'leu a tab', edit_notes: 'editou notas', replace_measures: 'reescreveu compassos', transpose: 'transpôs',
  change_tuning: 'mudou afinação', set_capo: 'capotraste', set_tempo: 'BPM', create_simplified_version: 'versão simplificada',
  create_bass_version: 'versão para baixo', detect_chords: 'acordes', get_analysis: 'consultou análise',
  transcribe_audio: 'transcrição', separate_instruments: 'separação', search_tabs: 'buscou tabs', open_tab: 'abriu tab',
}

/** Formatação mínima: blocos ```, `código` e **negrito**. */
function rich(text: string): ReactNode[] {
  return text.split(/```(?:\w+)?\n?/).map((part, i) => {
    if (i % 2) return <pre key={i}>{part.replace(/\n$/, '')}</pre>
    return <span key={i}>{part.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((s, j) =>
      s.startsWith('**') ? <b key={j}>{s.slice(2, -2)}</b> : s.startsWith('`') ? <code key={j}>{s.slice(1, -1)}</code> : s)}</span>
  })
}

interface Props {
  projectId: string
  tabId: string | null
  aiConfigured: boolean
  getUi: () => Record<string, unknown>
  flush: () => Promise<void>
  onActions: (a: ChatAction[], newTabId: string | null) => void
  onClose: () => void
  onSettings: () => void
}

/** Painel do assistente: histórico de conversas do projeto, mensagens e envio. */
export default function ChatPanel({ projectId, tabId, aiConfigured, getUi, flush, onActions, onClose, onSettings }: Props) {
  const [chats, setChats] = useState<{ id: string; title: string }[]>([])
  const [chatId, setChatId] = useState<string | null>(null)
  const [msgs, setMsgs] = useState<ChatMsg[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const log = useRef<HTMLDivElement>(null)

  useEffect(() => {
    api.chats(projectId).then(c => {
      setChats(c)
      if (c[0]) { setChatId(c[0].id); api.chat(c[0].id).then(x => setMsgs(x.display)) }
    }).catch(() => {})
  }, [projectId])
  // Rola para a última mensagem.
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight, behavior: 'smooth' }) }, [msgs, busy])

  // Abre uma conversa salva.
  const open = async (id: string) => {
    if (!id) { setChatId(null); setMsgs([]); return }
    setChatId(id); setMsgs((await api.chat(id)).display)
  }

  // Salva edições pendentes, envia a mensagem com o contexto da tela e repassa as ações ao estúdio.
  const send = async (t = text) => {
    t = t.trim()
    if (!t || busy) return
    setText(''); setBusy(true)
    setMsgs(m => [...m, { role: 'user', text: t }])
    try {
      await flush()
      const r = await api.send({ chat_id: chatId, project_id: projectId, tab_id: tabId, text: t, ui: getUi() })
      if (!chatId) { setChatId(r.chat_id); setChats(c => [{ id: r.chat_id, title: t.slice(0, 60) }, ...c]) }
      setMsgs(m => [...m, { role: 'assistant', text: r.reply || '(sem resposta em texto)', tools: r.tools }])
      onActions(r.actions, r.tab_id)
    } catch (e) {
      setMsgs(m => [...m, { role: 'system', text: `⚠ ${(e as Error).message}` }])
    } finally { setBusy(false) }
  }

  return (
    <aside className="chat">
      <div className="chat-h">
        <Sparkles size={15} color="var(--accent)" />
        <select className="input grow" style={{ height: 26 }} value={chatId ?? ''} onChange={e => open(e.target.value)}>
          <option value="">Nova conversa</option>
          {chats.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
        </select>
        <button className="btn ghost icon sm" title="Nova conversa" onClick={() => open('')}><Plus size={14} /></button>
        <button className="btn ghost icon sm" title="Fechar chat" onClick={onClose}><X size={14} /></button>
      </div>
      <div className="chat-log" ref={log}>
        {!aiConfigured && <div className="notice">Para conversar com a IA, adicione sua chave (Anthropic ou Vercel AI Gateway) em Configurações.
          <div style={{ marginTop: 8 }}><button className="btn sm" onClick={onSettings}>Abrir configurações</button></div></div>}
        {msgs.length === 0 && aiConfigured && <div className="msg system">
          Pergunte sobre a música ou peça alterações. O assistente vê a análise do áudio, a tab aberta e o trecho selecionado, e edita a tablatura diretamente.</div>}
        {msgs.map((m, i) => (
          <div key={i} className={`msg ${m.role}`}>
            {rich(m.text)}
            {m.tools && m.tools.length > 0 && <div className="tools">
              {m.tools.map((t, j) => <span key={j} className={`tag ${t.ok ? 'teal' : ''}`} title={t.error}>{t.ok ? '✓' : '✕'} {TOOL_LABEL[t.tool] ?? t.tool}</span>)}
            </div>}
          </div>
        ))}
        {busy && <div className="msg system typing"><span /><span /><span /></div>}
      </div>
      <div className="chat-in">
        {msgs.length === 0 && <div className="chips">{SUGGESTIONS.map(s => <button key={s} className="chip" disabled={!aiConfigured} onClick={() => send(s)}>{s}</button>)}</div>}
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <textarea className="input grow" rows={2} placeholder={aiConfigured ? 'Converse, tire dúvidas ou peça uma alteração…' : 'Configure a chave da API para usar o chat'}
            disabled={!aiConfigured} value={text} onChange={e => setText(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }} />
          <button className="btn primary icon" style={{ height: 36, width: 36 }} disabled={!aiConfigured || busy || !text.trim()} onClick={() => send()} aria-label="Enviar"><Send size={15} /></button>
        </div>
      </div>
    </aside>
  )
}
