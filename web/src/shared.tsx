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
  delivery_error?: boolean
  delivery_detail?: string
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
export type PinKind = 'message' | 'web' | 'doc' | 'code' | 'image' | 'video' | 'audio'
export type PinTargetType = 'message' | 'artifact'
export type Pin = {
  id: number
  target_type: PinTargetType
  message_id?: number
  path?: string
  kind: PinKind
  sender?: Actor
  media_id?: string
  line?: number
  end_line?: number
  title: string
  position: number
  time: number
}
export type PinRequest = {
  target_type: PinTargetType
  message_id?: number
  path?: string
  kind?: PinKind
  sender?: Actor
  media_id?: string
  line?: number
  end_line?: number
  title?: string
}
export type Room = {
  prompts?: Prompt[]
  pins?: Pin[]
  id: string
  name: string
  members: Members
  archived: boolean
  revision: number
  last_time?: number
  last_incoming_id?: number
  last_seen_id?: number
}
export type DeliveryStatus = 'posted' | 'sending' | 'accepted' | 'queued' | 'failed' | 'unknown'
export type Delivery = {
  to: Agent
  status: DeliveryStatus
  detail?: string
}
export type AttachmentKind = 'image' | 'video' | 'audio' | 'document'
export type ImageAttachment = {
  id: string
  name: string
  path?: string
  kind?: AttachmentKind
  preview?: File
  posterUrl?: string
  compressing?: boolean
  progress?: number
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
export type State = { digest?: string; rooms: Room[]; sidecar: boolean; binary_upload?: boolean }
export type ArtifactKind =
  | 'markdown'
  | 'text'
  | 'html'
  | 'url'
  | 'image'
  | 'video'
  | 'audio'
  | 'unsupported'
export type Artifact = {
  path: string
  name: string
  kind: ArtifactKind
  size: number
  mime?: string
  content?: string
  preview_path?: string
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
      strokeWidth="2.4"
      strokeLinejoin="round"
      strokeLinecap="round"
      fill="none"
    >
      {who === 'codex' ? (
        <>
          <rect width="64" height="64" fill="#ac97ff" stroke="none" />
          <path d="M33 20v-5.5" />
          <circle cx="33" cy="13" r="2.8" fill="#ffe375" />
          <rect x="10.2" y="29.5" width="43.6" height="11" rx="3.8" fill="#fbdf67" />
          <rect x="14.5" y="20" width="35" height="29" rx="9.5" fill="#fffdf7" />
          <rect x="19.5" y="24.5" width="25" height="15.8" rx="5.5" fill="currentColor" />
          <path d="m25.5 29.5 3.8 2.8-3.8 2.8m9.5 0h3.8" stroke="#f7f4ff" />
          <path d="M28.5 44.5h7" />
        </>
      ) : who === 'antigravity' ? (
        <>
          <rect width="64" height="64" fill="#77e3bf" stroke="none" />
          <path
            fill="#fffdf7"
            d="M16.2 41.5c1.9-9.4 7.5-21.5 12.2-26.2 2.8-2.8 5.6-2.8 8.4 0.9 5.6 7.5 9.4 17.8 11.2 25.3 0.9 5.6-1.9 8.4-6.5 6.5l-9.4-3.7-10.3 3.7c-4.7 0.9-7.5-1.9-5.6-6.5Z"
          />
          <path d="M27.3 29.3v4.7m9.4-4.7v4.7" strokeWidth="3.3" />
          <path d="M18 34C2 47.8 16.2 48.8 35.6 41.4c20.2-8.2 23-16.6 8.4-13" fill="none" />
          <path
            fill="#ffe471"
            d="m46.2 12 1.5 3.8L51.5 17.3l-3.8 1.5-1.5 3.8-1.5-3.8-3.8-1.5 3.8-1.5Z"
            strokeWidth="1.7"
          />
        </>
      ) : who === 'dsh' ? (
        <>
          <rect width="64" height="64" fill="#8fc7ff" stroke="none" />
          <path
            fill="#fffdf7"
            d="M14.5 34.2c2.8-10.2 12.1-19.5 23.2-19.5 8.4 0 14 4.7 14 11.2 0 4.6-2.8 7.4-5.6 10.2 1.9 2.8 1.9 7.4-0.9 10.2-6.5 7.4-20.4 9.3-28.8 3.7-4.6-3.7-4.6-10.2-1.9-15.8Z"
          />
          <circle cx="26.5" cy="32.4" r="3" fill="#24456f" stroke="none" />
          <circle cx="39.5" cy="32.4" r="3" fill="#24456f" stroke="none" />
          <path d="M27.5 40.8h11" stroke="#24456f" />
          <path d="M44.5 16.5c4.3 2.7 6.9 7.1 7.8 12.4" stroke="#24456f" />
          <circle cx="49.9" cy="14.2" r="2.5" fill="#ffe375" stroke="none" />
        </>
      ) : (
        <>
          <rect width="64" height="64" fill="#ffdf66" stroke="none" />
          <circle fill="#fffdf7" cx="32" cy="25" r="9.5" />
          <path d="M14 51q2.8-13.2 18-13.2t18 13.2" fill="#fffdf7" />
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
  headerLeading,
  headerExtra,
  customHeader,
}: {
  title: string
  close: () => void
  children: ReactNode
  wide?: boolean
  className?: string
  headerLeading?: ReactNode
  headerExtra?: ReactNode
  customHeader?: ReactNode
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
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="modal">
        {customHeader ?? (
          <header>
            {headerLeading ? (
              <div className="modalHeaderLead">
                {headerLeading}
                <h2 title={title}>{title}</h2>
              </div>
            ) : (
              <h2>{title}</h2>
            )}
            {headerExtra ? (
              <div className="modalHeaderBtns">
                {headerExtra}
                <button aria-label={t('dismiss')} title={t('dismiss')} className="icon" onClick={close}>
                  <X />
                </button>
              </div>
            ) : (
              <button aria-label={t('dismiss')} className="icon" onClick={close}>
                <X />
              </button>
            )}
          </header>
        )}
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
