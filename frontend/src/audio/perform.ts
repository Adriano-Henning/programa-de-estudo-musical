import { noteMidi, ticksPerMeasure, timeAt } from '../lib/tab'
import type { Fx, TabData } from '../lib/types'
import { soundFor, type Sound } from './sounds'

/**
 * Transforma a tab numa execução expressiva: um canal MIDI por corda (bends não afetam as outras),
 * dinâmica pela posição no compasso e pelas articulações, legato em hammer-on/pull-off/slide e
 * curvas de pitch bend para bends, slides e vibrato.
 * Usada pelo player e pela exportação MIDI, para os dois soarem iguais.
 */

export interface PitchPoint { t: number; semis: number }
export interface PerfNote {
  t: number; end: number          // segundos da música
  midi: number; vel: number; ch: number
  pitch: PitchPoint[]             // automação de pitch bend (semitons); vazio = nota reta
  fx: Fx; mi: number; tick: number; s: number
}
export interface Performance { notes: PerfNote[]; sound: Sound; channels: ChannelSetup[]; beats: { t: number; down: boolean }[] }
export interface ChannelSetup { ch: number; program: number; pan: number; reverb: number; chorus: number }

export const BEND_RANGE = 12          // semitons, definido via RPN 0 para caber slides
const NORMAL_CH = [0, 1, 2, 3, 4, 5, 6, 7]
// Canais separados para notas abafadas (timbre próprio).
const MUTED_CH = [10, 11, 12, 13, 14, 15, 15, 15]
const HARM_CH = 8                     // o canal 9 é reservado à percussão (metrônomo)

// Intervalo (semitons acima da corda solta) do harmônico natural em cada casa.
const HARMONIC: Record<number, number> = { 12: 12, 7: 19, 19: 19, 5: 24, 24: 24, 4: 28, 9: 28, 16: 28, 3: 31 }

/** Dinâmica: tempo forte mais alto; legato, ghost e abafadas mais baixos; acento mais alto. */
function velocityFor(tick: number, sub: number, fx: Fx): number {
  let v = tick === 0 ? 100 : tick % sub === 0 ? 92 : tick % 2 === 0 ? 86 : 80
  if (fx.h || fx.p) v *= 0.62
  if (fx.acc) v += 22
  if (fx.gh) v = 42
  if (fx.x) v = 72
  if (fx.pm) v *= 0.92
  return Math.max(1, Math.min(127, Math.round(v)))
}

/** Pontos de pitch de `from` a `to` entre t0 e t1 (curve 1 = ease-out, usado nos bends). */
function ramp(from: number, to: number, t0: number, t1: number, steps: number, curve = 0.5): PitchPoint[] {
  const out: PitchPoint[] = []
  for (let i = 1; i <= steps; i++) {
    const x = i / steps
    const k = curve === 0.5 ? x : 1 - (1 - x) ** 2 // ease-out nos bends
    out.push({ t: t0 + (t1 - t0) * x, semis: from + (to - from) * k })
  }
  return out
}

