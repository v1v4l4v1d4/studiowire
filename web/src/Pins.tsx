import { useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  ChevronDown,
  ChevronUp,
  Code2,
  FileText,
  Globe,
  Image as ImageIcon,
  MessageSquare,
  Music,
  Pin,
  Video,
} from 'lucide-react'
import { t } from './i18n'
import { label, type Artifact, type ArtifactKind, type Message, type Pin as PinItem, type PinKind, type PinRequest } from './shared'
import {
  loadPinDrawerCollapsed,
  savePinDrawerCollapsed,
  type InspectorItem,
} from './workspaceState'

const PIN_NARROW_QUERY = '(max-width: 760px), (max-height: 550px) and (pointer: coarse)'
const STAGGER_WIDTHS = [74, 68, 78, 70, 76, 66]
const MOBILE_STAGGER_WIDTHS = [68, 62, 72, 64, 70, 61]
const PIN_TONES = [
  { bg: '#b8c6ce', border: '#6d808a', text: '#212b30' },
  { bg: '#4f4643', border: '#302a28', text: '#f0eae4' },
  { bg: '#41584a', border: '#27372d', text: '#e8f1eb' },
  { bg: '#34312b', border: '#1d1b17', text: '#ece8df' },
  { bg: '#6e8387', border: '#465659', text: '#f3f7f8' },
  { bg: '#443f30', border: '#29261c', text: '#efeada' },
] as const
const ACTIVE_TONE = { bg: '#fbde92', border: '#2b261f', text: '#242018' }
const DARK_TICKET_TONE = { bg: '#38342d', border: '#1f1d18', text: '#fbde92' }
const MAIN_HOLES = [6.5, 14.5, 22.5]
const SMALL_HOLES = [5.1, 11.5, 17.9]

function useCompactPinDrawer() {
  const [compact, setCompact] = useState(
    () => typeof window !== 'undefined' && window.matchMedia(PIN_NARROW_QUERY).matches,
  )
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const media = window.matchMedia(PIN_NARROW_QUERY)
    const sync = () => setCompact(media.matches)
    sync()
    media.addEventListener?.('change', sync)
    return () => media.removeEventListener?.('change', sync)
  }, [])
  return compact
}

function ticketBasePath(width: number, height: number, centers: number[]) {
  const s = 0.6
  const r = 2.1
  const corner = 1.2
  const n = (value: number) => Math.round(value * 100) / 100
  const bottom = height - s
  let d = `M ${n(width)} ${s} L ${n(s + corner)} ${s} Q ${s} ${s} ${s} ${n(s + corner)}`
  for (const center of centers) {
    d += ` L ${s} ${n(center - r)} A ${r} ${r} 0 0 1 ${s} ${n(center + r)}`
  }
  d += ` L ${s} ${n(bottom - corner)} Q ${s} ${n(bottom)} ${n(s + corner)} ${n(bottom)} L ${n(width)} ${n(bottom)}`
  return d
}

function TicketSvg({
  width,
  height,
  centers,
  strokeWidth,
}: {
  width: number
  height: number
  centers: number[]
  strokeWidth: number
}) {
  const path = ticketBasePath(width, height, centers)
  return (
    <svg
      className="pinTicket"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
      focusable="false"
    >
      <path d={`${path} Z`} fill="var(--pin-bg)" />
      <path
        d={path}
        fill="none"
        stroke="var(--pin-border)"
        strokeWidth={strokeWidth}
        strokeLinejoin="round"
      />
    </svg>
  )
}

function darkTicketStyle(): CSSProperties {
  return {
    '--pin-bg': DARK_TICKET_TONE.bg,
    '--pin-border': DARK_TICKET_TONE.border,
    '--pin-fg': DARK_TICKET_TONE.text,
    color: DARK_TICKET_TONE.text,
  } as CSSProperties
}

export function pinKindLabel(kind: PinKind): string {
  switch (kind) {
    case 'message':
      return t('pin_kind_message')
    case 'web':
      return t('pin_kind_web')
    case 'doc':
      return t('pin_kind_doc')
    case 'code':
      return t('pin_kind_code')
    case 'image':
      return t('pin_kind_image')
    case 'video':
      return t('pin_kind_video')
    case 'audio':
      return t('pin_kind_audio')
  }
}

