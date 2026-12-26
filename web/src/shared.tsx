import { locale, t } from './i18n'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { X, Check, Copy } from 'lucide-react'

export const agents = ['codex', 'antigravity', 'dsh'] as const
export type Agent = (typeof agents)[number]
export type Actor = Agent | 'user'
export type Recipient = Actor | 'all'
export type AgentState = 'idle' | 'working' | 'error' | 'waiting'
export const label: Record<Recipient, string> = {
  codex: 'Codex',
  antigravity: 'Antigravity',
  dsh: 'DSH',
  user: t('me'),
  all: t('everyone'),
}
export const agentAliases: Record<Agent, string> = {
  codex: 'codex',
  antigravity: 'antigravity agy',
  dsh: 'dsh deepseek deepseek-harness harness',
}
export type Session = {
  id: string
  project_id?: string
  title: string
  path: string
  project: string
  state?: AgentState
  state_detail?: string
}
export type Project = {
  existing_only?: boolean
  id: string
  name: string
  path: string
  sessions: Session[]
}
export type AgentCatalog = {
  id: Agent
  label: string
  can_create: boolean
  available: boolean
  sessions: Session[]
  projects: Project[]
  error?: string
}
export type Catalog = {
  agents: AgentCatalog[]
}
export type Members = Partial<Record<Agent, Session>>
export type Prompt = {
  id: string
  kind: 'form' | 'async' | 'desktop' | 'approval'
  blocking: boolean
  questions?: { title: string; custom: boolean; options?: {label: string; description?: string}[] }[]
}
export type Room = {
  prompts?: Prompt[]
  id: string
  name: string
  members: Members
  archived: boolean
  revision: number
  last_time?: number
  last_incoming_id?: number
}
export type DeliveryStatus = 'posted' | 'sending' | 'accepted' | 'queued' | 'failed' | 'unknown'
export type Delivery = {
  to: Agent
  status: DeliveryStatus
  detail?: string
}
export type ImageAttachment = {
  id: string
  name: string
  path?: string
  preview?: File
}
export type Note = {
  id: number
  message_id: number
  from: Actor
  start: number
  end: number
  quote: string
  line: number
  last_line: number
  text: string
  time: number
  target_path?: string
  target_kind?: string
  target_meta?: string
}
export type Message = {
  comments?: Note[]
  comment_batch?: Note[]
  id: number
  from: Actor
  to: Recipient
  body: string
  images?: ImageAttachment[]
  detail?: string
  status: DeliveryStatus
  deliveries?: Delivery[]
  time: number
}
export type State = { rooms: Room[]; sidecar: boolean; binary_upload?: boolean }
export type ArtifactKind = 'markdown' | 'text' | 'html' | 'image' | 'video' | 'unsupported'
export type Artifact = {
  path: string
  name: string
  kind: ArtifactKind
  size: number
  mime?: string
  content?: string
  reason?: string
  comments: Note[]
}
export type ArtifactTarget = {
  path: string
  line?: number
  endLine?: number
  sender?: Actor
  messageId?: number
  mediaId?: string
  nameHint?: string
}
export type Backend = {
  id: string
  name: string
  url: string
  key: string
}

export class ApiError extends Error {
  status: number
  constructor(message: string, status = 0) {
    super(message)
    this.status = status
  }
}

export function parseBackendURL(raw: string): { url: string; defaultName: string } {
  let input = raw.trim()
  if (!input) throw Error(t('enter_endpoint'))
  if (!/^https?:\/\//i.test(input)) input = 'http://' + input
  let u: URL
  try {
    u = new URL(input)
  } catch {
    throw Error(t('bad_endpoint'))
  }
  if (
    (u.protocol !== 'http:' && u.protocol !== 'https:') ||
    u.username ||
    u.password ||
    u.search ||
    u.hash
  ) {
    throw Error(t('endpoint_example'))
  }
  const cleanPath = u.pathname.replace(/\/+$/, '').replace(/\/api(?:\/studiowire)?$/, '')
  return {
    url: u.origin + cleanPath,
    defaultName: u.host + cleanPath,
  }
}

export async function api<T>(
  backend: Pick<Backend, 'url' | 'key'>,
  path: string,
  data?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  let res: Response
  try {
    res = await fetch(backend.url + '/api/' + path, {
      method: data ? 'POST' : 'GET',
      credentials: backend.url.startsWith('/hub/nodes/') ? 'same-origin' : 'omit',
      signal,
      headers: {
        'X-StudioWire': '1',
        'Accept-Language': locale,
        ...(data && !(data instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
        ...(backend.key ? { Authorization: 'Bearer ' + backend.key } : {}),
      },
      body: data instanceof FormData ? data : data ? JSON.stringify(data) : undefined,
    })
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e
    throw new ApiError(t('unreachable'), 0)
  }
  const body = await res.json().catch(() => null)
  if (!res.ok) {
    throw new ApiError(
      (body && typeof body.error === 'string' && body.error) ||
        (res.status === 401 ? t('need_key') : t('connect_failed')),
      res.status,
    )
  }
  if (!body || typeof body !== 'object') {
    throw new ApiError(t('invalid_response'), res.status)
  }
  return body as T
}

export async function apiBlob(
  backend: Pick<Backend, 'url' | 'key'>,
  path: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const res = await fetch(backend.url + '/api/' + path, {
    method: 'GET',
    credentials: backend.url.startsWith('/hub/nodes/') ? 'same-origin' : 'omit',
    signal,
    headers: {
      'X-StudioWire': '1',
      'Accept-Language': locale,
      ...(backend.key ? { Authorization: 'Bearer ' + backend.key } : {}),
    },
  })
  if (!res.ok) throw new ApiError(t('read_image'), res.status)
  return res.blob()
}

export async function probeBackend(target: Pick<Backend, 'url' | 'key'>): Promise<State> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)
  try {
    const data = await api<State>(target, 'rooms', undefined, controller.signal)
    if (!Array.isArray(data.rooms) || typeof data.sidecar !== 'boolean') {
      throw new ApiError(t('invalid_service'))
    }
    return data
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') {
      throw new ApiError(t('timeout'))
    }
    throw e
  } finally {
    clearTimeout(timer)
  }
}

