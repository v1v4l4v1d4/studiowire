import { useState, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Archive,
  ChevronDown,
  CircleHelp,
  LogOut,
  Menu,
  Plus,
  Radio,
  Waypoints,
  X,
} from 'lucide-react'
import { api, Avatar, CopyText, Mark, Modal, type Room, type State } from './shared'
import { Chat } from './Chat'
import { Create } from './Create'
import './style.css'

function Guide({ close }: { close: () => void }) {
  return (
    <Modal title="如何协作" close={close}>
      <div className="guide">
        <p>
          给两端各选一个会话。点击头像可以用你的身份发消息。对方在桌面端的普通回答只保留在原会话，调用以下工具发送的消息才会出现在这里。
        </p>
        <h3>
          <Avatar who="codex" />
          Codex
        </h3>
        <p>Codex 可以查看成员、回复你或向 Antigravity 发信。</p>
        {[
          'studiowire peers',
          "studiowire send --to user -- '已完成修改'",
          "studiowire send -- '请审阅这次修改'",
        ].map((s) => (
          <div key={s} className="snippet">
            <code>{s}</code>
            <CopyText text={s} />
          </div>
        ))}
        <h3>
          <Avatar who="antigravity" />
          Antigravity
        </h3>
        <p>
          让 Antigravity 使用 StudioWire 的 MCP 工具 <code>studio_peers</code> 查看成员，用{' '}
          <code>studio_send</code> 发信。填写 <code>to="user"</code> 回复你，省略收件人则发给
          Codex。每条新消息使用独立的 <code>request_id</code>。
        </p>
        <p>
          “已入队”和“已提交”仅记录投递回执。若会话正忙，请等待本轮结束。归档工作室后可以重新配对。
        </p>
      </div>
    </Modal>
  )
}
function Login({ refresh }: { refresh: () => Promise<boolean> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <div className="login">
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          const form = new FormData(e.currentTarget)
          setBusy(true)
          setError('')
          try {
            await api(
              'login',
              { remember: form.has('remember') },
              String(form.get('access')).trim(),
            )
            if (!(await refresh())) setError('登录未生效，请检查网络并允许此站点使用 Cookie')
          } catch (err) {
            setError(
              err instanceof Error && !(err instanceof TypeError)
                ? err.message
                : '连接失败，请重试',
            )
          } finally {
            setBusy(false)
          }
        }}
      >
        <Mark />
        <h1>StudioWire</h1>
        <p>请输入服务端的访问密钥</p>
        <code>~/.local/share/studiowire/access-key</code>
        <input
          name="access"
          aria-label="访问密钥"
          type="password"
          autoComplete="off"
          placeholder="访问密钥"
          required
        />
        <label className="remember">
          <input type="checkbox" name="remember" defaultChecked />
          记住此设备
        </label>
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={busy}>
          {busy ? '正在登录…' : '进入工作室'}
        </button>
      </form>
    </div>
  )
}

