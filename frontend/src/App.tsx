import { useCallback, useEffect, useState } from 'react'
import { Library as LibIcon, LayoutDashboard, Search as SearchIcon, Settings as Cog, AudioLines, MonitorPlay } from 'lucide-react'
import { api } from './lib/api'
import type { Project } from './lib/types'
import Dashboard from './views/Dashboard'
import Library from './views/Library'
import Search from './views/Search'
import Settings from './views/Settings'
import Studio from './views/Studio'
import YouTubeImport from './views/YouTubeImport'

// A rota fica no hash da URL: #studio/<projeto>/<tab>.
export type Route =
  | { view: 'home' } | { view: 'library' } | { view: 'settings' } | { view: 'youtube' }
  | { view: 'search'; title?: string; artist?: string }
  | { view: 'studio'; projectId: string; tabId?: string }

function parseHash(): Route {
  const h = decodeURIComponent(location.hash.slice(1))
  const [view, a, b] = h.split('/')
  if (view === 'studio' && a) return { view, projectId: a, tabId: b || undefined }
  if (view === 'library' || view === 'settings' || view === 'youtube') return { view }
  if (view === 'search') return { view, title: a, artist: b }
  return { view: 'home' }
}

function toHash(r: Route) {
  if (r.view === 'studio') return `#studio/${r.projectId}${r.tabId ? '/' + r.tabId : ''}`
  if (r.view === 'search') return `#search${r.title ? '/' + encodeURIComponent(r.title) + '/' + encodeURIComponent(r.artist || '') : ''}`
  return `#${r.view}`
}

export type Nav = (r: Route) => void

const NAV: ['home' | 'youtube' | 'library' | 'search' | 'settings', typeof Cog, string][] = [
  ['home', LayoutDashboard, 'Início'],
  ['youtube', MonitorPlay, 'Importar do YouTube'],
  ['library', LibIcon, 'Biblioteca'],
  ['search', SearchIcon, 'Buscar tablaturas'],
  ['settings', Cog, 'Configurações'],
]

export default function App() {
  const [route, setRoute] = useState<Route>(parseHash)
  const [recent, setRecent] = useState<Project[]>([])
  const [health, setHealth] = useState<{ separation: boolean; ai_configured: boolean } | null>(null)
  const [online, setOnline] = useState(true)

  const nav: Nav = useCallback(r => { history.pushState(null, '', toHash(r)); setRoute(r) }, [])
  useEffect(() => {
    const on = () => setRoute(parseHash())
    window.addEventListener('popstate', on)
    return () => window.removeEventListener('popstate', on)
  }, [])

  const refresh = useCallback(() => {
    api.projects().then(p => { setRecent(p.slice(0, 6)); setOnline(true) }).catch(() => setOnline(false))
    api.health().then(setHealth).catch(() => setHealth(null))
  }, [])
  useEffect(() => { refresh() }, [refresh, route.view])

  return (
    <div className="shell">
      <aside className="side">
        <div className="brand">
          <svg className="brand-mark" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#1f2227" /><g stroke="#3a3f47" strokeWidth="1.4"><path d="M6 9h20M6 13.5h20M6 18h20M6 22.5h20" /></g><circle cx="12" cy="13.5" r="3.2" fill="#f0a646" /><circle cx="20" cy="18" r="3.2" fill="#f0a646" /></svg>
          <div>Programa de Estudo Musical<small>tablaturas com IA</small></div>
        </div>
        <nav className="nav">
          {NAV.map(([view, Icon, label]) => (
            <button key={view} className={route.view === view ? 'on' : ''} onClick={() => nav({ view })} title={label}><Icon size={16} /><span>{label}</span></button>
          ))}
          {recent.length > 0 && <div className="nav-label">Projetos recentes</div>}
          {recent.map(p => (
            <button key={p.id} className={route.view === 'studio' && route.projectId === p.id ? 'on' : ''}
              onClick={() => nav({ view: 'studio', projectId: p.id })} title={p.name}>
              <AudioLines size={15} /><span className="proj">{p.name}</span>
            </button>
          ))}
        </nav>
        <div className="side-foot">
          <span><i className={`dot ${online ? 'ok' : ''}`} />{online ? 'Backend conectado' : 'Backend offline'}</span>
          {health && <span><i className={`dot ${health.ai_configured ? 'ok' : 'warn'}`} />{health.ai_configured ? 'IA configurada' : 'IA sem chave de API'}</span>}
          {health && <span><i className={`dot ${health.separation ? 'ok' : 'warn'}`} />{health.separation ? 'Separação disponível' : 'Separação indisponível'}</span>}
        </div>
      </aside>
      <main className="main">
        {route.view === 'home' && <Dashboard nav={nav} onChange={refresh} />}
        {route.view === 'youtube' && <YouTubeImport nav={nav} onChange={refresh} />}
        {route.view === 'library' && <Library nav={nav} />}
        {route.view === 'search' && <Search nav={nav} initial={route} />}
        {route.view === 'settings' && <Settings onSaved={refresh} />}
        {route.view === 'studio' && <Studio key={route.projectId} nav={nav} projectId={route.projectId} tabId={route.tabId} onChange={refresh} />}
      </main>
    </div>
  )
}
