import { useEffect, useState } from 'react'
import { ExternalLink, Search as SearchIcon, ShieldAlert, Sparkles } from 'lucide-react'
import type { Nav, Route } from '../App'
import { DropZone, UploadDialog } from '../components/Dialogs'
import { api, type SearchResult } from '../lib/api'
import { fmtTime, INSTRUMENT_LABEL } from '../lib/tab'
import type { Instrument } from '../lib/types'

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
  // Vindo do chat, a rota já traz a música.
  useEffect(() => { if (initial.title) run(initial.title, initial.artist ?? '') }, []) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Buscar tablaturas</h1><p className="sub">Identifique a música e encontre versões existentes nas fontes originais, ou gere a sua a partir do áudio.</p></div>
      </div>
      <form className="row wrap" style={{ marginBottom: 20 }} onSubmit={e => { e.preventDefault(); run() }}>
        <div className="search-field" style={{ maxWidth: 320 }}>
          <SearchIcon size={14} />
          <input className="input" placeholder="Nome da música" value={title} onChange={e => setTitle(e.target.value)} autoFocus />
        </div>
        <input className="input" style={{ width: 220 }} placeholder="Artista (opcional)" value={artist} onChange={e => setArtist(e.target.value)} />
        <button className="btn primary" disabled={busy || !title.trim()}>{busy ? 'Buscando…' : 'Buscar'}</button>
      </form>
      {err && <div className="error" style={{ marginBottom: 16 }}>{err}</div>}

      {res && <div className="grid c2">
        <section className="card">
          <div className="card-h"><h2 className="grow">Tablaturas existentes</h2></div>
          <div className="card-b stack">
            <div className="notice"><ShieldAlert size={14} color="var(--accent)" />{res.notice}</div>
            {res.errors.map(e => <div key={e} className="error">{e}</div>)}
            <div className="stack sm">
              <h3>Fontes · abre a busca no site original</h3>
              <div className="list boxed">
                {res.external.map(x => (
                  <a key={x.source} className="li" href={x.url} target="_blank" rel="noreferrer noopener">
                    <div className="grow"><div className="t">{x.source}</div><div className="meta">{x.kind}</div></div>
                    <span className="tag">não verificado</span><ExternalLink size={14} className="muted" />
                  </a>
                ))}
              </div>
            </div>
            <div className="stack sm">
              <h3>Gravações identificadas · MusicBrainz</h3>
              <div className="list boxed">
                {res.identified.length === 0 && <div className="empty">Nenhuma gravação encontrada com esse nome.</div>}
                {res.identified.map(r => (
                  <div key={r.mbid} className="li static">
                    <div className="grow"><div className="t">{r.title}</div>
                      <div className="meta">{r.artist}{r.album ? ` · ${r.album}` : ''}{r.year ? ` (${r.year})` : ''}{r.length_s ? ` · ${fmtTime(r.length_s)}` : ''}</div></div>
                    <button className="btn ghost sm" onClick={() => { setTitle(r.title); setArtist(r.artist); run(r.title, r.artist) }}>Usar</button>
                    <a className="btn ghost icon sm" href={r.musicbrainz_url} target="_blank" rel="noreferrer noopener" title="Ver no MusicBrainz"><ExternalLink size={13} /></a>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        <section className="card">
          <div className="card-h"><Sparkles size={15} color="var(--accent)" /><h2 className="grow">Criar a partir do áudio</h2></div>
          <div className="card-b stack">
            <p className="muted" style={{ margin: 0 }}>Envie o áudio de "{res.query.title}" para analisar BPM, tom, acordes e afinação, separar os instrumentos e gerar a tablatura automaticamente.</p>
            <DropZone compact onFile={setFile} />
            <div className="stack sm">
              <h3>Na sua biblioteca</h3>
              <div className="list boxed">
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
