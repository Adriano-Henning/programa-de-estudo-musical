import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Metronome, MessageSquare, Pause, Play, Plus, Repeat, Star, Trash2, Undo2 } from 'lucide-react'
import type { Nav } from '../App'
import { getPlayer } from '../audio/player'
import { SOUNDS, soundFor } from '../audio/sounds'
import { api } from '../lib/api'
import { cloneTab, fmtTime, INSTRUMENT_LABEL, locate, midiName, noteMidi, ticksPerMeasure, timeAt, totalDuration } from '../lib/tab'
import type { ChatAction, Fx, Project, Tab, TabData } from '../lib/types'
import ChatPanel from '../studio/ChatPanel'
import SidePanel, { type TranscribeOpts } from '../studio/SidePanel'
import TabView, { type Caret } from '../studio/TabView'
import Timeline from '../studio/Timeline'

// Durações em ticks (semicolcheia a semibreve) e seus símbolos.
const DURS: [number, string][] = [[1, '𝅘𝅥𝅯'], [2, '♪'], [4, '♩'], [8, '𝅗𝅥'], [16, '𝅝']]
// Atalhos de teclado para efeitos.
const FX_KEYS: Record<string, keyof Fx> = { h: 'h', p: 'p', v: 'v', m: 'pm', x: 'x', n: 'harm', l: 'lr', a: 'acc', g: 'gh' }
// Botões de efeito: chave, rótulo e dica.
const FX_BUTTONS: [keyof Fx, string, string][] = [
  ['h', 'H', 'Hammer-on (H)'], ['p', 'P', 'Pull-off (P)'], ['b', 'B', 'Bend (B)'], ['sl', 'S', 'Slide (S / Shift+S)'],
  ['v', '~', 'Vibrato (V)'], ['pm', 'PM', 'Palm mute (M)'], ['x', 'X', 'Nota abafada (X)'], ['harm', '◇', 'Harmônico (N)'],
  ['lr', 'LR', 'Let ring (L)'], ['acc', '>', 'Acento (A)'], ['gh', '( )', 'Ghost note (G)'],
]

