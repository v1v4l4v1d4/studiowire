import { useEffect, useState } from 'react'
import { Check, LockKeyhole, RefreshCw, Search } from 'lucide-react'
import {
  agents,
  api,
  Avatar,
  label,
  Modal,
  type Agent,
  type Backend,
  type Catalog,
  type Room,
  type Session,
} from './shared'

export function Create({
  backend,
  rooms,
  close,
  created,
}: {
  backend: Backend
  rooms: Room[]
  close: () => void
  created: (room: Room) => void
}) {
  const [options, setOptions] = useState<Catalog>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [name, setName] = useState('')
  const [pair, setPair] = useState<Partial<Record<Agent, Session>>>({})
  const [saving, setSaving] = useState(false)
  const [search, setSearch] = useState({ codex: '', antigravity: '' })
  const occupied = (a: Agent, id: string) => rooms.find((r) => !r.archived && r[a].id === id)
  const ready = agents.every(
    (a) => pair[a] && !occupied(a, pair[a]!.id) && options?.[a]?.some((s) => s.id === pair[a]!.id),
  )
  async function reload() {
    setLoading(true)
    setError('')
    try {
      const fresh = await api<Catalog>(backend, 'sessions')
      setOptions(fresh)
      setPair((old) => ({
        codex: fresh.codex?.find((x) => x.id === old.codex?.id),
        antigravity: fresh.antigravity?.find((x) => x.id === old.antigravity?.id),
      }))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    void reload()
  }, [])
  async function save() {
    if (!ready || saving) return
    setSaving(true)
    try {
      created(
        await api<Room>(backend, 'rooms', {
          name,
          codex: pair.codex?.id,
          antigravity: pair.antigravity?.id,
        }),
      )
    } catch (e) {
      setError((e as Error).message)
      setSaving(false)
    }
  }
  return (
    <Modal close={close} title="创建工作室" wide>
      <div className="nameInput">
        <label htmlFor="room-name">工作室名称</label>
        <input
          id="room-name"
          value={name}
          maxLength={100}
          placeholder="选填，默认使用项目名"
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="pickers">
        {agents.map((a) => {
          const q = search[a].trim().toLowerCase()
          const sessions = (options?.[a] || []).filter((s) =>
            [s.title, s.path, s.project, s.id].join(' ').toLowerCase().includes(q),
          )
          return (
            <section key={a} className={'picker ' + a}>
              <h3>
                <Avatar who={a} />
                {label[a]} <small>{pair[a] ? '已选 1 个' : '选择一个会话'}</small>
              </h3>
              <label className="search">
                <Search size={16} />
                <input
                  aria-label={'搜索 ' + label[a]}
                  placeholder="搜索项目、标题或 ID"
                  value={search[a]}
                  onChange={(e) => {
                    setSearch({ ...search, [a]: e.target.value })
                    setPair({ ...pair, [a]: undefined })
                  }}
                />
              </label>
              <div className="sessions">
                {sessions.map((s) => {
                  const taken = occupied(a, s.id)
                  const selected = pair[a]?.id === s.id && !taken
                  return (
                    <button
                      className={'option ' + (selected ? 'selected' : '')}
                      key={s.id}
                      disabled={!!taken}
                      aria-pressed={selected}
                      onClick={() => setPair({ ...pair, [a]: s })}
                    >
                      <span className="optionLine">
                        <b title={s.title}>{s.title}</b>
                        {selected ? <Check size={17} /> : taken ? <LockKeyhole size={14} /> : null}
                      </span>
                      <span className="dim" title={s.path}>
                        {s.project}
                        {taken ? ' · 已加入 ' + taken.name : ''}
                      </span>
                      <code>{s.id}</code>
                    </button>
                  )
                })}
                {!sessions.length && (
                  <p className="muted">
                    {loading
                      ? '读取中…'
                      : options?.errors[a] ||
                        (q ? '没有匹配的会话' : '没有可用会话，请先在桌面端新建对话。')}
                  </p>
                )}
              </div>
            </section>
          )
        })}
      </div>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button className="bare" onClick={reload} disabled={loading}>
          <RefreshCw size={16} />
          刷新会话
        </button>
        <button className="primary" disabled={!ready || saving || loading} onClick={save}>
          {saving ? '创建中…' : '完成创建'}
        </button>
      </footer>
    </Modal>
  )
}
