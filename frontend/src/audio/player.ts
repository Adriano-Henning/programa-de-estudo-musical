import { WorkletSynthesizer } from 'spessasynth_lib'
import { totalDuration } from '../lib/tab'
import type { TabData } from '../lib/types'
import { BEND_RANGE, eventsOf, ORDER, perform, type PerfEvent, type Performance } from './perform'
import { StringSynth } from './synth'

/**
 * Transporte do áudio original e da reprodução da tab.
 *
 * Relógio: o tempo da música vem do relógio do AudioContext (preciso por amostra), ancorado no
 * play/seek e corrigido aos poucos em direção ao elemento <audio>, para áudio e tab ficarem
 * travados sem o currentTime impreciso do elemento chegar à tela. Os eventos MIDI vão ao
 * sintetizador só numa janela curta à frente nesse mesmo relógio, e a posição exibida desconta a
 * latência de saída para o cursor bater com o que se ouve.
 */

const LOOKAHEAD = 0.1    // segundos de eventos enfileirados à frente
const TICK_MS = 20       // intervalo do agendador
// Números de controladores MIDI usados.
const CC = { volume: 7, pan: 10, reverb: 91, chorus: 93, soundOff: 120, notesOff: 123 }
/** Faixas tocadas juntas: cada uma usa um bloco de 16 canais (o canal 9 de cada bloco é percussão). */
export const MAX_TRACKS = 4
const CHANNELS = MAX_TRACKS * 16

/** Motor de som: carregando, SoundFont ou sintetizador básico (plano B). */
export type EngineState = 'loading' | 'soundfont' | 'basic'

/** Player único do app: mistura a gravação e a tab no mesmo AudioContext. */
export class Player {
  readonly ctx = new AudioContext({ latencyHint: 'interactive' })
  readonly audio = new Audio()
  private audioGain = this.ctx.createGain()
  private tabGain = this.ctx.createGain()   // volume da tab escolhido pelo usuário
  private fade = this.ctx.createGain()      // rampa anti-clique ao parar/buscar
  private clickGain = this.ctx.createGain() // metrônomo
  private basic = new StringSynth(this.ctx, this.fade)
  private sf: WorkletSynthesizer | null = null
  engine: EngineState = 'loading'
  loadProgress = 0
  private perf: Performance | null = null       // faixa principal (a que está no editor)
  private channels: Performance['channels'] = []
  private main: TabData | null = null
  private extras: TabData[] = []                // outras faixas audíveis junto com a principal
  private events: PerfEvent[] = []
  private ptr = 0           // próximo evento a agendar
  private beatPtr = 0
  private timer: number | null = null
  // Âncora: o tempo da música anchorSong soa no instante anchorCtx do AudioContext.
  private anchorSong = 0
  private anchorCtx = 0
  private pausedAt = 0
  private tabDuration = 0
  private lastSync = 0
  private queuedUntil = 0     // instante (ctx) do último evento entregue ao sintetizador
  private openAt = 0          // instante (ctx) em que o som reabre depois de um corte
  private audioGen = 0        // invalida inícios de áudio agendados e já obsoletos
  private lockPending = false // trava na gravação assim que ela começar a andar de fato
  private prev: { song: number; ctx: number } | null = null  // linha do tempo antes de reiniciar o loop
  private configured = '' // configuração de canais já enviada (evita reenviar)
  hasAudio = false
  playing = false
  rate = 1
  loop: { start: number; end: number } | null = null
  metronome = false
  onStateChange: () => void = () => {}

  // Grafo: <audio> -> audioGain -> saída; sintetizador -> fade -> tabGain -> saída; metrônomo -> clickGain.
  constructor() {
    this.audio.preload = 'auto'
    this.audio.preservesPitch = true
    this.ctx.createMediaElementSource(this.audio).connect(this.audioGain)
    this.audioGain.connect(this.ctx.destination)
    this.fade.connect(this.tabGain)
    this.tabGain.connect(this.ctx.destination)
    this.clickGain.connect(this.ctx.destination)
    this.tabGain.gain.value = 0.8
    this.clickGain.gain.value = 0.5
    this.audio.addEventListener('ended', () => { if (!this.loop && this.time() >= this.tabDuration) this.pause() })
    void this.loadSoundFont()
  }

