import type { Fx } from '../lib/types'

/** Sintetizador de corda dedilhada (Karplus-Strong; um buffer por nota, gerado uma vez). */
export class StringSynth {
  private ctx: AudioContext
  private out: AudioNode
  private cache = new Map<string, AudioBuffer>()
  private voices = new Set<AudioBufferSourceNode>()
  bass = false

  constructor(ctx: AudioContext, out: AudioNode) { this.ctx = ctx; this.out = out }

  /** Buffer da nota, com cache. */
  private buffer(midi: number, muted: boolean): AudioBuffer {
    const key = `${midi}:${muted}:${this.bass}`
    const hit = this.cache.get(key)
    if (hit) return hit
    const sr = this.ctx.sampleRate
    const len = Math.floor(sr * (muted ? 0.35 : 2.6))
    const buf = this.ctx.createBuffer(1, len, sr)
    const data = buf.getChannelData(0)
    const freq = 440 * 2 ** ((midi - 69) / 12)
    const period = Math.max(2, Math.round(sr / freq))
    const ring = new Float32Array(period)
    for (let i = 0; i < period; i++) ring[i] = Math.random() * 2 - 1 // ruído inicial = ataque da corda
    // Filtro de posição da palheta suaviza o ataque.
    for (let i = 1; i < period; i++) ring[i] = 0.6 * ring[i] + 0.4 * ring[i - 1]
    // Notas abafadas morrem rápido; graves sustentam mais.
    const decay = muted ? 0.97 : this.bass ? 0.9985 : 0.996 - Math.max(0, midi - 64) * 0.0002
    let idx = 0
    for (let i = 0; i < len; i++) {
      const a = ring[idx], b = ring[(idx + 1) % period]
      data[i] = a
      ring[idx] = decay * 0.5 * (a + b)
      idx = (idx + 1) % period
    }
    this.cache.set(key, buf)
    return buf
  }

  /** Toca uma nota no tempo `when` do contexto por `dur` segundos (já ajustados à velocidade). */
  play(midi: number, when: number, dur: number, fx: Fx, gain = 0.55, next?: number) {
    const ctx = this.ctx
    const src = ctx.createBufferSource()
    const muted = !!(fx.x || fx.pm)
    src.buffer = this.buffer(fx.x ? midi : midi, muted)
    const g = ctx.createGain()
    const lvl = gain * (fx.h || fx.p ? 0.65 : 1) * (fx.x ? 0.6 : 1)
    g.gain.setValueAtTime(lvl, when)
    const end = when + (fx.lr ? Math.max(dur, 1.5) : dur)
    g.gain.setValueAtTime(lvl, end)
    g.gain.exponentialRampToValueAtTime(0.0001, end + 0.08)
    let node: AudioNode = src
    if (fx.pm) {
      const lp = ctx.createBiquadFilter()
      lp.type = 'lowpass'; lp.frequency.value = 900
      src.connect(lp); node = lp
    }
    if (fx.harm) {
      src.playbackRate.value = 2 ** (12 / 12) // harmônico natural aproximado como oitava
    }
    if (fx.b) { // bend: sobe a afinação no início da nota
      const up = Math.min(dur * 0.5, 0.15)
      src.detune.setValueAtTime(0, when)
      src.detune.linearRampToValueAtTime(fx.b * 100, when + up)
    }
    if (fx.sl && next !== undefined) { // slide até a próxima nota
      src.detune.setValueAtTime(0, Math.max(when, end - 0.12))
      src.detune.linearRampToValueAtTime((next - midi) * 100, end)
    }
    if (fx.v) { // vibrato via LFO no detune
      const lfo = ctx.createOscillator()
      const depth = ctx.createGain()
      lfo.frequency.value = 5.5; depth.gain.value = 35
      lfo.connect(depth); depth.connect(src.detune)
      lfo.start(when); lfo.stop(end + 0.1)
    }
    node.connect(g); g.connect(this.out)
    src.start(when); src.stop(end + 0.1)
    this.voices.add(src)
    src.onended = () => this.voices.delete(src)
  }

  /** Silencia todas as vozes ativas. */
  stopAll() {
    for (const v of this.voices) { try { v.stop() } catch { /* já parada */ } }
    this.voices.clear()
  }
}