/** Gera notas, canais e batidas de toda a tab. chBase desloca os canais (uma faixa por bloco de 16). */
export function perform(d: TabData, chBase = 0): Performance {
  const sound = soundFor(d.sound, d.instrument)
  const sub = d.subdivision
  const T = ticksPerMeasure(d)
  const raw: PerfNote[] = []

  d.measures.forEach((m, mi) => {
    for (const e of m.events) {
      const t0 = timeAt(d, mi, e.tick)
      const t1 = timeAt(d, mi, Math.min(T, e.tick + e.dur))
      // Acordes são palhetados da corda grave para a aguda, como uma palhetada real.
      const sorted = [...e.notes].sort((a, b) => a.s - b.s)
      const strum = sorted.length >= 3 ? sound.strum : 0
      sorted.forEach((n, i) => {
        const fx = n.fx || {}
        let midi = noteMidi(d, n.s, n.f)
        let ch = NORMAL_CH[n.s] ?? 0
        if (fx.harm) { midi += HARMONIC[n.f] ?? 12; midi -= n.f; ch = HARM_CH }
        else if (fx.pm || fx.x) ch = MUTED_CH[n.s] ?? 15
        raw.push({ t: t0 + i * strum, end: t1, midi, vel: velocityFor(e.tick, sub, fx), ch: ch + chBase, pitch: [], fx, mi, tick: e.tick, s: n.s })
      })
    }
  })
  raw.sort((a, b) => a.t - b.t || a.s - b.s)

  // Articulação por corda.
  const byString = new Map<number, PerfNote[]>()
  for (const n of raw) byString.set(n.s, [...(byString.get(n.s) ?? []), n])
  for (const list of byString.values()) {
    list.forEach((n, i) => {
      const next = list[i + 1]
      const len = n.end - n.t
      if (n.fx.lr) n.end = next ? next.t : n.t + 3
      if (n.fx.x) n.end = n.t + 0.06
      else if (n.fx.pm) n.end = Math.min(n.end, n.t + 0.3)
      // Hammer-on/pull-off: sobrepõe um pouco para o legato não ter falha. Slide: o deslize entrega
      // à próxima nota no ataque dela. Fora isso, a corda para quando é tocada de novo.
      if (next) n.end = next.fx.h || next.fx.p ? next.t + 0.012 : n.fx.sl ? next.t - 0.003 : Math.min(n.end, next.t - 0.004)
      n.end = Math.max(n.end, n.t + 0.04)

      let settled = n.t
      if (n.fx.b) {
        const up = Math.min(0.14, len * 0.4)
        settled = n.t + 0.02 + up
        n.pitch.push({ t: n.t, semis: 0 }, ...ramp(0, n.fx.b, n.t + 0.02, settled, 8, 1))
      }
      if (n.fx.sl && next) {
        const start = n.t + (next.t - n.t) * 0.55
        n.pitch.push(...ramp(n.pitch.at(-1)?.semis ?? 0, next.midi - n.midi, start, next.t - 0.005, 10))
        next.vel = Math.round(next.vel * 0.6) // a chegada do slide quase não é palhetada
      }
      if (n.fx.v) {
        const base = n.fx.b ?? 0
        const start = Math.max(settled + 0.03, n.t + Math.min(0.15, len * 0.3)) // depois que o bend chega à nota
        for (let t = start; t < n.end - 0.02; t += 0.02) {
          const depth = Math.min(1, (t - start) / 0.15) * 0.28 // vibrato entra aos poucos
          n.pitch.push({ t, semis: base + depth * Math.sin(2 * Math.PI * 5.6 * (t - start)) })
        }
      }
      n.pitch.sort((a, b) => a.t - b.t)
    })
  }

  const channels: ChannelSetup[] = []
  const strings = d.tuning.length
  for (let s = 0; s < strings; s++) {
    const pan = 64 + Math.round((s - (strings - 1) / 2) * 4) // leve abertura estéreo
    channels.push({ ch: NORMAL_CH[s] + chBase, program: sound.program, pan, reverb: sound.reverb, chorus: sound.chorus })
    channels.push({ ch: MUTED_CH[s] + chBase, program: sound.pmProgram, pan, reverb: sound.reverb, chorus: 0 })
  }
  channels.push({ ch: HARM_CH + chBase, program: sound.harmProgram, pan: 64, reverb: sound.reverb + 10, chorus: 0 })

  const beats: { t: number; down: boolean }[] = []
  d.measures.forEach((_, mi) => { for (let b = 0; b < d.timeSig[0]; b++) beats.push({ t: timeAt(d, mi, b * sub), down: b === 0 }) })
  return { notes: raw, sound, channels: dedupe(channels), beats }
}

/** Remove canais repetidos (ex.: cordas que dividem o canal 15). */
function dedupe(c: ChannelSetup[]) {
  const seen = new Set<number>()
  return c.filter(x => (seen.has(x.ch) ? false : (seen.add(x.ch), true)))
}

/** A execução como fluxo de eventos MIDI ordenado por tempo (segundos da música). */
export interface PerfEvent { t: number; ch: number; kind: 'off' | 'pw' | 'on'; midi: number; value: number; note: PerfNote }
export const ORDER = { off: 0, pw: 1, on: 2 } // no mesmo instante: solta, ajusta o pitch, depois toca

export function eventsOf(p: Performance): PerfEvent[] {
  const out: PerfEvent[] = []
  for (const n of p.notes) {
    // Cada nota define seu pitch inicial logo antes de soar, para um bend anterior não vazar.
    const first = n.pitch[0]?.t === n.t ? n.pitch[0].semis : 0
    out.push({ t: n.t - 0.001, ch: n.ch, kind: 'pw', midi: n.midi, value: wheel(first), note: n })
    out.push({ t: n.t, ch: n.ch, kind: 'on', midi: n.midi, value: n.vel, note: n })
    for (const pt of n.pitch) if (pt.t > n.t && pt.t < n.end) out.push({ t: pt.t, ch: n.ch, kind: 'pw', midi: n.midi, value: wheel(pt.semis), note: n })
    out.push({ t: n.end, ch: n.ch, kind: 'off', midi: n.midi, value: 0, note: n })
  }
  return out.sort((a, b) => a.t - b.t || ORDER[a.kind] - ORDER[b.kind])
}

/** Semitons -> valor do pitch wheel (0–16383, centro 8192). */
export const wheel =(semis: number) => Math.max(0, Math.min(16383, Math.round(8192 + (semis / BEND_RANGE) * 8192)))
