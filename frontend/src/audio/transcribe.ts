import * as tf from '@tensorflow/tfjs'
import { addPitchBendsToNoteEvents, BasicPitch, noteFramesToTime, outputToNotesPoly } from '@spotify/basic-pitch'

export interface RawNote { start: number; dur: number; midi: number; amp: number; bends?: number[] }

const SR = 22050
let model: BasicPitch | null = null // carregado uma vez e reaproveitado

/** Limites de frequência por instrumento evitam notas fora da extensão real. */
const RANGES: Record<string, [number, number]> = {
  guitar: [70, 1400], acoustic: [70, 1400], bass: [28, 420],
}

/** Baixa e decodifica o áudio no formato que o modelo espera (só o trecho pedido, se houver). */
async function decode(url: string, start = 0, end: number | null = null): Promise<AudioBuffer> {
  const r = await fetch(url)
  if (!r.ok) throw new Error('Não foi possível carregar o áudio para transcrição.')
  const bytes = await r.arrayBuffer()
  const tmp = new AudioContext()
  const decoded = await tmp.decodeAudioData(bytes)
  await tmp.close()
  // O Basic Pitch espera mono a 22,05 kHz; o recorte evita processar o resto da música.
  const a = Math.max(0, Math.min(start, decoded.duration))
  const b = end == null ? decoded.duration : Math.max(a + 0.5, Math.min(end, decoded.duration))
  const off = new OfflineAudioContext(1, Math.ceil((b - a) * SR), SR)
  const src = off.createBufferSource()
  src.buffer = decoded
  src.connect(off.destination)
  src.start(0, a, b - a)
  return off.startRendering()
}

/** Roda o modelo Basic Pitch do Spotify (TensorFlow.js) sobre uma URL de áudio. */
export async function transcribe(url: string, instrument: string, onProgress: (p: number, msg: string) => void,
  range: { start?: number | null; end?: number | null } = {}): Promise<RawNote[]> {
  onProgress(0.02, 'Carregando áudio')
  const offset = Math.max(0, range.start ?? 0)
  const audio = await decode(url, offset, range.end ?? null)
  onProgress(0.08, 'Carregando modelo Basic Pitch')
  await tf.ready()
  if (!model) model = new BasicPitch('/basic-pitch/model.json')
  const frames: number[][] = [], onsets: number[][] = [], contours: number[][] = []
  await model.evaluateModel(
    audio,
    (f, o, c) => { frames.push(...f); onsets.push(...o); contours.push(...c) },
    p => onProgress(0.1 + p * 0.85, `Reconhecendo notas (${Math.round(p * 100)}%)`),
  )
  onProgress(0.96, 'Convertendo em notas')
  const [minF, maxF] = RANGES[instrument] ?? RANGES.guitar
  // Limiares de ataque/nota, duração mínima e faixa de frequência do instrumento.
  const events = outputToNotesPoly(frames, onsets, 0.5, 0.3, 11, true, maxF, minF, true)
  const notes = noteFramesToTime(addPitchBendsToNoteEvents(contours, events))
  // Tempos voltam para a linha do tempo da música inteira.
  return notes.map(n => ({ start: n.startTimeSeconds + offset, dur: n.durationSeconds, midi: n.pitchMidi, amp: n.amplitude, bends: n.pitchBends }))
}
