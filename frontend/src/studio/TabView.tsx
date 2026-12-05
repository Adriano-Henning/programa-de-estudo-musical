import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { locate, noteName, ticksPerMeasure } from '../lib/tab'
import type { TabData, TabEvent, TabNote } from '../lib/types'

/** Célula selecionada: compasso, posição e corda. */
export interface Caret { mi: number; tick: number; s: number }

interface Props {
  data: TabData
  caret: Caret | null
  loop: [number, number] | null
  /** Tempo ouvido; lido a cada quadro (cursor e destaques não re-renderizam o React). */
  getTime: () => number
  playing: boolean
  follow: boolean
  onCaret: (c: Caret) => void
  onMeasure: (mi: number, shift: boolean) => void
}

// Geometria (px)
const GUTTER = 28, COL = 15, PAD = 10, STR = 15, TOP = 34, FX = 14, BELOW = 34

// Rótulo do bend (b em semitons) no estilo usual de tablatura.
const BEND_LABEL = (b: number) => (b === 0.5 ? '¼' : b === 1 ? '½' : b === 2 ? 'full' : b === 3 ? '1½' : `${b / 2}`)

/** Partitura de tablatura em SVG, quebrada em linhas conforme a largura. */
function TabView({ data, caret, loop, getTime, playing, follow, onCaret, onMeasure }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(900)
  // Acompanha a largura do contêiner para refazer a quebra de linhas.
  useLayoutEffect(() => {
    const el = host.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el); setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [])

  const n = data.tuning.length
  const T = ticksPerMeasure(data)
  const sub = data.subdivision
  const base = PAD * 2 + T * COL
  const W = Math.max(width, GUTTER + base)   // painéis estreitos rolam em vez de espremer
  const perRow = Math.max(1, Math.floor((W - GUTTER) / base))
  const mW = (W - GUTTER) / perRow
  const col = (mW - PAD * 2) / T
  const stringsH = (n - 1) * STR
  const rowH = TOP + FX + stringsH + BELOW
  const rows = Math.ceil(data.measures.length / perRow)
  const yStr = (s: number) => TOP + FX + (n - 1 - s) * STR // s=0 corda mais grave -> linha de baixo

  const pos = (mi: number) => ({ row: Math.floor(mi / perRow), x: GUTTER + (mi % perRow) * mW })
  const xTick = (mi: number, tick: number) => pos(mi).x + PAD + tick * col + col / 2

  // Cursor, destaque da nota e rolagem automática, movidos por requestAnimationFrame.
  const cursor = useRef<HTMLDivElement>(null)
  const live = useRef({ getTime, follow, playing })
  live.current = { getTime, follow, playing }
  useEffect(() => {
    let raf = 0, lastKey = '', lastRow = -1
    const lit: Element[] = []
    const draw = () => {
      raf = requestAnimationFrame(draw)
      const el = cursor.current, root = host.current
      if (!el || !root) return
      const { getTime, follow, playing } = live.current
      const t = getTime()
      if (!data.measures.length || (!playing && t <= 0)) { el.style.display = 'none'; return }
      const { mi, tick } = locate(data, t)
      const row = Math.floor(mi / perRow)
      const svg = root.children[row + 1] as SVGSVGElement | undefined // [0] guarda o <defs> compartilhado
      if (!svg) return
      const x = pos(mi).x + PAD + tick * col
      el.style.display = 'block'
      el.style.transform = `translate(${x - 1}px, ${row * rowH + TOP - 6}px)` // as linhas ficam empilhadas sem espaço
      // Destaca o evento que está soando agora.
      const ev = playing ? data.measures[mi].events.filter(e => e.tick <= tick && tick < e.tick + e.dur).pop() : undefined
      const key = ev ? `${mi}:${ev.tick}` : ''
      if (key !== lastKey) {
        lit.forEach(n => n.classList.remove('active'))
        lit.length = 0
        if (key) root.querySelectorAll(`[data-ev="${key}"]`).forEach(n => { n.classList.add('active'); lit.push(n) })
        lastKey = key
      }
      if (follow && playing && row !== lastRow) svg.scrollIntoView({ block: 'center', behavior: 'smooth' })
      lastRow = row
    }
    raf = requestAnimationFrame(draw)
    return () => { cancelAnimationFrame(raf); lit.forEach(n => n.classList.remove('active')) }
  }, [data, perRow, col, mW, rowH]) // eslint-disable-line react-hooks/exhaustive-deps

  // Nota anterior em cada corda, para desenhar os arcos de hammer/pull a partir dela.
  const prevOnString = useMemo(() => {
    const map = new Map<string, { mi: number; tick: number }>()
    const last: ({ mi: number; tick: number } | undefined)[] = Array(n).fill(undefined)
    data.measures.forEach((m, mi) => {
      ;[...m.events].sort((a, b) => a.tick - b.tick).forEach(e => e.notes.forEach(nt => {
        const p = last[nt.s]
        if (p) map.set(`${mi}:${e.tick}:${nt.s}`, p)
        last[nt.s] = { mi, tick: e.tick }
      }))
    })
    return map
  }, [data, n])

  // Clique na pauta -> célula (tick e corda) mais próxima.
  const handleClick = (mi: number, e: React.MouseEvent<SVGRectElement>) => {
    const svg = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect()
    const x = e.clientX - svg.left - pos(mi).x - PAD
    const y = e.clientY - svg.top - TOP - FX
    const tick = Math.max(0, Math.min(T - 1, Math.floor(x / col)))
    const s = Math.max(0, Math.min(n - 1, n - 1 - Math.round(y / STR)))
    onCaret({ mi, tick, s })
  }

  // Desenha uma nota com seus efeitos (bend, slide, ligaduras, P.M. …).
  const renderNote = (mi: number, e: TabEvent, nt: TabNote, out: ReactElement[]) => {
    const x = xTick(mi, e.tick)
    const y = yStr(nt.s)
    const key = `${mi}:${e.tick}:${nt.s}`
    const fx = nt.fx || {}
    const label = fx.x ? 'x' : fx.harm ? `<${nt.f}>` : String(nt.f)
    const w = (label.length + (fx.gh ? 2 : 0)) * 7.5 + 4
    const sel = caret && caret.mi === mi && caret.tick === e.tick && caret.s === nt.s
    out.push(
      <g key={key} data-ev={`${mi}:${e.tick}`} className={`tab-note${sel ? ' sel' : ''}`}>
        <rect className="tab-num-bg" x={x - w / 2} y={y - 7} width={w} height={14} rx={3} />
        <text className={`tab-num${fx.x ? ' dead' : ''}${fx.gh ? ' ghost' : ''}`} x={x} y={y}>{fx.gh ? `(${label})` : label}</text>
      </g>,
    )
    if (fx.acc) out.push(<text key={key + 'acc'} className="tab-fx acc" x={x} y={TOP + 6 + 3}>&gt;</text>)
    const fy = TOP + 6
    if (fx.h || fx.p) {
      const p = prevOnString.get(key)
      if (p && pos(p.mi).row === pos(mi).row) {
        const px = xTick(p.mi, p.tick)
        out.push(<path key={key + 'arc'} className="tab-fxline" d={`M${px + 4},${y - 9} Q${(px + x) / 2},${y - 20} ${x - 4},${y - 9}`} />)
        out.push(<text key={key + 'hp'} className="tab-fx" x={(px + x) / 2} y={y - 18}>{fx.h ? 'H' : 'P'}</text>)
      } else out.push(<text key={key + 'hp'} className="tab-fx" x={x} y={y - 11}>{fx.h ? 'H' : 'P'}</text>)
    }
    if (fx.sl) {
      const d = fx.sl === 'up' ? -1 : 1
      out.push(<path key={key + 'sl'} className="tab-fxline" d={`M${x + w / 2 + 1},${y + 4 * d} L${x + w / 2 + col * 0.9},${y - 4 * d}`} />)
    }
    if (fx.b) {
      out.push(<path key={key + 'b'} className="tab-fxline" d={`M${x + w / 2},${y} Q${x + w / 2 + 8},${y} ${x + w / 2 + 8},${TOP + 2}`} markerEnd="url(#tab-arrow)" />)
      out.push(<text key={key + 'bl'} className="tab-fx" x={x + w / 2 + 8} y={TOP - 2}>{BEND_LABEL(fx.b)}</text>)
    }
    if (fx.v) out.push(<path key={key + 'v'} className="tab-fxline" d={`M${x - 4},${fy} q2,-4 4,0 t4,0 t4,0 t4,0 t4,0`} />)
    if (fx.pm) out.push(<text key={key + 'pm'} className="tab-fx" x={x} y={fy + 3}>P.M.</text>)
    if (fx.lr) out.push(<text key={key + 'lr'} className="tab-fx" x={x} y={fy + 3}>l.r.</text>)
  }

  // Hastes e colchetes de ritmo abaixo da pauta.
  const renderRhythm = (mi: number, events: TabEvent[], out: ReactElement[]) => {
    const y0 = TOP + FX + stringsH + 10
    const y1 = y0 + 16
    const byBeat = new Map<number, TabEvent[]>()
    events.filter(e => e.notes.length).forEach(e => {
      const b = Math.floor(e.tick / sub)
      byBeat.set(b, [...(byBeat.get(b) ?? []), e])
    })
    for (const [b, evs] of byBeat) {
      const short = evs.filter(e => e.dur < sub)
      evs.forEach(e => {
        if (e.dur >= T) return
        const x = xTick(mi, e.tick)
        out.push(<line key={`st${mi}:${e.tick}`} className="tab-stem" x1={x} x2={x} y1={y0 + (e.dur >= 2 * sub ? 6 : 0)} y2={y1} />)
        if (e.dur >= 2 * sub) out.push(<circle key={`hn${mi}:${e.tick}`} cx={x} cy={y0 + 3} r={2.5} fill="none" stroke="#6c717b" />)
      })
      if (short.length >= 2) {
        const xa = xTick(mi, short[0].tick), xb = xTick(mi, short[short.length - 1].tick)
        out.push(<line key={`bm${mi}:${b}`} className="tab-stem" x1={xa} x2={xb} y1={y1} y2={y1} strokeWidth={2.4} />)
        short.forEach((e, i) => {
          if (e.dur > 1) return
          const x = xTick(mi, e.tick)
          const nx = i + 1 < short.length ? xTick(mi, short[i + 1].tick) : x - col * 0.6
          out.push(<line key={`b2${mi}:${e.tick}`} className="tab-stem" x1={x} x2={i + 1 < short.length ? nx : x - col * 0.6} y1={y1 - 4} y2={y1 - 4} strokeWidth={2.4} />)
        })
      } else if (short.length === 1) {
        const e = short[0]
        const x = xTick(mi, e.tick)
        for (let k = 0; k < (e.dur === 1 ? 2 : 1); k++)
          out.push(<path key={`fl${mi}:${e.tick}:${k}`} className="tab-fxline" style={{ stroke: '#6c717b' }} d={`M${x},${y1 - k * 4} q5,-2 6,-7`} />)
      }
    }
  }

  const rowEls: ReactElement[] = []
  for (let r = 0; r < rows; r++) {
    const els: ReactElement[] = []
    const first = r * perRow
    const last = Math.min(data.measures.length, first + perRow)
    const rowRight = GUTTER + (last - first) * mW
    // fundo do trecho em loop
    if (loop) for (let mi = Math.max(first, loop[0]); mi <= Math.min(last - 1, loop[1]); mi++)
      els.push(<rect key={`lp${mi}`} className="tab-loop" x={pos(mi).x} y={TOP - 4} width={mW} height={FX + stringsH + 12} />)
    for (let s = 0; s < n; s++) {
      els.push(<line key={`l${s}`} className="tab-line" x1={GUTTER} x2={rowRight} y1={yStr(s)} y2={yStr(s)} />)
      els.push(<text key={`sl${s}`} className="tab-str-label" x={GUTTER / 2} y={yStr(s)}>{noteName(data.tuning[s] + (data.capo || 0))}</text>)
    }
    for (let mi = first; mi < last; mi++) {
      const m = data.measures[mi]
      const x = pos(mi).x
      els.push(<line key={`bar${mi}`} className="tab-bar" x1={x} x2={x} y1={yStr(n - 1)} y2={yStr(0)} />)
      els.push(<text key={`mn${mi}`} className="tab-mnum" x={x + 3} y={TOP - 18} style={{ cursor: 'pointer' }} onClick={e => onMeasure(mi, e.shiftKey)}>{mi + 1}</text>)
      m.chords?.forEach(c => els.push(<text key={`ch${mi}:${c.beat}`} className="tab-chord" x={x + PAD + c.beat * sub * col} y={TOP - 4}>{c.name}</text>))
      els.push(<rect key={`hit${mi}`} className="tab-measure-hit" x={x} y={TOP + FX - STR / 2} width={mW} height={stringsH + STR} onMouseDown={e => handleClick(mi, e)} />)
      for (const e of m.events) for (const nt of e.notes) renderNote(mi, e, nt, els)
      renderRhythm(mi, m.events, els)
    }
    els.push(<line key="end" className="tab-bar" x1={rowRight} x2={rowRight} y1={yStr(n - 1)} y2={yStr(0)} />)
    if (caret && caret.mi >= first && caret.mi < last) {
      const cx = xTick(caret.mi, caret.tick)
      els.push(<rect key="caret" className="tab-caret" x={cx - 10} y={yStr(caret.s) - 8} width={20} height={16} rx={3} pointerEvents="none" />)
    }
    rowEls.push(<svg key={r} data-row={r} width={W} height={rowH}>{els}</svg>)
  }
  return (
    <div ref={host} className="tab-host">
      {/* Um marcador compartilhado por todas as linhas (ids precisam ser únicos no documento). */}
      <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden>
        <defs><marker id="tab-arrow" viewBox="0 0 6 6" refX="3" refY="3" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,6 L3,0 L6,6" fill="#5fb3a6" /></marker></defs>
      </svg>
      {rowEls}
      <div ref={cursor} className="tab-cursor" style={{ height: FX + stringsH + 14 }} />
    </div>
  )
}

export default memo(TabView)
