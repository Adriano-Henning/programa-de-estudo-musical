import { useEffect, useRef, useState } from 'react'
import { Pause, Play } from 'lucide-react'
import { fmtTime } from '../lib/tab'

export type Range = [number, number] | null  // null = música inteira

interface Props {
  peaks: number[]          // forma de onda normalizada (0–1)
  duration: number
  audioUrl: string         // para a prévia do trecho
  value: Range
  onChange: (r: Range) => void
}

const MIN_LEN = 2 // segundos

/** "m:ss", "mm:ss" ou segundos -> segundos (null se inválido). */
export function parseTime(s: string): number | null {
  const t = s.trim()
  if (!t) return null
  const m = /^(\d+):([0-5]?\d(?:[.,]\d+)?)$/.exec(t)
  if (m) return +m[1] * 60 + +m[2].replace(',', '.')
  const n = Number(t.replace(',', '.'))
  return Number.isFinite(n) && n >= 0 ? n : null
}

/** Picos para desenhar a forma de onda a partir do áudio decodificado. */
export function peaksOf(buf: AudioBuffer, n = 600): number[] {
  const ch = buf.getChannelData(0)
  const step = Math.max(1, Math.floor(ch.length / n))
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    let m = 0
    for (let j = i * step, e = Math.min(ch.length, j + step); j < e; j += 4) m = Math.max(m, Math.abs(ch[j]))
    out.push(m)
  }
  const top = Math.max(...out, 1e-6)
  return out.map(v => v / top)
}