  /** Carrega a SoundFont GeneralUser GS num sintetizador AudioWorklet; se falhar, usa o sintetizador embutido. */
  private async loadSoundFont() {
    try {
      await this.ctx.audioWorklet.addModule('/synth/spessasynth_processor.min.js')
      const res = await fetch('/synth/GeneralUser.sf2')
      if (!res.ok || !res.body) throw new Error(`SoundFont HTTP ${res.status}`)
      const total = Number(res.headers.get('content-length')) || 0
      const reader = res.body.getReader()
      const parts: Uint8Array[] = []
      let got = 0
      for (;;) { // lê em partes para mostrar o progresso do download
        const { done, value } = await reader.read()
        if (done) break
        parts.push(value); got += value.length
        if (total) { this.loadProgress = got / total; this.onStateChange() }
      }
      const buf = new Uint8Array(got)
      let o = 0
      for (const p of parts) { buf.set(p, o); o += p.length }
      const synth = new WorkletSynthesizer(this.ctx)
      synth.connect(this.fade)
      await synth.isReady
      await synth.soundBankManager.addSoundBank(buf.buffer, 'main')
      // Canais extras para várias faixas; o núcleo confirma cada um de forma assíncrona.
      for (let i = synth.midiChannels.length; i < CHANNELS; i++) synth.addNewChannel()
      for (let w = 0; w < 50 && synth.midiChannels.length < CHANNELS; w++) await new Promise(r => setTimeout(r, 20))
      this.sf = synth
      this.engine = 'soundfont'
      this.configured = ''
      this.configure()
    } catch (e) {
      console.warn('SoundFont indisponível, usando sintetizador básico:', e)
      this.engine = 'basic'
    }
    this.onStateChange()
  }

  /** Troca o áudio (mix ou faixa separada) mantendo a posição. */
  setAudio(url: string | null) {
    const t = this.time()
    if (url) {
      this.hasAudio = true
      if (!this.audio.src.endsWith(url)) {
        this.audio.src = url
        this.audio.currentTime = t
        if (this.playing) { this.cut(); this.reanchor(t); this.startAudio() } // troca de faixa durante a música
      }
    } else {
      this.audio.pause(); this.audio.removeAttribute('src'); this.audio.load()
      this.hasAudio = false
    }
  }

  /** Recalcula a execução quando a tab principal muda. */
  setTab(d: TabData | null) {
    this.main = d
    this.rebuild()
  }

  /** Outras faixas do projeto que tocam junto com a principal (mute/solo do editor). */
  setExtras(ds: TabData[]) {
    this.extras = ds.slice(0, MAX_TRACKS - 1)
    this.rebuild()
  }

  /** Junta as execuções de todas as faixas audíveis num único fluxo de eventos. */
  private rebuild() {
    const tracks = [this.main, ...this.extras].filter((d): d is TabData => !!d)
    const perfs = tracks.map((d, i) => perform(d, i * 16))
    this.perf = perfs[0] ?? null // batidas do metrônomo vêm da primeira faixa audível
    this.channels = perfs.flatMap(p => p.channels)
    this.events = perfs.flatMap(p => eventsOf(p)).sort((a, b) => a.t - b.t || ORDER[a.kind] - ORDER[b.kind])
    this.basic.bass = this.main?.instrument === 'bass'
    this.tabDuration = Math.max(0, ...tracks.map(totalDuration))
    this.configure()
    // Edição durante a reprodução: continua da posição atual já com as notas novas.
    this.resetPointers(this.playing ? this.songAt(this.ctx.currentTime + LOOKAHEAD) : this.pausedAt)
  }

