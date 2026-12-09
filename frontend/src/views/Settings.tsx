import { useEffect, useState } from 'react'
import { api, type AiSettings } from '../lib/api'

const PROVIDERS = {
  anthropic: { label: 'Anthropic (direto)', field: 'anthropic_api_key', hint: 'anthropic_key_hint', placeholder: 'sk-ant-…' },
  gateway: { label: 'Vercel AI Gateway', field: 'ai_gateway_api_key', hint: 'gateway_key_hint', placeholder: 'Chave do AI Gateway' },
} as const

const PIPELINE = [
  ['Análise de sinal', 'librosa: BPM, batidas, compassos, tom, desvio de afinação e acordes.'],
  ['Separação', 'Demucs htdemucs_6s: guitarra, baixo, bateria, voz, piano e outros. Roda no processador.'],
  ['Transcrição', 'Basic Pitch (Spotify): notas e bends, executado no navegador.'],
  ['Tablatura', 'notas na grade de batidas, com cordas e casas escolhidas para minimizar o movimento da mão.'],
]

export default function Settings({ onSaved }: { onSaved: () => void }) {
  const [s, setS] = useState<AiSettings | null>(null)
  const [key, setKey] = useState('')
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  useEffect(() => { api.settings().then(setS).catch(e => setErr(e.message)) }, [])

  // A resposta nunca traz a chave completa, só a dica.
  const save = async (patch: Record<string, string>) => {
    setErr(''); setMsg('')
    try { setS(await api.saveSettings(patch)); setKey(''); setMsg('Configurações salvas.'); onSaved() } catch (e) { setErr((e as Error).message) }
  }
  const prov = s ? PROVIDERS[s.provider] : PROVIDERS.anthropic
  const savedHint = s ? s[prov.hint] : ''

  return (
    <div className="page narrow">
      <div className="page-head">
        <div><h1>Configurações</h1><p className="sub">O assistente usa o Claude, direto pela Anthropic ou pelo Vercel AI Gateway. As chaves ficam salvas apenas neste computador.</p></div>
      </div>
      {s && <section className="card">
        <div className="card-h"><h2 className="grow">Inteligência artificial</h2>
          {s.active_provider && <span className="tag teal">Em uso: {PROVIDERS[s.active_provider].label}</span>}</div>
        <div className="card-b stack lg">
          <label className="field">Provedor
            <select className="input" value={s.provider} onChange={e => { setKey(''); void save({ provider: e.target.value }) }}>
              {Object.entries(PROVIDERS).map(([id, p]) => <option key={id} value={id}>{p.label}</option>)}
            </select></label>
          <label className="field">
            <span>Chave da API {savedHint && <span className="muted">· salva ({savedHint})</span>}</span>
            <div className="row">
              <input className="input grow" type="password" autoComplete="off" placeholder={savedHint ? 'Digite para substituir' : prov.placeholder} value={key} onChange={e => setKey(e.target.value)} />
              <button className="btn primary" disabled={!key.trim()} onClick={() => save({ [prov.field]: key.trim() })}>Salvar chave</button>
              {savedHint && <button className="btn danger" onClick={() => save({ [prov.field]: '' })}>Remover</button>}
            </div>
          </label>
          <div className="row top">
            <label className="field grow">Modelo
              <select className="input" value={s.model} onChange={e => save({ model: e.target.value })}>
                <option value="claude-opus-5-5">Claude Opus 5.5 (recomendado)</option>
                <option value="claude-sonnet-5-5">Claude Sonnet 5.5 (mais rápido)</option>
                <option value="claude-haiku-5-5">Claude Haiku 5.5 (mais econômico)</option>
              </select></label>
            <label className="field" style={{ width: 210 }}>Esforço de raciocínio
              <select className="input" value={s.effort} onChange={e => save({ effort: e.target.value })}>
                <option value="low">Baixo (respostas rápidas)</option><option value="medium">Médio</option><option value="high">Alto</option>
              </select></label>
          </div>
          {msg && <div className="notice">{msg}</div>}
          {err && <div className="error">{err}</div>}
        </div>
      </section>}
      {!s && err && <div className="error">{err}</div>}
      <section className="card mt-lg">
        <div className="card-h"><h2>Como funciona a análise</h2></div>
        <dl className="card-b facts">
          {PIPELINE.flatMap(([k, v]) => [<dt key={k}>{k}</dt>, <dd key={k + ':'}>{v}</dd>])}
        </dl>
      </section>
    </div>
  )
}
