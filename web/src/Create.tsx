import { useEffect, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  LockKeyhole,
  Plus,
  RefreshCw,
  Search,
} from 'lucide-react'
import {
  agents,
  api,
  Avatar,
  CopyText,
  label,
  Modal,
  type Agent,
  type Backend,
  type Catalog,
  type Project,
  type Room,
  type Session,
} from './shared'

type SideChoice =
  { kind: 'existing'; session: Session } | { kind: 'new'; project: Project } | undefined

function projectsFor(options: Catalog | undefined, side: Agent): Project[] {
  const explicit = side === 'codex' ? options?.codex_projects : options?.antigravity_projects
  if (explicit) return explicit.map((p) => ({ ...p, sessions: p.sessions || [] }))
  const flat = options?.[side] || []
  const byName = new Map<string, Project>()
  for (const s of flat) {
    const key = s.project || '默认项目'
    let g = byName.get(key)
    if (!g) {
      g = { id: key, name: key, path: s.path, sessions: [] }
      byName.set(key, g)
    }
    g.sessions.push(s)
  }
  return Array.from(byName.values())
}

export function Create({
  backend,
  rooms,
  room,
  close,
  saved,
}: {
  backend: Backend
  rooms: Room[]
  room?: Room
  close: () => void
  saved: (room: Room) => void
}) {
  const [options, setOptions] = useState<Catalog>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [name, setName] = useState('')
  const [initialPrompt, setInitialPrompt] = useState('')
  const [pair, setPair] = useState<Partial<Record<Agent, SideChoice>>>({})
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [saving, setSaving] = useState(false)
  const [search, setSearch] = useState({ codex: '', antigravity: '' })

  const isReadOnly = !!room && !!room.codex.id && !!room.antigravity.id
  const isAddMode = !!room && !isReadOnly

  const occupied = (a: Agent, id: string) =>
    rooms.find((r) => !r.archived && r.id !== room?.id && r[a].id === id)

  function isValidChoice(a: Agent): boolean {
    if (room?.[a]?.id) return false
    const c = pair[a]
    if (!c) return false
    const list = projectsFor(options, a)
    if (c.kind === 'new') {
      if (a === 'codex') return false
      return list.some((p) => p.id === c.project.id)
    }
    return (
      !occupied(a, c.session.id) && list.some((p) => p.sessions.some((s) => s.id === c.session.id))
    )
  }

  const editableSides = agents.filter((a) => !room?.[a]?.id)
  const hasAnyValid = editableSides.some((a) => isValidChoice(a))
  const allChosenValid = editableSides.every((a) => !pair[a] || isValidChoice(a))
  const ready = !isReadOnly && hasAnyValid && allChosenValid
  const hasNewSession = editableSides.some((a) => pair[a]?.kind === 'new')

  async function reload() {
    setLoading(true)
    setError('')
    try {
      const fresh = await api<Catalog>(backend, 'sessions')
      setOptions(fresh)
      setExpanded((prev) => {
        const next = { ...prev }
        for (const a of agents) {
          const projs = projectsFor(fresh, a)
          projs.forEach((p, idx) => {
            const k = `${a}:${p.id}`
            if (next[k] === undefined) {
              next[k] = projs.length <= 5 || idx < 2
            }
          })
        }
        return next
      })
      setPair((old) => {
        const next: Partial<Record<Agent, SideChoice>> = {}
        for (const a of agents) {
          const prev = old[a]
          if (!prev) continue
          const projs = projectsFor(fresh, a)
          if (prev.kind === 'new') {
            const p = projs.find((x) => x.id === prev.project.id)
            if (p) next[a] = { kind: 'new', project: p }
          } else {
            const s = projs.flatMap((p) => p.sessions).find((x) => x.id === prev.session.id)
            if (s) next[a] = { kind: 'existing', session: s }
          }
        }
        return next
      })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!isReadOnly) void reload()
  }, [isReadOnly])

  async function save() {
    if (!ready || saving) return
    setSaving(true)
    setError('')
    try {
      if (isAddMode && room) {
        const side = editableSides[0]
        const choice = pair[side]!
        saved(
          await api<Room>(backend, `rooms/${room.id}/members`, {
            side,
            session_id: choice.kind === 'existing' ? choice.session.id : '',
            project_id: choice.kind === 'new' ? choice.project.id : '',
            initial_prompt: choice.kind === 'new' ? initialPrompt : '',
          }),
        )
      } else {
        saved(
          await api<Room>(backend, 'rooms', {
            name,
            codex: pair.codex?.kind === 'existing' ? pair.codex.session.id : '',
            antigravity: pair.antigravity?.kind === 'existing' ? pair.antigravity.session.id : '',
            antigravity_project:
              pair.antigravity?.kind === 'new' ? pair.antigravity.project.id : '',
            initial_prompt: hasNewSession ? initialPrompt : '',
          }),
        )
      }
    } catch (e) {
      setError((e as Error).message)
      setSaving(false)
    }
  }

  const title = !room ? '创建工作室' : isReadOnly ? '工作室成员' : `添加成员 · ${room.name}`

  return (
    <Modal close={close} title={title} wide>
      {!room && (
        <div className="nameInput">
          <label htmlFor="room-name">工作室名称</label>
          <input
            id="room-name"
            value={name}
            maxLength={100}
            placeholder="选填，默认使用项目名（可只选一侧创建单人工作室）"
            onChange={(e) => setName(e.target.value)}
          />
        </div>
      )}
      <div className={'pickers ' + (room ? 'withRoom' : '')}>
        {agents.map((a) => {
          const bound = room?.[a]?.id ? room[a] : undefined
          if (bound) {
            return (
              <section key={a} className={'picker locked ' + a}>
                <h3>
                  <Avatar who={a} />
                  {label[a]} <small>已绑定 · 不可修改</small>
                </h3>
                <div className="lockedBody">
                  <div className="lockedTag">
                    <LockKeyhole size={14} />
                    已绑定当前工作室
                  </div>
                  <b>{bound.title}</b>
                  <span className="dim">
                    {bound.project} · {bound.path}
                  </span>
                  <div className="snippet">
                    <code>{bound.id}</code>
                    <CopyText text={bound.id} />
                  </div>
                </div>
              </section>
            )
          }

          const canCreateNew = a === 'antigravity'
          const q = search[a].trim().toLowerCase()
          const allProjects = projectsFor(options, a)
          const visibleProjects = allProjects
            .map((proj) => {
              if (!canCreateNew && proj.sessions.length === 0) return null
              const projMatches = !q || [proj.name, proj.path].join(' ').toLowerCase().includes(q)
              const matchedSessions = projMatches
                ? proj.sessions
                : proj.sessions.filter((s) =>
                    [s.title, s.id, s.path].join(' ').toLowerCase().includes(q),
                  )
              if (!canCreateNew && matchedSessions.length === 0) return null
              if (!projMatches && matchedSessions.length === 0) return null
              return { ...proj, sessions: matchedSessions }
            })
            .filter((p): p is Project => !!p)

          const choice = pair[a]
          const summaryText =
            choice?.kind === 'new'
              ? `新建 · ${choice.project.name}`
              : choice?.kind === 'existing'
                ? '已选 1 个会话'
                : room
                  ? canCreateNew
                    ? '选择或新建会话'
                    : '选择已有会话'
                  : canCreateNew
                    ? '可选，选择或新建'
                    : '可选，选择已有会话'

          return (
            <section key={a} className={'picker ' + a}>
              <h3>
                <Avatar who={a} />
                {label[a]} <small>{summaryText}</small>
              </h3>
              <label className="search">
                <Search size={16} />
                <input
                  aria-label={'搜索 ' + label[a]}
                  placeholder="搜索项目、路径、标题或 ID"
                  value={search[a]}
                  onChange={(e) => setSearch({ ...search, [a]: e.target.value })}
                />
              </label>
              <div className="sessions">
                {visibleProjects.map((proj) => {
                  const key = `${a}:${proj.id}`
                  const isOpen = !!q || !!expanded[key]
                  const isNewSelected = choice?.kind === 'new' && choice.project.id === proj.id
                  return (
                    <div key={proj.id} className="projectNode">
                      <button
                        type="button"
                        className="projectHeader"
                        aria-expanded={isOpen}
                        onClick={() => setExpanded((prev) => ({ ...prev, [key]: !isOpen }))}
                      >
                        {isOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                        <Folder size={15} />
                        <span className="projectMeta">
                          <b>{proj.name}</b>
                          <small title={proj.path}>{proj.path}</small>
                        </span>
                        <span className="projectCount">{proj.sessions.length}</span>
                      </button>
                      {isOpen && (
                        <div className="projectChildren">
                          {canCreateNew && (
                            <button
                              type="button"
                              className={'option newSession ' + (isNewSelected ? 'selected' : '')}
                              aria-pressed={isNewSelected}
                              onClick={() =>
                                setPair((old) => ({
                                  ...old,
                                  [a]: isNewSelected ? undefined : { kind: 'new', project: proj },
                                }))
                              }
                            >
                              <span className="optionLine">
                                <span className="newSessionTitle">
                                  <Plus size={15} />
                                  <b>在此项目新建对话</b>
                                </span>
                                {isNewSelected && <Check size={17} />}
                              </span>
                              <span className="dim">{proj.name}</span>
                            </button>
                          )}
                          {proj.sessions.map((s) => {
                            const taken = occupied(a, s.id)
                            const selected =
                              choice?.kind === 'existing' && choice.session.id === s.id && !taken
                            return (
                              <button
                                type="button"
                                className={'option ' + (selected ? 'selected' : '')}
                                key={s.id}
                                disabled={!!taken}
                                aria-pressed={selected}
                                onClick={() =>
                                  setPair((old) => ({
                                    ...old,
                                    [a]: selected ? undefined : { kind: 'existing', session: s },
                                  }))
                                }
                              >
                                <span className="optionLine">
                                  <b title={s.title}>{s.title}</b>
                                  {selected ? (
                                    <Check size={17} />
                                  ) : taken ? (
                                    <LockKeyhole size={14} />
                                  ) : null}
                                </span>
                                {taken && <span className="dim">已加入 {taken.name}</span>}
                                <code>{s.id}</code>
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )
                })}
                {!visibleProjects.length && (
                  <p className="muted">
                    {loading
                      ? '读取中…'
                      : options?.errors[a] ||
                        (q
                          ? '没有匹配的项目或会话'
                          : canCreateNew
                            ? '未发现已注册工作目录的项目。'
                            : '未发现可用的 Codex 会话，请先在 Codex 客户端发起对话。')}
                  </p>
                )}
              </div>
            </section>
          )
        })}
      </div>
      {hasNewSession && (
        <div className="initialPromptBox">
          <label htmlFor="initial-prompt">初始 Prompt（选填）</label>
          <textarea
            id="initial-prompt"
            aria-label="初始 Prompt"
            rows={2}
            maxLength={12000}
            value={initialPrompt}
            placeholder="选填，创建新对话后立即投递（会自动附带一句简短的 StudioWire 通信提示）"
            onChange={(e) => setInitialPrompt(e.target.value)}
          />
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <footer>
        {isReadOnly ? (
          <button className="primary closeOnly" onClick={close}>
            关闭
          </button>
        ) : (
          <>
            <button className="bare" onClick={reload} disabled={loading || saving}>
              <RefreshCw size={16} />
              刷新列表
            </button>
            <button className="primary" disabled={!ready || saving || loading} onClick={save}>
              {saving
                ? hasNewSession
                  ? '正在新建会话…'
                  : '保存中…'
                : room
                  ? '确认添加'
                  : '完成创建'}
            </button>
          </>
        )}
      </footer>
    </Modal>
  )
}
