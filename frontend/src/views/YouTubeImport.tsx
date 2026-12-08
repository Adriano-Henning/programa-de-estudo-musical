import { useEffect, useRef, useState } from 'react'
import { Circle, CircleAlert, CircleCheck, CircleX, ExternalLink, FileAudio, LoaderCircle, MonitorPlay, TriangleAlert, Wand2 } from 'lucide-react'
import type { Nav } from '../App'
import { DropZone } from '../components/Dialogs'
import { api, ApiError, waitJob, type YouTubeInfo } from '../lib/api'
import { fmtTime } from '../lib/tab'
import { transcribeToTab } from '../lib/transcribeFlow'
import type { Fx, Instrument, Project, Tab } from '../lib/types'

/** Opções de instrumento: o tipo de tab gerada e o timbre usado na reprodução MIDI. */
const INSTRUMENTS: { id: string; label: string; hint: string; instrument: Instrument; sound: string }[] = [
  { id: 'electric', label: 'Guitarra elétrica', hint: 'timbre com leve overdrive', instrument: 'guitar', sound: 'overdrive' },
  { id: 'clean', label: 'Guitarra limpa', hint: 'timbre clean', instrument: 'guitar', sound: 'clean' },
  { id: 'distortion', label: 'Guitarra distorcida', hint: 'riffs e power chords', instrument: 'guitar', sound: 'distortion' },
  { id: 'acoustic', label: 'Violão', hint: 'cordas de aço', instrument: 'acoustic', sound: 'steel' },
  { id: 'bass', label: 'Baixo', hint: 'linha grave, 4 cordas', instrument: 'bass', sound: 'bass-finger' },
]

const MODES = [['auto', 'Completa (acordes e riffs)'], ['melody', 'Solo / melodia'], ['bass', 'Linha grave']]

const STEPS = ['Validando link', 'Obtendo informações da música', 'Preparando o áudio', 'Analisando os instrumentos',
  'Identificando notas e acordes', 'Gerando tablaturas', 'Finalizando a transcrição']

type StepState = 'pending' | 'active' | 'done' | 'warn' | 'error'
interface Step { state: StepState; msg: string; progress: number | null } // progress null = sem medida real

const HOSTS = /^(www\.|m\.|music\.)?(youtube\.com|youtube-nocookie\.com)$|^youtu\.be$/i

