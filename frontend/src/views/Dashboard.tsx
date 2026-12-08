import { useEffect, useState } from 'react'
import { FileAudio, FolderPlus, MessageSquare, MonitorPlay, Music2, Plus, Star, Trash2 } from 'lucide-react'
import type { Nav } from '../App'
import { DropZone, NewTabDialog, UploadDialog } from '../components/Dialogs'
import { api, type Dashboard as D } from '../lib/api'
import { fmtDate, INSTRUMENT_LABEL } from '../lib/tab'

/** Tela inicial: upload, projetos, tabs recentes, favoritos, conversas e pastas. */
export default function Dashboard({ nav, onChange }: { nav: Nav; onChange: () => void }) {
  const [d, setD] = useState<D | null>(null)
  const [err, setErr] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [blank, setBlank] = useState(false)
  const [folderName, setFolderName] = useState<string | null>(null)

  const load = () => api.dashboard().then(x => { setD(x); setErr('') }).catch(e => setErr(e.message))
  useEffect(() => { load() }, [])

  const addFolder = async () => {
    if (!folderName?.trim()) return
    await api.createFolder(folderName.trim()); setFolderName(null); load()
  }

  return (
    <div className="page">
      <div className="row" style={{ alignItems: 'flex-start' }}>
        <div className="grow"><h1>Início</h1><p className="sub">Envie uma música para analisar, transcrever e editar a tablatura com a IA.</p></div>
        <button className="btn" onClick={() => nav({ view: 'youtube' })}><MonitorPlay size={15} />Importar do YouTube</button>
        <button className="btn" onClick={() => setBlank(true)}><Plus size={15} />Tab em branco</button>
      </div>
      {err && <div className="error" style={{ marginBottom: 16 }}>{err}</div>}

      <div className="grid" style={{ gridTemplateColumns: '2fr 1fr', marginBottom: 16 }}>
        <DropZone onFile={setFile} />
        <div className="card" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr' }}>
          <div className="stat"><b>{d?.counts.projects ?? '–'}</b><span>Projetos</span></div>
          <div className="stat"><b>{d?.counts.tabs ?? '–'}</b><span>Tablaturas</span></div>
          <div className="stat"><b>{d?.counts.chats ?? '–'}</b><span>Conversas</span></div>
        </div>
      </div>

      <div className="grid c3">
        <section className="card">
          <div className="card-h"><Music2 size={15} color="var(--accent)" /><h2 className="grow">Músicas analisadas</h2></div>
          <div className="list">
            {d?.projects.length === 0 && <div className="empty">Nenhum projeto ainda.</div>}
            {d?.projects.map(p => (
              <div key={p.id} className="li" onClick={() => nav({ view: 'studio', projectId: p.id })}>
                <div className="grow"><div className="t">{p.name}</div><div className="meta">{p.artist || 'Artista não informado'}</div></div>
                {p.source?.type === 'youtube' && <MonitorPlay size={14} color="var(--text-3)" aria-label="Importado do YouTube" />}
                {p.jobs.length > 0 ? <span className="tag accent">processando</span>
                  : p.analysis ? <span className="tag">{Math.round(p.analysis.bpm)} BPM · {p.analysis.key}</span>
                    : p.audio_file ? <span className="tag">sem análise</span> : <span className="tag">manual</span>}
              </div>
            ))}
          </div>
        </section>

        <section className="card">
          <div className="card-h"><Music2 size={15} color="var(--accent-2)" /><h2 className="grow">Tablaturas criadas</h2><button className="btn ghost sm" onClick={() => nav({ view: 'library' })}>Ver todas</button></div>
          <div className="list">
            {d?.tabs.length === 0 && <div className="empty">As tabs geradas ou editadas aparecem aqui.</div>}
            {d?.tabs.map(t => (
              <div key={t.id} className="li" onClick={() => t.project_id && nav({ view: 'studio', projectId: t.project_id, tabId: t.id })}>
                <div className="grow"><div className="t">{t.name}</div><div className="meta">{fmtDate(t.updated)}</div></div>
                <span className="tag teal">{INSTRUMENT_LABEL[t.instrument]}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="card">
          <div className="card-h"><Star size={15} color="var(--accent)" /><h2>Favoritos</h2></div>
          <div className="list">
            {d?.favorites.length === 0 && <div className="empty">Marque projetos ou tabs com a estrela.</div>}
            {d?.favorites.map(f => (
              <div key={f.kind + f.id} className="li" onClick={async () => {
                if (f.kind === 'project') nav({ view: 'studio', projectId: f.id })
                else { const t = await api.tab(f.id); if (t.project_id) nav({ view: 'studio', projectId: t.project_id, tabId: t.id }) }
              }}>
                <div className="grow t">{f.name}</div><span className="tag">{f.kind === 'project' ? 'projeto' : 'tab'}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="card">
          <div className="card-h"><FileAudio size={15} color="var(--text-2)" /><h2>Arquivos enviados</h2></div>
          <div className="list">
            {d?.uploads.length === 0 && <div className="empty">Nenhum arquivo enviado.</div>}
            {d?.uploads.map(u => (
              <div key={u.id} className="li" onClick={() => nav({ view: 'studio', projectId: u.id })}>
                <div className="grow t">{u.audio_name}</div><span className="meta">{fmtDate(u.created)}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="card">
          <div className="card-h"><MessageSquare size={15} color="var(--text-2)" /><h2>Conversas com a IA</h2></div>
          <div className="list">
            {d?.chats.length === 0 && <div className="empty">O histórico do chat aparece aqui.</div>}
            {d?.chats.map(c => (
              <div key={c.id} className="li" onClick={() => c.project_id && nav({ view: 'studio', projectId: c.project_id })}>
                <div className="grow"><div className="t">{c.title}</div><div className="meta">{c.project ?? 'sem projeto'}</div></div>
                <span className="meta">{fmtDate(c.updated)}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="card">
          <div className="card-h"><FolderPlus size={15} color="var(--text-2)" /><h2 className="grow">Pastas</h2>
            <button className="btn ghost sm" onClick={() => setFolderName('')}><Plus size={13} />Nova</button></div>
          <div className="list">
            {folderName !== null && <div className="li" style={{ cursor: 'default' }}>
              <input className="input grow" autoFocus value={folderName} placeholder="Nome da pasta" onChange={e => setFolderName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') addFolder(); if (e.key === 'Escape') setFolderName(null) }} />
              <button className="btn sm" onClick={addFolder}>Criar</button></div>}
            {d?.folders.length === 0 && folderName === null && <div className="empty">Organize projetos por pastas.</div>}
            {d?.folders.map(f => (
              <div key={f.id} className="li" onClick={() => nav({ view: 'library' })}>
                <div className="grow t">{f.name}</div><span className="meta">{f.projects} projeto(s)</span>
                <button className="btn ghost icon sm" title="Excluir pasta (os projetos são mantidos)"
                  onClick={async e => { e.stopPropagation(); await api.deleteFolder(f.id); load() }}><Trash2 size={13} /></button>
              </div>
            ))}
          </div>
        </section>
      </div>

      {file && <UploadDialog file={file} folders={d?.folders ?? []} onClose={() => setFile(null)}
        onDone={p => { setFile(null); onChange(); nav({ view: 'studio', projectId: p.id }) }} />}
      {blank && <NewTabDialog onClose={() => setBlank(false)} onDone={(p, t) => { setBlank(false); onChange(); nav({ view: 'studio', projectId: p.id, tabId: t.id }) }} />}
    </div>
  )
}
