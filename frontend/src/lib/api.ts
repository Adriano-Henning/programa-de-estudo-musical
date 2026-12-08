import type { Folder, Job, Project, ProjectSource, Tab, TabData, TabRef } from './types'

/** Erro da API com status HTTP (0 = servidor fora do ar). */
export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

/** fetch com JSON/FormData e mensagens de erro vindas do campo "detail" do backend. */
async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method }
  if (body instanceof FormData) init.body = body
  else if (body !== undefined) {
    init.body = JSON.stringify(body)
    init.headers = { 'Content-Type': 'application/json' }
  }
  let r: Response
  try { r = await fetch(url, init) } catch { throw new ApiError(0, 'Servidor indisponível. Verifique se o backend está rodando.') }
  if (!r.ok) {
    let msg = `Erro ${r.status}`
    try { const j = await r.json(); msg = typeof j.detail === 'string' ? j.detail : msg } catch { /* resposta não é JSON */ }
    throw new ApiError(r.status, msg)
  }
  return r.json() as Promise<T>
}

export interface AiSettings {
  model: string; effort: string; provider: 'anthropic' | 'gateway'; active_provider: '' | 'anthropic' | 'gateway'
  api_key_set: boolean; api_key_hint: string; anthropic_key_hint: string; gateway_key_hint: string
}

/** Cliente tipado de todos os endpoints do backend. */
export const api = {
  health: () => req<{ separation: boolean; separation_error: string; ai_configured: boolean }>('GET', '/api/health'),
  settings: () => req<AiSettings>('GET', '/api/settings'),
  saveSettings: (s: Record<string, string>) => req<AiSettings>('PUT', '/api/settings', s),
  tunings: () => req<Record<string, Record<string, number[]>>>('GET', '/api/tunings'),
  dashboard: () => req<Dashboard>('GET', '/api/dashboard'),

  folders: () => req<Folder[]>('GET', '/api/folders'),
  createFolder: (name: string) => req<Folder>('POST', '/api/folders', { name }),
  deleteFolder: (id: string) => req('DELETE', `/api/folders/${id}`),

  projects: () => req<Project[]>('GET', '/api/projects'),
  project: (id: string) => req<Project>('GET', `/api/projects/${id}`),
  upload: (file: File, name: string, artist: string, folderId = '') => {
    const fd = new FormData()
    fd.append('file', file); fd.append('name', name); fd.append('artist', artist); fd.append('folder_id', folderId)
    return req<{ project: Project; job: Job }>('POST', '/api/projects', fd)
  },
  /** Upload com progresso real dos bytes enviados (XHR), opcionalmente vinculado a um vídeo do YouTube. */
  uploadWithProgress: (file: File, f: { name: string; artist: string; folderId?: string; source?: Partial<ProjectSource> }, onProgress: (p: number) => void) =>
    new Promise<{ project: Project; job: Job }>((resolve, reject) => {
      const fd = new FormData()
      fd.append('file', file); fd.append('name', f.name); fd.append('artist', f.artist); fd.append('folder_id', f.folderId ?? '')
      if (f.source) fd.append('source', JSON.stringify(f.source))
      const x = new XMLHttpRequest()
      x.open('POST', '/api/projects')
      x.upload.onprogress = e => { if (e.lengthComputable) onProgress(e.loaded / e.total) }
      x.onload = () => {
        let j: { detail?: unknown } = {}
        try { j = JSON.parse(x.responseText) } catch { /* resposta não é JSON */ }
        if (x.status >= 200 && x.status < 300) resolve(j as { project: Project; job: Job })
        else reject(new ApiError(x.status, typeof j.detail === 'string' ? j.detail : `Erro ${x.status}`))
      }
      x.onerror = () => reject(new ApiError(0, 'Servidor indisponível. Verifique se o backend está rodando.'))
      x.send(fd)
    }),
  youtubeInfo: (url: string) => req<YouTubeInfo>('GET', `/api/youtube/info?url=${encodeURIComponent(url)}`),
  blankProject: (b: { name: string; artist?: string; instrument: string; bpm: number; measures: number }) =>
    req<{ project: Project; tab: Tab }>('POST', '/api/projects/blank', b),
  patchProject: (id: string, b: Partial<{ name: string; artist: string; folder_id: string | null; favorite: boolean }>) =>
    req<Project>('PATCH', `/api/projects/${id}`, b),
  deleteProject: (id: string) => req('DELETE', `/api/projects/${id}`),
  analyze: (id: string) => req<Job>('POST', `/api/projects/${id}/analyze`),
  separate: (id: string) => req<Job>('POST', `/api/projects/${id}/separate`),
  /** Separa o trecho (se preciso) e identifica os instrumentos presentes; o resultado vem em job.result. */
  detect: (id: string, b: { start?: number | null; end?: number | null; separate?: boolean; identify?: boolean }) => req<Job>('POST', `/api/projects/${id}/detect`, b),
  job: (id: string) => req<Job>('GET', `/api/jobs/${id}`),
  audioUrl: (id: string, stem = 'mix') => `/api/projects/${id}/audio?stem=${stem}`,

  tabFromNotes: (pid: string, b: Record<string, unknown>) => req<Tab>('POST', `/api/projects/${pid}/tabs/from-notes`, b),
  tabs: (f: { instrument?: string; folder_id?: string; favorite?: boolean; q?: string } = {}) => {
    const p = new URLSearchParams()
    Object.entries(f).forEach(([k, v]) => { if (v) p.set(k, String(v)) })
    return req<TabRef[]>('GET', `/api/tabs?${p}`)
  },
  tab: (id: string) => req<Tab>('GET', `/api/tabs/${id}`),
  createTab: (b: Record<string, unknown>) => req<Tab>('POST', '/api/tabs', b),
  saveTab: (id: string, data: TabData, label: string) => req<Tab>('PUT', `/api/tabs/${id}`, { data, label }),
  patchTab: (id: string, b: Partial<{ name: string; favorite: boolean; folder_id: string | null }>) => req<Tab>('PATCH', `/api/tabs/${id}`, b),
  deleteTab: (id: string) => req('DELETE', `/api/tabs/${id}`),
  undo: (id: string) => req<Tab>('POST', `/api/tabs/${id}/undo`),
  transform: (id: string, b: Record<string, unknown>) =>
    req<{ message: string; tab_id: string; chords?: { measure: number; beat: number; name: string }[] }>('POST', `/api/tabs/${id}/transform`, b),
  exportUrl: (id: string, fmt: 'txt') => `/api/tabs/${id}/export?fmt=${fmt}`,

  chats: (projectId = '') => req<{ id: string; title: string; project_id: string; project?: string; updated: number }[]>('GET', `/api/chats?project_id=${projectId}`),
  chat: (id: string) => req<{ id: string; title: string; project_id: string; display: import('./types').ChatMsg[] }>('GET', `/api/chats/${id}`),
  deleteChat: (id: string) => req('DELETE', `/api/chats/${id}`),
  send: (b: { chat_id?: string | null; project_id?: string | null; tab_id?: string | null; text: string; ui: Record<string, unknown> }) =>
    req<{ chat_id: string; reply: string; actions: import('./types').ChatAction[]; tools: { tool: string; ok: boolean; error?: string }[]; tab_id: string | null }>('POST', '/api/chat', b),

  search: (title: string, artist: string) => req<SearchResult>('GET', `/api/search?title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}`),
}

