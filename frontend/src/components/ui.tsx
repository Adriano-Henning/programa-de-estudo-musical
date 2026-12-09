import type { MouseEvent } from 'react'
import { Star, Trash2 } from 'lucide-react'

export function Progress({ value }: { value: number | null }) {
  return value === null
    ? <div className="progress indeterminate"><div /></div>
    : <div className="progress"><div style={{ width: `${value * 100}%` }} /></div>
}

export function FavButton({ on, onToggle, title = 'Favorito', size = 14 }: { on: boolean; onToggle: () => void; title?: string; size?: number }) {
  return (
    <button className={`btn ghost icon sm fav ${on ? 'on' : ''}`} title={title} aria-pressed={on}
      onClick={e => { e.stopPropagation(); onToggle() }}>
      <Star size={size} fill={on ? 'currentColor' : 'none'} />
    </button>
  )
}

/** Lixeira com confirmação; usada nas listas (o clique não abre o item). */
export function DeleteButton({ title, confirmText, onConfirm, size = 14 }: { title: string; confirmText?: string; onConfirm: () => void; size?: number }) {
  const click = (e: MouseEvent) => {
    e.stopPropagation()
    if (!confirmText || confirm(confirmText)) onConfirm()
  }
  return <button className="btn ghost icon sm danger" title={title} aria-label={title} onClick={click}><Trash2 size={size} /></button>
}
