import { useEffect, useState, type ReactNode } from 'react'
import { FileAudio, Folder, MessageSquare, MonitorPlay, Music2, Plus, Star, AudioLines } from 'lucide-react'
import type { Nav } from '../App'
import { DropZone, NewTabDialog, UploadDialog } from '../components/Dialogs'
import { DeleteButton } from '../components/ui'
import { api, type Dashboard as D } from '../lib/api'
import { fmtDate, INSTRUMENT_LABEL } from '../lib/tab'

function ListCard({ icon, title, action, empty, children }: { icon: ReactNode; title: string; action?: ReactNode; empty: string | false; children: ReactNode }) {
  return (
    <section className="card">
      <div className="card-h">{icon}<h2 className="grow">{title}</h2>{action}</div>
      <div className="list">{empty && <div className="empty">{empty}</div>}{children}</div>
    </section>
  )
}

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
  const openTab = (projectId: string | null | undefined, tabId?: string) => projectId && nav({ view: 'studio', projectId, tabId })

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Início</h1><p className="sub">Envie uma música para analisar, transcrever e editar a tablatura com a IA.</p></div>
        <button className="btn" onClick={() => setBlank(true)}><Plus size={15} />Tab em branco</button>
        <button className="btn primary" onClick={() => nav({ view: 'youtube' })}><MonitorPlay size={15} />Importar do YouTube</button>
      </div>
      {err && <div className="error" style={{ marginBottom: 16 }}>{err}</div>}

      <div className="grid home" style={{ marginBottom: 16, alignItems: 'stretch' }}>
        <DropZone onFile={setFile} />
        <div className="card stats">
          <div className="stat"><b>{d?.counts.projects ?? '–'}</b><span>Projetos</span></div>
          <div className="stat"><b>{d?.counts.tabs ?? '–'}</b><span>Tablaturas</span></div>
          <div className="stat"><b>{d?.counts.chats ?? '–'}</b><span>Conversas</span></div>
        </div>
      </div>

      <div className="grid home">
        <div className="stack lg">
          <ListCard icon={<AudioLines size={15} />} title="Músicas analisadas" empty={d?.projects.length === 0 && 'Nenhum projeto ainda.'}
            action={<button className="btn ghost sm" onClick={() => nav({ view: 'library' })}>Biblioteca</button>}>
            {d?.projects.map(p => (
              <div key={p.id} className="li" onClick={() => nav({ view: 'studio', projectId: p.id })}>
                <div className="grow"><div className="t">{p.name}</div><div className="meta">{p.artist || 'Artista não informado'}</div></div>
                {p.source?.type === 'youtube' && <MonitorPlay size={14} className="muted" aria-label="Importado do YouTube" />}
                {p.jobs.length > 0 ? <span className="tag accent">processando</span>
                  : p.analysis ? <span className="tag">{Math.round(p.analysis.bpm)} BPM · {p.analysis.key}</span>
                    : <span className="tag">{p.audio_file ? 'sem análise' : 'manual'}</span>}
              </div>
            ))}
          </ListCard>

          <ListCard icon={<Music2 size={15} />} title="Tablaturas recentes" empty={d?.tabs.length === 0 && 'As tabs geradas ou editadas aparecem aqui.'}>
            {d?.tabs.map(t => (
              <div key={t.id} className="li" onClick={() => openTab(t.project_id, t.id)}>
                <div className="grow"><div className="t">{t.name}</div><div className="meta">{fmtDate(t.updated)}</div></div>
                <span className="tag teal">{INSTRUMENT_LABEL[t.instrument]}</span>
              </div>
            ))}
          </ListCard>
        </div>

        <div className="stack lg">
          <ListCard icon={<Star size={15} />} title="Favoritos" empty={d?.favorites.length === 0 && 'Marque projetos ou tabs com a estrela.'}>
            {d?.favorites.map(f => (
              <div key={f.kind + f.id} className="li" onClick={async () => {
                if (f.kind === 'project') nav({ view: 'studio', projectId: f.id })
                else { const t = await api.tab(f.id); openTab(t.project_id, t.id) }
              }}>
                <div className="grow t">{f.name}</div><span className="tag">{f.kind === 'project' ? 'projeto' : 'tab'}</span>
              </div>
            ))}
          </ListCard>

          <ListCard icon={<MessageSquare size={15} />} title="Conversas com a IA" empty={d?.chats.length === 0 && 'O histórico do chat aparece aqui.'}>
            {d?.chats.map(c => (
              <div key={c.id} className="li" onClick={() => openTab(c.project_id)}>
                <div className="grow"><div className="t">{c.title}</div><div className="meta">{c.project ?? 'sem projeto'} · {fmtDate(c.updated)}</div></div>
              </div>
            ))}
          </ListCard>

          <ListCard icon={<Folder size={15} />} title="Pastas" empty={d?.folders.length === 0 && folderName === null && 'Organize projetos por pastas.'}
            action={<button className="btn ghost sm" onClick={() => setFolderName('')}><Plus size={13} />Nova</button>}>
            {folderName !== null && <div className="li static">
              <input className="input sm grow" autoFocus value={folderName} placeholder="Nome da pasta" onChange={e => setFolderName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') addFolder(); if (e.key === 'Escape') setFolderName(null) }} />
              <button className="btn sm" onClick={addFolder}>Criar</button></div>}
            {d?.folders.map(f => (
              <div key={f.id} className="li" onClick={() => nav({ view: 'library' })}>
                <div className="grow t">{f.name}</div><span className="meta">{f.projects} projeto(s)</span>
                <div className="actions"><DeleteButton size={13} title="Excluir pasta (os projetos são mantidos)" onConfirm={async () => { await api.deleteFolder(f.id); load() }} /></div>
              </div>
            ))}
          </ListCard>

          <ListCard icon={<FileAudio size={15} />} title="Arquivos enviados" empty={d?.uploads.length === 0 && 'Nenhum arquivo enviado.'}>
            {d?.uploads.map(u => (
              <div key={u.id} className="li" onClick={() => nav({ view: 'studio', projectId: u.id })}>
                <div className="grow t">{u.audio_name}</div><span className="meta">{fmtDate(u.created)}</span>
              </div>
            ))}
          </ListCard>
        </div>
      </div>

      {file && <UploadDialog file={file} folders={d?.folders ?? []} onClose={() => setFile(null)}
        onDone={p => { setFile(null); onChange(); nav({ view: 'studio', projectId: p.id }) }} />}
      {blank && <NewTabDialog onClose={() => setBlank(false)} onDone={(p, t) => { setBlank(false); onChange(); nav({ view: 'studio', projectId: p.id, tabId: t.id }) }} />}
    </div>
  )
}
