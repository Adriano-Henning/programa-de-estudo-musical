import * as tf from '@tensorflow/tfjs'
import { addPitchBendsToNoteEvents, BasicPitch, noteFramesToTime, outputToNotesPoly } from '@spotify/basic-pitch'

export interface RawNote { start: number; dur: number; midi: number; amp: number; bends?: number[] }

const SR = 22050
let model: BasicPitch | null = null // carregado uma vez e reaproveitado

/** Limites de frequência por instrumento evitam notas fora da extensão real. */
const RANGES: Record<string, [number, number]> = {
  guitar: [70, 1400], acoustic: [70, 1400], bass: [28, 420],
}

/** Baixa e decodifica o áudio no formato que o modelo espera. */
async function decode(url: string): Promise<AudioBuffer> {
  const r = await fetch(url)
  if (!r.ok) throw new Error('Não foi possível carregar o áudio para transcrição.')
  const bytes = await r.arrayBuffer()
  const tmp = new AudioContext()
  const decoded = await tmp.decodeAudioData(bytes)
  await tmp.close()
  // O Basic Pitch espera mono a 22,05 kHz.
  const off = new OfflineAudioContext(1, Math.ceil(decoded.duration * SR), SR)
  const src = off.createBufferSource()
  src.buffer = decoded
  src.connect(off.destination)
  src.start()
  return off.startRendering()
}

/** Roda o modelo Basic Pitch do Spotify (TensorFlow.js) sobre uma URL de áudio. */
export async function transcribe(url: string, instrument: string, onProgress: (p: number, msg: string) => void): Promise<RawNote[]> {
  onProgress(0.02, 'Carregando áudio')
  const audio = await decode(url)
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
  return notes.map(n => ({ start: n.startTimeSeconds, dur: n.durationSeconds, midi: n.pitchMidi, amp: n.amplitude, bends: n.pitchBends }))
}
