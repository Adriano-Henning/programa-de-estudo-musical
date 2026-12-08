import { useState } from 'react'
import { Download, ExternalLink, Layers, MonitorPlay, Music, RefreshCw, Trash2, Wand2 } from 'lucide-react'
import { downloadMidi } from '../audio/midiFile'
import { api } from '../lib/api'
import { fmtTime, INSTRUMENT_LABEL, midiName } from '../lib/tab'
import type { Instrument, Job, Project, Tab } from '../lib/types'

/** Opções do formulário de transcrição. */
export interface TranscribeOpts { source: string; instrument: Instrument; mode: string; tuning: string; onlyLoop: boolean }

interface Props {
  project: Project
  tab: Tab | null
  tunings: Record<string, Record<string, number[]>>
  jobs: Job[]
  transcribing: { p: number; msg: string } | null
  hasLoop: boolean
  onAnalyze: () => void
  onSeparate: () => void
  onTranscribe: (o: TranscribeOpts) => void
  onOpenTab: (id: string) => void
  onDeleteTab: (id: string) => void
  onTool: (op: string, args?: Record<string, unknown>) => void
  chords: { measure: number; beat: number; name: string }[] | null
  time: number // posição atual do player (para abrir o vídeo no mesmo ponto)
}

/** Painel lateral: análise, separação, transcrição, ferramentas e exportação. */
export default function SidePanel(p: Props) {
  const a = p.project.analysis
  const stems = p.project.stems?.stems
  const [o, setO] = useState<TranscribeOpts>({ source: 'mix', instrument: 'guitar', mode: 'auto', tuning: 'auto', onlyLoop: false })
  const [semi, setSemi] = useState(0)
  const [capo, setCapo] = useState(0)
  const [video, setVideo] = useState<number | null>(null) // segundo em que o vídeo incorporado começou
  // Job ativo de um tipo (análise/separação), para mostrar o progresso.
  const job = (k: string) => p.jobs.find(j => j.kind === k && (j.status === 'running' || j.status === 'queued'))
  const anJob = job('analysis'), sepJob = job('separation')
  const tuneSet = p.tunings[o.instrument === 'bass' ? 'bass' : 'guitar'] ?? {}
  const curTunings = p.tab ? p.tunings[p.tab.data.instrument === 'bass' ? 'bass' : 'guitar'] ?? {} : {}

  const yt = p.project.source?.type === 'youtube' ? p.project.source : null

  return (
    <div className="panel">
      {yt && <section className="panel-s">
        <h3>Original no YouTube</h3>
        {video !== null
          ? <div className="yt-media"><iframe src={`https://www.youtube-nocookie.com/embed/${yt.video_id}?start=${video}&autoplay=1`} title="Vídeo original"
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen" referrerPolicy="strict-origin-when-cross-origin" /></div>
          : <div className="yt-side">
            <img src={yt.thumbnail} alt="" />
            <div className="grow" style={{ minWidth: 0, fontSize: 12 }}>
              <div className="t" title={yt.video_title}>{yt.video_title || yt.url}</div>
              {yt.channel && <div className="muted">{yt.channel}</div>}
            </div>
          </div>}
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <button className="btn sm" onClick={() => setVideo(video === null ? Math.floor(p.time) : null)}><MonitorPlay size={13} />{video === null ? 'Comparar com o vídeo' : 'Fechar vídeo'}</button>
          <a className="btn sm ghost" href={`${yt.url}&t=${Math.floor(p.time)}s`} target="_blank" rel="noreferrer"><ExternalLink size={13} />Abrir em {fmtTime(p.time)}</a>
        </div>
        <div className="muted" style={{ fontSize: 11.5 }}>O vídeo toca no player do YouTube; pause o player do app para comparar de ouvido.</div>
      </section>}

      {p.project.audio_file && <section className="panel-s">
        <h3>Análise do áudio</h3>
        {anJob && <><div className="muted">{anJob.message}</div><div className="progress"><div style={{ width: `${anJob.progress * 100}%` }} /></div></>}
        {!anJob && !a && <><div className="muted">Áudio ainda não analisado.</div><button className="btn sm" onClick={p.onAnalyze}><RefreshCw size={13} />Analisar</button></>}
        {a && <dl className="kv">
          <dt>Duração</dt><dd>{fmtTime(a.duration)}</dd>
          <dt>Andamento</dt><dd>{a.bpm} BPM</dd>
          <dt>Tom (estimado)</dt><dd>{a.key}</dd>
          <dt>Afinação</dt><dd title="Desvio médio em relação a A=440 Hz">{a.tuning_cents > 0 ? '+' : ''}{a.tuning_cents} cents</dd>
          <dt>Compassos</dt><dd>{a.measures.length} (4/4)</dd>
        </dl>}
      </section>}

      {p.project.audio_file && <section className="panel-s">
        <h3>Instrumentos</h3>
        {!stems && !sepJob && <>
          <div className="muted" style={{ fontSize: 12 }}>Separe guitarra, baixo, bateria, voz e piano com Demucs para identificar os instrumentos e transcrever cada um isolado.</div>
          <button className="btn sm" onClick={p.onSeparate} disabled={!a}><Layers size={13} />Separar instrumentos</button>
        </>}
        {sepJob && <><div className="muted">{sepJob.message}</div><div className="progress"><div style={{ width: `${sepJob.progress * 100}%` }} /></div></>}
        {stems && Object.entries(stems).map(([k, s]) => (
          <div key={k} className={`stem ${s.present ? '' : 'absent'}`} title={`${s.level_db} dB em relação ao mix · ativo em ${Math.round(s.activity * 100)}% do tempo`}>
            <span>{s.label}</span><span className="muted">{s.present ? 'detectado' : 'ausente'}</span>
            <div className="meter"><div style={{ width: `${Math.max(2, Math.min(100, 100 + s.level_db * 3))}%` }} /></div>
          </div>
        ))}
      </section>}

      {a && <section className="panel-s">
        <h3>Gerar tablatura</h3>
        <label className="field">Fonte
          <select className="input" value={o.source} onChange={e => setO({ ...o, source: e.target.value })}>
            <option value="mix">Música completa (mix)</option>
            {stems && Object.entries(stems).filter(([k]) => k !== 'drums').map(([k, s]) => <option key={k} value={k}>{s.label} (isolado){s.present ? '' : ' — fraco'}</option>)}
          </select></label>
        <div className="row">
          <label className="field grow">Instrumento
            <select className="input" value={o.instrument} onChange={e => setO({ ...o, instrument: e.target.value as Instrument, tuning: 'auto', mode: e.target.value === 'bass' ? 'bass' : 'auto' })}>
              <option value="guitar">Guitarra</option><option value="acoustic">Violão</option><option value="bass">Baixo</option>
            </select></label>
          <label className="field grow">Modo
            <select className="input" value={o.mode} onChange={e => setO({ ...o, mode: e.target.value })}>
              <option value="auto">Completo</option><option value="melody">Solo / melodia</option><option value="bass">Linha grave</option>
            </select></label>
        </div>
        <label className="field">Afinação
          <select className="input" value={o.tuning} onChange={e => setO({ ...o, tuning: e.target.value })}>
            <option value="auto">Detectar automaticamente</option>
            {Object.keys(tuneSet).map(k => <option key={k} value={k}>{k}</option>)}
          </select></label>
        <label className="row" style={{ fontSize: 12, color: p.hasLoop ? 'var(--text-2)' : 'var(--text-3)' }}>
          <input type="checkbox" disabled={!p.hasLoop} checked={o.onlyLoop && p.hasLoop} onChange={e => setO({ ...o, onlyLoop: e.target.checked })} />
          Somente o trecho em loop</label>
        {p.transcribing ? <><div className="muted">{p.transcribing.msg}</div><div className="progress"><div style={{ width: `${p.transcribing.p * 100}%` }} /></div></>
          : <button className="btn primary" onClick={() => p.onTranscribe(o)}><Wand2 size={14} />Transcrever</button>}
      </section>}

      <section className="panel-s">
        <h3>Tablaturas do projeto</h3>
        {p.project.tabs.length === 0 && <div className="muted" style={{ fontSize: 12 }}>Nenhuma tab ainda.</div>}
        <div className="list card">
          {p.project.tabs.map(t => (
            <div key={t.id} className="li" style={t.id === p.tab?.id ? { background: 'var(--bg-3)' } : undefined} onClick={() => p.onOpenTab(t.id)}>
              <Music size={13} color={t.id === p.tab?.id ? 'var(--accent)' : 'var(--text-3)'} />
              <div className="grow t" title={t.name}>{t.name}</div>
              <span className="meta">{INSTRUMENT_LABEL[t.instrument]}</span>
              <button className="btn ghost icon sm danger" title="Excluir tab"
                onClick={e => { e.stopPropagation(); if (confirm(`Excluir a tab "${t.name}"? Não pode ser desfeito.`)) p.onDeleteTab(t.id) }}><Trash2 size={12} /></button>
            </div>
          ))}
        </div>
      </section>

      {p.tab && <section className="panel-s">
        <h3>Ferramentas da tab</h3>
        <div className="row">
          <span className="muted grow" style={{ fontSize: 12 }}>Transpor</span>
          <input className="input" type="number" style={{ width: 64 }} value={semi} min={-12} max={12} onChange={e => setSemi(+e.target.value)} />
          <button className="btn sm" disabled={!semi} onClick={() => p.onTool('transpose', { semitones: semi })}>Aplicar</button>
        </div>
        <div className="row">
          <span className="muted grow" style={{ fontSize: 12 }}>Afinação</span>
          <select className="input" style={{ width: 150 }} value=""
            onChange={e => { const t = curTunings[e.target.value]; if (t) p.onTool('retune', { tuning: t }) }}>
            <option value="">{p.tab.data.tuning.map(midiName).join(' ')}</option>
            {Object.entries(curTunings).map(([k]) => <option key={k} value={k}>{k}</option>)}
          </select>
        </div>
        <div className="row">
          <span className="muted grow" style={{ fontSize: 12 }}>Capotraste (atual: {p.tab.data.capo || 0})</span>
          <input className="input" type="number" style={{ width: 64 }} value={capo} min={0} max={12} onChange={e => setCapo(+e.target.value)} />
          <button className="btn sm" onClick={() => p.onTool('capo', { fret: capo })}>Aplicar</button>
        </div>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <button className="btn sm" onClick={() => p.onTool('simplify')}>Versão iniciante</button>
          {p.tab.data.instrument !== 'bass' && <button className="btn sm" onClick={() => p.onTool('bass')}>Versão para baixo</button>}
          <button className="btn sm" onClick={() => p.onTool('chords')}>Acordes da tab</button>
        </div>
        {p.chords && <div className="notice" style={{ fontFamily: 'var(--mono)', fontSize: 11.5, maxHeight: 140, overflow: 'auto' }}>
          {p.chords.length === 0 ? 'Nenhum acorde identificado.' : p.chords.map(c => `c.${c.measure}:${c.beat} ${c.name}`).join('   ')}
        </div>}
        <div className="row">
          <button className="btn sm" onClick={() => p.tab && downloadMidi(p.tab.data, p.tab.name)}><Download size={13} />MIDI</button>
          <a className="btn sm" href={api.exportUrl(p.tab.id, 'txt')}><Download size={13} />Texto</a>
        </div>
        {p.tab.data.source?.tuning_reason && <div className="muted" style={{ fontSize: 11.5 }}>
          Gerada por {p.tab.data.source.model} a partir de {p.tab.data.source.notes_detected} notas. Afinação {p.tab.data.source.tuning_reason}. Técnicas (bend, vibrato, H/P, slide) são detectadas automaticamente e podem precisar de revisão.
        </div>}
      </section>}
    </div>
  )
}