/** Validação instantânea no navegador (o servidor valida de novo). */
function localVideoId(raw: string): { id?: string; error?: string } {
  const s = raw.trim()
  if (!s) return {}
  let u: URL
  try { u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`) } catch { return { error: 'Isso não parece um link.' } }
  if (!HOSTS.test(u.hostname)) return { error: 'Esse link não é do YouTube.' }
  const id = u.hostname.endsWith('youtu.be') ? u.pathname.slice(1).split('/')[0]
    : u.pathname.replace(/\/$/, '') === '/watch' ? u.searchParams.get('v') ?? ''
      : (u.pathname.match(/^\/(shorts|embed|live|v)\/([^/?#]+)/)?.[2] ?? '')
  if (!id && u.searchParams.get('list')) return { error: 'Esse é um link de playlist. Copie o link do vídeo da música.' }
  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return { error: 'O link não aponta para um vídeo (ex.: youtube.com/watch?v=…).' }
  return { id }
}

/** Conta as técnicas que a transcrição marcou na tab. */
function techniques(t: Tab) {
  const c: Partial<Record<keyof Fx, number>> = {}
  for (const m of t.data.measures) for (const e of m.events) for (const n of e.notes)
    for (const k of Object.keys(n.fx || {}) as (keyof Fx)[]) c[k] = (c[k] ?? 0) + 1
  const names: [keyof Fx, string][] = [['b', 'bends'], ['sl', 'slides'], ['h', 'hammer-ons'], ['p', 'pull-offs'], ['v', 'vibratos']]
  return names.filter(([k]) => c[k]).map(([k, l]) => `${c[k]} ${l}`)
}

/** Importação do YouTube: link -> metadados -> áudio do usuário -> análise -> tab no editor. */
export default function YouTubeImport({ nav, onChange }: { nav: Nav; onChange: () => void }) {
  const [link, setLink] = useState('')
  const [info, setInfo] = useState<YouTubeInfo | null>(null)
  const [infoErr, setInfoErr] = useState<{ text: string; restricted: boolean } | null>(null)
  const [loadingInfo, setLoadingInfo] = useState(false)
  const [title, setTitle] = useState('')
  const [artist, setArtist] = useState('')
  const [watch, setWatch] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [inst, setInst] = useState('electric')
  const [mode, setMode] = useState('auto')
  const [tuning, setTuning] = useState('auto')
  const [separate, setSeparate] = useState(true)
  const [range, setRange] = useState<{ start: string; end: string }>({ start: '', end: '' })
  const [health, setHealth] = useState<{ separation: boolean; separation_error?: string } | null>(null)
  const [tunings, setTunings] = useState<Record<string, Record<string, number[]>>>({})

  const [phase, setPhase] = useState<'form' | 'run' | 'done'>('form')
  const [steps, setSteps] = useState<Step[]>([])
  const [project, setProject] = useState<Project | null>(null)
  const [result, setResult] = useState<{ tab: Tab; lines: string[]; warnings: string[] } | null>(null)
  const cancelled = useRef(false)

  const local = localVideoId(link)
  const choice = INSTRUMENTS.find(i => i.id === inst)!

  useEffect(() => {
    api.health().then(setHealth).catch(() => setHealth(null))
    api.tunings().then(setTunings).catch(() => {})
  }, [])

  // Busca os metadados assim que o link é válido (com uma pequena espera enquanto digita).
  useEffect(() => {
    setInfo(null); setInfoErr(null); setWatch(false)
    if (!local.id) return
    let live = true
    setLoadingInfo(true)
    const t = window.setTimeout(async () => {
      try {
        const r = await api.youtubeInfo(link)
        if (!live) return
        setInfo(r); setTitle(r.title); setArtist(r.artist)
      } catch (e) {
        if (!live) return
        setInfoErr({ text: (e as Error).message, restricted: e instanceof ApiError && e.status === 403 })
      } finally { if (live) setLoadingInfo(false) }
    }, 450)
    return () => { live = false; clearTimeout(t); setLoadingInfo(false) }
  }, [local.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // Vídeos restritos não têm metadados, mas o vínculo ainda é válido.
  const linkOk = !!info || !!(infoErr?.restricted && local.id)
  const ready = linkOk && !!file && title.trim().length > 0
  const sepAvailable = !!health?.separation

  const set = (i: number, s: Partial<Step>) => setSteps(prev => prev.map((x, k) => (k === i ? { ...x, ...s } : x)))

  const run = async () => {
    if (!ready || !file || !local.id) return
    cancelled.current = false
    setResult(null); setProject(null); setPhase('run')
    const warnings: string[] = []
    setSteps(STEPS.map(() => ({ state: 'pending', msg: '', progress: null })))
    let step = 0
    const check = () => { if (cancelled.current) throw new Error('Cancelado. O projeto já criado continua na biblioteca.') }
    try {
      // 1–2. Link e metadados já foram verificados no formulário.
      set(0, { state: 'done', msg: `Vídeo ${local.id}` })
      step = 1
      if (info) set(1, { state: 'done', msg: `${info.video_title} · ${info.channel}${info.identified.length ? ' · identificada no MusicBrainz' : ''}` })
      else { set(1, { state: 'warn', msg: 'O YouTube não forneceu os dados; usando o título e o artista informados.' }); warnings.push('Metadados do vídeo indisponíveis.') }

      // 3. Upload (progresso real dos bytes) e análise de sinal no servidor.
      step = 2
      set(2, { state: 'active', msg: 'Enviando o arquivo', progress: 0 })
      const settings = { instrument: choice.label, mode, tuning, separate: separate && sepAvailable, start: range.start || null, end: range.end || null }
      const up = await api.uploadWithProgress(file, {
        name: title.trim(), artist: artist.trim(),
        source: { video_id: local.id, url: info?.url ?? link, video_title: info?.video_title, channel: info?.channel, channel_url: info?.channel_url, duration: info?.duration ?? null, settings },
      }, p => set(2, { msg: `Enviando o arquivo (${(file.size / 1048576 * p).toFixed(1)} de ${(file.size / 1048576).toFixed(1)} MB)`, progress: p }))
      const pid = up.project.id
      setProject(up.project) // já existe na biblioteca, mesmo se algo falhar depois
      onChange()
      const aj = await waitJob(up.job.id, j => set(2, { msg: j.message, progress: j.progress }))
      if (aj.status === 'error') throw new Error(`Falha na análise do áudio: ${aj.error}`)
      let p = await api.project(pid)
      setProject(p)
      const a = p.analysis!
      const warnBefore = warnings.length
      let audioMsg = `${fmtTime(a.duration)} · ~${Math.round(a.bpm)} BPM · tom estimado ${a.key}`
      if (info?.duration && Math.abs(info.duration - a.duration) > 15) {
        const w = `O arquivo tem ${fmtTime(a.duration)}, mas a gravação identificada tem ${fmtTime(info.duration)}: pode ser outra versão ou um trecho.`
        warnings.push(w); audioMsg += ' · duração diferente da gravação identificada'
      }
      set(2, { state: warnings.length > warnBefore ? 'warn' : 'done', msg: audioMsg, progress: null })
      check()

      // 4. Separação de instrumentos (Demucs) e escolha da faixa a transcrever.
      step = 3
      const want = choice.instrument === 'bass' ? 'bass' : 'guitar'
      let source = 'mix'
      if (separate && sepAvailable) {
        set(3, { state: 'active', msg: 'Iniciando a separação', progress: 0 })
        const sj = await api.separate(pid)
        const done = await waitJob(sj.id, j => set(3, { msg: j.message, progress: j.progress }))
        if (done.status === 'error') {
          warnings.push(`A separação falhou (${done.error}); a transcrição usou a música completa.`)
          set(3, { state: 'warn', msg: 'Separação falhou; usando a música completa.', progress: null })
        } else {
          p = await api.project(pid); setProject(p)
          const stems = p.stems?.stems ?? {}
          const found = Object.values(stems).filter(s => s.present).map(s => s.label)
          const st = stems[want]
          if (st?.present) {
            source = want
            set(3, { state: 'done', msg: `Detectados: ${found.join(', ') || 'nenhum'} · transcrevendo ${st.label.toLowerCase()} isolado(a)`, progress: null })
          } else {
            const w = `A separação não encontrou ${want === 'bass' ? 'baixo' : 'guitarra/violão'} com confiança${st ? ` (${st.level_db} dB em relação ao mix)` : ''}; a tab foi gerada da música completa e pode conter notas de outros instrumentos.`
            warnings.push(w)
            set(3, { state: 'warn', msg: `Detectados: ${found.join(', ') || 'nenhum'} · ${want === 'bass' ? 'baixo' : 'guitarra'} não detectado(a) com confiança`, progress: null })
          }
        }
      } else {
        const why = sepAvailable ? 'Separação desativada nas opções' : 'Separação indisponível neste computador'
        warnings.push(`${why}: instrumentos não foram isolados, então a tab pode misturar notas de outros instrumentos.`)
        set(3, { state: 'warn', msg: `${why}; usando a música completa.`, progress: null })
      }
      check()

      // 5–6. Notas com Basic Pitch no navegador; digitação (cordas/casas) e técnicas no servidor.
      step = 4
      set(4, { state: 'active', msg: 'Carregando o modelo', progress: 0 })
      const start = range.start ? Number(range.start) : null, end = range.end ? Number(range.end) : null
      const { tab, notes } = await transcribeToTab(pid, {
        source, instrument: choice.instrument, mode: choice.instrument === 'bass' && mode === 'auto' ? 'bass' : mode,
        tuning: tuning === 'auto' ? null : tuning, start, end, sound: choice.sound,
        name: `${title.trim()} — ${choice.label}${source !== 'mix' ? ' (isolado)' : ''}`,
      }, (pr, msg) => set(4, { msg, progress: Math.min(1, pr / 0.96) }), n => {
        set(4, { state: 'done', msg: `${n} notas reconhecidas · ${a.chords.length} trechos de acordes na análise`, progress: null })
        step = 5
        set(5, { state: 'active', msg: `Escolhendo cordas e casas para ${n} notas`, progress: null })
      })
      const tech = techniques(tab)
      set(5, { state: 'done', msg: `${tab.data.measures.length} compassos${tech.length ? ' · ' + tech.join(', ') : ''}`, progress: null })

      // 7. Resumo e abertura no editor.
      step = 6
      set(6, { state: 'active', msg: 'Salvando na biblioteca', progress: null })
      onChange()
      const src = tab.data.source
      const lines = [
        `${notes} notas reconhecidas no áudio${start !== null || end !== null ? ` (tab só do trecho ${start ?? 0}–${end ?? 'fim'} s)` : ''}, ${tab.data.measures.length} compassos sincronizados com o áudio`,
        `Afinação ${src?.tuning_reason ?? ''}`.trim(),
        `~${Math.round(a.bpm)} BPM, tom estimado ${a.key}, divisão em semicolcheias (4/4)`,
        tech.length ? `Técnicas identificadas: ${tech.join(', ')}` : 'Nenhuma técnica (bend, slide, ligado) identificada com confiança',
        `Fonte: ${source === 'mix' ? 'música completa' : 'faixa isolada pela separação'}`,
      ]
      set(6, { state: 'done', msg: 'Pronto', progress: null })
      setResult({ tab, lines, warnings })
      setPhase('done')
      if (!warnings.length) nav({ view: 'studio', projectId: pid, tabId: tab.id })
    } catch (e) {
      set(step, { state: 'error', msg: (e as Error).message, progress: null })
    }
  }

  const errorAt = steps.findIndex(s => s.state === 'error')
  const current = Math.max(0, steps.findIndex(s => s.state === 'active'))

  if (phase !== 'form') return (
    <div className="page" style={{ maxWidth: 760 }}>
      <h1>{phase === 'done' ? 'Transcrição concluída' : errorAt >= 0 ? 'A transcrição parou' : 'Transcrevendo…'}</h1>
      <p className="sub">{title}{artist ? ` — ${artist}` : ''} · {choice.label}
        {phase === 'run' && errorAt < 0 && <> · etapa {current + 1} de {STEPS.length}</>}</p>
      <div className="card">
        <div className="steps">
          {STEPS.map((label, i) => {
            const s = steps[i] ?? { state: 'pending', msg: '', progress: null }
            const Icon = { pending: Circle, active: LoaderCircle, done: CircleCheck, warn: TriangleAlert, error: CircleX }[s.state]
            return (
              <div key={label} className={`step ${s.state}`}>
                <Icon size={17} className={s.state === 'active' ? 'spin' : ''} />
                <div className="grow">
                  <div className="step-t">{i + 1}. {label}</div>
                  {s.msg && <div className="step-m">{s.msg}</div>}
                  {s.state === 'active' && (s.progress !== null
                    ? <div className="progress"><div style={{ width: `${s.progress * 100}%` }} /></div>
                    : <div className="progress indeterminate"><div /></div>)}
                </div>
                {s.state === 'active' && s.progress !== null && <span className="step-p">{Math.round(s.progress * 100)}%</span>}
              </div>
            )
          })}
        </div>
      </div>
      {result && <div className="card" style={{ marginTop: 14 }}>
        <div className="card-b">
          <ul className="summary">{result.lines.map(l => <li key={l}>{l}</li>)}</ul>
          {result.warnings.map(w => <div key={w} className="warn-box"><TriangleAlert size={14} />{w}</div>)}
          <div className="notice" style={{ marginTop: 10 }}>A transcrição automática é um ponto de partida: confira de ouvido, corrija no editor ou peça ajustes ao chat.</div>
        </div>
      </div>}
      <div className="row" style={{ marginTop: 14 }}>
        {phase === 'run' && errorAt < 0 && <button className="btn ghost" onClick={() => { cancelled.current = true }}>Cancelar após esta etapa</button>}
        {errorAt >= 0 && <button className="btn" onClick={() => setPhase('form')}>Voltar e ajustar</button>}
        {errorAt >= 0 && project && <button className="btn" onClick={() => nav({ view: 'studio', projectId: project.id })}>Abrir o projeto mesmo assim</button>}
        <span className="grow" />
        {result && <button className="btn primary" onClick={() => nav({ view: 'studio', projectId: result.tab.project_id!, tabId: result.tab.id })}>Abrir no editor</button>}
      </div>
    </div>
  )

  return (
    <div className="page" style={{ maxWidth: 980 }}>
      <h1>Importar do YouTube</h1>
      <p className="sub">Cole o link da música, envie o áudio e escolha o instrumento: a IA analisa e gera a tablatura editável.</p>

      <section className="card">
        <div className="card-h"><MonitorPlay size={15} color="var(--accent)" /><h2 className="grow">1. Link do vídeo</h2></div>
        <div className="card-b">
          <input className="input" style={{ width: '100%' }} autoFocus value={link} onChange={e => setLink(e.target.value)}
            placeholder="https://www.youtube.com/watch?v=…  ou  https://youtu.be/…" />
          {local.error && <div className="error" style={{ marginTop: 8 }}>{local.error}</div>}
          {loadingInfo && <div className="muted" style={{ marginTop: 8 }}><LoaderCircle size={13} className="spin" /> Consultando o YouTube…</div>}
          {infoErr && <div className={infoErr.restricted ? 'warn-box' : 'error'} style={{ marginTop: 8 }}>{infoErr.restricted && <TriangleAlert size={14} />}{infoErr.text}</div>}
          {(info || infoErr?.restricted) && local.id && <div className="yt-card">
            <div className="yt-media">
              {watch
                ? <iframe src={`https://www.youtube-nocookie.com/embed/${local.id}`} title="Vídeo no YouTube" allow="encrypted-media; picture-in-picture; fullscreen" referrerPolicy="strict-origin-when-cross-origin" />
                : <button className="yt-thumb" onClick={() => setWatch(true)} title="Assistir aqui">
                  <img src={`https://i.ytimg.com/vi/${local.id}/hqdefault.jpg`} alt="" /><MonitorPlay size={30} /></button>}
            </div>
            <div className="yt-meta">
              {info && <div className="muted" style={{ fontSize: 12 }}>{info.video_title} · <a href={info.channel_url} target="_blank" rel="noreferrer">{info.channel}</a></div>}
              <label className="field">Música<input className="input" value={title} onChange={e => setTitle(e.target.value)} placeholder="Nome da música" /></label>
              <label className="field">Artista<input className="input" value={artist} onChange={e => setArtist(e.target.value)} placeholder="Opcional" /></label>
              <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                {info?.identified.length ? <span className="tag teal">Identificada no MusicBrainz</span> : info && <span className="tag">Título e artista estimados pelo nome do vídeo</span>}
                {info?.duration ? <span className="tag">Duração da gravação: {fmtTime(info.duration)}</span> : null}
                <a className="tag" href={info?.url ?? `https://www.youtube.com/watch?v=${local.id}`} target="_blank" rel="noreferrer"><ExternalLink size={11} />&nbsp;Abrir no YouTube</a>
              </div>
            </div>
          </div>}
        </div>
      </section>

      <div className="grid c2" style={{ marginTop: 14 }}>
        <section className="card">
          <div className="card-h"><FileAudio size={15} color="var(--accent-2)" /><h2 className="grow">2. Áudio para análise</h2></div>
          <div className="card-b">
            <div className="notice" style={{ display: 'flex', gap: 8 }}><CircleAlert size={15} style={{ flex: 'none', marginTop: 1 }} />
              <span>{info?.audio.notice ?? 'O YouTube não autoriza baixar o áudio dos vídeos fora do próprio player. Envie um arquivo desta música que você tenha direito de usar; o vídeo fica vinculado ao projeto para comparação.'}</span></div>
            {file
              ? <div className="row" style={{ marginTop: 10 }}><FileAudio size={16} color="var(--accent)" /><span className="grow t">{file.name} · {(file.size / 1048576).toFixed(1)} MB</span>
                <button className="btn sm ghost" onClick={() => setFile(null)}>Trocar</button></div>
              : <div style={{ marginTop: 10 }}><DropZone onFile={setFile} compact /></div>}
          </div>
        </section>

        <section className="card">
          <div className="card-h"><Wand2 size={15} color="var(--accent)" /><h2 className="grow">3. Transcrição</h2></div>
          <div className="card-b">
            <div className="inst-grid">
              {INSTRUMENTS.map(i => (
                <button key={i.id} className={`inst ${inst === i.id ? 'on' : ''}`} aria-pressed={inst === i.id} aria-label={`${i.label} (${i.hint})`} onClick={() => { setInst(i.id); setTuning('auto'); if (i.instrument === 'bass') setMode('bass'); else if (mode === 'bass') setMode('auto') }}>
                  <b>{i.label}</b><span>{i.hint}</span></button>
              ))}
            </div>
            <div className="row">
              <label className="field grow">O que transcrever
                <select className="input" value={mode} onChange={e => setMode(e.target.value)}>
                  {MODES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
              <label className="field grow">Afinação
                <select className="input" value={tuning} onChange={e => setTuning(e.target.value)}>
                  <option value="auto">Detectar automaticamente</option>
                  {Object.keys(tunings[choice.instrument === 'bass' ? 'bass' : 'guitar'] ?? {}).map(k => <option key={k} value={k}>{k}</option>)}</select></label>
            </div>
            <div className="row">
              <label className="field grow">Trecho: início (s)<input className="input" type="number" min={0} value={range.start} placeholder="começo" onChange={e => setRange({ ...range, start: e.target.value })} /></label>
              <label className="field grow">fim (s)<input className="input" type="number" min={0} value={range.end} placeholder="até o final" onChange={e => setRange({ ...range, end: e.target.value })} /></label>
            </div>
            <label className="row" style={{ fontSize: 12.5, color: sepAvailable ? 'var(--text-2)' : 'var(--text-3)', alignItems: 'flex-start' }}>
              <input type="checkbox" aria-label="Separar instrumentos antes" disabled={!sepAvailable} checked={separate && sepAvailable} onChange={e => setSeparate(e.target.checked)} style={{ marginTop: 2 }} />
              <span>Separar instrumentos antes (Demucs): guitarra, baixo, bateria, voz e outros. Mais preciso; leva alguns minutos no processador.
                {!sepAvailable && health && <><br />Indisponível: {health.separation_error || 'Demucs não instalado'}.</>}</span>
            </label>
          </div>
        </section>
      </div>

      <div className="row" style={{ marginTop: 16 }}>
        <span className="muted grow" style={{ fontSize: 12 }}>
          {!linkOk ? 'Cole um link válido do YouTube.' : !file ? 'Envie o arquivo de áudio da música.' : !title.trim() ? 'Informe o nome da música.' : 'Tudo pronto.'}</span>
        <button className="btn primary" disabled={!ready} onClick={run}><Wand2 size={15} />Analisar e gerar tablatura</button>
      </div>
    </div>
  )
}