/** Linha do tempo do áudio com seleção de trecho por arraste, alças, campos de tempo e prévia. */
export default function RangeSelector({ peaks, duration, audioUrl, value, onChange }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const audio = useRef<HTMLAudioElement | null>(null)
  const [playing, setPlaying] = useState(false)
  const [pos, setPos] = useState<number | null>(null)
  const [texts, setTexts] = useState<[string, string]>(['', ''])
  const drag = useRef<{ mode: 'new' | 'a' | 'b' | 'move'; t0: number; r: [number, number] } | null>(null)
  const sel: [number, number] = value ?? [0, duration]

  // Campos de texto acompanham a seleção (a não ser enquanto o usuário digita).
  useEffect(() => { setTexts([fmtTime(sel[0]), fmtTime(sel[1])]) }, [sel[0], sel[1]]) // eslint-disable-line react-hooks/exhaustive-deps

  // Desenho: forma de onda, trecho selecionado destacado e posição da prévia.
  useEffect(() => {
    const c = canvas.current
    if (!c || !duration) return
    const dpr = devicePixelRatio || 1
    const w = c.clientWidth, h = c.clientHeight
    c.width = w * dpr; c.height = h * dpr
    const g = c.getContext('2d')!
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, w, h)
    const X = (t: number) => (t / duration) * w
    const [a, b] = sel
    if (value) { g.fillStyle = '#f0a64618'; g.fillRect(X(a), 0, X(b) - X(a), h) }
    const bw = w / peaks.length
    peaks.forEach((v, i) => {
      const t = (i / peaks.length) * duration
      const amp = Math.max(1, v * (h - 10))
      g.fillStyle = t >= a && t <= b ? '#f0a646' : '#4a4f58'
      g.fillRect(i * bw, (h - amp) / 2, Math.max(1, bw - 0.6), amp)
    })
    // Marcas de tempo a cada 30 s (ou 10 s em músicas curtas).
    const every = duration > 120 ? 30 : 10
    g.fillStyle = '#8a8f98'; g.font = '10px system-ui'
    for (let t = every; t < duration; t += every) { g.fillRect(X(t), h - 4, 1, 4); g.fillText(fmtTime(t), X(t) + 2, h - 2) }
    if (value) { g.fillStyle = '#f0a646'; g.fillRect(X(a) - 1, 0, 2, h); g.fillRect(X(b) - 1, 0, 2, h) }
    if (pos != null) { g.fillStyle = '#fff'; g.fillRect(X(pos) - 1, 0, 2, h) }
  }, [peaks, duration, sel[0], sel[1], value, pos]) // eslint-disable-line react-hooks/exhaustive-deps

  // Prévia: toca só o trecho selecionado e para no fim dele.
  useEffect(() => {
    const el = new Audio(audioUrl)
    el.preload = 'auto'
    audio.current = el
    return () => { el.pause(); el.removeAttribute('src'); el.load(); audio.current = null }
  }, [audioUrl])
  useEffect(() => {
    if (!playing) return
    let raf = 0
    const step = () => {
      const el = audio.current
      if (!el) return
      if (el.currentTime >= sel[1] || el.ended) { el.pause(); setPlaying(false); setPos(null); return }
      setPos(el.currentTime)
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [playing, sel[1]]) // eslint-disable-line react-hooks/exhaustive-deps

  const togglePreview = async () => {
    const el = audio.current
    if (!el) return
    if (playing) { el.pause(); setPlaying(false); setPos(null); return }
    el.currentTime = sel[0]
    try { await el.play(); setPlaying(true) } catch { /* navegador bloqueou ou áudio indisponível */ }
  }

  const clamp = (r: [number, number]): Range => {
    let [a, b] = r
    a = Math.max(0, Math.min(a, duration)); b = Math.max(0, Math.min(b, duration))
    if (b < a) [a, b] = [b, a]
    if (b - a < MIN_LEN) { b = Math.min(duration, a + MIN_LEN); a = Math.max(0, b - MIN_LEN) }
    if (a <= 0.05 && b >= duration - 0.05) return null
    return [Math.round(a * 10) / 10, Math.round(b * 10) / 10]
  }

  const timeAtX = (clientX: number) => {
    const r = box.current!.getBoundingClientRect()
    return Math.max(0, Math.min(duration, ((clientX - r.left) / r.width) * duration))
  }

  const onDown = (e: React.PointerEvent) => {
    if (!duration) return
    const t = timeAtX(e.clientX)
    const px = (s: number) => Math.abs(((s - t) / duration) * box.current!.clientWidth)
    const mode = value && px(sel[0]) < 7 ? 'a' : value && px(sel[1]) < 7 ? 'b' : value && t > sel[0] && t < sel[1] ? 'move' : 'new'
    drag.current = { mode, t0: t, r: [...sel] as [number, number] }
    ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
  }
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const t = timeAtX(e.clientX)
    if (d.mode === 'new') { if (Math.abs(t - d.t0) > duration * 0.004) onChange(clamp([d.t0, t])) }
    else if (d.mode === 'a') onChange(clamp([t, d.r[1]]))
    else if (d.mode === 'b') onChange(clamp([d.r[0], t]))
    else { const len = d.r[1] - d.r[0]; const a = Math.max(0, Math.min(duration - len, d.r[0] + t - d.t0)); onChange(clamp([a, a + len])) }
  }
  const onUp = () => { drag.current = null }

  const commitText = (i: 0 | 1, s: string) => {
    const t = parseTime(s)
    if (t == null) { setTexts([fmtTime(sel[0]), fmtTime(sel[1])]); return }
    onChange(clamp(i === 0 ? [t, sel[1]] : [sel[0], t]))
  }

  return (
    <div className="range">
      <div className="range-wave" ref={box} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp}
        role="slider" aria-label="Trecho da música a transcrever" aria-valuemin={0} aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(sel[0])} aria-valuetext={`${fmtTime(sel[0])} até ${fmtTime(sel[1])}`}>
        <canvas ref={canvas} />
      </div>
      <div className="row wrap" style={{ gap: 8, marginTop: 8 }}>
        <button className="btn sm" onClick={togglePreview} title="Ouvir o trecho selecionado">
          {playing ? <Pause size={13} /> : <Play size={13} />}{playing ? 'Parar' : 'Ouvir trecho'}</button>
        <label className="row lbl" style={{ gap: 4 }}>Início
          <input className="input" style={{ width: 70, height: 28 }} value={texts[0]} aria-label="Tempo inicial"
            onChange={e => setTexts([e.target.value, texts[1]])} onBlur={e => commitText(0, e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') commitText(0, (e.target as HTMLInputElement).value) }} /></label>
        <label className="row lbl" style={{ gap: 4 }}>Fim
          <input className="input" style={{ width: 70, height: 28 }} value={texts[1]} aria-label="Tempo final"
            onChange={e => setTexts([texts[0], e.target.value])} onBlur={e => commitText(1, e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') commitText(1, (e.target as HTMLInputElement).value) }} /></label>
        <span className="muted" style={{ fontSize: 12 }}>
          {value ? `Trecho de ${fmtTime(Math.round(sel[1] - sel[0]))}` : `Música inteira (${fmtTime(duration)})`}</span>
        <span className="spacer" />
        <button className={`btn sm ${value ? '' : 'on'}`} onClick={() => onChange(null)}>Música inteira</button>
      </div>
      <div className="hint">Arraste sobre a onda para escolher um trecho (ex.: um riff ou solo); arraste as bordas para ajustar.</div>
    </div>
  )
}
