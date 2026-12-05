import { useEffect, useState } from 'react'
import { api, type AiSettings } from '../lib/api'

// Provedores de IA: campo da chave, dica exibida e formato esperado.
const PROVIDERS = {
  anthropic: { label: 'Anthropic (direto)', field: 'anthropic_api_key', hint: 'anthropic_key_hint', placeholder: 'sk-ant-…' },
  gateway: { label: 'Vercel AI Gateway', field: 'ai_gateway_api_key', hint: 'gateway_key_hint', placeholder: 'Chave do AI Gateway' },
} as const

/** Configurações do assistente: provedor, chave, modelo e esforço. */
export default function Settings({ onSaved }: { onSaved: () => void }) {
  const [s, setS] = useState<AiSettings | null>(null)
  const [key, setKey] = useState('')
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  useEffect(() => { api.settings().then(setS).catch(e => setErr(e.message)) }, [])

  // Salva só os campos alterados; a resposta nunca traz a chave completa.
  const save = async (patch: Record<string, string>) => {
    setErr(''); setMsg('')
    try { setS(await api.saveSettings(patch)); setKey(''); setMsg('Configurações salvas.'); onSaved() } catch (e) { setErr((e as Error).message) }
  }
  const prov = s ? PROVIDERS[s.provider] : PROVIDERS.anthropic
  const savedHint = s ? s[prov.hint] : ''

  return (
    <div className="page" style={{ maxWidth: 720 }}>
      <h1>Configurações</h1>
      <p className="sub">O assistente conversa com você usando o Claude, direto pela Anthropic ou pelo Vercel AI Gateway. As chaves ficam salvas apenas neste computador.</p>
      {s && <section className="card">
        <div className="card-h"><h2>Inteligência artificial</h2>
          {s.active_provider && <span className="tag teal">Em uso: {PROVIDERS[s.active_provider].label}</span>}</div>
        <div className="card-b" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <label className="field">Provedor
            <select className="input" value={s.provider} onChange={e => { setKey(''); void save({ provider: e.target.value }) }}>
              {Object.entries(PROVIDERS).map(([id, p]) => <option key={id} value={id}>{p.label}</option>)}
            </select></label>
          <label className="field">Chave — {prov.label} {savedHint && <span className="muted">— salva ({savedHint})</span>}
            <div className="row">
              <input className="input grow" type="password" autoComplete="off" placeholder={savedHint ? 'Digite para substituir' : prov.placeholder} value={key} onChange={e => setKey(e.target.value)} />
              <button className="btn primary" disabled={!key.trim()} onClick={() => save({ [prov.field]: key.trim() })}>Salvar chave</button>
              {savedHint && <button className="btn danger" onClick={() => save({ [prov.field]: '' })}>Remover</button>}
            </div>
          </label>
          <div className="row">
            <label className="field grow">Modelo
              <select className="input" value={s.model} onChange={e => save({ model: e.target.value })}>
                <option value="claude-opus-5-5">Claude Opus 5.5 (recomendado)</option>
                <option value="claude-sonnet-5-5">Claude Sonnet 5.5 (mais rápido)</option>
                <option value="claude-haiku-5-5">Claude Haiku 5.5 (mais econômico)</option>
              </select></label>
            <label className="field" style={{ width: 200 }}>Esforço de raciocínio
              <select className="input" value={s.effort} onChange={e => save({ effort: e.target.value })}>
                <option value="low">Baixo (respostas rápidas)</option><option value="medium">Médio</option><option value="high">Alto</option>
              </select></label>
          </div>
          {msg && <div className="notice">{msg}</div>}
          {err && <div className="error">{err}</div>}
        </div>
      </section>}
      {!s && err && <div className="error">{err}</div>}
      <section className="card" style={{ marginTop: 16 }}>
        <div className="card-h"><h2>Como funciona a análise</h2></div>
        <div className="card-b muted" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span><b style={{ color: 'var(--text)' }}>Análise de sinal</b> (librosa): BPM, batidas, compassos, tom, desvio de afinação e acordes.</span>
          <span><b style={{ color: 'var(--text)' }}>Separação</b> (Demucs htdemucs_6s): guitarra, baixo, bateria, voz, piano e outros. Roda na CPU.</span>
          <span><b style={{ color: 'var(--text)' }}>Transcrição</b> (Basic Pitch, Spotify): notas e bends, executado no navegador.</span>
          <span><b style={{ color: 'var(--text)' }}>Tablatura</b>: notas na grade de batidas, cordas e casas escolhidas para minimizar o movimento da mão.</span>
        </div>
      </section>
    </div>
  )
}