  /** Programa, faixa de bend, pan e efeitos por canal; só reenviados quando o timbre muda. */
  private configure() {
    const sf = this.sf
    if (!sf || !this.channels.length) return
    const key = JSON.stringify(this.channels)
    if (key === this.configured) return
    this.configured = key
    const cc = (ch: number, c: number, v: number) => sf.controllerChange(ch, c as never, v)
    for (const c of this.channels) {
      if (c.ch >= sf.midiChannels.length) continue // canal extra ainda não criado
      sf.programChange(c.ch, c.program)
      cc(c.ch, 101, 0); cc(c.ch, 100, 0); cc(c.ch, 6, BEND_RANGE); cc(c.ch, 38, 0) // RPN 0: faixa do pitch bend
      cc(c.ch, 101, 127); cc(c.ch, 100, 127) // fecha o RPN
      cc(c.ch, CC.volume, 110); cc(c.ch, CC.pan, c.pan); cc(c.ch, CC.reverb, c.reverb); cc(c.ch, CC.chorus, c.chorus)
      sf.pitchWheel(c.ch, 8192)
    }
  }

  setVolumes(audio: number, tab: number) {
    this.audioGain.gain.value = audio
    this.tabGain.gain.value = tab
  }

  /** Velocidade de reprodução (o áudio mantém o tom). */
  setRate(r: number) {
    const t = this.time()
    this.rate = r
    this.audio.playbackRate = r
    this.cut()
    this.reanchor(t)
    if (this.playing) this.startAudio()
  }

  /** Duração total: o maior entre o áudio e a tab. */
  duration() {
    const a = this.hasAudio && Number.isFinite(this.audio.duration) ? this.audio.duration : 0
    return Math.max(a, this.tabDuration)
  }

  // Conversões entre o relógio do AudioContext e o tempo da música, e latência de saída.
  private songAt(ctxT: number) { return this.anchorSong + (ctxT - this.anchorCtx) * this.rate }
  private ctxAt(songT: number) { return this.anchorCtx + (songT - this.anchorSong) / this.rate }
  private latency() { return (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0) }

  /** Posição da música sendo ouvida agora (usada pelo cursor e destaques). */
  time(): number {
    if (!this.playing) return this.pausedAt
    const heard = this.ctx.currentTime - this.latency()
    // Logo após reiniciar o loop, o que se ouve ainda é o fim da volta anterior.
    if (this.prev && heard < this.anchorCtx) return this.prev.song + (heard - this.prev.ctx) * this.rate
    return Math.max(this.anchorSong, this.songAt(heard))
  }

  /** Inicia a reprodução a partir da posição pausada. */
  async play() {
    await this.ctx.resume()
    this.playing = true
    this.reanchor(this.pausedAt)
    this.startAudio()
    this.timer = window.setInterval(() => this.tick(), TICK_MS)
    this.onStateChange()
  }

  /** Inicia a gravação no instante da âncora, para áudio e tab começarem juntos. */
  private startAudio() {
    if (!this.hasAudio) return
    const gen = ++this.audioGen
    this.audio.pause()
    this.audio.currentTime = this.anchorSong
    this.lockPending = true
    const delay = Math.max(0, (this.anchorCtx - this.ctx.currentTime) * 1000)
    window.setTimeout(() => {
      if (gen !== this.audioGen || !this.playing) return
      this.audio.play().catch(() => { /* fonte ainda não pronta; a tab continua tocando */ })
    }, delay)
  }

  /** Pausa guardando a posição ouvida. */
  pause() {
    if (!this.playing) return
    this.pausedAt = this.time()
    this.playing = false
    this.audioGen++
    this.audio.pause()
    this.cut()
    if (this.timer !== null) clearInterval(this.timer)
    this.timer = null
    this.onStateChange()
  }

  /** Pula para o tempo t (segundos). */
  seek(t: number) {
    t = Math.max(0, Math.min(t, this.duration() || t))
    this.pausedAt = t
    this.cut()
    this.reanchor(t)
    if (this.playing) this.startAudio()
    else if (this.hasAudio) this.audio.currentTime = t
  }

