import { api } from './api'
import type { Instrument, Tab } from './types'

/** Pedido de transcrição: mesma rota usada pelo estúdio, pelo chat e pela importação do YouTube. */
export interface TranscribeRequest {
  source: string            // 'mix' ou uma faixa separada (guitar, bass…)
  instrument: Instrument
  mode: string              // auto | melody | bass
  tuning: string | number[] | null  // nome do preset, notas MIDI das cordas ou null = detectar
  start?: number | null     // trecho opcional (segundos)
  end?: number | null
  sound?: string | null     // timbre de reprodução da tab gerada
  name?: string
  batch?: string            // faixas criadas juntas pela identificação automática
  part?: string             // rótulo da parte (ex.: "Guitarra distorcida")
  kind?: string
  confidence?: number
  replaceTabId?: string     // retranscrição: substitui só os compassos do trecho nessa tab
}

/** Roda o Basic Pitch no navegador sobre o áudio do projeto e cria a tab no servidor. */
export async function transcribeToTab(projectId: string, r: TranscribeRequest, onProgress: (p: number, msg: string) => void,
  onNotes?: (count: number) => void): Promise<{ tab: Tab; notes: number }> {
  const { transcribe } = await import('../audio/transcribe') // carrega o TensorFlow.js só quando necessário
  const notes = await transcribe(api.audioUrl(projectId, r.source), r.instrument, onProgress, { start: r.start, end: r.end })
  if (!notes.length) throw new Error('Nenhuma nota foi reconhecida nesse áudio.')
  onNotes?.(notes.length) // notas prontas; agora vem a digitação no servidor
  const tab = await api.tabFromNotes(projectId, {
    notes: notes.map(n => ({ ...n, start: +n.start.toFixed(4), dur: +n.dur.toFixed(4), amp: +n.amp.toFixed(3) })),
    instrument: r.instrument, mode: r.mode, source: r.source, start: r.start ?? null, end: r.end ?? null,
    tuning: r.tuning, sound: r.sound ?? null, name: r.name,
    batch: r.batch, part: r.part, kind: r.kind, confidence: r.confidence, replace_tab_id: r.replaceTabId,
  })
  return { tab, notes: notes.length }
}
