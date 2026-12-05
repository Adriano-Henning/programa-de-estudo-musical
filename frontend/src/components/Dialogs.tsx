import { useRef, useState, type ReactNode } from 'react'
import { Upload, X } from 'lucide-react'
import { api } from '../lib/api'
import type { Folder, Project, Tab } from '../lib/types'

/** Janela modal genérica; clicar fora fecha. */
export function Modal({ title, onClose, children, footer }: { title: string; onClose: () => void; children: ReactNode; footer: ReactNode }) {
  return (
    <div className="modal-bg" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal" role="dialog" aria-label={title}>
        <div className="card-h"><h2 className="grow">{title}</h2><button className="btn ghost icon" onClick={onClose} aria-label="Fechar"><X size={16} /></button></div>
        <div className="card-b">{children}</div>
        <div className="modal-f">{footer}</div>
      </div>
    </div>
  )
}

// Extensões aceitas no seletor de arquivos.
const ACCEPT = '.mp3,.wav,.flac,.ogg,.oga,.m4a,.aac,.opus,.aiff,.aif,.wma,.webm,audio/*'

/** Área para arrastar ou escolher um arquivo de áudio. */
export function DropZone({ onFile, compact }: { onFile: (f: File) => void; compact?: boolean }) {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  return (
    <div className={`drop ${over ? 'over' : ''}`} style={compact ? { padding: 16 } : undefined}
      onClick={() => input.current?.click()}
      onDragOver={e => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
      onDrop={e => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) onFile(f) }}>
      <Upload size={20} color="var(--accent)" />
      <div><b>Envie uma música</b> <span className="muted">— arraste aqui ou clique</span></div>
      <div className="muted" style={{ fontSize: 12 }}>MP3, WAV, FLAC, OGG, M4A e outros. A análise começa automaticamente.</div>
      <input ref={input} type="file" accept={ACCEPT} hidden onChange={e => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = '' }} />
    </div>
  )
}

/** Confirma nome, artista e pasta antes de enviar o áudio. */
export function UploadDialog({ file, folders, onClose, onDone }: { file: File; folders: Folder[]; onClose: () => void; onDone: (p: Project) => void }) {
  const [name, setName] = useState(file.name.replace(/\.[^.]+$/, ''))
  const [artist, setArtist] = useState('')
  const [folder, setFolder] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const submit = async () => {
    setBusy(true); setErr('')
    try { const r = await api.upload(file, name, artist, folder); onDone(r.project) } catch (e) { setErr((e as Error).message); setBusy(false) }
  }
  return (
    <Modal title="Novo projeto a partir de áudio" onClose={onClose}
      footer={<><button className="btn ghost" onClick={onClose}>Cancelar</button><button className="btn primary" disabled={busy || !name.trim()} onClick={submit}>{busy ? 'Enviando…' : 'Enviar e analisar'}</button></>}>
      <div className="notice">{file.name} · {(file.size / 1048576).toFixed(1)} MB</div>
      <label className="field">Nome da música<input className="input" value={name} onChange={e => setName(e.target.value)} autoFocus /></label>
      <label className="field">Artista<input className="input" value={artist} onChange={e => setArtist(e.target.value)} placeholder="Opcional" /></label>
      {folders.length > 0 && <label className="field">Pasta
        <select className="input" value={folder} onChange={e => setFolder(e.target.value)}>
          <option value="">Sem pasta</option>{folders.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select></label>}
      {err && <div className="error">{err}</div>}
    </Modal>
  )
}

/** Cria um projeto sem áudio com uma tab em branco. */
export function NewTabDialog({ onClose, onDone }: { onClose: () => void; onDone: (p: Project, t: Tab) => void }) {
  const [name, setName] = useState('')
  const [instrument, setInstrument] = useState('guitar')
  const [bpm, setBpm] = useState(100)
  const [measures, setMeasures] = useState(16)
  const [err, setErr] = useState('')
  const submit = async () => {
    try { const r = await api.blankProject({ name: name || 'Nova tab', instrument, bpm, measures }); onDone(r.project, r.tab) }
    catch (e) { setErr((e as Error).message) }
  }
  return (
    <Modal title="Tablatura em branco" onClose={onClose}
      footer={<><button className="btn ghost" onClick={onClose}>Cancelar</button><button className="btn primary" onClick={submit}>Criar</button></>}>
      <label className="field">Nome<input className="input" value={name} onChange={e => setName(e.target.value)} placeholder="Minha composição" autoFocus /></label>
      <div className="row">
        <label className="field grow">Instrumento
          <select className="input" value={instrument} onChange={e => setInstrument(e.target.value)}>
            <option value="guitar">Guitarra</option><option value="acoustic">Violão</option><option value="bass">Baixo</option>
          </select></label>
        <label className="field" style={{ width: 90 }}>BPM<input className="input" type="number" min={30} max={300} value={bpm} onChange={e => setBpm(+e.target.value)} /></label>
        <label className="field" style={{ width: 100 }}>Compassos<input className="input" type="number" min={1} max={400} value={measures} onChange={e => setMeasures(+e.target.value)} /></label>
      </div>
      {err && <div className="error">{err}</div>}
    </Modal>
  )
}
