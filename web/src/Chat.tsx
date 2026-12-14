import { useState, useRef, useEffect, useLayoutEffect, useSyncExternalStore } from 'react'
import { MessageBody } from './MessageBody'
import {
  Archive,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowLeftRight,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Clock3,
  Ellipsis,
  Folder,
  Maximize,
  Menu,
  Minimize,
  Send,
  TriangleAlert,
} from 'lucide-react'
import {
  agents,
  api,
  Avatar,
  label,
  Modal,
  CopyText,
  nonce,
  type Agent,
  type Message,
  type Room,
} from './shared'

const compact = window.matchMedia('(max-width: 760px), (max-height: 550px) and (pointer: coarse)')
function watchLayout(change: () => void) {
  compact.addEventListener('change', change)
  return () => compact.removeEventListener('change', change)
}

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

const status = {
  posted: '已发到工作室',
  sending: '发送中',
  queued: '已入队',
  accepted: '已提交',
  failed: '发送失败',
  unknown: '待核对',
}
const time = (t: number) => new Date(t).toTimeString().slice(0, 5)
const date = (t: number) =>
  new Date(t).toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' })
function Bubble({
  m,
  choose,
  closed,
}: {
  m: Message
  choose: (a: Agent) => void
  closed: boolean
}) {
  const [expand, setExpand] = useState(false)
  const long = m.body.length > 700 || m.body.split('\n').length > 12
  const bad = m.status === 'unknown' || m.status === 'failed'
  const who = m.from
  const user = who === 'user'
  return (
    <article className={'line ' + who}>
      {!user && (
        <button
          className="face"
          disabled={closed}
          onClick={() => choose(who)}
          title={'回复 ' + label[who]}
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
        <div className="bubble">
          <div className={'markdown ' + (long && !expand ? 'short' : '')}>
            <MessageBody text={m.body} />
          </div>
          {long && (
            <button className="bare more" onClick={() => setExpand(!expand)}>
              {expand ? '收起' : '展开全文'}
              {expand ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            </button>
          )}
        </div>
        <div className={'receipt ' + (bad ? 'bad' : '')} title={m.detail}>
          {bad ? <TriangleAlert /> : m.status === 'sending' ? <Clock3 /> : <CheckCheck />}
          {status[m.status]}
          {bad && ' · ' + m.detail}
          <CopyText text={m.body} />
        </div>
      </div>
    </article>
  )
}
export function Chat({
  room,
  openMenu,
  refresh,
  sidecar,
}: {
  room: Room
  openMenu: () => void
  refresh: () => void
  sidecar: boolean
}) {
  const [to, setTo] = useState<Agent>('codex')
  const [drafts, setDrafts] = useState({ codex: '', antigravity: '' })
  const [posting, setPosting] = useState(false)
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
  const input = useRef<HTMLTextAreaElement>(null)
  const sticky = useRef(true)
  const pinnedTop = useRef(0)
  const preserve = useRef(0)
  const request = useRef({ key: '', body: '', to: '' })
  const mobile = useSyncExternalStore(watchLayout, () => compact.matches)
  const endpoint = 'rooms/' + room.id
  const text = drafts[to]
  function select(a: Agent) {
    setError('')
    setTo(a)
    input.current?.focus({ preventScroll: true })
  }
  // Mobile uses document scrolling so Chrome can move its own toolbars.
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
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function sync() {
      try {
        const page = await api<Message[]>(endpoint + '/messages')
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
  }, [room.revision, endpoint])
  useLayoutEffect(() => {
    const el = scroller()
    const target = mobile ? window : el
    const onScroll = () => {
      // Formula fonts can change the document height between bottom() and
      // the scroll event it schedules. Only unpin if the reader moved.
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
      const page = await api<Message[]>(endpoint + '/messages?before=' + messages[0].id)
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
  }, [messages])
  useLayoutEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(145, el.scrollHeight) + 'px'
    if (sticky.current) bottom()
  }, [text, mobile, to])
  async function send() {
    if (posting || !text.trim() || room.archived) return
    setError('')
    setPosting(true)
    if (request.current.body !== text || request.current.to !== to)
      request.current = { to, body: text, key: nonce() }
    try {
      const m = await api<Message>(endpoint + '/messages', request.current)
      if (m.status !== 'unknown' && m.status !== 'sending') request.current.body = ''
      if (m.status === 'queued' || m.status === 'accepted')
        setDrafts((old) => (old[to] === text ? { ...old, [to]: '' } : old))
      else setError(m.detail || status[m.status])
      bottom()
      refresh()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setPosting(false)
    }
  }
  async function archive() {
    try {
      await api(endpoint + '/archive', {})
      refresh()
      setInfo(false)
    } catch (e) {
      setError((e as Error).message)
      setInfo(false)
    }
  }
  return (
    <main className="chat">
      <header className="title">
        <button aria-label="工作室菜单" className="icon mobile" onClick={openMenu}>
          <Menu />
        </button>
        <h1>{room.name}</h1>
        <span className="badge">{room.archived ? '已归档' : '双人工作室'}</span>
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
      </header>
      <div className="duo">
        {agents.map((a) => {
          const s = room[a]
          return (
            <button
              key={a}
              className={'member ' + a + (to === a && !room.archived ? ' chosen' : '')}
              disabled={room.archived}
              onClick={() => select(a)}
              aria-label={'发给 ' + label[a]}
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
            {!messages.length && loaded && (
              <div className="silence">
                <div className="doodle">
                  <Avatar who="codex" />
                  <ArrowLeftRight />
                  <Avatar who="antigravity" />
                </div>
                <h2>{room.archived ? '没有历史消息' : '会话已配对'}</h2>
                {!room.archived && (
                  <p>
                    {mobile
                      ? '在下方选择收件人，发送第一条消息。'
                      : '点击上方头像，给其中一位发送第一条消息。'}
                  </p>
                )}
              </div>
            )}
            {messages.map((m, i) => (
              <div key={m.id}>
                {(!i || date(messages[i - 1].time) !== date(m.time)) && (
                  <div className="date">{date(m.time)}</div>
                )}
                <Bubble m={m} choose={select} closed={room.archived} />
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
            <div className="composer">
              <textarea
                ref={input}
                aria-label="消息正文"
                placeholder={mobile ? '输入消息…' : '以用户身份发给 ' + label[to] + '…'}
                rows={1}
                value={text}
                maxLength={12000}
                onChange={(e) => setDrafts({ ...drafts, [to]: e.target.value })}
                onKeyDown={(e) => {
                  if (!e.nativeEvent.isComposing && e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    void send()
                  }
                }}
              />
              <div className="controls">
                <label className={'recipient ' + to}>
                  <Avatar who={to} />
                  {mobile ? label[to] : '发给 ' + label[to]}
                  <ChevronDown size={14} />
                  <select
                    aria-label="收件人"
                    value={to}
                    onChange={(e) => select(e.target.value as Agent)}
                  >
                    {agents.map((a) => (
                      <option key={a} value={a}>
                        {label[a]}
                      </option>
                    ))}
                  </select>
                </label>
                <span className="hint">
                  {to === 'antigravity' && !sidecar
                    ? 'StudioWire Sidecar 离线'
                    : 'Enter 发送 · Shift + Enter 换行'}
                </span>
                <button
                  aria-label="发送消息"
                  disabled={posting || !text.trim() || (to === 'antigravity' && !sidecar)}
                  className="send"
                  onClick={send}
                >
                  <ArrowUp size={21} strokeWidth={2.6} />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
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
