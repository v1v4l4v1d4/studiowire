import { useState, useRef, useEffect, useLayoutEffect, useSyncExternalStore } from 'react'
import { MessageBody } from './MessageBody'
import { Composer, type ComposerHandle, type DraftImage, type MentionTarget } from './Composer'
import {
  Archive,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowLeftRight,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Clock3,
  Ellipsis,
  Folder,
  ListFilter,
  Maximize,
  Menu,
  Minimize,
  Send,
  TriangleAlert,
} from 'lucide-react'
import {
  agents,
  api,
  apiBlob,
  Avatar,
  label,
  Modal,
  CopyText,
  nonce,
  type Agent,
  type Backend,
  type Delivery,
  type DeliveryStatus,
  type ImageAttachment,
  type ImageUpload,
  type Message,
  type Room,
} from './shared'

const compact = window.matchMedia('(max-width: 760px), (max-height: 550px) and (pointer: coarse)')
function watchLayout(change: () => void) {
  compact.addEventListener('change', change)
  return () => compact.removeEventListener('change', change)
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
  const name = active ? '退出全屏' : '进入全屏'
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
          onError('浏览器未能切换全屏，请重试')
        }
      }}
    >
      {active ? <Minimize /> : <Maximize />}
    </button>
  )
}

function AuthImage({
  backend,
  image,
  onPreview,
}: {
  backend: Backend
  image: ImageAttachment
  onPreview: (src: string, name: string) => void
}) {
  const [src, setSrc] = useState<string>(image.preview || '')
  useEffect(() => {
    if (image.preview) {
      setSrc(image.preview)
      return
    }
    let objectUrl = ''
    const controller = new AbortController()
    apiBlob(backend, 'media/' + image.id, controller.signal)
      .then((blob) => {
        objectUrl = URL.createObjectURL(blob)
        setSrc(objectUrl)
      })
      .catch(() => {})
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [backend.url, backend.key, image.id, image.preview])

  if (!src) return <div className="imgPlaceholder">{image.name}</div>
  return (
    <button
      type="button"
      className="msgThumb"
      aria-label={'查看图片 ' + image.name}
      onClick={() => onPreview(src, image.name)}
    >
      <img src={src} alt={image.name} />
    </button>
  )
}

const status: Record<DeliveryStatus, string> = {
  posted: '已发到工作室',
  sending: '发送中',
  queued: '已入队',
  accepted: '已提交',
  failed: '发送失败',
  unknown: '待核对',
}

function isDelivered(s: DeliveryStatus) {
  return s === 'queued' || s === 'accepted' || s === 'posted'
}

function messageDeliveries(m: Message): Delivery[] {
  if (m.deliveries && m.deliveries.length > 0) return m.deliveries
  if (m.to === 'all') {
    return [
      { to: 'codex', status: m.status, detail: m.detail },
      { to: 'antigravity', status: m.status, detail: m.detail },
    ]
  }
  if (m.to === 'codex' || m.to === 'antigravity') {
    return [{ to: m.to, status: m.status, detail: m.detail }]
  }
  return []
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

function DeliveryStatusBadge({ m }: { m: Message }) {
  const [pinned, setPinned] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [upward, setUpward] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const deliveries = messageDeliveries(m)
  const sentList = deliveries.filter((d) => isDelivered(d.status))
  const unsentList = deliveries.filter((d) => !isDelivered(d.status))
  const sendingCount = deliveries.filter((d) => d.status === 'sending').length
  const total = deliveries.length || 1
  const allDone = unsentList.length === 0 && sentList.length > 0
  const allFailed = sentList.length === 0 && sendingCount === 0
  const open = pinned || hovered

  useLayoutEffect(() => {
    const button = btnRef.current
    const card = cardRef.current
    if (!open || !button || !card) return
    const feed = button.closest('.feed')!
    const chat = feed.closest('.chat')!
    const title = chat.querySelector('.title')!
    const dock = chat.querySelector('.dock')!
    const viewport = window.visualViewport
    const position = () => {
      const anchor = button.getBoundingClientRect()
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
    ? `全部已发送（${sentList.length}/${total}）`
    : allFailed
      ? `未发送（0/${total}）`
      : `已发送 ${sentList.length}/${total}`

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
          aria-label="消息投递详情"
        >
          <div className="deliveryCol">
            <div className="deliveryHead">
              <strong>{sentList.length}</strong>
              <span>已发送</span>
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
              <span>未发送</span>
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
  new Date(t).toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' })

function Bubble({
  backend,
  m,
  choose,
  closed,
  onPreview,
}: {
  backend: Backend
  m: Message
  choose: (a: Agent) => void
  closed: boolean
  onPreview: (src: string, name: string) => void
}) {
  const [expand, setExpand] = useState(false)
  const long = m.body.length > 700 || m.body.split('\n').length > 12
  const bad = m.status === 'unknown' || m.status === 'failed'
  const who = m.from
  const user = who === 'user'
  const hasImages = !!m.images?.length
  const hasText = m.body.trim().length > 0
  return (
    <article className={'line ' + who}>
      {!user && (
        <button
          className="face"
          disabled={closed}
          onClick={() => choose(who)}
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
          <time title={new Date(m.time).toLocaleString()}>{time(m.time)}</time>
        </div>
        <div className="bubbleRow">
          {user && <DeliveryStatusBadge m={m} />}
          <div className="bubble">
            {hasImages && (
              <div className={'msgImages ' + (hasText ? 'withText' : '')}>
                {m.images!.map((img) => (
                  <AuthImage key={img.id} backend={backend} image={img} onPreview={onPreview} />
                ))}
              </div>
            )}
            {hasText && (
              <div className={'markdown ' + (long && !expand ? 'short' : '')}>
                <MessageBody text={m.body} />
              </div>
            )}
            {long && (
              <button className="bare more" onClick={() => setExpand(!expand)}>
                {expand ? '收起' : '展开全文'}
                {expand ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              </button>
            )}
          </div>
        </div>
        {user ? (
          hasText && (
            <div className="receipt userTools">
              <CopyText text={m.body} />
            </div>
          )
        ) : (
          <div className={'receipt ' + (bad ? 'bad' : '')} title={m.detail}>
            {bad ? <TriangleAlert /> : m.status === 'sending' ? <Clock3 /> : <CheckCheck />}
            {status[m.status]}
            {bad && ' · ' + m.detail}
            {hasText && <CopyText text={m.body} />}
          </div>
        )}
      </div>
    </article>
  )
}

export function Chat({
  backend,
  room,
  openMenu,
  refresh,
  sidecar,
}: {
  backend: Backend
  room: Room
  openMenu: () => void
  refresh: () => void
  sidecar: boolean
}) {
  const [targetHint, setTargetHint] = useState<MentionTarget>('all')
  const [filter, setFilter] = useState<MessageFilter>('all')
  const [filterOpen, setFilterOpen] = useState(false)
  const [preview, setPreview] = useState<{ src: string; name: string } | null>(null)
  const [posting, setPosting] = useState(false)
  const [pending, setPending] = useState<Message>()
  const [error, setError] = useState('')
  const [historyError, setHistoryError] = useState('')
  const [info, setInfo] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [messages, setMessages] = useState<Message[]>([])
  const [older, setOlder] = useState(false)
  const [loading, setLoading] = useState(false)
  const [jump, setJump] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const newest = useRef(0)
  const feed = useRef<HTMLDivElement>(null)
  const filterRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<ComposerHandle>(null)
  const sticky = useRef(true)
  const pinnedTop = useRef(0)
  const preserve = useRef(0)
  const request = useRef({
    key: '',
    body: '',
    to: '' as MentionTarget | '',
    images: [] as ImageUpload[],
  })
  const mobile = useSyncExternalStore(watchLayout, () => compact.matches)
  const endpoint = 'rooms/' + room.id

  function mentionAgent(a: Agent) {
    setError('')
    composerRef.current?.insertMention(a)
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
    async function sync() {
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
    void sync()
    return () => {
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
      setJump(!sticky.current)
    }
    const resize = () => {
      if (sticky.current) bottom()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(feed.current!.firstElementChild!)
    if (!mobile) observer.observe(el)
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
    if (preserve.current) {
      const el = scroller()
      el.scrollTop = el.scrollHeight - preserve.current
      preserve.current = 0
    } else if (sticky.current) bottom()
  }, [messages, pending])

  async function send(body: string, to: MentionTarget, draftImages: DraftImage[]) {
    if (posting || (!body.trim() && draftImages.length === 0) || room.archived) return
    setError('')
    setPosting(true)
    const uploads: ImageUpload[] = draftImages.map((img) => ({ name: img.name, data: img.dataUrl }))
    const sameImages =
      request.current.images.length === uploads.length &&
      request.current.images.every((x, i) => x.data === uploads[i].data)
    if (request.current.body !== body || request.current.to !== to || !sameImages) {
      request.current = { to, body, key: nonce(), images: uploads }
    }
    const req = {
      to,
      body,
      key: request.current.key,
      ...(uploads.length ? { images: uploads } : {}),
    }
    const targets: Agent[] = to === 'all' ? ['codex', 'antigravity'] : [to]
    const startedAt = Date.now()
    setPending({
      id: -startedAt,
      from: 'user',
      to,
      body,
      images: draftImages.map((img) => ({ id: img.id, name: img.name, preview: img.dataUrl })),
      status: 'sending',
      deliveries: targets.map((t) => ({ to: t, status: 'sending' })),
      time: startedAt,
    })
    composerRef.current?.clear()
    try {
      const m = await api<Message>(backend, endpoint + '/messages', req)
      request.current = { key: '', body: '', to: '', images: [] }
      setPending(undefined)
      setMessages((old) =>
        old.some((x) => x.id === m.id) ? old.map((x) => (x.id === m.id ? m : x)) : [...old, m],
      )
      bottom()
      refresh()
    } catch (e) {
      setPending(undefined)
      composerRef.current?.restore(body, to, draftImages)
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

  return (
    <main className="chat">
      <header className="title">
        <button aria-label="工作室菜单" className="icon mobile" onClick={openMenu}>
          <Menu />
        </button>
        <h1>{room.name}</h1>
        <span className="badge">{room.archived ? '已归档' : '双人工作室'}</span>
        <div className="titleTools">
          <div className="filterWrap" ref={filterRef}>
            <button
              type="button"
              className={'icon filterBtn ' + (filter === 'mine' ? 'active' : '')}
              aria-label="筛选消息"
              aria-expanded={filterOpen}
              title={filter === 'mine' ? '消息筛选：我参与' : '筛选消息'}
              onClick={() => setFilterOpen((v) => !v)}
            >
              <ListFilter />
              {filter === 'mine' && <span className="filterTag">我参与</span>}
            </button>
            {filterOpen && (
              <div className="filterMenu" role="menu" aria-label="消息筛选">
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
                    <b>全部</b>
                    <small>显示工作室全部消息</small>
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
                    <b>我参与</b>
                    <small>仅我发送和发送给我的消息</small>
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
              setInfo(true)
              setConfirm(false)
            }}
            aria-label="工作室详情"
            title="工作室详情"
          >
            <Ellipsis />
          </button>
        </div>
      </header>
      <div className="duo">
        {agents.map((a) => {
          const s = room[a]
          const targeted = targetHint === a
          return (
            <button
              key={a}
              className={'member ' + a + (targeted && !room.archived ? ' chosen' : '')}
              disabled={room.archived}
              onClick={() => mentionAgent(a)}
              aria-label={'@ ' + label[a]}
              title={s.path + '\n' + s.title + '\n' + s.id}
            >
              <Avatar who={a} />
              <span className="meta">
                <strong>
                  {label[a]}
                  <small>
                    <Folder size={13} />
                    {s.project}
                  </small>
                </strong>
                <span>{s.title}</span>
              </span>
              <Send className="hoverSend" size={17} />
            </button>
          )
        })}
        <span className="link">
          <ArrowLeftRight size={19} />
        </span>
      </div>
      <div className="timeline">
        <div className="feed" ref={feed}>
          <div className="stream">
            {older && (
              <button className="bare earlier" onClick={loadEarlier} disabled={loading}>
                <ArrowUp size={15} />
                加载更早消息
              </button>
            )}
            {!visibleMessages.length && loaded && (
              <div className="silence">
                <div className="doodle">
                  <Avatar who="codex" />
                  <ArrowLeftRight />
                  <Avatar who="antigravity" />
                </div>
                <h2>
                  {filter === 'mine'
                    ? '暂无我参与的消息'
                    : room.archived
                      ? '没有历史消息'
                      : '会话已配对'}
                </h2>
                {filter === 'mine' ? (
                  <button className="bare" onClick={() => setFilter('all')}>
                    查看全部消息
                  </button>
                ) : (
                  !room.archived && (
                    <p>
                      {mobile
                        ? '直接输入可同时发给两位，输入 @ 可指定成员。'
                        : '直接发送会同时投递给两位，输入 @ 或点击上方头像可指定成员。'}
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
                  m={m}
                  choose={mentionAgent}
                  closed={room.archived}
                  onPreview={(src, name) => setPreview({ src, name })}
                />
              </div>
            ))}
            {historyError && <p role="alert">{historyError}</p>}
          </div>
        </div>
      </div>
      <div className="dock">
        {jump && (
          <button className="jump primary" onClick={bottom}>
            <ArrowDown size={16} />
            回到最新
          </button>
        )}
        {error && (
          <div role="alert" className="sendError" onClick={() => setError('')}>
            {error}
          </div>
        )}
        {room.archived ? (
          <div className="archived">已归档 · 两个会话均已释放</div>
        ) : (
          <div className="bottom">
            <Composer
              ref={composerRef}
              room={room}
              mobile={mobile}
              sidecar={sidecar}
              posting={posting}
              onError={setError}
              onTargetChange={setTargetHint}
              onLayoutChange={() => {
                if (sticky.current) bottom()
              }}
              onSend={(body, to, imgs) => void send(body, to, imgs)}
            />
          </div>
        )}
      </div>
      {preview && (
        <Modal title={preview.name} close={() => setPreview(null)} wide>
          <div className="lightbox">
            <img src={preview.src} alt={preview.name} />
          </div>
        </Modal>
      )}
      {info && (
        <Modal title="工作室详情" close={() => setInfo(false)}>
          {agents.map((a) => (
            <div className="memberInfo" key={a}>
              <h3>
                <Avatar who={a} />
                {label[a]}
              </h3>
              <p>{room[a].title}</p>
              <span>
                {room[a].project} · {room[a].path}
              </span>
              <small>{a === 'codex' ? 'Session ID' : 'Conversation ID'}</small>
              <div className="snippet">
                <code>{room[a].id}</code>
                <CopyText text={room[a].id} />
              </div>
            </div>
          ))}
          {!room.archived && (
            <footer>
              {confirm ? (
                <>
                  <span>释放两个会话，保留工作室历史。</span>
                  <button className="primary" onClick={archive}>
                    确认归档
                  </button>
                </>
              ) : (
                <button className="bare" onClick={() => setConfirm(true)}>
                  <Archive size={16} />
                  归档工作室
                </button>
              )}
            </footer>
          )}
        </Modal>
      )}
    </main>
  )
}
