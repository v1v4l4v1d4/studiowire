import { t, commentsLabel, locale } from './i18n'
import {
  Fragment,
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { attachmentKind, Picture, uploadBody, type DraftImage } from './Media'
import { normalizeSplitRatio, SplitResizer } from './SplitResizer'
import { ManageMembers } from './ManageMembers'
import { MessageBody, type LocalArtifactHref } from './MessageBody'
import { NoteChip, NoteList, notesAt, Reader } from './Comments'
import { Composer, type ComposerHandle, type MentionTarget } from './Composer'
import { Questions } from './Questions'
import { ArtifactViewer } from './Artifacts'
import { PinDrawer, messagePinRequest } from './Pins'
import {
  loadWorkspace,
  patchWorkspace,
  type InspectorItem,
  type ScrollPosition,
} from './workspaceState'
import {
  Archive,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowLeftRight,
  Check,
  ChevronDown,
  ChevronUp,
  Ellipsis,
  ListFilter,
  Maximize,
  Menu,
  Minimize,
  Trash2,
} from 'lucide-react'
import {
  api,
  Avatar,
  label,
  Modal,
  CopyText,
  nonce,
  roomAgents,
  type Agent,
  type AgentState,
  type Actor,
  type ArtifactTarget,
  type Backend,
  type Delivery,
  type DeliveryStatus,
  type ImageAttachment,
  type Message,
  type Note,
  type Pin,
  type PinRequest,
  type Room,
} from './shared'

const splitMedia = window.matchMedia('(min-width: 1100px) and (min-height: 560px)')
function watchSplitLayout(change: () => void) {
  splitMedia.addEventListener('change', change)
  return () => splitMedia.removeEventListener('change', change)
}

export type MessageFilter = 'all' | 'mine'

function FullscreenButton({
  mobile,
  onError,
}: {
  mobile: boolean
  onError: (message: string) => void
}) {
  const [active, setActive] = useState(!!document.fullscreenElement)
  useEffect(() => {
    const sync = () => setActive(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [])
  if (!document.fullscreenEnabled || (!mobile && !active)) return null
  const name = active ? t('leave_fullscreen') : t('enter_fullscreen')
  return (
    <button
      className="icon"
      title={name}
      aria-label={name}
      onClick={async () => {
        try {
          if (document.fullscreenElement) await document.exitFullscreen()
          else await document.documentElement.requestFullscreen({ navigationUI: 'hide' })
        } catch {
          onError(t('fullscreen_error'))
        }
      }}
    >
      {active ? <Minimize /> : <Maximize />}
    </button>
  )
}

const status: Record<DeliveryStatus, string> = {
  posted: t('posted'),
  sending: t('sending'),
  queued: t('queued'),
  accepted: t('accepted'),
  failed: t('failed'),
  unknown: t('unconfirmed'),
}

function isDelivered(s: DeliveryStatus) {
  return s === 'queued' || s === 'accepted' || s === 'posted'
}

function messageDeliveries(m: Message, present?: Agent[]): Delivery[] {
  if (m.deliveries && m.deliveries.length > 0) return m.deliveries
  if (m.to === 'codex' || m.to === 'antigravity' || m.to === 'dsh') {
    return [{ to: m.to, status: m.status, detail: m.detail }]
  }
  if (m.to === 'all' && m.status !== 'posted' && present?.length) {
    return present
      .filter((a) => a !== m.from)
      .map((to) => ({ to, status: m.status, detail: m.detail }))
  }
  return []
}

const agentStates: AgentState[] = ['idle', 'working', 'error']
const stateLabel = {
  waiting: 'question_wait',
  idle: 'status_idle',
  working: 'status_working',
  error: 'status_error',
} as const

function AgentStatusOrb({
  agent,
  state,
  detail,
  onPick,
}: {
  agent: Agent
  state: AgentState
  detail?: string
  onPick: (agent: Agent) => void
}) {
  const extra = detail?.trim()
  const tooltip =
    label[agent] +
    ' · ' +
    t(stateLabel[state]) +
    (extra ? (locale === 'zh-CN' ? '：' : ': ') + extra : '')
  return (
    <button
      type="button"
      className="statusOrb"
      data-agent={agent}
      data-state={state}
      title={tooltip}
      aria-label={tooltip}
      onClick={() => onPick(agent)}
    >
      <span className="statusOrbAvatar">
        <Avatar who={agent} />
      </span>
      <svg className="statusOrbRing" viewBox="0 0 36 36" aria-hidden="true">
        {state === 'waiting' && <circle cx="18" cy="18" r="15" fill="none" stroke="#e59400" strokeWidth="2.6" />}
        {state === 'working' && (
          <>
            <circle cx="18" cy="18" r="15" fill="none" stroke="#f3dfb6" strokeWidth="2.8" />
            <circle
              className="statusOrbArc"
              cx="18"
              cy="18"
              r="15"
              fill="none"
              stroke="#e59400"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeDasharray="58 42"
            />
          </>
        )}
        {state === 'idle' && (
          <circle cx="18" cy="18" r="15" fill="none" stroke="#00a67e" strokeWidth="2.4" />
        )}
        {state === 'error' && (
          <circle
            className="statusOrbError"
            cx="18"
            cy="18"
            r="15"
            fill="none"
            stroke="#d9482b"
            strokeWidth="2.5"
            strokeDasharray="4.5 3.2"
          />
        )}
      </svg>
    </button>
  )
}

function sectorPath(ratio: number) {
  const r = 5.4
  const clamped = Math.max(0.08, Math.min(0.95, ratio))
  const angle = clamped * Math.PI * 2
  const x = 10 + r * Math.sin(angle)
  const y = 10 - r * Math.cos(angle)
  const large = clamped > 0.5 ? 1 : 0
  return `M 10 10 L 10 ${(10 - r).toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x.toFixed(2)} ${y.toFixed(2)} Z`
}

function DeliveryStatusBadge({ m, present }: { m: Message; present: Agent[] }) {
  const [pinned, setPinned] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [upward, setUpward] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const deliveries = messageDeliveries(m, present)
  const sentList = deliveries.filter((d) => isDelivered(d.status))
  const unsentList = deliveries.filter((d) => !isDelivered(d.status))
  const sendingCount = deliveries.filter((d) => d.status === 'sending').length
  const total = deliveries.length || 1
  const allDone = unsentList.length === 0 && sentList.length > 0
  const allFailed = sentList.length === 0 && sendingCount === 0
  const open = pinned || hovered

  useLayoutEffect(() => {
    const wrap = boxRef.current
    const button = btnRef.current
    const card = cardRef.current
    if (!open || !wrap || !button || !card) return
    const feed = button.closest('.feed')!
    const chat = feed.closest('.chat')!
    const title = chat.querySelector('.title')!
    const dock = chat.querySelector('.dock')!
    const viewport = window.visualViewport
    const position = () => {
      const anchor = button.getBoundingClientRect()
      const wrapRect = wrap.getBoundingClientRect()
      const bounds = feed.getBoundingClientRect()
      const viewTop = viewport?.offsetTop ?? 0
      const viewBottom = viewTop + (viewport?.height ?? window.innerHeight)
      const top = Math.max(viewTop, bounds.top, title.getBoundingClientRect().bottom)
      const bottom = Math.min(viewBottom, bounds.bottom, dock.getBoundingClientRect().top)
      if (anchor.bottom <= top || anchor.top >= bottom) {
        setPinned(false)
        setHovered(false)
        return
      }
      // Include clipped rows when deciding if the entire card now fits below.
      const height = card.scrollHeight + card.offsetHeight - card.clientHeight
      const below = bottom - anchor.bottom - 12
      const above = anchor.top - top - 12
      const up = below < height && above > below
      setUpward(up)
      card.style.maxHeight = Math.max(0, up ? above : below) + 'px'
      const cardWidth = card.offsetWidth
      const minLeft = Math.max(8, bounds.left + 8)
      const maxLeft = Math.max(minLeft, Math.min(window.innerWidth - 8, bounds.right - 8) - cardWidth)
      const clampedLeft = Math.max(minLeft, Math.min(anchor.left, maxLeft))
      card.style.left = `${clampedLeft - wrapRect.left}px`
    }
    position()
    const observer = new ResizeObserver(position)
    for (const el of [card, feed, title, dock]) observer.observe(el)
    // Mobile scrolls the document, desktop scrolls the feed.
    window.addEventListener('scroll', position, true)
    viewport?.addEventListener('resize', position)
    viewport?.addEventListener('scroll', position)
    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', position, true)
      viewport?.removeEventListener('resize', position)
      viewport?.removeEventListener('scroll', position)
    }
  }, [open, deliveries.length])

  useEffect(() => {
    if (!pinned) return
    const onOutside = (e: PointerEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setPinned(false)
        setHovered(false)
      }
    }
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPinned(false)
        setHovered(false)
      }
    }
    document.addEventListener('pointerdown', onOutside)
    document.addEventListener('keydown', onEsc)
    return () => {
      document.removeEventListener('pointerdown', onOutside)
      document.removeEventListener('keydown', onEsc)
    }
  }, [pinned])

  const ratio = sentList.length > 0 ? sentList.length / total : 0.22
  const ariaLabel = allDone
    ? t('all_sent', sentList.length, total)
    : allFailed
      ? t('none_sent', total)
      : t('part_sent', sentList.length, total)

  return (
    <div
      className="deliveryWrap"
      ref={boxRef}
      onMouseEnter={() => {
        if (window.matchMedia('(hover: hover)').matches) setHovered(true)
      }}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        ref={btnRef}
        type="button"
        className={'deliveryBtn ' + (allDone ? 'done' : allFailed ? 'failed' : 'partial')}
        data-state={allDone ? 'done' : allFailed ? 'failed' : 'partial'}
        aria-label={ariaLabel}
        aria-expanded={open}
        onClick={() => setPinned((v) => !v)}
      >
        <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
          {allDone ? (
            <>
              <circle cx="10" cy="10" r="8" fill="none" stroke="#00a67e" strokeWidth="1.75" />
              <path
                d="M6.3 10.2l2.4 2.4 5-5.1"
                fill="none"
                stroke="#00a67e"
                strokeWidth="1.85"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </>
          ) : allFailed ? (
            <>
              <circle cx="10" cy="10" r="8" fill="none" stroke="#d9482b" strokeWidth="1.75" />
              <path
                d="M10 6.2v4.6M10 13.8h.01"
                fill="none"
                stroke="#d9482b"
                strokeWidth="1.9"
                strokeLinecap="round"
              />
            </>
          ) : (
            <>
              <circle cx="10" cy="10" r="8" fill="none" stroke="#00a67e" strokeWidth="1.75" />
              <path d={sectorPath(ratio)} fill="#00a67e" stroke="none" />
            </>
          )}
        </svg>
      </button>
      {open && (
        <div
          ref={cardRef}
          className={'deliveryCard ' + (upward ? 'up' : '')}
          role="region"
          aria-label={t('message_delivery')}
        >
          <div className="deliveryCol">
            <div className="deliveryHead">
              <strong>{sentList.length}</strong>
              <span>{t('sent')}</span>
            </div>
            {sentList.map((d) => (
              <div key={d.to} className="deliveryRow">
                <Avatar who={d.to} />
                <div className="deliveryPerson">
                  <b>{label[d.to]}</b>
                  <small>{status[d.status]}</small>
                </div>
              </div>
            ))}
          </div>
          <div className="deliveryCol">
            <div className="deliveryHead">
              <strong>{unsentList.length}</strong>
              <span>{t('unsent')}</span>
            </div>
            {unsentList.map((d) => (
              <div key={d.to} className="deliveryRow">
                <Avatar who={d.to} />
                <div className="deliveryPerson">
                  <b>{label[d.to]}</b>
                  <small className={d.status === 'failed' || d.status === 'unknown' ? 'bad' : ''}>
                    {d.detail || status[d.status]}
                  </small>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

const time = (t: number) => new Date(t).toTimeString().slice(0, 5)
const date = (t: number) =>
  new Date(t).toLocaleDateString(locale, { year: 'numeric', month: 'long', day: 'numeric' })

const COLLAPSED_LINES = 5

type RenderedLine = { top: number; bottom: number; center: number; isolated: boolean }

function measureMessageLayout(root: HTMLElement) {
  const rootRect = root.getBoundingClientRect()
  if (rootRect.width <= 0) return { overflow: false, collapsedHeight: 0 }
  const rootLineHeight = parseFloat(getComputedStyle(root).lineHeight) || 21.7
  const tolerance = Math.max(2, rootLineHeight * 0.38)
  const tokens: RenderedLine[] = []
  const addRect = (rect: DOMRect, isolated = false) => {
    if (rect.width <= 0.5 || rect.height <= 0.5) return
    tokens.push({ top: rect.top, bottom: rect.bottom, center: (rect.top + rect.bottom) / 2, isolated })
  }
  const excluded = 'button, svg, style, script, .katex, .artifactInlineImage, .artifactImageLoading, .artifactImageFallback'
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let node = walker.nextNode()
  while (node) {
    const parent = node.parentElement
    if (node.textContent?.trim() && parent && !parent.closest(excluded)) {
      const range = document.createRange()
      range.selectNodeContents(node)
      for (const rect of Array.from(range.getClientRects())) addRect(rect)
    }
    node = walker.nextNode()
  }
  const blockHasTextOutsideFormula = (block: Element) => {
    const blockWalker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
    let text = blockWalker.nextNode()
    while (text) {
      const parent = text.parentElement
      if (text.textContent?.trim() && parent && !parent.closest(excluded)) return true
      text = blockWalker.nextNode()
    }
    return false
  }
  for (const formula of Array.from(root.querySelectorAll<HTMLElement>('.katex-display, .katex'))) {
    if (formula.matches('.katex-display')) {
      addRect(formula.getBoundingClientRect(), true)
      continue
    }
    if (formula.closest('.katex-display')) continue
    if (formula.parentElement?.closest('.katex')) continue
    const block = formula.closest('p, li, td, th, h1, h2, h3, h4, h5, h6, blockquote') ?? root
    if (!blockHasTextOutsideFormula(block)) addRect(formula.getBoundingClientRect())
  }
  tokens.sort((a, b) => a.center - b.center || a.top - b.top)
  const lines: RenderedLine[] = []
  let current: RenderedLine | null = null
  for (const token of tokens) {
    if (token.isolated) {
      lines.push({ ...token })
      current = null
      continue
    }
    if (current && Math.abs(current.center - token.center) <= tolerance) {
      current.top = Math.min(current.top, token.top)
      current.bottom = Math.max(current.bottom, token.bottom)
      current.center = (current.top + current.bottom) / 2
    } else {
      if (lines.length >= COLLAPSED_LINES + 1) break
      const next = { ...token }
      lines.push(next)
      current = next
    }
  }
  lines.sort((a, b) => a.top - b.top || a.bottom - b.bottom)
  if (lines.length <= COLLAPSED_LINES) return { overflow: false, collapsedHeight: 0 }
  const fifth = lines[COLLAPSED_LINES - 1]
  let clipBottom = fifth.bottom
  for (const media of Array.from(
    root.querySelectorAll<HTMLElement>('.artifactInlineImage, .artifactImageLoading, .artifactImageFallback'),
  )) {
    const rect = media.getBoundingClientRect()
    if (rect.width > 0.5 && rect.height > 0.5 && rect.top < fifth.bottom) {
      clipBottom = Math.max(clipBottom, rect.bottom)
    }
  }
  const collapsedHeight = Math.min(root.scrollHeight, Math.ceil(clipBottom - rootRect.top) + 1)
  return { overflow: true, collapsedHeight }
}

function Bubble({
  backend,
  roomId,
  m,
  present,
  toolsOpen,
  onToggleTools,
  open,
  inspect,
  choose,
  closed,
  onPreview,
  onOpenArtifact,
}: {
  backend: Backend
  roomId: string
  m: Message
  present: Agent[]
  toolsOpen: boolean
  onToggleTools: () => void
  open: (ids?: number[]) => void
  inspect: (notes: Note[]) => void
  choose: (a: Agent) => void
  closed: boolean
  onPreview: (image: ImageAttachment) => void
  onOpenArtifact: (target: LocalArtifactHref) => void
}) {
  const [expand, setExpand] = useState(false)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [layout, setLayout] = useState({ overflow: false, collapsedHeight: 0 })
  useLayoutEffect(() => {
    const element = bodyRef.current
    if (!element) return
    const measure = () => {
      const next = measureMessageLayout(element)
      setLayout((previous) =>
        previous.overflow === next.overflow && previous.collapsedHeight === next.collapsedHeight
          ? previous
          : next,
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    const observeLayout = () => {
      observer.observe(element)
      for (const child of Array.from(element.children)) observer.observe(child)
    }
    observeLayout()
    const mutations = new MutationObserver(() => {
      observeLayout()
      measure()
    })
    mutations.observe(element, { childList: true })
    return () => {
      observer.disconnect()
      mutations.disconnect()
    }
  }, [m.body])
  const collapsed = layout.overflow && !expand
  const who = m.from
  const user = who === 'user'
  const hasImages = !!m.images?.length
  const hasText = m.body.trim().length > 0
  const messageComments = (m.comments ?? []).filter((note) => !note.target_path)
  const deliveries = messageDeliveries(m, present)
  const showDelivery = (user || m.status !== 'posted') && deliveries.length > 0
  return (
    <article className={'line ' + who}>
      {!user && (
        <button
          className="face"
          disabled={closed}
          onClick={() => choose(who)}
          aria-label={'@ ' + label[who]}
          title={'@ ' + label[who]}
        >
          <Avatar who={who} />
        </button>
      )}
      <div className="post">
        <div className="route">
          <b>{label[who]}</b>
          <ArrowRight size={13} />
          <span>{label[m.to]}</span>
          <time title={new Date(m.time).toLocaleString(locale)}>{time(m.time)}</time>
        </div>
        <div className="bubbleRow">
          {user && showDelivery && <DeliveryStatusBadge m={m} present={present} />}
          <div
            className="bubble"
            onDoubleClick={(e) => {
              if (m.id > 0 && !(e.target as Element).closest('button,a,img,mark')) open()
            }}
            onClick={(e) => {
              const ids = notesAt(e.target)
              if (ids && window.getSelection()?.isCollapsed) {
                e.preventDefault()
                open(ids)
                return
              }
              if (
                window.matchMedia('(hover: none)').matches &&
                window.getSelection()?.isCollapsed &&
                !(e.target as Element).closest('button,a,img,mark')
              ) {
                onToggleTools()
              }
            }}
          >
            {!!m.comment_batch?.length && (
              <div className={'msgBatch ' + (hasImages || hasText ? 'withBelow' : '')}>
                <NoteChip notes={m.comment_batch} open={() => inspect(m.comment_batch!)} />
              </div>
            )}
            {hasImages && (
              <div className={'msgImages ' + (hasText ? 'withText' : '')}>
                {m.images!.map((img) => (
                  <Picture key={img.id} backend={backend} image={img} onPreview={onPreview} />
                ))}
              </div>
            )}
            {hasText && (
              <div
                ref={bodyRef}
                className={'markdown ' + (collapsed ? 'short' : '')}
                style={collapsed ? { maxHeight: `${layout.collapsedHeight}px` } : undefined}
              >
                <MessageBody
                  text={m.body}
                  marks={messageComments}
                  artifactBackend={backend}
                  artifactRoomId={roomId}
                  artifactSender={m.from}
                  onOpenArtifact={onOpenArtifact}
                />
              </div>
            )}
            {layout.overflow && (
              <button className="bare more" onClick={() => setExpand(!expand)}>
                {expand ? t('collapse') : t('expand_full')}
                {expand ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              </button>
            )}
          </div>
          {!user && showDelivery && <DeliveryStatusBadge m={m} present={present} />}
        </div>
        {(hasText || m.id > 0) && (
          <div className={'receipt msgTools' + (toolsOpen ? ' tapOpen' : '')}>
            {hasText && <CopyText text={m.body} />}
            {m.id > 0 && (
              <button type="button" className="openReader" onClick={() => open()}>
                {t('details')}
                {messageComments.length ? ' · ' + commentsLabel(messageComments.length) : ''}
              </button>
            )}
          </div>
        )}
      </div>
    </article>
  )
}

export function Chat({
  backend,
  room,
  rooms,
  openMenu,
  onRoomUpdated,
  onRoomDeleted,
  refresh,
  sidecar,
  binaryUpload,
  mobile,
  sidebarButton,
}: {
  backend: Backend
  room: Room
  rooms: Room[]
  openMenu: () => void
  onRoomUpdated: (room: Room) => void
  onRoomDeleted: (roomId: string) => void
  refresh: (boost?: boolean) => void
  sidecar: boolean
  binaryUpload: boolean
  mobile: boolean
  sidebarButton: ReactNode
}) {
  const present = roomAgents(room)
  const [initialWorkspace] = useState(() => loadWorkspace(backend.id, room.id))
  const [filter, setFilter] = useState<MessageFilter>(
    initialWorkspace?.filter === 'mine' ? 'mine' : 'all',
  )
  const [filterOpen, setFilterOpen] = useState(false)
  const [preview, setPreview] = useState<ImageAttachment | null>(null)
  const openPreview = setPreview
  const [inspectorStack, setInspectorStack] = useState<InspectorItem[]>(() => {
    const saved = initialWorkspace?.inspectorStack
    if (!Array.isArray(saved)) return []
    return saved
      .filter((item) =>
        item?.kind === 'message'
          ? typeof item.id === 'number'
          : item?.kind === 'artifact' && !!item.target && typeof item.target.path === 'string',
      )
      .map((item) =>
        item.kind === 'message'
          ? { kind: 'message', id: item.id, ...(item.mode ? { mode: item.mode } : {}) }
          : item,
      )
  })
  const [inspectorExpanded, setInspectorExpanded] = useState(
    initialWorkspace?.inspectorExpanded === true,
  )
  const [splitRatio, setSplitRatio] = useState(() =>
    normalizeSplitRatio(initialWorkspace?.splitRatio),
  )
  const [posting, setPosting] = useState(false)
  const [pending, setPending] = useState<Message>()
  const [error, setError] = useState('')
  const [historyError, setHistoryError] = useState('')
  const [info, setInfo] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState(room.name)
  const [infoName, setInfoName] = useState(room.name)
  const [infoError, setInfoError] = useState('')
  const [manageDirty, setManageDirty] = useState(false)
  const [savingTitle, setSavingTitle] = useState(false)
  const [messages, setMessages] = useState<Message[]>([])
  const [activeToolsId, setActiveToolsId] = useState<number | null>(null)
  const [queued, setQueued] = useState<Note[]>(() =>
    Array.isArray(initialWorkspace?.queued)
      ? initialWorkspace!.queued.filter((note) => note && typeof note.id === 'number')
      : [],
  )
  const [pinnedMessages, setPinnedMessages] = useState<Record<number, Message>>({})
  const pinnedRequests = useRef<Map<number, Promise<Message | undefined>>>(new Map())
  const [review, setReview] = useState<Note[] | 'draft'>()
  const activeInspector = inspectorStack.at(-1)
  const previousInspector =
    inspectorStack.length > 1 ? inspectorStack[inspectorStack.length - 2] : undefined
  const reader =
    activeInspector?.kind === 'message'
      ? messages.find((m) => m.id === activeInspector.id) ?? pinnedMessages[activeInspector.id]
      : undefined
  const artifact = activeInspector?.kind === 'artifact' ? activeInspector.target : undefined
  const queue = (note: Note) =>
    setQueued((old) =>
      old.some((n) => n.id === note.id)
        ? old.map((n) => (n.id === note.id ? note : n))
        : [...old, note],
    )
  const detach = (note: Note) => setQueued((old) => old.filter((n) => n.id !== note.id))
  function inspectorTitle(item?: InspectorItem): string | undefined {
    if (!item) return undefined
    if (item.kind === 'message') {
      const found = messages.find((x) => x.id === item.id) ?? pinnedMessages[item.id]
      return found ? label[found.from] + ' · ' + t('message_number', found.id) : t('details')
    }
    return item.target.nameHint || item.target.path.split(/[\\/]/).pop() || item.target.path
  }
  function openMessageRoot(id: number, ids?: number[]) {
    setInspectorStack([{ kind: 'message', id, ids }])
  }
  function openArtifactRoot(target: LocalArtifactHref, sender: Actor, messageId: number) {
    setInspectorStack([{ kind: 'artifact', target: { ...target, sender, messageId } }])
  }
  function openImageArtifactRoot(image: ImageAttachment, message: Message) {
    setInspectorStack([
      {
        kind: 'artifact',
        target: {
          path: image.path || 'media/' + image.id,
          sender: message.from,
          messageId: message.id,
          mediaId: attachmentKind(image) === 'image' ? image.id : undefined,
          nameHint: image.name,
        },
      },
    ])
  }
  function pushArtifact(target: LocalArtifactHref, sender: Actor, messageId: number) {
    setInspectorStack((prev) => [
      ...prev,
      { kind: 'artifact', target: { ...target, sender, messageId } },
    ])
  }
  function pushImageArtifact(image: ImageAttachment, message: Message) {
    setInspectorStack((prev) => [
      ...prev,
      {
        kind: 'artifact',
        target: {
          path: image.path || 'media/' + image.id,
          sender: message.from,
          messageId: message.id,
          mediaId: attachmentKind(image) === 'image' ? image.id : undefined,
          nameHint: image.name,
        },
      },
    ])
  }
  function popInspector() {
    setInspectorStack((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev))
  }
  function closeInspector() {
    setInspectorStack([])
    setInspectorExpanded(false)
  }
  function updateActiveInspectorMode(mode: 'preview' | 'source') {
    setInspectorStack((prev) => {
      if (!prev.length) return prev
      const top = prev[prev.length - 1]
      if (top.mode === mode) return prev
      const next = prev.slice()
      next[next.length - 1] = { ...top, mode }
      return next
    })
  }
  const [older, setOlder] = useState(false)
  const [loading, setLoading] = useState(false)
  const [jump, setJump] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const newest = useRef(0)
  const feed = useRef<HTMLDivElement>(null)
  const dock = useRef<HTMLDivElement>(null)
  const filterRef = useRef<HTMLDivElement>(null)
  const titleInputRef = useRef<HTMLInputElement>(null)
  const committingTitleRef = useRef(false)
  const composerRef = useRef<ComposerHandle>(null)
  const sticky = useRef(initialWorkspace?.scroll?.stickyBottom ?? true)
  const pinnedTop = useRef(0)
  const preserve = useRef(0)
  const restoreScrollRef = useRef<number | null>(
    initialWorkspace?.scroll && !initialWorkspace.scroll.stickyBottom
      ? Math.max(0, initialWorkspace.scroll.scrollTop)
      : null,
  )
  const scrollPosRef = useRef<ScrollPosition>(
    initialWorkspace?.scroll ?? { stickyBottom: sticky.current, scrollTop: 0 },
  )
  const scrollSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const request = useRef({
    key: '',
    body: '',
    to: '' as MentionTarget | '',
    images: [] as DraftImage[],
    notes: '',
  })
  const wideSplit = useSyncExternalStore(watchSplitLayout, () => splitMedia.matches)
  const endpoint = 'rooms/' + room.id
  const paneOpen = Boolean(
    wideSplit &&
      !inspectorExpanded &&
      ((reader && activeInspector?.kind === 'message') || artifact),
  )

  useEffect(() => {
    patchWorkspace(backend.id, room.id, { filter })
  }, [filter, backend.id, room.id])

  useEffect(() => {
    patchWorkspace(backend.id, room.id, { queued })
  }, [queued, backend.id, room.id])

  useEffect(() => {
    patchWorkspace(backend.id, room.id, { inspectorStack, inspectorExpanded })
  }, [inspectorStack, inspectorExpanded, backend.id, room.id])

  function resizeSplit(ratio: number) {
    setSplitRatio(ratio)
    patchWorkspace(backend.id, room.id, { splitRatio: ratio })
  }

  useEffect(() => {
    const top = inspectorStack.at(-1)
    if (
      top?.kind === 'message' &&
      loaded &&
      !messages.some((m) => m.id === top.id) &&
      !pinnedMessages[top.id]
    ) {
      void fetchPinnedMessage(top.id)
    }
  }, [inspectorStack, messages, pinnedMessages, loaded])

  function persistScrollNow() {
    if (scrollSaveTimer.current) {
      clearTimeout(scrollSaveTimer.current)
      scrollSaveTimer.current = null
    }
    patchWorkspace(backend.id, room.id, { scroll: scrollPosRef.current })
  }

  function scheduleScrollPersist() {
    if (scrollSaveTimer.current) clearTimeout(scrollSaveTimer.current)
    scrollSaveTimer.current = setTimeout(() => {
      scrollSaveTimer.current = null
      patchWorkspace(backend.id, room.id, { scroll: scrollPosRef.current })
    }, 150)
  }

  useEffect(() => {
    const flush = () => persistScrollNow()
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      persistScrollNow()
    }
  }, [backend.id, room.id])

  async function fetchPinnedMessage(id: number): Promise<Message | undefined> {
    const existing = messages.find((m) => m.id === id) ?? pinnedMessages[id]
    if (existing) return existing
    const pendingRequest = pinnedRequests.current.get(id)
    if (pendingRequest) return pendingRequest
    const request = api<Message[]>(backend, `${endpoint}/messages?before=${id + 1}`)
      .then((page) => {
        const found = page.find((m) => m.id === id)
        if (found) setPinnedMessages((old) => ({ ...old, [id]: found }))
        return found
      })
      .catch((e) => {
        setError((e as Error).message)
        return undefined
      })
      .finally(() => {
        pinnedRequests.current.delete(id)
      })
    pinnedRequests.current.set(id, request)
    return request
  }

  async function openPin(pin: Pin) {
    if (pin.target_type === 'message' && typeof pin.message_id === 'number') {
      const found = await fetchPinnedMessage(pin.message_id)
      if (!found) return
      setInspectorStack([{ kind: 'message', id: pin.message_id }])
      return
    }
    if (pin.target_type === 'artifact') {
      const path = pin.path || (pin.media_id ? 'media/' + pin.media_id : '')
      if (!path) return
      setInspectorStack([
        {
          kind: 'artifact',
          target: {
            path,
            line: pin.line,
            endLine: pin.end_line,
            sender: pin.sender,
            messageId: pin.message_id,
            mediaId: pin.media_id,
            nameHint: pin.title,
          },
        },
      ])
    }
  }

  async function togglePin(request: PinRequest, unpinId?: number) {
    try {
      const updated = unpinId
        ? await api<Room>(backend, `${endpoint}/pins/delete`, { id: unpinId })
        : await api<Room>(backend, `${endpoint}/pins`, request)
      onRoomUpdated(updated)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  function mentionAgent(a: Agent) {
    setError('')
    composerRef.current?.insertMention(a)
  }

  useLayoutEffect(() => {
    if (editingTitle && titleInputRef.current) {
      titleInputRef.current.focus()
      titleInputRef.current.select()
    }
  }, [editingTitle])

  function closeManager() {
    if (manageDirty && !window.confirm(t('discard'))) return
    setManageDirty(false)
    setInfo(false)
  }

  async function renameRoom(rawName: string, onFail: (msg: string) => void): Promise<Room | null> {
    const next = rawName.trim()
    if (!next) {
      onFail(t('empty_name'))
      return null
    }
    if (next === room.name) return room
    setSavingTitle(true)
    try {
      const updated = await api<Room>(backend, endpoint + '/name', { name: next })
      onRoomUpdated(updated)
      refresh()
      return updated
    } catch (e) {
      onFail((e as Error).message)
      return null
    } finally {
      setSavingTitle(false)
    }
  }

  function startEditTitle() {
    setError('')
    setTitleDraft(room.name)
    committingTitleRef.current = false
    setEditingTitle(true)
  }

  function cancelEditTitle() {
    committingTitleRef.current = true
    setTitleDraft(room.name)
    setEditingTitle(false)
  }

  async function commitInlineTitle() {
    if (committingTitleRef.current) return
    const next = titleDraft.trim()
    if (!next || next === room.name) {
      committingTitleRef.current = true
      setTitleDraft(room.name)
      setEditingTitle(false)
      return
    }
    committingTitleRef.current = true
    const updated = await renameRoom(next, setError)
    if (updated) {
      setEditingTitle(false)
    } else {
      committingTitleRef.current = false
    }
  }

  function scroller() {
    return mobile ? document.documentElement : feed.current!
  }
  function bottom() {
    if (!feed.current) return
    const el = scroller()
    el.scrollTop = el.scrollHeight
    pinnedTop.current = el.scrollTop
    sticky.current = true
    scrollPosRef.current = { stickyBottom: true, scrollTop: el.scrollTop }
    scheduleScrollPersist()
    setJump(false)
  }

  useEffect(() => {
    if (!filterOpen) return
    const onOutside = (e: PointerEvent) => {
      if (filterRef.current && !filterRef.current.contains(e.target as Node)) {
        setFilterOpen(false)
      }
    }
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFilterOpen(false)
    }
    document.addEventListener('pointerdown', onOutside)
    document.addEventListener('keydown', onEsc)
    return () => {
      document.removeEventListener('pointerdown', onOutside)
      document.removeEventListener('keydown', onEsc)
    }
  }, [filterOpen])

  useEffect(() => {
    newest.current = 0
    setMessages([])
    setOlder(false)
    setLoaded(false)
  }, [filter])

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const query = filter === 'mine' ? '?filter=mine' : ''
    let pending = false
    async function sync() {
      if (document.hidden) {
        pending = true
        return
      }
      pending = false
      try {
        const page = await api<Message[]>(backend, endpoint + '/messages' + query)
        if (!active) return
        setHistoryError('')
        setMessages((old) => {
          if (!old.length || !page.length || page[0].id > old[old.length - 1].id) return page
          return [...old.filter((m) => m.id < page[0].id), ...page]
        })
        if (!newest.current || page.length < 50 || page[0].id > newest.current)
          setOlder(page.length === 50)
        newest.current = page.at(-1)?.id || 0
        setLoaded(true)
      } catch (e) {
        if (active) {
          setHistoryError((e as Error).message)
          timer = setTimeout(sync, 4000)
        }
      }
    }
    function resume() {
      if (pending && !document.hidden) void sync()
    }
    document.addEventListener('visibilitychange', resume)
    void sync()
    return () => {
      document.removeEventListener('visibilitychange', resume)
      active = false
      clearTimeout(timer)
    }
  }, [room.revision, endpoint, backend.url, backend.key, filter])

  useLayoutEffect(() => {
    const el = scroller()
    const target = mobile ? window : el
    const onScroll = () => {
      if (sticky.current && el.scrollTop === pinnedTop.current) return
      sticky.current = el.scrollHeight - el.scrollTop - el.clientHeight < 52
      pinnedTop.current = el.scrollTop
      scrollPosRef.current = { stickyBottom: sticky.current, scrollTop: el.scrollTop }
      scheduleScrollPersist()
      setJump(!sticky.current)
    }
    const resize = () => {
      if (sticky.current) bottom()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(feed.current!.firstElementChild!)
    observer.observe(mobile ? dock.current! : el)
    target.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', resize)
    resize()
    return () => {
      observer.disconnect()
      target.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', resize)
    }
  }, [mobile])

  async function loadEarlier() {
    setLoading(true)
    try {
      const extra = filter === 'mine' ? '&filter=mine' : ''
      const page = await api<Message[]>(
        backend,
        endpoint + '/messages?before=' + messages[0].id + extra,
      )
      if (!feed.current) return
      setHistoryError('')
      const el = scroller()
      preserve.current = el.scrollHeight - el.scrollTop
      setOlder(page.length === 50)
      setMessages((old) => [...page, ...old])
    } catch (e) {
      setHistoryError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }

  useLayoutEffect(() => {
    const el = scroller()
    if (restoreScrollRef.current !== null && messages.length > 0) {
      const target = restoreScrollRef.current
      restoreScrollRef.current = null
      sticky.current = false
      pinnedTop.current = target
      el.scrollTop = target
      scrollPosRef.current = { stickyBottom: false, scrollTop: el.scrollTop }
      setJump(el.scrollHeight - el.scrollTop - el.clientHeight >= 52)
      scheduleScrollPersist()
    } else if (preserve.current) {
      el.scrollTop = el.scrollHeight - preserve.current
      preserve.current = 0
      pinnedTop.current = el.scrollTop
      scrollPosRef.current = { stickyBottom: sticky.current, scrollTop: el.scrollTop }
      scheduleScrollPersist()
    } else if (sticky.current) bottom()
  }, [messages, pending])

  async function send(
    body: string,
    to: MentionTarget,
    draftImages: DraftImage[],
    explicitSingle: Agent | null,
  ) {
    if (
      posting ||
      (!body.trim() && draftImages.length === 0 && !queued.length) ||
      room.archived ||
      !present.length
    )
      return
    setError('')
    setPosting(true)
    const effectiveTo: MentionTarget = to === 'all' && present.length === 1 ? present[0] : to
    const sameImages =
      request.current.images.length === draftImages.length &&
      request.current.images.every((x, i) => x.id === draftImages[i].id)
    const ids = queued.map((n) => n.id)
    const notes = ids.join(',')
    if (
      request.current.body !== body ||
      request.current.to !== effectiveTo ||
      !sameImages ||
      request.current.notes !== notes
    ) {
      request.current = { to: effectiveTo, body, key: nonce(), images: draftImages, notes }
    }
    const req = {
      to: effectiveTo,
      body,
      key: request.current.key,
      ...(ids.length ? { comment_ids: ids } : {}),
    }
    const targets: Agent[] = effectiveTo === 'all' ? present : [effectiveTo]
    const startedAt = Date.now()
    setPending({
      id: -startedAt,
      comment_batch: queued,
      from: 'user',
      to: effectiveTo,
      body,
      images: draftImages,
      status: 'sending',
      deliveries: targets.map((t) => ({ to: t, status: 'sending' })),
      time: startedAt,
    })
    composerRef.current?.clear(explicitSingle)
    try {
      const data = await uploadBody(req, draftImages, binaryUpload)
      const m = await api<Message>(backend, endpoint + '/messages', data)
      request.current = { key: '', body: '', to: '', images: [], notes: '' }
      if (queued.length && m.status === 'failed') {
        composerRef.current?.restore(body, effectiveTo, draftImages)
        setError(t('partial_delivery'))
      } else {
        setQueued((old) => old.filter((n) => !ids.includes(n.id)))
      }
      setPending(undefined)
      setMessages((old) =>
        old.some((x) => x.id === m.id) ? old.map((x) => (x.id === m.id ? m : x)) : [...old, m],
      )
      bottom()
      refresh(true)
    } catch (e) {
      setPending(undefined)
      composerRef.current?.restore(body, effectiveTo, draftImages)
      setError((e as Error).message)
    } finally {
      setPosting(false)
    }
  }

  async function archive() {
    try {
      await api(backend, endpoint + '/archive', {})
      refresh()
      setInfo(false)
    } catch (e) {
      setError((e as Error).message)
      setInfo(false)
    }
  }

  async function removeRoom() {
    if (deleting) return
    setDeleting(true)
    setError('')
    setInfoError('')
    try {
      await api(backend, endpoint + '/delete', {})
      setInfo(false)
      onRoomDeleted(room.id)
    } catch (e) {
      const msg = (e as Error).message
      if (info) setInfoError(msg)
      else setError(msg)
      setDeleting(false)
    }
  }

  const filteredMessages =
    filter === 'mine' ? messages.filter((m) => m.from === 'user' || m.to === 'user') : messages
  const showPending =
    pending &&
    !filteredMessages.some(
      (m) =>
        m.from === 'user' &&
        m.body === pending.body &&
        m.to === pending.to &&
        (m.images?.length || 0) === (pending.images?.length || 0) &&
        m.time >= pending.time - 5000,
    )
  const visibleMessages = showPending ? [...filteredMessages, pending] : filteredMessages
  const pins = room.pins || []
  const activeMessagePin = reader
    ? pins.find((pin) => pin.target_type === 'message' && pin.message_id === reader.id)
    : undefined

  const managerActions = !room.archived ? (
    confirm ? (
      <>
        <span className="footerConfirmText">
          {present.length === 1 ? t('release_one') : t('release_many', present.length)}
        </span>
        <button className="primary smallBtn" onClick={archive}>
          {t('confirm_archive')}
        </button>
      </>
    ) : (
      <button className="bare smallBtn" onClick={() => setConfirm(true)}>
        <Archive size={16} />
        {t('archive_studio')}
      </button>
    )
  ) : confirm ? (
    <>
      <span className="footerConfirmText">{t('delete_warning')}</span>
      <button
        className="primary smallBtn dangerPrimary"
        disabled={deleting}
        onClick={() => void removeRoom()}
      >
        {t('confirm_delete')}
      </button>
    </>
  ) : (
    <button className="bare smallBtn dangerText" onClick={() => setConfirm(true)}>
      <Trash2 size={16} />
      {t('delete_studio')}
    </button>
  )

  return (
    <>
      <main className="chat">
      <header className="title">
        {sidebarButton}
        <button aria-label={t('studio_menu')} className="icon mobile studioMenu" onClick={openMenu}>
          <Menu />
        </button>
        {editingTitle ? (
          <input
            ref={titleInputRef}
            aria-label={t('edit_name')}
            className="titleEditInput"
            value={titleDraft}
            maxLength={100}
            disabled={savingTitle}
            onChange={(e) => setTitleDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter') {
                e.preventDefault()
                void commitInlineTitle()
              } else if (e.key === 'Escape') {
                e.preventDefault()
                cancelEditTitle()
              }
            }}
            onBlur={() => void commitInlineTitle()}
          />
        ) : (
          <>
            <h1
              className="editableTitle"
              title={mobile ? t('tap_name') : t('double_tap_name')}
              onClick={mobile ? startEditTitle : undefined}
              onDoubleClick={startEditTitle}
            >
              {room.name}
            </h1>
            <span className="memberCount" aria-label={t('member_count', 1 + present.length)}>
              {t('parenthesized', 1 + present.length)}
            </span>
          </>
        )}
        {room.archived && <span className="badge">{t('archived')}</span>}
        <div className="titleTools">
          {!room.archived && !editingTitle && (
            <div className="agentStatusBar" role="group" aria-label={t('members')}>
              {present.map((agent) => {
                const member = room.members[agent]
                const state = agentStates.includes(member?.state as AgentState)
                  ? (member!.state as AgentState)
                  : 'idle'
                return (
                  <AgentStatusOrb
                    key={agent}
                    agent={agent}
                    state={agent === 'codex' && room.prompts?.some(p => p.blocking) ? 'waiting' : state}
                    detail={member?.state_detail}
                    onPick={mentionAgent}
                  />
                )
              })}
            </div>
          )}
          <div className="filterWrap" ref={filterRef}>
            <button
              type="button"
              className={'icon filterBtn ' + (filter === 'mine' ? 'active' : '')}
              aria-label={t('filter')}
              aria-expanded={filterOpen}
              title={filter === 'mine' ? t('filter_mine') : t('filter')}
              onClick={() => setFilterOpen((v) => !v)}
            >
              <ListFilter />
              {filter === 'mine' && <span className="filterTag">{t('mine')}</span>}
            </button>
            {filterOpen && (
              <div className="filterMenu" role="menu" aria-label={t('filter_label')}>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={filter === 'all'}
                  className={'filterOption ' + (filter === 'all' ? 'current' : '')}
                  onClick={() => {
                    setFilter('all')
                    setFilterOpen(false)
                  }}
                >
                  <span className="filterOptionText">
                    <b>{t('all_filter')}</b>
                    <small>{t('show_all')}</small>
                  </span>
                  {filter === 'all' && <Check size={15} />}
                </button>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={filter === 'mine'}
                  className={'filterOption ' + (filter === 'mine' ? 'current' : '')}
                  onClick={() => {
                    setFilter('mine')
                    setFilterOpen(false)
                  }}
                >
                  <span className="filterOptionText">
                    <b>{t('mine')}</b>
                    <small>{t('show_mine')}</small>
                  </span>
                  {filter === 'mine' && <Check size={15} />}
                </button>
              </div>
            )}
          </div>
          <FullscreenButton mobile={mobile} onError={setError} />
          <button
            className="icon"
            onClick={() => {
              setInfoName(room.name)
              setInfoError('')
              setManageDirty(false)
              setInfo(true)
              setConfirm(false)
            }}
            aria-label={t('manage_studio')}
            title={t('manage_studio')}
          >
            <Ellipsis />
          </button>
        </div>
      </header>
      <div className="timeline">
        <PinDrawer
          backendId={backend.id}
          roomId={room.id}
          pins={pins}
          activeInspector={activeInspector}
          onOpen={(pin) => void openPin(pin)}
        />
        <div className="feed" ref={feed}>
          <div className="stream">
            {older && (
              <button className="bare earlier" onClick={loadEarlier} disabled={loading}>
                <ArrowUp size={15} />
                {t('earlier')}
              </button>
            )}
            {!visibleMessages.length && loaded && (
              <div className="silence">
                <div className="doodle">
                  {present.map((a, i) => (
                    <Fragment key={a}>
                      {i > 0 && <ArrowLeftRight />}
                      <Avatar who={a} />
                    </Fragment>
                  ))}
                </div>
                <h2>
                  {filter === 'mine'
                    ? t('no_mine')
                    : room.archived
                      ? t('no_history')
                      : present.length === 1
                        ? t('studio_created')
                        : t('paired')}
                </h2>
                {filter === 'mine' ? (
                  <button className="bare" onClick={() => setFilter('all')}>
                    {t('view_all')}
                  </button>
                ) : (
                  !room.archived && (
                    <p>
                      {present.length === 1 ? t('one_hint', label[present[0]]) : t('send_hint')}
                    </p>
                  )
                )}
              </div>
            )}
            {visibleMessages.map((m, i) => (
              <div key={m.id}>
                {(!i || date(visibleMessages[i - 1].time) !== date(m.time)) && (
                  <div className="date">{date(m.time)}</div>
                )}
                <Bubble
                  backend={backend}
                  roomId={room.id}
                  m={m}
                  present={present}
                  toolsOpen={activeToolsId === m.id}
                  onToggleTools={() =>
                    setActiveToolsId((old) => (old === m.id ? null : m.id))
                  }
                  open={(ids) => openMessageRoot(m.id, ids)}
                  inspect={setReview}
                  choose={mentionAgent}
                  closed={room.archived}
                  onPreview={(image) => {
                    if (m.id > 0) openImageArtifactRoot(image, m)
                    else openPreview(image)
                  }}
                  onOpenArtifact={(target) => openArtifactRoot(target, m.from, m.id)}
                />
              </div>
            ))}
            {historyError && <p role="alert">{historyError}</p>}
          </div>
        </div>
      </div>
      <div className="dock" ref={dock}>
        {jump && (
          <button className="jump primary" onClick={bottom}>
            <ArrowDown size={16} />
            {t('latest')}
          </button>
        )}
        {error && (
          <div role="alert" className="sendError" onClick={() => setError('')}>
            {error}
          </div>
        )}
        {room.archived ? (
          <div className="archived">
            <span>{present.length === 1 ? t('released') : t('released_all')}</span>
            {confirmDelete ? (
              <div className="archivedActions">
                <button
                  type="button"
                  className="bare"
                  disabled={deleting}
                  onClick={() => setConfirmDelete(false)}
                >
                  {t('cancel')}
                </button>
                <button
                  type="button"
                  className="bare dangerText"
                  disabled={deleting}
                  onClick={() => void removeRoom()}
                >
                  {t('confirm_delete')}
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="bare dangerText"
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 size={15} />
                {t('delete_studio')}
              </button>
            )}
          </div>
        ) : (
          <div className="bottom">
            <Questions backend={backend} room={room} refresh={() => refresh(true)} />
            <Composer
              ref={composerRef}
              backendId={backend.id}
              room={room}
              mobile={mobile}
              sidecar={sidecar}
              posting={posting}
              commentAttachment={
                queued.length > 0 ? (
                  <NoteChip draft notes={queued} open={() => setReview('draft')} />
                ) : null
              }
              hasQueuedComments={queued.length > 0}
              onClearQueued={() => {
                setQueued([])
                setReview(undefined)
              }}
              onError={setError}
              onPreview={openPreview}
              onSend={(body, to, imgs, explicitSingle) => void send(body, to, imgs, explicitSingle)}
            />
          </div>
        )}
      </div>
      {review && (
        <NoteList
          title={review === 'draft' ? t('draft_comments') : t('sent_comments')}
          notes={review === 'draft' ? queued : review}
          close={() => setReview(undefined)}
          detach={review === 'draft' && !posting ? detach : undefined}
        />
      )}
      {preview && (
        <Modal title={preview.name} close={() => setPreview(null)} wide>
          <div className="lightbox">
            <Picture image={preview} backend={backend} full />
          </div>
        </Modal>
      )}
      {info && (
        <Modal title={t('manage_studio')} close={closeManager} className="studioDialog">
          <ManageMembers
            backend={backend}
            room={room}
            rooms={rooms}
            name={infoName}
            onNameChange={setInfoName}
            onRename={renameRoom}
            close={() => {
              setManageDirty(false)
              setInfo(false)
            }}
            onDirtyChange={setManageDirty}
            onSaved={(updated) => {
              setInfoName(updated.name)
              onRoomUpdated(updated)
              refresh()
            }}
            onPinsUpdated={(updated) => onRoomUpdated(updated)}
            onOpenPin={(pin) => {
              setManageDirty(false)
              setInfo(false)
              void openPin(pin)
            }}
            footerLeading={managerActions}
          />
          {infoError && <p role="alert">{infoError}</p>}
        </Modal>
      )}
      </main>
      {paneOpen && <SplitResizer ratio={splitRatio} onChange={resizeSplit} />}
      {reader && activeInspector?.kind === 'message' && (
        <Reader
          key={`reader-${inspectorStack.length}-${reader.id}-${wideSplit && !inspectorExpanded ? 'pane' : 'modal'}`}
          backend={backend}
          message={reader}
          endpoint={endpoint}
          readonly={room.archived || posting}
          queued={queued}
          queue={queue}
          detach={detach}
          initial={activeInspector.ids}
          artifactRoomId={room.id}
          presentation={wideSplit && !inspectorExpanded ? 'pane' : 'modal'}
          expanded={wideSplit && inspectorExpanded}
          onToggleExpand={wideSplit ? () => setInspectorExpanded((v) => !v) : undefined}
          onBack={inspectorStack.length > 1 ? popInspector : undefined}
          backTitle={inspectorTitle(previousInspector)}
          pinned={Boolean(activeMessagePin)}
          onTogglePin={
            !room.archived && reader.id > 0
              ? () => void togglePin(messagePinRequest(reader), activeMessagePin?.id)
              : undefined
          }
          initialMode={activeInspector.mode}
          onModeChange={updateActiveInspectorMode}
          onOpenArtifact={(target) => pushArtifact(target, reader.from, reader.id)}
          update={(comments) => {
            setMessages((old) => old.map((m) => (m.id === reader.id ? { ...m, comments } : m)))
            refresh()
          }}
          close={closeInspector}
        >
          {!!reader.comment_batch?.length && (
            <div className="msgBatch withBelow">
              <NoteChip notes={reader.comment_batch} open={() => setReview(reader.comment_batch!)} />
            </div>
          )}
          {reader.images?.length ? (
            <div className="msgImages withText">
              {reader.images.map((img) => (
                <Picture
                  key={img.id}
                  backend={backend}
                  image={img}
                  onPreview={(image) => pushImageArtifact(image, reader)}
                />
              ))}
            </div>
          ) : null}
        </Reader>
      )}
      {artifact && (
        <ArtifactViewer
          key={`artifact-${inspectorStack.length}-${artifact.path}-${artifact.messageId ?? ''}-${artifact.line ?? ''}`}
          request={artifact}
          backend={backend}
          room={room}
          readonly={room.archived || posting}
          queued={queued}
          queue={queue}
          detach={detach}
          presentation={wideSplit && !inspectorExpanded ? 'pane' : 'modal'}
          expanded={wideSplit && inspectorExpanded}
          onToggleExpand={wideSplit ? () => setInspectorExpanded((v) => !v) : undefined}
          onBack={inspectorStack.length > 1 ? popInspector : undefined}
          backTitle={inspectorTitle(previousInspector)}
          initialMode={
            activeInspector?.kind === 'artifact' ? activeInspector.mode : undefined
          }
          onModeChange={updateActiveInspectorMode}
          onPinToggle={(request, unpinId) => void togglePin(request, unpinId)}
          onClose={closeInspector}
          onChanged={refresh}
          onNavigate={(next) =>
            setInspectorStack((prev) => [
              ...prev,
              {
                kind: 'artifact',
                target: {
                  path: next.path,
                  line: next.line,
                  endLine: next.endLine,
                  sender: artifact.sender,
                  messageId: artifact.messageId,
                },
              },
            ])
          }
        />
      )}
    </>
  )
}
