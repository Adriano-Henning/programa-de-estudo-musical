import { useEffect, useRef } from 'react'

interface Props {
  waveform: number[] | null
  duration: number
  getTime: () => number          // lida a cada quadro durante a reprodução
  playing: boolean
  time: number                   // último tempo conhecido (redesenha ao pausar/buscar)
  measureStarts: number[]
  loop: [number, number] | null   // segundos
  onSeek: (t: number) => void
  onSelect?: (a: number, b: number) => void  // arraste: seleciona um trecho (vira loop)
}

/** Faixa de visão geral: forma de onda, compassos, loop e cursor. Clique para buscar. */
export default function Timeline({ waveform, duration, getTime, playing, time, measureStarts, loop, onSeek, onSelect }: Props) {
  const ref = useRef<HTMLCanvasElement>(null)
  const drag = useRef<{ x: number; t: number } | null>(null)
  useEffect(() => {
    const c = ref.current
    if (!c) return
    // Desenha tudo no canvas, respeitando a densidade de pixels da tela.
    const draw = (now: number) => {
      const dpr = devicePixelRatio || 1
      const w = c.clientWidth, h = c.clientHeight
      if (c.width !== w * dpr || c.height !== h * dpr) { c.width = w * dpr; c.height = h * dpr }
      const g = c.getContext('2d')!
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      g.clearRect(0, 0, w, h)
      if (!duration) return
      const X = (t: number) => (t / duration) * w
      if (loop) { g.fillStyle = '#5fb3a622'; g.fillRect(X(loop[0]), 0, X(loop[1]) - X(loop[0]), h) }
      g.fillStyle = '#262930'
      measureStarts.forEach(t => g.fillRect(Math.round(X(t)), 0, 1, 5))
      const played = X(now)
      if (waveform?.length) {
        const bw = w / waveform.length
        waveform.forEach((v, i) => {
          const x = i * bw
          const a = Math.max(1, v * (h - 12))
          g.fillStyle = x < played ? '#f0a646' : '#4a4f58'
          g.fillRect(x, (h - a) / 2 + 2, Math.max(1, bw - 0.5), a)
        })
      }
      g.fillStyle = '#f0a646'
      g.fillRect(Math.round(played) - 1, 0, 2, h)
    }
    if (!playing) { draw(time); return } // parado: um desenho só; tocando: a cada quadro
    let raf = 0
    const loopFn = () => { draw(getTime()); raf = requestAnimationFrame(loopFn) }
    raf = requestAnimationFrame(loopFn)
    return () => cancelAnimationFrame(raf)
  }, [waveform, duration, time, playing, getTime, measureStarts, loop])

  return (
    <div className="timeline" title="Clique para ir até o ponto; arraste para selecionar um trecho (loop)"
      onPointerDown={e => {
        const r = e.currentTarget.getBoundingClientRect()
        if (!duration) return
        drag.current = { x: e.clientX, t: ((e.clientX - r.left) / r.width) * duration }
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerUp={e => {
        const d = drag.current
        drag.current = null
        if (!d || !duration) return
        const r = e.currentTarget.getBoundingClientRect()
        const t = Math.max(0, Math.min(duration, ((e.clientX - r.left) / r.width) * duration))
        if (onSelect && Math.abs(e.clientX - d.x) > 6) onSelect(Math.min(d.t, t), Math.max(d.t, t))
        else onSeek(d.t)
      }}>
      <canvas ref={ref} />
    </div>
  )
}