function App() {
  const [state, setState] = useState<State>()
  const [selected, setSelected] = useState(localStorage.room || '')
  const [locked, setLocked] = useState(false)
  const [failed, setFailed] = useState(false)
  const [logoutError, setLogoutError] = useState(false)
  const [showCreate, setCreate] = useState(false)
  const [guide, setGuide] = useState(false)
  const [menu, setMenu] = useState(false)
  const [archive, toggleArchive] = useState(false)
  const seq = useRef(0)
  const rooms = state?.rooms || []
  const current = rooms.find((r) => r.id === selected) || rooms.find((r) => !r.archived)
  async function refresh() {
    const n = ++seq.current
    try {
      const data = await api<State>('rooms')
      if (n === seq.current) {
        setState(data)
        setFailed(false)
        setLocked(false)
        return true
      }
    } catch {
      if (n === seq.current) setFailed(true)
    }
    return false
  }
  function lock() {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    seq.current++
    setState(undefined)
    setLocked(true)
    setCreate(false)
    setGuide(false)
    setMenu(false)
    setLogoutError(false)
  }
  async function logout() {
    try {
      await api('logout', {})
      lock()
    } catch {
      setLogoutError(true)
    }
  }
  useEffect(() => {
    window.addEventListener('locked', lock)
    if (!locked) void refresh()
    const timer = setInterval(() => {
      if (!document.hidden && !locked) void refresh()
    }, 1500)
    const appear = () => {
      if (!document.hidden) void refresh()
    }
    document.addEventListener('visibilitychange', appear)
    return () => {
      clearInterval(timer)
      window.removeEventListener('locked', lock)
      document.removeEventListener('visibilitychange', appear)
    }
  }, [locked])
  useEffect(() => {
    if (current?.archived) toggleArchive(true)
  }, [current?.id, current?.archived])
  function select(r: Room) {
    localStorage.room = r.id
    setSelected(r.id)
    setMenu(false)
    if (r.archived) toggleArchive(true)
  }
  function create() {
    setMenu(false)
    setCreate(true)
  }
  function roomButton(r: Room) {
    return (
      <button
        key={r.id}
        className={'room ' + (r.id === current?.id ? 'active' : '')}
        onClick={() => select(r)}
      >
        <span className="pair">
          <Avatar who="codex" />
          <Avatar who="antigravity" />
        </span>
        <span>
          <b>{r.name}</b>
          <small>
            {r.codex.project}
            {r.codex.project !== r.antigravity.project ? ' × ' + r.antigravity.project : ''}
          </small>
        </span>
      </button>
    )
  }
  const archived = rooms.filter((r) => r.archived)
  if (locked) return <Login refresh={refresh} />
  return (
    <div className="desk">
      {menu && <button className="scrim" aria-label="关闭菜单" onClick={() => setMenu(false)} />}
      <aside className={menu ? 'open' : ''}>
        <div className="brand">
          <Mark />
          StudioWire
          <button className="icon mobile" onClick={() => setMenu(false)}>
            <X />
          </button>
        </div>
        <button className="primary new" onClick={create}>
          <Plus size={19} />
          创建工作室
        </button>
        <nav>
          <div className="sectionTitle">
            工作室<span>{rooms.length - archived.length}</span>
          </div>
          {rooms.filter((r) => !r.archived).map(roomButton)}
          {state && rooms.length === archived.length && <p className="muted">暂无活动工作室</p>}
          {!!archived.length && (
            <>
              <button
                className="bare archive"
                aria-expanded={archive}
                onClick={() => toggleArchive(!archive)}
              >
                <Archive size={15} />
                已归档 · {archived.length}
                <ChevronDown size={15} />
              </button>
              {archive && archived.map(roomButton)}
            </>
          )}
        </nav>
        <div className="sideFoot">
          <button
            className="bare"
            onClick={() => {
              setMenu(false)
              setGuide(true)
            }}
          >
            <CircleHelp size={17} />
            使用说明
          </button>
          {state?.session && (
            <button className="bare logout" onClick={logout}>
              <LogOut size={17} />
              {state.session === 'remembered' ? '忘记此设备' : '退出登录'}
            </button>
          )}
          {logoutError && <p role="alert">退出失败，请检查连接后重试</p>}
          <div className="status">
            <span className={failed || !state ? 'off' : ''}>
              <Radio size={16} />
              {failed ? '服务断开' : state ? '本地服务' : '连接中'}
            </span>
            <span
              title="Antigravity 中的 StudioWire Sidecar"
              className={state?.sidecar && !failed ? '' : 'off'}
            >
              <Waypoints size={16} />
              Sidecar
            </span>
          </div>
        </div>
      </aside>
      {current ? (
        <Chat
          key={current.id}
          room={current}
          openMenu={() => setMenu(true)}
          refresh={refresh}
          sidecar={!!state?.sidecar}
        />
      ) : (
        <main className="blank">
          <button className="icon mobile" onClick={() => setMenu(true)}>
            <Menu />
          </button>
          <div className="welcome">
            <div className="art">
              <Avatar who="codex" />
              <span>···</span>
              <Avatar who="antigravity" />
            </div>
            <h1>{failed ? '本地服务连接失败' : state ? '创建第一个工作室' : '读取工作室…'}</h1>
            <p>
              {failed
                ? '正在尝试重新连接'
                : state
                  ? '配对一个 Codex 会话和一个 Antigravity 会话，在这里查看双方往来。'
                  : ''}
            </p>
            {state && (
              <button className="primary" onClick={create}>
                <Plus size={18} />
                选择会话
              </button>
            )}
          </div>
        </main>
      )}
      {showCreate && (
        <Create
          rooms={rooms}
          close={() => setCreate(false)}
          created={(r) => {
            setCreate(false)
            select(r)
            setState((old) => ({
              rooms: [r, ...(old?.rooms || []).filter((x) => x.id !== r.id)],
              sidecar: !!old?.sidecar,
              session: old?.session || '',
            }))
            void refresh()
          }}
        />
      )}
      {guide && <Guide close={() => setGuide(false)} />}
    </div>
  )
}
// Drop keys stored by older builds, including on a tab restored by the browser.
sessionStorage.removeItem('keySW')
createRoot(document.getElementById('root')!).render(<App />)