/** Estúdio: player, editor de tab, painel lateral e chat de um projeto. */
export default function Studio({ nav, projectId, tabId, onChange }: { nav: Nav; projectId: string; tabId?: string; onChange: () => void }) {
  const [project, setProject] = useState<Project | null>(null)
  const [err, setErr] = useState('')
  const [tab, setTab] = useState<Tab | null>(null)
  const [data, setData] = useState<TabData | null>(null)
  const [save, setSave] = useState<'saved' | 'pending' | 'saving' | 'error'>('saved')
  const [caret, setCaret] = useState<Caret | null>(null)
  const [loop, setLoop] = useState<[number, number] | null>(null)
  const [loopOn, setLoopOn] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [rate, setRate] = useState(1)
  const [src, setSrc] = useState('mix')
  const [audioVol, setAudioVol] = useState(0.9)
  const [tabVol, setTabVol] = useState(0.7)
  const [metro, setMetro] = useState(false)
  const [follow, setFollow] = useState(true)
  const [dur, setDur] = useState(2)
  const [chatOpen, setChatOpen] = useState(true)
  const [transcribing, setTranscribing] = useState<{ p: number; msg: string } | null>(null)
  const [tunings, setTunings] = useState<Record<string, Record<string, number[]>>>({})
  const [chords, setChords] = useState<{ measure: number; beat: number; name: string }[] | null>(null)
  const [notice, setNotice] = useState<{ text: string; action?: { label: string; run: () => void } } | null>(null)
  const [ai, setAi] = useState(false)
  const [engine, setEngine] = useState({ state: 'loading', progress: 0 })

  const player = getPlayer()
  const saveTimer = useRef<number | null>(null) // salvamento automático com atraso
  const pending = useRef<{ data: TabData; label: string } | null>(null) // edição ainda não salva
  const fretBuf = useRef<{ v: number; t: number } | null>(null) // dígitos digitados (casas de 2 dígitos)
  const sheet = useRef<HTMLDivElement>(null)

  // ---------- carregamento ----------
  const loadProject = useCallback(async () => {
    try { const p = await api.project(projectId); setProject(p); setErr(''); return p } catch (e) { setErr((e as Error).message); return null }
  }, [projectId])

  const openTab = useCallback(async (id: string | null) => {
    if (!id) { setTab(null); setData(null); return }
    try {
      const t = await api.tab(id)
      setTab(t); setData(t.data); setCaret(null); setLoop(null); setLoopOn(false); setChords(null)
      history.replaceState(null, '', `#studio/${projectId}/${id}`)
    } catch (e) { setErr((e as Error).message) }
  }, [projectId])

  useEffect(() => {
    loadProject().then(p => { if (p) openTab(tabId ?? p.tabs[0]?.id ?? null) })
    api.tunings().then(setTunings).catch(() => {})
    api.health().then(h => setAi(h.ai_configured)).catch(() => {})
    return () => { player.pause(); player.setAudio(null); player.setTab(null); player.loop = null }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Consulta enquanto houver tarefas em segundo plano.
  const running = project?.jobs.some(j => j.status === 'running' || j.status === 'queued')
  useEffect(() => {
    if (!running) return
    const id = window.setInterval(async () => {
      const p = await loadProject()
      if (p && !p.jobs.length) onChange()
    }, 1000)
    return () => clearInterval(id)
  }, [running, loadProject, onChange])

  // ---------- ligação com o player ----------
  const hasAudio = !!project?.audio_file
  const synced = !!data?.measures[0]?.beatTimes
  useEffect(() => { player.setTab(data) }, [data, player])
  useEffect(() => {
    if (!project) return
    const stemOk = src === 'mix' || !!project.stems?.stems[src]
    player.setAudio(hasAudio && src !== 'none' && stemOk ? api.audioUrl(project.id, src) : null)
  }, [project, src, hasAudio, player])
  useEffect(() => { player.setVolumes(audioVol, tabVol) }, [audioVol, tabVol, player])
  useEffect(() => { player.setRate(rate) }, [rate, player])
  useEffect(() => { player.metronome = metro }, [metro, player])
  useEffect(() => {
    player.loop = loopOn && loop && data ? { start: timeAt(data, loop[0], 0), end: timeAt(data, loop[1], ticksPerMeasure(data)) } : null
  }, [loopOn, loop, data, player])
  useEffect(() => {
    player.onStateChange = () => {
      setPlaying(player.playing); setTime(player.time())
      setEngine({ state: player.engine, progress: Math.round(player.loadProgress * 100) })
    }
    player.onStateChange()
    // Os textos só precisam de ~10 Hz; cursor e forma de onda se animam sozinhos a cada quadro.
    const id = window.setInterval(() => { if (player.playing) setTime(player.time()) }, 100)
    return () => clearInterval(id)
  }, [player])
  const getTime = useCallback(() => player.time(), [player])
  const measureStarts = useMemo(() => data ? data.measures.map((_, i) => timeAt(data, i, 0)) : project?.analysis?.measures.map(m => m[0]) ?? [], [data, project?.analysis])

  const toggle = useCallback(() => { if (player.playing) player.pause(); else void player.play() }, [player])
  const seek = useCallback((t: number) => { player.seek(t); setTime(player.time()) }, [player])
  const seekMeasure = useCallback((mi: number) => { if (data) seek(timeAt(data, Math.max(0, Math.min(mi, data.measures.length - 1)), 0)) }, [data, seek])

  const where = data ? locate(data, time) : null

  // ---------- edição e salvamento ----------
  // Envia já a edição pendente ao servidor.
  const flush = useCallback(async () => {
    if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null }
    const p = pending.current
    if (!p || !tab) return
    pending.current = null
    setSave('saving')
    try { const t = await api.saveTab(tab.id, p.data, p.label); setTab(t); setSave(pending.current ? 'pending' : 'saved') }
    catch (e) { setSave('error'); setErr((e as Error).message) }
  }, [tab])

  // Aplica a edição na hora e agenda o salvamento (agrupa edições rápidas).
  const commit = useCallback((d: TabData, label: string) => {
    setData(d)
    pending.current = { data: d, label }
    setSave('pending')
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => { void flush() }, 900)
  }, [flush])

  // Desfaz: descarta a edição pendente ou volta a versão salva anterior.
  const undo = useCallback(async () => {
    if (!tab) return
    if (pending.current) {
      if (saveTimer.current) clearTimeout(saveTimer.current)
      pending.current = null; saveTimer.current = null
      setData(tab.data); setSave('saved'); return
    }
    try { const t = await api.undo(tab.id); setTab(t); setData(t.data) } catch (e) { setNotice({ text: (e as Error).message }) }
  }, [tab])

  // Operações do editor na célula selecionada.
  const noteAt = (d: TabData, c: Caret) => d.measures[c.mi]?.events.find(e => e.tick === c.tick)?.notes.find(n => n.s === c.s)

  const setFret = useCallback((c: Caret, f: number) => {
    if (!data) return
    const d = cloneTab(data)
    const m = d.measures[c.mi]
    let ev = m.events.find(e => e.tick === c.tick)
    if (!ev) { ev = { tick: c.tick, dur: Math.min(dur, ticksPerMeasure(d) - c.tick), notes: [] }; m.events.push(ev); m.events.sort((a, b) => a.tick - b.tick) }
    const old = ev.notes.find(n => n.s === c.s)
    ev.notes = ev.notes.filter(n => n.s !== c.s).concat({ s: c.s, f, fx: old?.fx ?? {} })
    commit(d, 'Edição de nota')
    player.preview(noteMidi(d, c.s, f), c.s)
  }, [data, dur, commit, player])

  const deleteNote = useCallback((c: Caret) => {
    if (!data) return
    const d = cloneTab(data)
    const m = d.measures[c.mi]
    m.events = m.events.map(e => e.tick === c.tick ? { ...e, notes: e.notes.filter(n => n.s !== c.s) } : e).filter(e => e.notes.length)
    commit(d, 'Nota removida')
  }, [data, commit])

  const toggleFx = useCallback((c: Caret, k: keyof Fx, value?: Fx[keyof Fx]) => {
    if (!data || !noteAt(data, c)) return
    const d = cloneTab(data)
    const n = noteAt(d, c)!
    const fx = { ...n.fx } as Record<string, unknown>
    if (fx[k] && (value === undefined || fx[k] === value)) delete fx[k]
    else {
      fx[k] = value ?? true
      if (k === 'h') delete fx.p
      if (k === 'p') delete fx.h
    }
    n.fx = fx as Fx
    commit(d, 'Efeito alterado')
  }, [data, commit])

  const setEventDur = useCallback((c: Caret, v: number) => {
    setDur(v)
    if (!data) return
    const ev = data.measures[c.mi]?.events.find(e => e.tick === c.tick)
    if (!ev) return
    const d = cloneTab(data)
    d.measures[c.mi].events.find(e => e.tick === c.tick)!.dur = Math.min(v, ticksPerMeasure(d) - c.tick)
    commit(d, 'Duração alterada')
  }, [data, commit])

  // Adicionar, inserir, apagar ou limpar compassos.
  const measureOp = useCallback((op: 'add' | 'insert' | 'delete' | 'clear') => {
    if (!data) return
    const d = cloneTab(data)
    const at = caret?.mi ?? d.measures.length - 1
    const blank = { beatTimes: null, chords: [], events: [] }
    if (op === 'add') d.measures.push(blank)
    if (op === 'insert') d.measures.splice(at + 1, 0, blank)
    if (op === 'delete' && d.measures.length > 1) d.measures.splice(at, 1)
    if (op === 'clear') d.measures[at].events = []
    commit(d, { add: 'Compasso adicionado', insert: 'Compasso inserido', delete: 'Compasso excluído', clear: 'Compasso limpo' }[op])
    if (op === 'delete') setCaret(null)
  }, [data, caret, commit])

  // Teclado: transporte em qualquer lugar; edição quando há uma célula selecionada.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
      if (el.closest('input, textarea, select')) return
      if (e.code === 'Space') { e.preventDefault(); toggle(); return }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); void undo(); return }
      if (!data) return
      if (e.key === '[') { seekMeasure((where?.mi ?? 0) - 1); return }
      if (e.key === ']') { seekMeasure((where?.mi ?? 0) + 1); return }
      if (!caret) return
      const T = ticksPerMeasure(data), n = data.tuning.length
      const move = (dt: number, ds = 0) => {
        let { mi, tick, s } = caret
        tick += dt; s = Math.max(0, Math.min(n - 1, s + ds))
        while (tick < 0 && mi > 0) { mi--; tick += T }
        while (tick >= T && mi < data.measures.length - 1) { mi++; tick -= T }
        setCaret({ mi, tick: Math.max(0, Math.min(T - 1, tick)), s })
        fretBuf.current = null
      }
      const step = e.ctrlKey ? 1 : dur
      if (e.key === 'ArrowRight') { e.preventDefault(); move(step) }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); move(-step) }
      else if (e.key === 'ArrowUp') { e.preventDefault(); move(0, 1) }
      else if (e.key === 'ArrowDown') { e.preventDefault(); move(0, -1) }
      else if (/^[0-9]$/.test(e.key)) {
        const now = performance.now()
        const b = fretBuf.current
        let v = +e.key
        if (b && now - b.t < 800 && b.v * 10 + v <= 24) v = b.v * 10 + v
        fretBuf.current = { v, t: now }
        setFret(caret, v)
      }
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteNote(caret) }
      else if (FX_KEYS[e.key.toLowerCase()] && !e.ctrlKey) toggleFx(caret, FX_KEYS[e.key.toLowerCase()])
      else if (e.key.toLowerCase() === 's') toggleFx(caret, 'sl', e.shiftKey ? 'down' : 'up')
      else if (e.key.toLowerCase() === 'b') {
        const cur = noteAt(data, caret)?.fx.b ?? 0
        const next = cur === 0 ? 1 : cur === 1 ? 2 : 0
        toggleFx(caret, 'b', next || cur)
      }
      else if (e.key === '+' || e.key === '=') { const i = DURS.findIndex(d => d[0] === dur); setEventDur(caret, DURS[Math.min(DURS.length - 1, i + 1)][0]) }
      else if (e.key === '-') { const i = DURS.findIndex(d => d[0] === dur); setEventDur(caret, DURS[Math.max(0, i - 1)][0]) }
      else if (e.key === 'Escape') setCaret(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [data, caret, dur, where?.mi, toggle, undo, seekMeasure, setFret, deleteNote, toggleFx, setEventDur])

  // ---------- ações ----------
  // Transcreve no navegador (Basic Pitch) e cria a tab no servidor.
  const runTranscription = useCallback(async (o: TranscribeOpts & { start?: number | null; end?: number | null }) => {
    if (!project || transcribing) return
    await flush()
    setTranscribing({ p: 0, msg: 'Preparando' })
    try {
      const { transcribe } = await import('../audio/transcribe')  // carrega o TensorFlow.js só quando necessário
      const notes = await transcribe(api.audioUrl(project.id, o.source), o.instrument, (p, msg) => setTranscribing({ p, msg }))
      setTranscribing({ p: 0.98, msg: `Gerando tablatura de ${notes.length} notas` })
      let start = o.start ?? null, end = o.end ?? null
      if (o.onlyLoop && loop && data) { start = timeAt(data, loop[0], 0); end = timeAt(data, loop[1], ticksPerMeasure(data)) }
      const t = await api.tabFromNotes(project.id, {
        notes: notes.map(n => ({ ...n, start: +n.start.toFixed(4), dur: +n.dur.toFixed(4), amp: +n.amp.toFixed(3) })),
        instrument: o.instrument, mode: o.mode, source: o.source, start, end,
        tuning: o.tuning === 'auto' ? null : o.tuning,
      })
      await loadProject(); onChange()
      await openTab(t.id)
      setNotice({ text: `Tablatura criada: ${t.name}` })
    } catch (e) {
      setNotice({ text: `Falha na transcrição: ${(e as Error).message}` })
    } finally { setTranscribing(null) }
  }, [project, transcribing, flush, loop, data, loadProject, onChange, openTab])

  const separate = useCallback(async () => {
    if (!project) return
    try { await api.separate(project.id); await loadProject() } catch (e) { setNotice({ text: (e as Error).message }) }
  }, [project, loadProject])

  // Ferramentas de transformação (transpor, capo, simplificar…).
  const tool = useCallback(async (op: string, args: Record<string, unknown> = {}) => {
    if (!tab) return
    await flush()
    try {
      const r = await api.transform(tab.id, { op, ...args })
      if (op === 'chords') { setChords(r.chords ?? []); return }
      setNotice({ text: r.message })
      await loadProject()
      await openTab(r.tab_id)
    } catch (e) { setNotice({ text: (e as Error).message }) }
  }, [tab, flush, loadProject, openTab])

  // Executa as ações pedidas pelo assistente.
  const onChatActions = useCallback(async (actions: ChatAction[], newTab: string | null) => {
    let reload = false
    for (const a of actions) {
      if (a.type === 'tab_updated' || a.type === 'open_tab') reload = true
      if (a.type === 'transcribe') void runTranscription({ source: a.source ?? 'mix', instrument: a.instrument ?? 'guitar', mode: a.mode ?? 'auto', tuning: a.tuning_preset ?? 'auto', onlyLoop: false, start: a.start, end: a.end })
      if (a.type === 'separate') { if (a.error) setNotice({ text: a.error }); else void loadProject() }
      if (a.type === 'search_results' && a.query) setNotice({ text: 'A IA buscou tablaturas existentes.', action: { label: 'Ver resultados', run: () => nav({ view: 'search', title: a.query!.title, artist: a.query!.artist }) } })
    }
    if (reload) { await loadProject(); if (newTab) await openTab(newTab) }
  }, [runTranscription, loadProject, openTab, nav])

  // Estado da tela enviado ao chat como contexto.
  const getUi = useCallback(() => ({
    selection: loop ? [loop[0] + 1, loop[1] + 1] : caret ? [caret.mi + 1, caret.mi + 1] : null,
    playhead_measure: where ? where.mi + 1 : null,
  }), [loop, caret, where])

  // Clique no número do compasso: pula até ele; com Shift, marca o loop.
  const onMeasure = useCallback((mi: number, shift: boolean) => {
    if (shift) {
      const a = loop ? loop[0] : (caret?.mi ?? mi)
      setLoop([Math.min(a, mi), Math.max(a, mi)]); setLoopOn(true)
    } else seekMeasure(mi)
  }, [loop, caret, seekMeasure])

  const onCaret = useCallback((c: Caret) => { setCaret(c); fretBuf.current = null; sheet.current?.focus() }, [])

  if (err && !project) return <div className="page"><div className="error">{err}</div></div>
  if (!project) return <div className="page muted">Carregando…</div>

  const duration = Math.max(project.analysis?.duration ?? 0, data ? totalDuration(data) : 0)
  const sel = caret && data ? noteAt(data, caret) : undefined
  const loopSecs: [number, number] | null = loop && data ? [timeAt(data, loop[0], 0), timeAt(data, loop[1], ticksPerMeasure(data))] : null

  return (
    <div className="studio">
      <div className="topbar">
        <button className="btn ghost icon" onClick={() => nav({ view: 'home' })} title="Voltar"><ChevronLeft size={16} /></button>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="title">{project.name}{project.artist && <span className="muted" style={{ fontWeight: 400 }}> — {project.artist}</span>}</div>
        </div>
        <button className="btn ghost icon" title="Favoritar projeto" onClick={async () => { await api.patchProject(project.id, { favorite: !project.favorite }); loadProject() }}>
          <Star size={15} fill={project.favorite ? 'var(--accent)' : 'none'} color={project.favorite ? 'var(--accent)' : 'currentColor'} /></button>
        <button className={`btn ${chatOpen ? 'on' : ''}`} onClick={() => setChatOpen(!chatOpen)}><MessageSquare size={14} />Assistente</button>
      </div>

      <div className="transport">
        <div className="grp">
          <button className="btn ghost icon" title="Compasso anterior ( [ )" onClick={() => seekMeasure((where?.mi ?? 0) - 1)} disabled={!data}><ChevronLeft size={16} /></button>
          <button className="play" onClick={toggle} title="Reproduzir/pausar (espaço)" disabled={!data && !hasAudio}>{playing ? <Pause size={16} /> : <Play size={16} style={{ marginLeft: 2 }} />}</button>
          <button className="btn ghost icon" title="Próximo compasso ( ] )" onClick={() => seekMeasure((where?.mi ?? 0) + 1)} disabled={!data}><ChevronRight size={16} /></button>
          <span className="time">{fmtTime(time)} / {fmtTime(duration)}</span>
          {where && <span className="tag">c. {where.mi + 1}</span>}
        </div>
        <div className="grp">
          <span className="lbl">Velocidade</span>
          <input type="range" min={0.25} max={1.5} step={0.05} value={rate} onChange={e => setRate(+e.target.value)} style={{ width: 90 }} />
          <span className="time" style={{ minWidth: 38 }}>{Math.round(rate * 100)}%</span>
        </div>
        <div className="grp">
          <button className={`btn sm ${loopOn ? 'on' : ''}`} disabled={!loop} onClick={() => setLoopOn(!loopOn)} title="Shift+clique no número do compasso define o loop"><Repeat size={13} />
            {loop ? `Loop c.${loop[0] + 1}–${loop[1] + 1}` : 'Loop'}</button>
          {loop && <button className="btn ghost sm" onClick={() => { setLoop(null); setLoopOn(false) }}>Limpar</button>}
          <button className={`btn sm icon ${metro ? 'on' : ''}`} title="Metrônomo" onClick={() => setMetro(!metro)}><Metronome size={14} /></button>
        </div>
        {hasAudio && <div className="grp">
          <span className="lbl">Áudio</span>
          <select className="input" style={{ height: 26 }} value={src} onChange={e => setSrc(e.target.value)}>
            <option value="mix">Original</option>
            {project.stems && Object.entries(project.stems.stems).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
            <option value="none">Desligado</option>
          </select>
          <input type="range" min={0} max={1} step={0.05} value={audioVol} onChange={e => setAudioVol(+e.target.value)} style={{ width: 64 }} title="Volume do áudio" />
        </div>}
        <div className="grp">
          <span className="lbl">Tab (MIDI)</span>
          <input type="range" min={0} max={1} step={0.05} value={tabVol} onChange={e => setTabVol(+e.target.value)} style={{ width: 64 }} title="Volume da tablatura sintetizada" />
          {data && <select className="input" style={{ height: 26 }} value={soundFor(data.sound, data.instrument).id} title="Timbre da reprodução"
            onChange={e => { const d = cloneTab(data); d.sound = e.target.value; commit(d, 'Timbre alterado') }}>
            {SOUNDS.filter(x => (x.family === 'bass') === (data.instrument === 'bass')).map(x => <option key={x.id} value={x.id}>{x.label}</option>)}
          </select>}
          <span className="lbl" title={engine.state === 'basic' ? 'SoundFont indisponível: usando o sintetizador simples' : 'Sintetizador SoundFont (GeneralUser GS)'}>
            {engine.state === 'loading' ? `Carregando sons ${engine.progress}%` : engine.state === 'basic' ? 'Som básico' : ''}</span>
          <label className="row lbl" style={{ gap: 4 }}><input type="checkbox" checked={follow} onChange={e => setFollow(e.target.checked)} />Seguir</label>
        </div>
      </div>

      <div className={`studio-body ${chatOpen ? '' : 'no-chat'}`}>
        <SidePanel project={project} tab={tab && data ? { ...tab, data } : tab} tunings={tunings} jobs={project.jobs} transcribing={transcribing} hasLoop={!!loop}
          onAnalyze={async () => { await api.analyze(project.id); loadProject() }} onSeparate={separate} onTranscribe={runTranscription}
          onOpenTab={id => { void flush().then(() => openTab(id)) }}
          onDeleteTab={async id => { await api.deleteTab(id); const p = await loadProject(); onChange(); if (id === tab?.id) openTab(p?.tabs[0]?.id ?? null) }}
          onTool={tool} chords={chords} />

        <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0 }}>
          {(hasAudio || data) && <Timeline waveform={project.analysis?.waveform ?? null} duration={duration} time={time} getTime={getTime} playing={playing} measureStarts={measureStarts} loop={loopOn ? loopSecs : null} onSeek={seek} />}
          <div className="tabarea" ref={sheet} tabIndex={-1} style={{ outline: 'none', flex: 1 }}>
            {data && tab ? <>
              <div className="edit-bar">
                <input className="input" style={{ width: 240, fontWeight: 600 }} defaultValue={tab.name} key={tab.id}
                  onBlur={async e => { if (e.target.value.trim() && e.target.value !== tab.name) { await api.patchTab(tab.id, { name: e.target.value.trim() }); loadProject() } }} />
                <span className="tag teal">{INSTRUMENT_LABEL[data.instrument]}</span>
                <span className="tag" title="Afinação">{data.tuning.map(midiName).join(' ')}{data.capo ? ` · capo ${data.capo}` : ''}</span>
                {synced ? <span className="tag" title="Sincronizada com as batidas detectadas no áudio">{project.analysis?.bpm ?? data.tempo} BPM · sincronizada</span>
                  : <label className="row lbl" style={{ gap: 4 }}>BPM<input className="input" type="number" min={30} max={300} style={{ width: 64, height: 26 }} value={data.tempo}
                    onChange={e => { const d = cloneTab(data); d.tempo = Math.max(30, Math.min(300, +e.target.value || 100)); commit(d, 'BPM alterado') }} /></label>}
                <div className="sep" />
                <div className="seg" title="Duração da nota (+/−)">
                  {DURS.map(([v, l]) => <button key={v} className={dur === v ? 'on' : ''} onClick={() => caret ? setEventDur(caret, v) : setDur(v)}>{l}</button>)}
                </div>
                <div className="sep" />
                {FX_BUTTONS.map(([k, label, title]) => (
                  <button key={k} className={`btn sm ${sel?.fx[k] ? 'on' : ''}`} disabled={!sel} title={title}
                    onClick={() => caret && toggleFx(caret, k, k === 'b' ? (sel?.fx.b ? sel.fx.b : 2) : k === 'sl' ? 'up' : undefined)}>{label}</button>
                ))}
                <div className="sep" />
                {!synced && <button className="btn sm" onClick={() => measureOp(caret ? 'insert' : 'add')} title="Adicionar compasso"><Plus size={13} />Compasso</button>}
                <button className="btn sm" disabled={!caret} onClick={() => measureOp('clear')} title="Limpar compasso selecionado">Limpar</button>
                {!synced && <button className="btn sm icon danger" disabled={!caret || data.measures.length < 2} onClick={() => measureOp('delete')} title="Excluir compasso"><Trash2 size={13} /></button>}
                <div className="spacer" />
                <button className="btn sm" onClick={() => void undo()} disabled={!pending.current && !tab.versions} title="Desfazer (Ctrl+Z)"><Undo2 size={13} />Desfazer</button>
                <button className="btn ghost icon sm" title="Favoritar tab" onClick={async () => { const t = await api.patchTab(tab.id, { favorite: !tab.favorite }); setTab({ ...tab, favorite: t.favorite }) }}>
                  <Star size={14} fill={tab.favorite ? 'var(--accent)' : 'none'} color={tab.favorite ? 'var(--accent)' : 'currentColor'} /></button>
              </div>
              <div className="sheet">
                <TabView data={data} caret={caret} loop={loop} getTime={getTime} playing={playing} follow={follow}
                  onCaret={onCaret} onMeasure={onMeasure} />
              </div>
            </> : <div className="page" style={{ maxWidth: 560 }}>
              <h1>{hasAudio ? 'Pronto para transcrever' : 'Sem tablatura'}</h1>
              <p className="sub">{hasAudio
                ? project.analysis ? 'Use "Gerar tablatura" no painel à esquerda, ou peça ao assistente: "Crie a tablatura dessa música".' : 'Aguarde a análise do áudio terminar.'
                : 'Este projeto ainda não tem tablaturas.'}</p>
              {!hasAudio && <button className="btn primary" onClick={async () => {
                const t = await api.createTab({ project_id: project.id, name: `${project.name} — Guitarra`, instrument: 'guitar', bpm: 100, measures: 16 })
                await loadProject(); openTab(t.id)
              }}><Plus size={14} />Nova tab de guitarra</button>}
            </div>}
          </div>
        </div>

        {chatOpen ? <ChatPanel projectId={project.id} tabId={tab?.id ?? null} aiConfigured={ai} getUi={getUi} flush={flush}
          onActions={onChatActions} onClose={() => setChatOpen(false)} onSettings={() => nav({ view: 'settings' })} /> : <div />}
      </div>

      <div className="statusbar">
        <span>{{ saved: 'Salvo', pending: 'Alterações pendentes…', saving: 'Salvando…', error: 'Erro ao salvar' }[save]}</span>
        {caret && data && <span>Compasso {caret.mi + 1} · posição {caret.tick + 1}/{ticksPerMeasure(data)} · corda {data.tuning.length - caret.s}{sel ? ` · ${midiName(noteMidi(data, sel.s, sel.f))}` : ''}</span>}
        {transcribing && <><span>{transcribing.msg}</span><div className="progress"><div style={{ width: `${transcribing.p * 100}%` }} /></div></>}
        {notice && <span style={{ color: 'var(--text-2)' }}>{notice.text}{notice.action && <button className="btn ghost sm" onClick={notice.action.run}>{notice.action.label}</button>}
          <button className="btn ghost sm" onClick={() => setNotice(null)}>✕</button></span>}
        <span className="spacer" />
        <span>Clique numa corda para editar · <kbd>0-9</kbd> casa · <kbd>H</kbd><kbd>P</kbd><kbd>B</kbd><kbd>S</kbd><kbd>V</kbd><kbd>A</kbd><kbd>G</kbd> técnicas · <kbd>Shift</kbd>+clique no nº do compasso = loop</span>
      </div>
    </div>
  )
}
