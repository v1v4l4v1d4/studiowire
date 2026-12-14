import { useEffect, useRef, type ReactNode } from 'react'
import { X, Check, Copy } from 'lucide-react'
import { useState } from 'react'

export const agents = ['codex', 'antigravity'] as const
export type Agent = (typeof agents)[number]
export type Actor = Agent | 'user'
export const label = { codex: 'Codex', antigravity: 'Antigravity', user: '我' }
export type Session = { id: string; title: string; path: string; project: string }
export type Catalog = Record<Agent, Session[] | null> & { errors: Partial<Record<Agent, string>> }
export type Room = Record<Agent, Session> & {
  name: string
  id: string
  archived: boolean
  revision: number
}
export type Message = {
  id: number
  from: Actor
  to: Actor
  body: string
  detail?: string
  status: 'posted' | 'sending' | 'accepted' | 'queued' | 'failed' | 'unknown'
  time: number
}
export type State = { rooms: Room[]; sidecar: boolean }
export async function api<T>(path: string, data?: unknown): Promise<T> {
  const res = await fetch('/api/' + path, {
    method: data ? 'POST' : 'GET',
    headers: {
      'X-StudioWire': '1',
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + (sessionStorage.keySW || ''),
    },
    body: data ? JSON.stringify(data) : undefined,
  })
  if (res.status === 401) window.dispatchEvent(new Event('locked'))
  const v = await res.json()
  if (!res.ok) throw Error(v.error || '连接失败')
  return v
}
export function nonce() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('')
}
export function Mark() {
  return (
    <svg
      width="40"
      height="40"
      viewBox="0 0 42 42"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.6"
    >
      <g transform="rotate(-36 21 21)">
        <rect x="2" y="11" width="24" height="19" rx="9.5" fill="#b59cff" />
        <rect x="16" y="11" width="24" height="19" rx="9.5" fill="#7de5c3" />
        <path d="M12 20.5H30" strokeLinecap="round" />
      </g>
    </svg>
  )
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
}: {
  title: string
  close: () => void
  children: ReactNode
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog
      className={wide ? 'wide' : ''}
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="modal">
        <header>
          <h2>{title}</h2>
          <button aria-label="关闭" className="icon" onClick={close}>
            <X />
          </button>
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
      aria-label="复制"
      title="复制"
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
