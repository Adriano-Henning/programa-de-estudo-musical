import { Headphones, Volume2, VolumeX } from 'lucide-react'
import { MAX_TRACKS } from '../audio/player'
import { INSTRUMENT_LABEL } from '../lib/tab'
import type { Tab } from '../lib/types'

interface Props {
  tracks: Tab[]                 // tabs do projeto, na ordem das faixas
  current: string | null        // faixa aberta no editor
  audible: Set<string>          // faixas que soam na reprodução
  onSelect: (id: string) => void
  onToggle: (id: string) => void
  onSolo: (id: string) => void
}

/** Rótulo curto da faixa: a parte identificada pela IA ou o nome da tab. */
export const trackLabel = (t: Tab) => t.data.source?.part ?? t.name

/** Faixas do projeto: escolher qual editar, ligar/desligar o som de cada uma ou deixar só uma (solo). */
export default function TrackList({ tracks, current, audible, onSelect, onToggle, onSolo }: Props) {
  if (tracks.length < 2) return null
  const full = audible.size >= MAX_TRACKS
  return (
    <div className="tracks" role="list" aria-label="Faixas">
      {tracks.map((t, i) => {
        const on = audible.has(t.id)
        const conf = t.data.source?.confidence
        return (
          <div key={t.id} role="listitem" className={`track ${t.id === current ? 'cur' : ''} ${on ? '' : 'muted-t'}`}>
            <button className="track-name" onClick={() => onSelect(t.id)} title={`Editar: ${t.name}`} aria-current={t.id === current}>
              <span className="track-n">{i + 1}</span>
              <span className="t">{trackLabel(t)}</span>
              <span className="track-i">{INSTRUMENT_LABEL[t.data.instrument]}{conf != null && conf < 0.5 && t.data.instrument !== 'bass' ? ' · timbre estimado' : ''}</span>
            </button>
            <button className="btn ghost icon sm" onClick={() => onToggle(t.id)} disabled={!on && full}
              title={on ? 'Silenciar esta faixa' : full ? `No máximo ${MAX_TRACKS} faixas tocam juntas` : 'Tocar esta faixa'} aria-pressed={on} aria-label={`Som da faixa ${trackLabel(t)}`}>
              {on ? <Volume2 size={14} /> : <VolumeX size={14} />}</button>
            <button className="btn ghost icon sm" onClick={() => onSolo(t.id)} title="Ouvir só esta faixa (solo)" aria-label={`Solo da faixa ${trackLabel(t)}`}>
              <Headphones size={14} /></button>
          </div>
        )
      })}
    </div>
  )
}
