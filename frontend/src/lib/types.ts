// Tipos compartilhados com o backend (mesmo formato do JSON da API).
export type Instrument = 'guitar' | 'acoustic' | 'bass'

/** Efeitos da nota: h hammer-on, p pull-off, sl slide, b bend (semitons), v vibrato,
 *  pm palm mute, x nota abafada, harm harmônico, lr let ring, acc acento, gh ghost note. */
export interface Fx {
  h?: boolean; p?: boolean; sl?: 'up' | 'down'; b?: number; v?: boolean
  pm?: boolean; x?: boolean; harm?: boolean; lr?: boolean; acc?: boolean; gh?: boolean
}
export interface TabNote { s: number; f: number; fx: Fx }  // s = corda (0 = mais grave), f = casa
export interface TabEvent { tick: number; dur: number; notes: TabNote[] }  // posição e duração em ticks
export interface ChordMark { beat: number; name: string }
// beatTimes: tempos (s) das batidas quando a tab está sincronizada ao áudio.
export interface Measure { beatTimes: number[] | null; chords: ChordMark[]; events: TabEvent[] }
export interface TabData {
  instrument: Instrument
  tuning: number[]
  capo: number
  tempo: number
  timeSig: [number, number]
  subdivision: number
  measures: Measure[]
  sound?: string   // timbre de reprodução (ver audio/sounds.ts)
  source?: {
    type: string; model?: string; stem?: string; mode?: string; tuning_reason?: string; notes_detected?: number; start?: number | null; end?: number | null
    batch?: string; part?: string; kind?: string; confidence?: number   // faixa criada pela identificação automática
    retranscribed?: [number, number | null][]                         // trechos transcritos novamente
  }
}
export interface TabRef { id: string; name: string; instrument: Instrument; favorite: boolean; updated: number; created?: number; project_id?: string; project?: string; artist?: string; folder_id?: string; source?: ProjectSource | null }
export interface Tab extends TabRef { data: TabData; versions?: number }

export interface Analysis {
  duration: number; bpm: number; beats: number[]; measures: number[][]
  key: string; key_confidence: number; tuning_cents: number
  chords: { time: number; end: number; name: string }[]
  waveform: number[]
}
export interface Stem { label: string; file: string; level_db: number; activity: number; present: boolean }
export interface Job { id: string; kind: string; status: 'queued' | 'running' | 'done' | 'error'; progress: number; message: string; error: string | null; result?: unknown }
/** Instrumento identificado num trecho (resultado de /detect). */
export interface DetectedPart {
  stem: string; label: string; instrument: Instrument; sound: string; kind: string; mode: string
  transcribe: boolean; confidence: number; note: string; level_db: number; activity: number
}
export interface Detection { parts: DetectedPart[]; separated: boolean; start: number | null; end: number | null; reason: string }
export interface Project {
  id: string; name: string; artist: string; folder_id: string | null
  audio_file: string | null; audio_name: string | null
  analysis: Analysis | null
  stems: { model: string; stems: Record<string, Stem>; covered?: [number, number][]; detection?: Detection } | null
  source?: ProjectSource | null
  favorite: boolean; created: number; updated: number
  tabs: TabRef[]; jobs: Job[]
  chats?: { id: string; title: string; updated: number }[]
}
/** Origem de um projeto importado do YouTube (só metadados; o áudio vem de um arquivo do usuário). */
export interface ProjectSource {
  type: 'youtube'; video_id: string; url: string; thumbnail: string
  video_title?: string; channel?: string; channel_url?: string; duration?: number | null
  settings?: Record<string, unknown>
}
export interface Folder { id: string; name: string; projects?: number }
/** Ação pedida pelo assistente que o frontend executa (abrir tab, transcrever…). */
export interface ChatAction {
  type: 'tab_updated' | 'open_tab' | 'transcribe' | 'separate' | 'search_results'
  tab_id?: string; label?: string
  source?: string; instrument?: Instrument; mode?: string; start?: number | null; end?: number | null; tuning_preset?: string | null; sound?: string | null
  job?: Job; error?: string; query?: { title: string; artist: string }
}
export interface ChatMsg { role: 'user' | 'assistant' | 'system'; text: string; tools?: { tool: string; ok: boolean; error?: string }[] }