export function PinKindIcon({ kind, size = 14 }: { kind: PinKind; size?: number }) {
  switch (kind) {
    case 'message':
      return <MessageSquare size={size} aria-hidden="true" />
    case 'web':
      return <Globe size={size} aria-hidden="true" />
    case 'doc':
      return <FileText size={size} aria-hidden="true" />
    case 'code':
      return <Code2 size={size} aria-hidden="true" />
    case 'image':
      return <ImageIcon size={size} aria-hidden="true" />
    case 'video':
      return <Video size={size} aria-hidden="true" />
    case 'audio':
      return <Music size={size} aria-hidden="true" />
  }
}

const DOC_EXTENSIONS = new Set([
  'md',
  'markdown',
  'mdx',
  'txt',
  'rst',
  'adoc',
  'pdf',
  'doc',
  'docx',
  'csv',
  'tsv',
])

export function artifactPinKind(kind: ArtifactKind, path: string): PinKind {
  if (kind === 'url' || kind === 'html') return 'web'
  if (kind === 'image') return 'image'
  if (kind === 'video') return 'video'
  if (kind === 'audio') return 'audio'
  const clean = path.split(/[?#]/, 1)[0]
  const ext = clean.includes('.') ? clean.split('.').pop()!.toLowerCase() : ''
  if (kind === 'markdown' || DOC_EXTENSIONS.has(ext)) return 'doc'
  if (kind === 'text') return 'code'
  return 'doc'
}

export function cleanPinSummary(body: string): string {
  const lines = body.split(/\r?\n/)
  for (const raw of lines) {
    let line = raw
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/^\s*(?:#{1,6}\s+|[-+*>]\s+|\d+\.\s+|```.*$)/, '')
      .replace(/[`*_~>#]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (line) return line.slice(0, 60)
  }
  return ''
}

export function messagePinTitle(m: Message): string {
  const base = `${label[m.from]} #${m.id}`
  const summary = cleanPinSummary(m.body)
  return summary ? `${base} · ${summary}` : base
}

export function pinShortTitle(pin: PinItem): string {
  if (pin.kind !== 'message') return pin.title
  const separator = pin.title.indexOf(' · ')
  if (separator >= 0) {
    const summary = pin.title.slice(separator + 3).trim()
    return summary || `#${pin.message_id ?? ''}`
  }
  return pin.title
}

export function messagePinRequest(m: Message): PinRequest {
  return {
    target_type: 'message',
    message_id: m.id,
    kind: 'message',
    sender: m.from,
    title: messagePinTitle(m),
  }
}

export function artifactPinRequest(
  artifact: Artifact,
  title: string,
  request: { sender?: Message['from']; messageId?: number; mediaId?: string; line?: number; endLine?: number },
): PinRequest {
  return {
    target_type: 'artifact',
    path: artifact.path,
    kind: artifactPinKind(artifact.kind, artifact.path),
    sender: request.sender,
    message_id: request.messageId,
    media_id: request.mediaId,
    line: request.line,
    end_line: request.endLine,
    title: title || artifact.name || artifact.path,
  }
}

function isActivePin(pin: PinItem, active?: InspectorItem) {
  if (!active) return false
  if (pin.target_type === 'message') {
    return active.kind === 'message' && active.id === pin.message_id
  }
  if (active.kind !== 'artifact') return false
  if (pin.path && pin.path === active.target.path) return true
  return Boolean(pin.media_id && active.target.mediaId && pin.media_id === active.target.mediaId)
}

export function PinDrawer({
  backendId,
  roomId,
  pins,
  activeInspector,
  onOpen,
}: {
  backendId: string
  roomId: string
  pins: PinItem[]
  activeInspector?: InspectorItem
  onOpen: (pin: PinItem) => void
}) {
  const compact = useCompactPinDrawer()
  const [collapsed, setCollapsed] = useState(() => loadPinDrawerCollapsed(backendId, roomId))
  const listRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{
    pointerId: number
    startY: number
    startScroll: number
    moved: boolean
  } | null>(null)
  const suppressClickRef = useRef(false)

  useEffect(() => {
    setCollapsed(loadPinDrawerCollapsed(backendId, roomId))
  }, [backendId, roomId])

  if (!pins.length) return null

  function updateCollapsed(next: boolean) {
    setCollapsed(next)
    savePinDrawerCollapsed(backendId, roomId, next)
  }

  if (collapsed) {
    return (
      <div className="pinDrawer collapsed">
        <button
          type="button"
          className="pinCapsule"
          style={darkTicketStyle()}
          aria-label={t('expand_pins')}
          title={t('expand_pins')}
          aria-expanded="false"
          onClick={() => updateCollapsed(false)}
        >
          <TicketSvg width={58} height={29} centers={MAIN_HOLES} strokeWidth={1.15} />
          <Pin size={14} aria-hidden="true" />
          <span className="pinCapsuleCount">{pins.length}</span>
          <ChevronDown size={14} aria-hidden="true" />
        </button>
      </div>
    )
  }

  return (
    <div className="pinDrawer">
      <div
        ref={listRef}
        className="pinList"
        role="navigation"
        aria-label={t('pins')}
        onPointerDown={(event) => {
          if (event.pointerType === 'mouse' && event.button !== 0) return
          const list = listRef.current
          if (!list) return
          dragRef.current = {
            pointerId: event.pointerId,
            startY: event.clientY,
            startScroll: list.scrollTop,
            moved: false,
          }
        }}
        onPointerMove={(event) => {
          const drag = dragRef.current
          const list = listRef.current
          if (!drag || !list || drag.pointerId !== event.pointerId) return
          // A mouse release outside the list may precede pointer capture.
          if (event.pointerType === 'mouse' && !(event.buttons & 1)) {
            dragRef.current = null
            list.classList.remove('dragging')
            suppressClickRef.current = false
            return
          }
          const dy = event.clientY - drag.startY
          if (!drag.moved && Math.abs(dy) > 5) {
            drag.moved = true
            suppressClickRef.current = true
            list.classList.add('dragging')
            try {
              list.setPointerCapture(event.pointerId)
            } catch {}
          }
          if (drag.moved) {
            event.preventDefault()
            list.scrollTop = drag.startScroll - dy
          }
        }}
        onPointerUp={(event) => {
          const drag = dragRef.current
          const list = listRef.current
          if (!drag || drag.pointerId !== event.pointerId) return
          dragRef.current = null
          list?.classList.remove('dragging')
          if (drag.moved) {
            try {
              list?.releasePointerCapture(event.pointerId)
            } catch {}
            window.setTimeout(() => {
              suppressClickRef.current = false
            }, 0)
          }
        }}
        onPointerCancel={(event) => {
          const drag = dragRef.current
          if (drag?.pointerId === event.pointerId) dragRef.current = null
          listRef.current?.classList.remove('dragging')
          suppressClickRef.current = false
        }}
        onClickCapture={(event) => {
          if (suppressClickRef.current) {
            event.preventDefault()
            event.stopPropagation()
          }
        }}
      >
        {pins.map((pin, index) => {
          const active = isActivePin(pin, activeInspector)
          const kindLabel = pinKindLabel(pin.kind)
          const tone = active ? ACTIVE_TONE : PIN_TONES[index % PIN_TONES.length]
          const widths = compact ? MOBILE_STAGGER_WIDTHS : STAGGER_WIDTHS
          const width = widths[index % widths.length] + (active ? 5 : 0)
          const style = {
            '--pin-bg': tone.bg,
            '--pin-border': tone.border,
            '--pin-fg': tone.text,
            color: tone.text,
            width: `${width}px`,
          } as CSSProperties
          return (
            <button
              key={pin.id}
              type="button"
              className={'pinTab pin-' + pin.kind + (active ? ' active' : '')}
              style={style}
              title={t('pin_tooltip', kindLabel, pin.title)}
              aria-current={active ? 'true' : undefined}
              data-pin-id={pin.id}
              onClick={() => onOpen(pin)}
            >
              <TicketSvg
                width={width}
                height={29}
                centers={MAIN_HOLES}
                strokeWidth={active ? 1.4 : 1.15}
              />
              <span className="pinTabInner">
                <PinKindIcon kind={pin.kind} size={13} />
                <span className="pinTabTitle">{pinShortTitle(pin)}</span>
              </span>
            </button>
          )
        })}
      </div>
      <button
        type="button"
        className="pinCollapseBtn"
        style={darkTicketStyle()}
        aria-label={t('collapse_pins')}
        title={t('collapse_pins')}
        aria-expanded="true"
        onClick={() => updateCollapsed(true)}
      >
        <TicketSvg width={46} height={23} centers={SMALL_HOLES} strokeWidth={1.15} />
        <ChevronUp size={14} aria-hidden="true" />
      </button>
    </div>
  )
}

export function formatPinTime(time: number): string {
  const ms = time < 1e12 ? time * 1000 : time
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