export interface Dashboard {
  projects: Project[]
  tabs: TabRef[]
  uploads: { id: string; name: string; artist: string; audio_name: string; created: number }[]
  favorites: { kind: 'project' | 'tab'; id: string; name: string; updated: number }[]
  chats: { id: string; title: string; project_id: string; project?: string; updated: number }[]
  folders: Folder[]
  counts: { projects: number; tabs: number; chats: number }
}

export interface YouTubeInfo {
  video_id: string; url: string; video_title: string; channel: string; channel_url: string; thumbnail: string
  title: string; artist: string; duration: number | null
  identified: SearchResult['identified']; errors: string[]
  audio: { available: boolean; notice: string }
}

export interface SearchResult {
  query: { title: string; artist: string }
  identified: { title: string; artist: string; album: string; year: string; length_s: number; score: number; mbid: string; musicbrainz_url: string }[]
  external: { source: string; kind: string; url: string }[]
  local: { id: string; name: string; instrument: string; project: string; artist: string; project_id: string }[]
  errors: string[]
  notice: string
}

/** Consulta um job periodicamente até terminar. */
export async function waitJob(id: string, onUpdate: (j: Job) => void): Promise<Job> {
  for (;;) {
    const j = await api.job(id)
    onUpdate(j)
    if (j.status === 'done' || j.status === 'error') return j
    await new Promise(r => setTimeout(r, 800))
  }
}