  /** Toca uma nota na hora (prévia do editor). */
  preview(midi: number, s = 0) {
    void this.ctx.resume()
    const now = Math.max(this.ctx.currentTime, this.openAt)
    if (this.sf) {
      const ch = Math.min(s, 7)
      this.sf.pitchWheel(ch, 8192, { time: now })
      this.sf.noteOn(ch, midi, 96, { time: now })
      this.sf.noteOff(ch, midi, { time: now + 0.8 })
    } else this.basic.play(midi, now + 0.01, 0.6, {}, 0.5)
  }

  /** O tempo t da música soará no primeiro instante em que o som estiver aberto. */
  private reanchor(t: number) {
    this.anchorSong = t
    this.anchorCtx = Math.max(this.ctx.currentTime + 0.008, this.openAt)
    this.lastSync = this.ctx.currentTime
    this.prev = null
    this.resetPointers(t)
  }

  /**
   * Para tudo sem cliques. Eventos já enfileirados no sintetizador não podem ser retirados, então o
   * som fica mudo até o último deles passar; aí todos os canais são silenciados e resetados.
   */
  private cut() {
    const now = this.ctx.currentTime
    const open = Math.max(now + 0.02, this.queuedUntil + 0.004)
    const g = this.fade.gain
    g.cancelScheduledValues(now)
    g.setValueAtTime(g.value, now)
    g.linearRampToValueAtTime(0, now + 0.012)
    this.basic.stopAll()
    if (this.sf) this.silence(open - 0.003)
    g.setValueAtTime(0, open)
    g.linearRampToValueAtTime(1, open + 0.008)
    this.openAt = open
  }

  /** Silencia todos os canais (exceto percussão) e centraliza o pitch bend. */
  private silence(at: number, hard = true) {
    const sf = this.sf!
    for (let ch = 0; ch < Math.min(CHANNELS, sf.midiChannels.length); ch++) {
      if (ch % 16 === 9) continue
      sf.controllerChange(ch, (hard ? CC.soundOff : CC.notesOff) as never, 0, { time: at })
      sf.pitchWheel(ch, 8192, { time: at + 0.001 })
    }
  }

  /** Reposiciona os ponteiros de eventos e batidas no tempo t (busca binária). */
  private resetPointers(t: number) {
    const lo = (arr: { t: number }[]) => {
      let a = 0, b = arr.length
      while (a < b) { const m = (a + b) >> 1; if (arr[m].t < t - 0.002) a = m + 1; else b = m }
      return a
    }
    this.ptr = lo(this.events)
    this.beatPtr = lo(this.perf?.beats ?? [])
  }

  /** Corrige o relógio em direção ao elemento de mídia para áudio e tab nunca se separarem. */
  private follow(nowCtx: number) {
    if (!this.hasAudio || this.audio.paused || this.audio.seeking) return
    if (this.lockPending) {
      // A latência de início da mídia varia (a frio, ~100 ms): trava só quando já estiver tocando.
      if (this.audio.currentTime < this.anchorSong + 0.08 * this.rate) return
      this.lockPending = false
      const err = this.audio.currentTime - this.songAt(nowCtx)
      if (Math.abs(err) < 0.3) this.anchorSong += err
      this.lastSync = nowCtx
      return
    }
    if (nowCtx - this.lastSync < 0.2) return
    this.lastSync = nowCtx
    const err = this.audio.currentTime - this.songAt(nowCtx)
    if (Math.abs(err) > 0.25) { this.anchorSong += err; return }   // salto grande: trava de novo
    if (Math.abs(err) > 0.002) this.anchorSong += err * 0.5        // desvio pequeno: corrige aos poucos
  }

