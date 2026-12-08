import { useEffect, useMemo, useRef, useState } from 'react'
import { Circle, CircleAlert, CircleCheck, CircleX, ExternalLink, FileAudio, LoaderCircle, MonitorPlay, Plus, SlidersHorizontal, TriangleAlert, Wand2 } from 'lucide-react'
import type { Nav } from '../App'
import { DropZone } from '../components/Dialogs'
import RangeSelector, { peaksOf, type Range } from '../components/RangeSelector'
import { api, ApiError, waitJob, type YouTubeInfo } from '../lib/api'
import { fmtTime } from '../lib/tab'
import { transcribeToTab } from '../lib/transcribeFlow'
import type { DetectedPart, Detection, Fx, Project, Tab } from '../lib/types'

// As 7 etapas mostradas durante o processamento, cada uma com progresso real quando há medida.
const STEPS = ['Validando o link e a música', 'Enviando e preparando o áudio', 'Medindo andamento, compassos e duração',
  'Separando os instrumentos', 'Identificando os instrumentos', 'Transcrevendo cada instrumento', 'Organizando as faixas no editor']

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

/** Importação automática: link (opcional) -> áudio do usuário -> trecho -> instrumentos identificados -> uma faixa por instrumento. */
export default function YouTubeImport({ nav, onChange }: { nav: Nav; onChange: () => void }) {
  const [link, setLink] = useState('')
  const [info, setInfo] = useState<YouTubeInfo | null>(null)
  const [infoErr, setInfoErr] = useState<{ text: string; restricted: boolean } | null>(null)
  const [loadingInfo, setLoadingInfo] = useState(false)
  const [title, setTitle] = useState('')
  const [artist, setArtist] = useState('')
  const [watch, setWatch] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [wave, setWave] = useState<{ peaks: number[]; duration: number; url: string } | null>(null)
  const [waveErr, setWaveErr] = useState('')
  const [range, setRange] = useState<Range>(null)
  const [tuning, setTuning] = useState('auto')
  const [separate, setSeparate] = useState(true)
  const [advanced, setAdvanced] = useState(false)
  const [health, setHealth] = useState<{ separation: boolean; separation_error?: string } | null>(null)
  const [tunings, setTunings] = useState<Record<string, Record<string, number[]>>>({})

  const [phase, setPhase] = useState<'form' | 'run' | 'done'>('form')
  const [steps, setSteps] = useState<Step[]>([])
  const [project, setProject] = useState<Project | null>(null)
  const [result, setResult] = useState<{ tabs: Tab[]; lines: string[]; warnings: string[]; optional: DetectedPart[]; batch: string } | null>(null)
  const [extra, setExtra] = useState<{ stem: string; p: number } | null>(null)
  const cancelled = useRef(false)

  const local = localVideoId(link)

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

  // Decodifica o arquivo no navegador para mostrar a forma de onda e a duração antes de enviar.
  useEffect(() => {
    setWave(null); setWaveErr(''); setRange(null)
    if (!file) return
    if (!title.trim()) setTitle(file.name.replace(/\.[^.]+$/, ''))
    const url = URL.createObjectURL(file)
    let live = true
    ;(async () => {
      try {
        const ctx = new AudioContext()
        const buf = await ctx.decodeAudioData(await file.arrayBuffer())
        await ctx.close()
        if (live) setWave({ peaks: peaksOf(buf), duration: buf.duration, url })
      } catch {
        if (live) setWaveErr('O navegador não conseguiu ler este formato para mostrar a forma de onda; a música inteira será analisada.')
      }
    })()
    return () => { live = false; URL.revokeObjectURL(url) }
  }, [file]) // eslint-disable-line react-hooks/exhaustive-deps

  // O link é opcional; se colado, precisa ser válido (vídeos restritos valem, sem metadados).
  const linkOk = !link.trim() || !!info || !!(infoErr?.restricted && local.id)
  const ready = linkOk && !loadingInfo && !!file && title.trim().length > 0
  const sepAvailable = !!health?.separation
  const guitarTunings = useMemo(() => Object.keys(tunings.guitar ?? {}), [tunings])

  const set = (i: number, s: Partial<Step>) => setSteps(prev => prev.map((x, k) => (k === i ? { ...x, ...s } : x)))

  const run = async () => {
    if (!ready || !file) return
    cancelled.current = false
    setResult(null); setProject(null); setPhase('run')
    const warnings: string[] = []
    setSteps(STEPS.map(() => ({ state: 'pending', msg: '', progress: null })))
    let step = 0
    const check = () => { if (cancelled.current) throw new Error('Cancelado. O projeto já criado continua na biblioteca.') }
    const [start, end] = range ?? [null, null]
    try {
      // 1. Link e metadados já foram verificados no formulário.
      if (local.id && info) set(0, { state: 'done', msg: `${info.video_title} · ${info.channel}${info.identified.length ? ' · identificada no MusicBrainz' : ''}` })
      else if (local.id) { set(0, { state: 'warn', msg: 'O YouTube não forneceu os dados do vídeo; usando o título e o artista informados.' }); warnings.push('Metadados do vídeo indisponíveis.') }
      else set(0, { state: 'done', msg: 'Sem link do YouTube: usando só o arquivo enviado' })

      // 2. Upload com progresso real dos bytes; o servidor converte formatos que o navegador não toca.
      step = 1
      set(1, { state: 'active', msg: 'Enviando o arquivo', progress: 0 })
      const settings = { automatic: true, range: range ? { start, end } : 'música inteira', tuning, separate: separate && sepAvailable }
      const up = await api.uploadWithProgress(file, {
        name: title.trim(), artist: artist.trim(),
        source: local.id ? { video_id: local.id, url: info?.url ?? link, video_title: info?.video_title, channel: info?.channel, channel_url: info?.channel_url, duration: info?.duration ?? null, settings } : undefined,
      }, p => set(1, { msg: `Enviando (${(file.size / 1048576 * p).toFixed(1)} de ${(file.size / 1048576).toFixed(1)} MB)`, progress: p }))
      const pid = up.project.id
      setProject(up.project) // já existe na biblioteca, mesmo se algo falhar depois
      onChange()
      set(1, { state: 'done', msg: `${file.name} · ${(file.size / 1048576).toFixed(1)} MB`, progress: null })

      // 3. Análise de sinal: BPM, batidas, compassos, tom, acordes e duração.
      step = 2
      set(2, { state: 'active', msg: 'Na fila', progress: 0 })
      const aj = await waitJob(up.job.id, j => set(2, { msg: j.message, progress: j.progress }))
      if (aj.status === 'error') throw new Error(`Falha na análise do áudio: ${aj.error}`)
      const p = await api.project(pid)
      setProject(p)
      const a = p.analysis!
      let audioMsg = `Duração ${fmtTime(a.duration)} · ~${Math.round(a.bpm)} BPM · ${a.measures.length} compassos · tom estimado ${a.key}`
      let mismatch = false
      if (info?.duration && Math.abs(info.duration - a.duration) > 15) {
        warnings.push(`O arquivo tem ${fmtTime(a.duration)}, mas a gravação identificada tem ${fmtTime(info.duration)}: pode ser outra versão ou um trecho.`)
        audioMsg += ' · duração diferente da gravação identificada'; mismatch = true
      }
      set(2, { state: mismatch ? 'warn' : 'done', msg: audioMsg, progress: null })
      check()

      // 4–5. Separação (só do trecho) e identificação dos instrumentos presentes, num job do servidor.
      step = 3
      const useSep = separate && sepAvailable
      set(3, useSep ? { state: 'active', msg: 'Iniciando', progress: 0 } : { state: 'warn', msg: sepAvailable ? 'Separação desativada nos ajustes' : 'Separação indisponível neste computador', progress: null })
      const dj = await api.detect(pid, { start, end, separate: useSep })
      const dd = await waitJob(dj.id, j => {
        if (useSep && j.progress < 0.9) set(3, { msg: j.message, progress: j.progress / 0.9 })
        else if (j.status === 'running') {
          if (useSep) set(3, { state: 'done', msg: range ? `Trecho ${fmtTime(start!)}–${fmtTime(end!)} separado` : 'Música inteira separada', progress: null })
          step = 4
          set(4, { state: 'active', msg: j.message, progress: null })
        }
      })
      if (dd.status === 'error') throw new Error(`Falha ao identificar os instrumentos: ${dd.error}`)
      const det = dd.result as Detection
      if (useSep) set(3, { state: 'done', msg: range ? `Trecho ${fmtTime(start!)}–${fmtTime(end!)} separado` : 'Música inteira separada', progress: null })
      else warnings.push('Sem separação de instrumentos: as tabs vêm da música completa e podem misturar notas de outros instrumentos.')
      step = 4
      const main = det.parts.filter(x => x.transcribe)
      const optional = det.parts.filter(x => !x.transcribe)
      if (!main.length) optional.push({ stem: 'mix', label: 'Música completa (como guitarra)', instrument: 'guitar', sound: 'clean', kind: 'clean', mode: 'auto', transcribe: false, confidence: 0.15, note: 'nenhuma guitarra ou baixo foi encontrado com confiança', level_db: 0, activity: 1 })
      const found = det.parts.map(x => `${x.label}${x.transcribe && x.confidence < 0.5 && x.kind !== 'bass' ? ' (timbre estimado)' : ''}`)
      set(4, { state: main.length ? 'done' : 'warn', msg: found.length ? `Encontrados: ${found.join(', ')}` : 'Nenhum instrumento de cordas encontrado com confiança no trecho', progress: null })
      if (!main.length) warnings.push('Nenhuma guitarra, violão ou baixo foi encontrado com confiança. Nada foi inventado: veja abaixo as partes que você pode transcrever mesmo assim.')
      for (const x of main) if (x.kind !== 'bass' && x.confidence < 0.5) warnings.push(`${x.label}: o timbre (limpa, distorcida ou violão) é uma estimativa (${x.note}). Troque o timbre no editor se não combinar.`)
      check()

      // 6. Uma transcrição por instrumento (Basic Pitch no navegador; cordas, casas e técnicas no servidor).
      step = 5
      const batch = Math.random().toString(36).slice(2, 10)
      const tabs: Tab[] = []
      const counts: string[] = []
      set(5, { state: 'active', msg: main.length ? `Preparando ${main.length} faixa(s)` : 'Nada a transcrever automaticamente', progress: 0 })
      for (const [i, part] of main.entries()) {
        check()
        try {
          const { tab, notes } = await transcribeToTab(pid, {
            source: part.stem, instrument: part.instrument, mode: part.mode, tuning: tuning === 'auto' || part.instrument === 'bass' ? null : tuning,
            start, end, sound: part.sound, name: `${title.trim()} — ${part.label}`,
            batch, part: part.label, kind: part.kind, confidence: part.confidence,
          }, (pr, msg) => set(5, { msg: `${part.label} (${i + 1} de ${main.length}): ${msg}`, progress: (i + Math.min(1, pr / 0.96)) / main.length }))
          tabs.push(tab)
          const tech = techniques(tab)
          counts.push(`${part.label}: ${notes} notas${tech.length ? ` · ${tech.join(', ')}` : ''}`)
        } catch (e) {
          warnings.push(`${part.label}: ${(e as Error).message}`)
        }
      }
      set(5, { state: tabs.length === main.length && main.length ? 'done' : 'warn', msg: counts.join(' · ') || 'Nenhuma faixa transcrita', progress: null })

      // 7. Resumo; as faixas do mesmo lote abrem juntas no editor.
      step = 6
      set(6, { state: 'active', msg: 'Salvando na biblioteca', progress: null })
      onChange()
      const t0 = tabs[0]?.data
      const lines = [
        `${tabs.length} faixa(s) criada(s): ${tabs.map(t => t.data.source?.part ?? t.name).join(', ') || 'nenhuma'}`,
        range ? `Trecho analisado: ${fmtTime(start!)} até ${fmtTime(end!)} (o resto da música não foi processado)` : `Música inteira analisada (${fmtTime(a.duration)})`,
        `~${Math.round(a.bpm)} BPM, ${a.measures.length} compassos sincronizados com o áudio, tom estimado ${a.key}, divisão em semicolcheias (4/4)`,
        ...tabs.map(t => `${t.data.source?.part}: afinação ${t.data.source?.tuning_reason ?? ''}`),
        ...counts,
      ]
      set(6, { state: 'done', msg: tabs.length ? `Faixas: ${tabs.map((t, i) => `${i + 1}. ${t.data.source?.part}`).join(' · ')}` : 'Sem faixas', progress: null })
      setResult({ tabs, lines, warnings, optional, batch })
      setPhase('done')
      if (t0 && !warnings.length && !optional.length) nav({ view: 'studio', projectId: pid, tabId: tabs[0].id })
    } catch (e) {
      set(step, { state: 'error', msg: (e as Error).message, progress: null })
    }
  }

  // Transcreve uma parte opcional (piano/outros ou o mix) a pedido do usuário, no mesmo lote.
  const transcribeOptional = async (part: DetectedPart) => {
    if (!project || !result || extra) return
    setExtra({ stem: part.stem, p: 0 })
    try {
      const [start, end] = range ?? [null, null]
      const { tab } = await transcribeToTab(project.id, {
        source: part.stem, instrument: part.instrument, mode: part.mode, tuning: tuning === 'auto' ? null : tuning, start, end,
        sound: part.sound, name: `${title.trim()} — ${part.label}`, batch: result.batch, part: part.label, kind: part.kind, confidence: part.confidence,
      }, pr => setExtra({ stem: part.stem, p: pr }))
      setResult({ ...result, tabs: [...result.tabs, tab], optional: result.optional.filter(x => x.stem !== part.stem) })
      onChange()
    } catch (e) {
      setResult({ ...result, warnings: [...result.warnings, `${part.label}: ${(e as Error).message}`] })
    } finally { setExtra(null) }
  }

  const errorAt = steps.findIndex(s => s.state === 'error')
  const current = Math.max(0, steps.findIndex(s => s.state === 'active'))

  if (phase !== 'form') return (
    <div className="page" style={{ maxWidth: 760 }}>
      <h1>{phase === 'done' ? 'Transcrição concluída' : errorAt >= 0 ? 'A transcrição parou' : 'Transcrevendo…'}</h1>
      <p className="sub">{title}{artist ? ` — ${artist}` : ''} · {range ? `trecho ${fmtTime(range[0])}–${fmtTime(range[1])}` : 'música inteira'}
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
          {result.optional.length > 0 && <div style={{ marginTop: 10 }}>
            <div className="lbl" style={{ marginBottom: 6 }}>Também detectado (não transcrito automaticamente)</div>
            {result.optional.map(x => <div key={x.stem} className="row" style={{ gap: 8, marginBottom: 6 }}>
              <span className="grow" style={{ fontSize: 13 }}><b>{x.label}</b> <span className="muted">— {x.note}</span></span>
              {extra?.stem === x.stem
                ? <span className="muted" style={{ fontSize: 12 }}><LoaderCircle size={12} className="spin" /> {Math.round(extra.p * 100)}%</span>
                : <button className="btn sm" disabled={!!extra} onClick={() => void transcribeOptional(x)}><Plus size={13} />Transcrever como faixa</button>}
            </div>)}
          </div>}
          <div className="notice" style={{ marginTop: 10 }}>A transcrição automática é um ponto de partida: confira de ouvido, corrija no editor, transcreva de novo um trecho ou peça ajustes ao chat.</div>
        </div>
      </div>}
      <div className="row" style={{ marginTop: 14 }}>
        {phase === 'run' && errorAt < 0 && <button className="btn ghost" onClick={() => { cancelled.current = true }}>Cancelar após esta etapa</button>}
        {errorAt >= 0 && <button className="btn" onClick={() => setPhase('form')}>Voltar e ajustar</button>}
        {errorAt >= 0 && project && <button className="btn" onClick={() => nav({ view: 'studio', projectId: project.id })}>Abrir o projeto mesmo assim</button>}
        <span className="grow" />
        {result && project && <button className="btn primary" disabled={!!extra} onClick={() => nav({ view: 'studio', projectId: project.id, tabId: result.tabs[0]?.id })}>Abrir no editor</button>}
      </div>
    </div>
  )

  return (
    <div className="page" style={{ maxWidth: 980 }}>
      <h1>Importar do YouTube</h1>
      <p className="sub">Cole o link, envie o áudio e, se quiser, escolha um trecho: a IA identifica os instrumentos e cria uma faixa de tablatura para cada um.</p>

      <section className="card">
        <div className="card-h"><MonitorPlay size={15} color="var(--accent)" /><h2 className="grow">1. Link do vídeo <span className="muted" style={{ fontWeight: 400 }}>(opcional)</span></h2></div>
        <div className="card-b">
          <input className="input" style={{ width: '100%' }} autoFocus value={link} onChange={e => setLink(e.target.value)}
            placeholder="https://www.youtube.com/watch?v=…  ou  https://youtu.be/…" aria-label="Link do YouTube" />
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
              <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                {info?.identified.length ? <span className="tag teal">Identificada no MusicBrainz</span> : info && <span className="tag">Título e artista estimados pelo nome do vídeo</span>}
                {info?.duration ? <span className="tag">Duração da gravação: {fmtTime(info.duration)}</span> : null}
                <a className="tag" href={info?.url ?? `https://www.youtube.com/watch?v=${local.id}`} target="_blank" rel="noreferrer"><ExternalLink size={11} />&nbsp;Abrir no YouTube</a>
              </div>
            </div>
          </div>}
        </div>
      </section>

      <section className="card" style={{ marginTop: 14 }}>
        <div className="card-h"><FileAudio size={15} color="var(--accent-2)" /><h2 className="grow">2. Áudio da música</h2></div>
        <div className="card-b">
          <div className="notice" style={{ display: 'flex', gap: 8 }}><CircleAlert size={15} style={{ flex: 'none', marginTop: 1 }} />
            <span>{info?.audio.notice ?? 'O YouTube não autoriza baixar o áudio dos vídeos fora do próprio player. Envie um arquivo desta música que você tenha direito de usar; o vídeo fica vinculado ao projeto para comparação.'}</span></div>
          {file
            ? <div className="row" style={{ marginTop: 10 }}><FileAudio size={16} color="var(--accent)" /><span className="grow t">{file.name} · {(file.size / 1048576).toFixed(1)} MB{wave ? ` · ${fmtTime(wave.duration)}` : ''}</span>
              <button className="btn sm ghost" onClick={() => setFile(null)}>Trocar</button></div>
            : <div style={{ marginTop: 10 }}><DropZone onFile={setFile} compact /></div>}
          {file && <div className="row" style={{ marginTop: 10 }}>
            <label className="field grow">Música<input className="input" value={title} onChange={e => setTitle(e.target.value)} placeholder="Nome da música" /></label>
            <label className="field grow">Artista<input className="input" value={artist} onChange={e => setArtist(e.target.value)} placeholder="Opcional" /></label>
          </div>}
          {file && !wave && !waveErr && <div className="muted" style={{ marginTop: 10 }}><LoaderCircle size={13} className="spin" /> Lendo o áudio…</div>}
          {waveErr && <div className="warn-box" style={{ marginTop: 10 }}><TriangleAlert size={14} />{waveErr}</div>}
        </div>
      </section>

      {wave && <section className="card" style={{ marginTop: 14 }}>
        <div className="card-h"><Wand2 size={15} color="var(--accent)" /><h2 className="grow">3. O que analisar</h2></div>
        <div className="card-b">
          <RangeSelector peaks={wave.peaks} duration={wave.duration} audioUrl={wave.url} value={range} onChange={setRange} />
          {info?.duration && Math.abs(info.duration - wave.duration) > 15 && <div className="warn-box" style={{ marginTop: 8 }}><TriangleAlert size={14} />
            O arquivo tem {fmtTime(wave.duration)}, mas a gravação identificada tem {fmtTime(info.duration)}: confira se é a mesma versão.</div>}
        </div>
      </section>}

      <div className="card" style={{ marginTop: 14 }}>
        <button className="card-h" style={{ width: '100%', background: 'none', border: 0, cursor: 'pointer', textAlign: 'left' }} onClick={() => setAdvanced(!advanced)} aria-expanded={advanced}>
          <SlidersHorizontal size={15} color="var(--text-2)" /><h2 className="grow">Ajustes <span className="muted" style={{ fontWeight: 400 }}>— a IA decide sozinha; mude só se precisar</span></h2>
          <span className="muted">{advanced ? '▲' : '▼'}</span></button>
        {advanced && <div className="card-b">
          <div className="row">
            <label className="field grow">Afinação das guitarras
              <select className="input" value={tuning} onChange={e => setTuning(e.target.value)}>
                <option value="auto">Detectar automaticamente</option>
                {guitarTunings.map(k => <option key={k} value={k}>{k}</option>)}</select></label>
          </div>
          <label className="row" style={{ fontSize: 12.5, color: sepAvailable ? 'var(--text-2)' : 'var(--text-3)', alignItems: 'flex-start' }}>
            <input type="checkbox" aria-label="Separar instrumentos antes" disabled={!sepAvailable} checked={separate && sepAvailable} onChange={e => setSeparate(e.target.checked)} style={{ marginTop: 2 }} />
            <span>Separar instrumentos (Demucs) para identificar e transcrever cada um. Sem isso, a IA só tenta guitarra e baixo a partir da música completa.
              {!sepAvailable && health && <><br />Indisponível: {health.separation_error || 'Demucs não instalado'}.</>}</span>
          </label>
        </div>}
      </div>

      <div className="row" style={{ marginTop: 16 }}>
        <span className="muted grow" style={{ fontSize: 12 }}>
          {!linkOk ? 'O link não é um vídeo válido do YouTube (ou apague-o para usar só o arquivo).' : !file ? 'Envie o arquivo de áudio da música.' : !title.trim() ? 'Informe o nome da música.'
            : range ? `Pronto: a IA vai analisar de ${fmtTime(range[0])} a ${fmtTime(range[1])}.` : 'Pronto: a IA vai analisar a música inteira.'}
          {sepAvailable && separate && ready && ' A separação de instrumentos roda no processador e pode levar alguns minutos; um trecho curto é bem mais rápido.'}</span>
        <button className="btn primary" disabled={!ready} onClick={run}><Wand2 size={15} />Transcrever automaticamente</button>
      </div>
    </div>
  )
}
