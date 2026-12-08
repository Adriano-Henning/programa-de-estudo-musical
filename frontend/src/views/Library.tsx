import { useEffect, useState } from 'react'
import { Download, MonitorPlay, Star, Trash2 } from 'lucide-react'
import type { Nav } from '../App'
import { downloadMidi } from '../audio/midiFile'
import { api } from '../lib/api'
import { fmtDate, INSTRUMENT_LABEL } from '../lib/tab'
import type { Folder, Project, TabRef } from '../lib/types'

/** Biblioteca de tabs com filtros por instrumento, pasta, favoritos e texto. */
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
  useEffect(load, [instrument, folder, fav, q]) // recarrega a cada mudança de filtro

  const shownProjects = projects.filter(p =>
    (!folder || p.folder_id === folder) && (!fav || p.favorite) &&
    (!q || `${p.name} ${p.artist}`.toLowerCase().includes(q.toLowerCase())) &&
    (!instrument || p.tabs.some(t => t.instrument === instrument)))

  return (
    <div className="page">
      <h1>Biblioteca</h1>
      <p className="sub">Seus projetos e tablaturas salvas, organizados por pasta e instrumento.</p>
      <div className="row" style={{ marginBottom: 18, flexWrap: 'wrap' }}>
        <input className="input" style={{ width: 260 }} placeholder="Buscar por nome ou artista" value={q} onChange={e => setQ(e.target.value)} />
        <div className="seg">
          {[['', 'Todos'], ['guitar', 'Guitarra'], ['acoustic', 'Violão'], ['bass', 'Baixo']].map(([v, l]) =>
            <button key={v} className={instrument === v ? 'on' : ''} onClick={() => setInstrument(v)}>{l}</button>)}
        </div>
        <select className="input" value={folder} onChange={e => setFolder(e.target.value)}>
          <option value="">Todas as pastas</option>{folders.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
        <button className={`btn ${fav ? 'on' : ''}`} onClick={() => setFav(!fav)}><Star size={14} />Favoritos</button>
      </div>
      {err && <div className="error">{err}</div>}

      <div className="grid c2">
        <section className="card">
          <div className="card-h"><h2 className="grow">Projetos</h2><span className="muted">{shownProjects.length}</span></div>
          <div className="list">
            {shownProjects.length === 0 && <div className="empty">Nada encontrado com esses filtros.</div>}
            {shownProjects.map(p => (
              <div key={p.id} className="li" onClick={() => nav({ view: 'studio', projectId: p.id })}>
                <button className="btn ghost icon sm" title="Favorito" onClick={async e => { e.stopPropagation(); await api.patchProject(p.id, { favorite: !p.favorite }); load() }}>
                  <Star size={14} fill={p.favorite ? 'var(--accent)' : 'none'} color={p.favorite ? 'var(--accent)' : 'currentColor'} /></button>
                <div className="grow"><div className="t">{p.name}</div><div className="meta">{p.artist || '—'} · {p.tabs.length} tab(s) · {fmtDate(p.updated)}</div></div>
                {p.source?.type === 'youtube' && <a className="tag" href={p.source.url} target="_blank" rel="noreferrer" title="Vídeo original no YouTube" onClick={e => e.stopPropagation()}><MonitorPlay size={11} />&nbsp;YouTube</a>}
                <select className="input" style={{ height: 26, width: 130 }} value={p.folder_id ?? ''} onClick={e => e.stopPropagation()}
                  onChange={async e => { await api.patchProject(p.id, { folder_id: e.target.value || null }); load() }}>
                  <option value="">Sem pasta</option>{folders.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
                <button className="btn ghost icon sm danger" title="Excluir projeto"
                  onClick={async e => { e.stopPropagation(); if (confirm(`Excluir "${p.name}" com áudio, tabs e conversas? Não pode ser desfeito.`)) { await api.deleteProject(p.id); load() } }}>
                  <Trash2 size={14} /></button>
              </div>
            ))}
          </div>
        </section>

        <section className="card">
          <div className="card-h"><h2 className="grow">Tablaturas</h2><span className="muted">{tabs.length}</span></div>
          <div className="list">
            {tabs.length === 0 && <div className="empty">Nenhuma tablatura com esses filtros.</div>}
            {tabs.map(t => (
              <div key={t.id} className="li" onClick={() => t.project_id && nav({ view: 'studio', projectId: t.project_id, tabId: t.id })}>
                <button className="btn ghost icon sm" title="Favorito" onClick={async e => { e.stopPropagation(); await api.patchTab(t.id, { favorite: !t.favorite }); load() }}>
                  <Star size={14} fill={t.favorite ? 'var(--accent)' : 'none'} color={t.favorite ? 'var(--accent)' : 'currentColor'} /></button>
                <div className="grow"><div className="t">{t.name}</div><div className="meta">{t.project ?? 'sem projeto'} · {fmtDate(t.updated)}</div></div>
                {t.source?.type === 'youtube' && <MonitorPlay size={13} color="var(--text-3)" aria-label="Importado do YouTube" />}
                <span className="tag teal">{INSTRUMENT_LABEL[t.instrument]}</span>
                <button className="btn ghost icon sm" title="Exportar MIDI" onClick={async e => { e.stopPropagation(); const full = await api.tab(t.id); downloadMidi(full.data, full.name) }}><Download size={14} /></button>
                <button className="btn ghost icon sm danger" title="Excluir tab"
                  onClick={async e => { e.stopPropagation(); if (confirm(`Excluir a tab "${t.name}"? Não pode ser desfeito.`)) { await api.deleteTab(t.id); load() } }}>
                  <Trash2 size={14} /></button>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  )
}
