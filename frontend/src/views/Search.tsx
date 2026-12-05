import { useEffect, useState } from 'react'
import { ExternalLink, Search as SearchIcon, ShieldAlert, Sparkles } from 'lucide-react'
import type { Nav, Route } from '../App'
import { DropZone, UploadDialog } from '../components/Dialogs'
import { api, type SearchResult } from '../lib/api'
import { INSTRUMENT_LABEL } from '../lib/tab'
import type { Instrument } from '../lib/types'

/** Busca de tabs: identifica a música e lista fontes externas e tabs locais. */
export default function Search({ nav, initial }: { nav: Nav; initial: Extract<Route, { view: 'search' }> }) {
  const [title, setTitle] = useState(initial.title ?? '')
  const [artist, setArtist] = useState(initial.artist ?? '')
  const [res, setRes] = useState<SearchResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [file, setFile] = useState<File | null>(null)

  const run = async (t = title, a = artist) => {
    if (!t.trim()) return
    setBusy(true); setErr('')
    try { setRes(await api.search(t, a)) } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  // Executa a busca direto quando a rota já traz título (ex.: vinda do chat).
  useEffect(() => { if (initial.title) run(initial.title, initial.artist ?? '') }, []) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="page">
      <h1>Buscar tablaturas</h1>
      <p className="sub">Identifique a música e encontre versões existentes nas fontes originais — ou gere a sua a partir do áudio.</p>
      <form className="row" style={{ marginBottom: 20 }} onSubmit={e => { e.preventDefault(); run() }}>
        <input className="input" style={{ width: 300 }} placeholder="Nome da música" value={title} onChange={e => setTitle(e.target.value)} autoFocus />
        <input className="input" style={{ width: 220 }} placeholder="Artista (opcional)" value={artist} onChange={e => setArtist(e.target.value)} />
        <button className="btn primary" disabled={busy || !title.trim()}><SearchIcon size={14} />{busy ? 'Buscando…' : 'Buscar'}</button>
      </form>
      {err && <div className="error" style={{ marginBottom: 14 }}>{err}</div>}

      {res && <div className="grid c2">
        <section className="card">
          <div className="card-h"><h2 className="grow">Opção 1 · Tablaturas existentes</h2></div>
          <div className="card-b" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="notice row" style={{ alignItems: 'flex-start' }}><ShieldAlert size={15} style={{ flex: 'none', marginTop: 2 }} color="var(--accent)" />{res.notice}</div>
            {res.errors.map(e => <div key={e} className="error">{e}</div>)}
            <div>
              <div className="muted" style={{ marginBottom: 6, fontSize: 12 }}>Fontes (abre a busca no site original)</div>
              <div className="list card">
                {res.external.map(x => (
                  <a key={x.source} className="li" href={x.url} target="_blank" rel="noreferrer noopener" style={{ color: 'inherit', textDecoration: 'none' }}>
                    <div className="grow"><div className="t">{x.source}</div><div className="meta">{x.kind}</div></div>
                    <span className="tag">não verificado</span><ExternalLink size={14} />
                  </a>
                ))}
              </div>
            </div>
            <div>
              <div className="muted" style={{ marginBottom: 6, fontSize: 12 }}>Gravações identificadas (MusicBrainz)</div>
              <div className="list card">
                {res.identified.length === 0 && <div className="empty">Nenhuma gravação encontrada com esse nome.</div>}
                {res.identified.map(r => (
                  <div key={r.mbid} className="li" style={{ cursor: 'default' }}>
                    <div className="grow"><div className="t">{r.title}</div>
                      <div className="meta">{r.artist}{r.album ? ` · ${r.album}` : ''}{r.year ? ` (${r.year})` : ''}{r.length_s ? ` · ${Math.floor(r.length_s / 60)}:${String(r.length_s % 60).padStart(2, '0')}` : ''}</div></div>
                    <button className="btn ghost sm" onClick={() => { setTitle(r.title); setArtist(r.artist); run(r.title, r.artist) }}>Usar</button>
                    <a className="btn ghost icon sm" href={r.musicbrainz_url} target="_blank" rel="noreferrer noopener" title="Ver no MusicBrainz"><ExternalLink size={13} /></a>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        <section className="card">
          <div className="card-h"><Sparkles size={15} color="var(--accent)" /><h2 className="grow">Opção 2 · Criar do zero com IA</h2></div>
          <div className="card-b" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <p className="muted" style={{ margin: 0 }}>Envie o áudio de "{res.query.title}" para analisar BPM, tom, acordes e afinação, separar os instrumentos e gerar a tablatura automaticamente.</p>
            <DropZone compact onFile={setFile} />
            <div>
              <div className="muted" style={{ marginBottom: 6, fontSize: 12 }}>Na sua biblioteca</div>
              <div className="list card">
                {res.local.length === 0 && <div className="empty">Nenhuma tab sua com esse nome.</div>}
                {res.local.map(t => (
                  <div key={t.id} className="li" onClick={() => nav({ view: 'studio', projectId: t.project_id, tabId: t.id })}>
                    <div className="grow t">{t.name}</div><span className="tag teal">{INSTRUMENT_LABEL[t.instrument as Instrument]}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>
      </div>}

      {file && <UploadDialog file={file} folders={[]} onClose={() => setFile(null)} onDone={p => nav({ view: 'studio', projectId: p.id })} />}
    </div>
  )
}
