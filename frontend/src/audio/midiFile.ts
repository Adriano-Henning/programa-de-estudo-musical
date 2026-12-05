import type { TabData } from '../lib/types'
import { BEND_RANGE, eventsOf, perform } from './perform'

/**
 * Exportação Standard MIDI File a partir da mesma execução do player (dinâmica, bends, slides,
 * vibrato, canal por corda). O mapa de andamento segue a grade de batidas, então os compassos
 * batem em qualquer DAW mesmo quando a tab segue uma gravação com andamento variável.
 */

const PPQ = 480 // ticks por semínima

/** Inteiro em quantidade de tamanho variável (formato MIDI). */
function vlq(n: number): number[] {
  const out = [n & 0x7f]
  while ((n >>= 7)) out.unshift((n & 0x7f) | 0x80)
  return out
}

/** Monta um chunk MTrk com tempos delta. */
function track(events: { tick: number; bytes: number[] }[]): number[] {
  events.sort((a, b) => a.tick - b.tick)
  const body: number[] = []
  let last = 0
  for (const e of events) { body.push(...vlq(Math.max(0, e.tick - last)), ...e.bytes); last = Math.max(last, e.tick) }
  body.push(0, 0xff, 0x2f, 0)
  const len = body.length
  return [0x4d, 0x54, 0x72, 0x6b, (len >>> 24) & 255, (len >>> 16) & 255, (len >>> 8) & 255, len & 255, ...body]
}

export function tabToMidi(d: TabData, name: string): Blob {
  const perf = perform(d)
  const beats = perf.beats.map(b => b.t)
  const step = beats.length > 1 ? beats[beats.length - 1] - beats[beats.length - 2] : 60 / d.tempo
  // Segundos -> ticks interpolando dentro da grade de batidas.
  const toTick = (t: number) => {
    if (!beats.length || t <= beats[0]) return Math.max(0, Math.round(((t - (beats[0] ?? 0)) / step) * PPQ))
    let lo = 0, hi = beats.length - 1
    if (t >= beats[hi]) return Math.round((hi + (t - beats[hi]) / step) * PPQ)
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (beats[m] <= t) lo = m; else hi = m }
    return Math.round((lo + (t - beats[lo]) / (beats[lo + 1] - beats[lo])) * PPQ)
  }

  const meta: { tick: number; bytes: number[] }[] = []
  const title = [...new TextEncoder().encode(name)].slice(0, 120)
  meta.push({ tick: 0, bytes: [0xff, 0x03, ...vlq(title.length), ...title] })
  const den = Math.log2(d.timeSig[1]) | 0
  meta.push({ tick: 0, bytes: [0xff, 0x58, 4, d.timeSig[0], den, 24, 8] })
  let lastUs = -1
  beats.forEach((b, i) => {
    const len = i + 1 < beats.length ? beats[i + 1] - b : step
    const us = Math.round(len * 1e6)
    if (Math.abs(us - lastUs) < 500) return // ignora oscilações de andamento abaixo de 0,5 ms
    lastUs = us
    meta.push({ tick: i * PPQ, bytes: [0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255] })
  })
  if (!beats.length) { const us = Math.round(6e7 / d.tempo); meta.push({ tick: 0, bytes: [0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255] }) }

  const notes: { tick: number; bytes: number[] }[] = []
  // Configuração de cada canal: programa, faixa de bend (RPN 0), volume, pan, reverb, chorus.
  for (const c of perf.channels) {
    const ch = c.ch
    notes.push({ tick: 0, bytes: [0xc0 | ch, c.program] })
    for (const [cc, v] of [[101, 0], [100, 0], [6, BEND_RANGE], [38, 0], [101, 127], [100, 127], [7, 110], [10, c.pan], [91, c.reverb], [93, c.chorus]])
      notes.push({ tick: 0, bytes: [0xb0 | ch, cc, v] })
  }
  for (const e of eventsOf(perf)) {
    const tick = toTick(e.t) + 1 // depois da configuração no tick 0
    if (e.kind === 'on') notes.push({ tick, bytes: [0x90 | e.ch, e.midi, e.value] })
    else if (e.kind === 'off') notes.push({ tick, bytes: [0x80 | e.ch, e.midi, 0] })
    else notes.push({ tick, bytes: [0xe0 | e.ch, e.value & 0x7f, (e.value >> 7) & 0x7f] })
  }

  const header = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 2, (PPQ >> 8) & 255, PPQ & 255]
  return new Blob([new Uint8Array([...header, ...track(meta), ...track(notes)])], { type: 'audio/midi' })
}

/** Gera o .mid e dispara o download no navegador. */
export function downloadMidi(d: TabData, name: string) {
  const url = URL.createObjectURL(tabToMidi(d, name))
  const a = document.createElement('a')
  a.href = url
  a.download = `${name.replace(/[\\/:*?"<>|]+/g, '_')}.mid`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
