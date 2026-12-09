import { useEffect, useState } from 'react'
import { Download, MonitorPlay, Search as SearchIcon, Star } from 'lucide-react'
import type { Nav } from '../App'
import { downloadMidi } from '../audio/midiFile'
import { DeleteButton, FavButton } from '../components/ui'
import { api } from '../lib/api'
import { fmtDate, INSTRUMENT_LABEL } from '../lib/tab'
import type { Folder, Project, TabRef } from '../lib/types'

const INSTRUMENTS = [['', 'Todos'], ['guitar', 'Guitarra'], ['acoustic', 'Violão'], ['bass', 'Baixo']]

export default function Library({ nav }: { nav: Nav }) {
  const [tabs, setTabs] = useState<TabRef[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [folders, setFolders] = useState<Folder[]>([])
  const [instrument, setInstrument] = useState('')
  const [folder, setFolder] = useState('')
  const [fav, setFav] = useState(false)
  const [q, setQ] = useState('')
  const [err, setErr] = useState('')

  const load = () => {
    api.tabs({ instrument, folder_id: folder, favorite: fav, q }).then(setTabs).catch(e => setErr(e.message))
    api.projects().then(setProjects).catch(e => setErr(e.message))
    api.folders().then(setFolders).catch(() => {})
  }
  useEffect(load, [instrument, folder, fav, q])

  const shownProjects = projects.filter(p =>
    (!folder || p.folder_id === folder) && (!fav || p.favorite) &&
    (!q || `${p.name} ${p.artist}`.toLowerCase().includes(q.toLowerCase())) &&
    (!instrument || p.tabs.some(t => t.instrument === instrument)))

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Biblioteca</h1><p className="sub">Seus projetos e tablaturas salvas, organizados por pasta e instrumento.</p></div>
      </div>
      <div className="row wrap" style={{ marginBottom: 20 }}>
        <div className="search-field">
          <SearchIcon size={14} />
          <input className="input" placeholder="Buscar por nome ou artista" value={q} onChange={e => setQ(e.target.value)} />
        </div>
        <div className="seg">
          {INSTRUMENTS.map(([v, l]) => <button key={v} className={instrument === v ? 'on' : ''} onClick={() => setInstrument(v)}>{l}</button>)}
        </div>
        <select className="input" value={folder} onChange={e => setFolder(e.target.value)}>
          <option value="">Todas as pastas</option>{folders.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
        <button className={`btn ${fav ? 'on' : ''}`} onClick={() => setFav(!fav)} aria-pressed={fav}><Star size={14} />Favoritos</button>
      </div>
      {err && <div className="error" style={{ marginBottom: 16 }}>{err}</div>}

      <div className="grid c2">
        <section className="card">
          <div className="card-h"><h2 className="grow">Projetos</h2><span className="count">{shownProjects.length}</span></div>
          <div className="list">
            {shownProjects.length === 0 && <div className="empty">Nada encontrado com esses filtros.</div>}
            {shownProjects.map(p => (
              <div key={p.id} className="li" onClick={() => nav({ view: 'studio', projectId: p.id })}>
                <FavButton on={p.favorite} onToggle={async () => { await api.patchProject(p.id, { favorite: !p.favorite }); load() }} />
                <div className="grow"><div className="t">{p.name}</div><div className="meta">{p.artist || '—'} · {p.tabs.length} tab(s) · {fmtDate(p.updated)}</div></div>
                {p.source?.type === 'youtube' && <a className="tag" href={p.source.url} target="_blank" rel="noreferrer" title="Vídeo original no YouTube" onClick={e => e.stopPropagation()}><MonitorPlay size={11} />YouTube</a>}
                <div className="actions">
                  <select className="input sm" style={{ width: 120 }} value={p.folder_id ?? ''} onClick={e => e.stopPropagation()} title="Pasta"
                    onChange={async e => { await api.patchProject(p.id, { folder_id: e.target.value || null }); load() }}>
                    <option value="">Sem pasta</option>{folders.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                  </select>
                  <DeleteButton title="Excluir projeto" confirmText={`Excluir "${p.name}" com áudio, tabs e conversas? Não pode ser desfeito.`}
                    onConfirm={async () => { await api.deleteProject(p.id); load() }} />
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="card">
          <div className="card-h"><h2 className="grow">Tablaturas</h2><span className="count">{tabs.length}</span></div>
          <div className="list">
            {tabs.length === 0 && <div className="empty">Nenhuma tablatura com esses filtros.</div>}
            {tabs.map(t => (
              <div key={t.id} className="li" onClick={() => t.project_id && nav({ view: 'studio', projectId: t.project_id, tabId: t.id })}>
                <FavButton on={t.favorite} onToggle={async () => { await api.patchTab(t.id, { favorite: !t.favorite }); load() }} />
                <div className="grow"><div className="t">{t.name}</div><div className="meta">{t.project ?? 'sem projeto'} · {fmtDate(t.updated)}</div></div>
                {t.source?.type === 'youtube' && <MonitorPlay size={13} className="muted" aria-label="Importado do YouTube" />}
                <span className="tag teal">{INSTRUMENT_LABEL[t.instrument]}</span>
                <div className="actions">
                  <button className="btn ghost icon sm" title="Exportar MIDI" onClick={async e => { e.stopPropagation(); const full = await api.tab(t.id); downloadMidi(full.data, full.name) }}><Download size={14} /></button>
                  <DeleteButton title="Excluir tab" confirmText={`Excluir a tab "${t.name}"? Não pode ser desfeito.`}
                    onConfirm={async () => { await api.deleteTab(t.id); load() }} />
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  )
}