  /** Laço do agendador (a cada TICK_MS): sincroniza, agenda eventos e trata fim e loop. */
  private tick() {
    const nowCtx = this.ctx.currentTime
    this.follow(nowCtx)
    const now = this.songAt(nowCtx)
    const dur = this.duration()
    if (!this.loop && dur && now >= dur + 0.3) { this.pause(); this.seek(0); this.onStateChange(); return }
    this.schedule(now, nowCtx)
    // O fim do loop caiu na janela: agenda até ele e continua do início do loop
    // na mesma linha do tempo, para a volta não ter emenda.
    const loop = this.loop
    if (loop && loop.end > loop.start && this.songAt(nowCtx + LOOKAHEAD) >= loop.end) {
      if (this.sf) this.silence(Math.max(nowCtx, this.ctxAt(loop.end)) - 0.002, false)
      this.jumpLoop(nowCtx)
      this.schedule(this.songAt(nowCtx), nowCtx)
    }
  }

  /** Entrega ao sintetizador os eventos e cliques de metrônomo até o horizonte. */
  private schedule(now: number, nowCtx: number) {
    const horizon = this.songAt(nowCtx + LOOKAHEAD)
    const limit = this.loop && this.loop.end > this.anchorSong ? Math.min(horizon, this.loop.end) : horizon
    while (this.ptr < this.events.length && this.events[this.ptr].t < limit) this.emit(this.events[this.ptr++], now, nowCtx)
    const beats = this.perf?.beats ?? []
    while (this.beatPtr < beats.length && beats[this.beatPtr].t < limit) {
      const b = beats[this.beatPtr++]
      if (this.metronome && b.t >= now - 0.03) this.click(Math.max(nowCtx, this.ctxAt(b.t)), b.down)
    }
  }

  private emit(e: PerfEvent, now: number, nowCtx: number) {
    if (e.kind === 'on' && e.t < now - 0.03) return // atrasada demais para soar certo: pula
    const when = Math.max(nowCtx, this.ctxAt(e.t))
    this.queuedUntil = Math.max(this.queuedUntil, when)
    if (!this.sf) { // sintetizador básico: toca a nota inteira de uma vez
      if (e.kind !== 'on') return
      const n = e.note
      const slideTo = n.fx.sl && n.pitch.length ? n.midi + n.pitch[n.pitch.length - 1].semis : undefined
      this.basic.play(n.midi, when, (n.end - n.t) / this.rate, n.fx, 0.5 * (n.vel / 100), slideTo)
      return
    }
    if (e.kind === 'on') this.sf.noteOn(e.ch, e.midi, e.value, { time: when })
    else if (e.kind === 'off') this.sf.noteOff(e.ch, e.midi, { time: when })
    else this.sf.pitchWheel(e.ch, e.value, { time: when })
  }

  /** Reinício do loop: o início é ancorado exatamente onde o fim cai. */
  private jumpLoop(nowCtx: number) {
    const { start, end } = this.loop!
    const at = Math.max(nowCtx, this.ctxAt(end))
    this.prev = { song: this.anchorSong, ctx: this.anchorCtx }
    this.anchorCtx = at
    this.anchorSong = start
    this.resetPointers(start)
    if (this.hasAudio) {
      const delay = Math.max(0, (at - this.ctx.currentTime) * 1000)
      window.setTimeout(() => { if (this.playing) this.audio.currentTime = this.songAt(this.ctx.currentTime) }, delay)
    }
    this.lastSync = at + 0.3 // dá tempo do elemento se acomodar após o salto
  }

  /** Clique do metrônomo (mais agudo no tempo 1). */
  private click(when: number, down: boolean) {
    const o = this.ctx.createOscillator()
    const g = this.ctx.createGain()
    o.type = 'triangle'
    o.frequency.value = down ? 1760 : 1320
    g.gain.setValueAtTime(0.0001, when)
    g.gain.exponentialRampToValueAtTime(down ? 0.7 : 0.45, when + 0.002)
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.045)
    o.connect(g); g.connect(this.clickGain)
    o.start(when); o.stop(when + 0.05)
  }
}

let shared: Player | null = null
/** Um único AudioContext para o app inteiro. */
export function getPlayer() {
  if (!shared) {
    shared = new Player()
    if (import.meta.env.DEV) (window as unknown as { __player: Player }).__player = shared // inspeção em desenvolvimento
  }
  return shared
}
