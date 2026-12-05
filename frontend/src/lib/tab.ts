import type { Instrument, TabData } from './types'

// Utilitários de tempo, nomes de notas e formatação para tabs.
export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
export const noteName = (m: number) => NOTE_NAMES[((m % 12) + 12) % 12]
export const midiName = (m: number) => `${noteName(m)}${Math.floor(m / 12) - 1}`
export const INSTRUMENT_LABEL: Record<Instrument, string> = { guitar: 'Guitarra', acoustic: 'Violão', bass: 'Baixo' }

/** Ticks por compasso e altura MIDI de uma corda/casa. */
export const ticksPerMeasure = (d: TabData) => d.timeSig[0] * d.subdivision
export const noteMidi = (d: TabData, s: number, f: number) => d.tuning[s] + (d.capo || 0) + f

/** Segundos em (compasso, tick). Usa as batidas detectadas quando a tab está sincronizada ao áudio. */
export function timeAt(d: TabData, mi: number, tick: number): number {
  const sub = d.subdivision
  const bpm = d.timeSig[0]
  const m = d.measures[Math.min(mi, d.measures.length - 1)]
  if (mi >= d.measures.length) { // além do fim: extrapola no tempo da tab
    const last = d.measures.length - 1
    return timeAt(d, last, ticksPerMeasure(d)) + (mi - last - 1) * measureLen(d, last) + (tick / sub) * (60 / d.tempo)
  }
  if (m?.beatTimes) { // interpola entre as batidas do compasso
    const beat = tick / sub
    const i = Math.min(Math.floor(beat), bpm - 1)
    const bt = m.beatTimes
    return bt[i] + (bt[i + 1] - bt[i]) * (beat - i)
  }
  return (mi * bpm + tick / sub) * (60 / d.tempo)
}

/** Duração do compasso em segundos. */
export function measureLen(d: TabData, mi: number) {
  return timeAt(d, mi, ticksPerMeasure(d)) - timeAt(d, mi, 0)
}

/** Inverso de timeAt: segundos da música -> índice do compasso e tick fracionário. */
export function locate(d: TabData, t: number): { mi: number; tick: number } {
  const n = d.measures.length
  let lo = 0, hi = n - 1 // busca binária pelo compasso
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (timeAt(d, mid, 0) <= t) lo = mid; else hi = mid - 1
  }
  const T = ticksPerMeasure(d)
  const sub = d.subdivision
  const m = d.measures[lo]
  let tick: number
  if (m.beatTimes) {
    const bt = m.beatTimes
    let i = 0
    while (i < bt.length - 2 && bt[i + 1] <= t) i++
    tick = (i + (t - bt[i]) / (bt[i + 1] - bt[i])) * sub
  } else {
    tick = ((t - timeAt(d, lo, 0)) / (60 / d.tempo)) * sub
  }
  return { mi: lo, tick: Math.max(0, Math.min(T, tick)) }
}

export function totalDuration(d: TabData) {
  return timeAt(d, d.measures.length - 1, ticksPerMeasure(d))
}

/** Cópia profunda para edição sem mutar o estado. */
export function cloneTab(d: TabData): TabData { return JSON.parse(JSON.stringify(d)) }

export const fmtTime = (s: number) => {
  s = Math.max(0, s)
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
}

export const fmtDate = (ts: number) => new Date(ts * 1000).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' })