export function roomAgents(room: Room): Agent[] {
  return agents.filter((a) => !!room.members?.[a]?.id)
}

export function roomSubtitle(room: Room): string {
  const names: string[] = []
  for (const a of roomAgents(room)) {
    const project = room.members[a]?.project
    if (project && !names.includes(project)) names.push(project)
  }
  return names.length ? names.join(' × ') : t('unlinked')
}

export function nonce() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('')
}
export function Mark() {
  return <img src="./assets/studiowire.svg" width="40" height="40" alt="" />
}
export function Avatar({ who }: { who: Actor }) {
  return (
    <svg
      className={'avatar ' + who}
      viewBox="0 0 64 64"
      aria-hidden="true"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinejoin="round"
      strokeLinecap="round"
      fill="none"
    >
      {who === 'codex' ? (
        <>
          <rect x="3" y="3" width="58" height="58" rx="18" fill="#ac97ff" />
          <path d="M33 19v-6" />
          <circle cx="33" cy="12" r="3" fill="#ffe375" />
          <rect x="9" y="29" width="46" height="12" rx="4" fill="#fbdf67" />
          <rect x="14" y="19" width="36" height="31" rx="10" fill="#fffdf7" />
          <rect x="19" y="24" width="26" height="17" rx="6" fill="currentColor" />
          <path d="m25 29 4 3-4 3m10 0h4" stroke="#f7f4ff" />
          <path d="M28 45h8" />
        </>
      ) : who === 'antigravity' ? (
        <>
          <rect x="3" y="3" width="58" height="58" rx="18" fill="#77e3bf" />
          <path
            fill="#fffdf7"
            d="M15 42c2-10 8-23 13-28 3-3 6-3 9 1 6 8 10 19 12 27 1 6-2 9-7 7l-10-4-11 4c-5 1-8-2-6-7Z"
          />
          <path d="M27 29v5m10-5v5" strokeWidth="3.5" />
          <path d="M17 34C-1 49 15 50 36 42c22-9 25-18 9-14" fill="none" />
          <path
            fill="#ffe471"
            d="m48 10 1.7 4.3L54 16l-4.3 1.7L48 22l-1.7-4.3L42 16l4.3-1.7Z"
            strokeWidth="1.8"
          />
        </>
      ) : who === 'dsh' ? (
        <>
          <rect x="3" y="3" width="58" height="58" rx="18" fill="#8fc7ff" />
          <path
            fill="#fffdf7"
            d="M13 34c3-11 13-21 25-21 9 0 15 5 15 12 0 5-3 8-6 11 2 3 2 8-1 11-7 8-22 10-31 4-5-4-5-11-2-17Z"
          />
          <circle cx="26" cy="32" r="3.2" fill="#24456f" stroke="none" />
          <circle cx="40" cy="32" r="3.2" fill="#24456f" stroke="none" />
          <path d="M27 41h12" stroke="#24456f" />
          <path d="M46 15c5 3 8 8 9 14" stroke="#24456f" />
          <circle cx="53" cy="12" r="2.6" fill="#ffe375" stroke="none" />
        </>
      ) : (
        <>
          <circle cx="32" cy="32" r="29" fill="#ffdf66" />
          <circle fill="#fffdf7" cx="32" cy="25" r="10" />
          <path d="M13 52q3-14 19-14t19 14" fill="#fffdf7" />
        </>
      )}
    </svg>
  )
}
export function Modal({
  title,
  close,
  children,
  wide = false,
  className = '',
  headerExtra,
}: {
  title: string
  close: () => void
  children: ReactNode
  wide?: boolean
  className?: string
  headerExtra?: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    d.showModal()
    const back = (event: Event) => {
      if (!d.matches('dialog[open]:focus-within')) return
      event.preventDefault()
      d.dispatchEvent(new Event('cancel', { cancelable: true }))
    }
    window.addEventListener('studiowire:back', back)
    return () => {
      window.removeEventListener('studiowire:back', back)
      d.close()
    }
  }, [])
  return (
    <dialog
      className={[wide ? 'wide' : '', className].filter(Boolean).join(' ')}
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="modal">
        <header>
          <h2>{title}</h2>
          {headerExtra ? (
            <div className="modalHeaderBtns">
              {headerExtra}
              <button aria-label={t('dismiss')} className="icon" onClick={close}>
                <X />
              </button>
            </div>
          ) : (
            <button aria-label={t('dismiss')} className="icon" onClick={close}>
              <X />
            </button>
          )}
        </header>
        {children}
      </div>
    </dialog>
  )
}
export function CopyText({ text }: { text: string }) {
  const [done, set] = useState(false)
  return (
    <button
      aria-label={t('copy')}
      title={t('copy')}
      className="copy icon"
      onClick={async () => {
        if (navigator.clipboard) await navigator.clipboard.writeText(text)
        else {
          const el = document.createElement('textarea')
          el.value = text
          ;(document.querySelector('dialog[open]') || document.body).append(el)
          el.select()
          document.execCommand('copy')
          el.remove()
        }
        set(true)
        setTimeout(() => set(false), 1200)
      }}
    >
      {done ? <Check size={15} /> : <Copy size={15} />}
    </button>
  )
}
