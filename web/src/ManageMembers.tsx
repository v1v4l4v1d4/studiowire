import { useEffect, useState, type ReactNode } from 'react'
import { RefreshCw, Trash2 } from 'lucide-react'
import { AgentBookmarks, AgentPicker, type AgentBookmark, type Choice } from './MemberPicker'
import {
  agents,
  api,
  Avatar,
  CopyText,
  label,
  type Agent,
  type Backend,
  type Catalog,
  type Room,
} from './shared'

type Draft = Partial<Record<Agent, Choice>>

function initialDraft(room: Room): Draft {
  const draft: Draft = {}
  for (const a of agents) {
    const sess = room.members?.[a]
    if (sess?.id) draft[a] = { kind: 'existing', session: sess }
  }
  return draft
}

function firstPresent(room: Room): Agent {
  return agents.find((a) => room.members?.[a]?.id) || agents[0]
}

export function ManageMembers({
  backend,
  room,
  rooms,
  name,
  onNameChange,
  onRename,
  onSaved,
  close,
  onDirtyChange,
  footerLeading,
}: {
  backend: Backend
  room: Room
  rooms: Room[]
  name: string
  onNameChange: (name: string) => void
  onRename: (name: string, onFail: (msg: string) => void) => Promise<Room | null>
  onSaved: (room: Room) => void
  close: () => void
  onDirtyChange?: (dirty: boolean) => void
  footerLeading?: ReactNode
}) {
  const [options, setOptions] = useState<Catalog>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<Draft>(() => initialDraft(room))
  const [activeAgent, setActiveAgent] = useState<Agent>(() => firstPresent(room))
  const [initialPrompt, setInitialPrompt] = useState('')
  const [saving, setSaving] = useState(false)
  const archived = room.archived

  const occupied = (a: Agent, id: string) =>
    rooms.find((r) => !r.archived && r.id !== room.id && r.members?.[a]?.id === id)

  async function reload() {
    if (archived) return
    setLoading(true)
    setError('')
    try {
      setOptions(await api<Catalog>(backend, 'sessions'))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    setDraft(initialDraft(room))
    setActiveAgent(firstPresent(room))
    setInitialPrompt('')
    setError('')
    setOptions(undefined)
    void reload()
  }, [room.id])

  const changes: Record<string, { session_id?: string; project_id?: string }> = {}
  for (const a of agents) {
    const current = room.members?.[a]
    const wants = draft[a]
    if (!current && !wants) continue
    if (current && !wants) {
      changes[a] = {}
    } else if (wants?.kind === 'new') {
      changes[a] = { project_id: wants.project.id }
    } else if (wants?.kind === 'existing' && current?.id !== wants.session.id) {
      changes[a] = { session_id: wants.session.id }
    }
  }
  const dirty = Object.keys(changes).length > 0
  const remaining = agents.filter((a) => draft[a]).length
  const newAgents = agents.filter((a) => draft[a]?.kind === 'new')
  const hasNew = newAgents.length > 0
  const trimmedName = name.trim()
  const nameDirty = trimmedName !== room.name
  const nameValid = trimmedName.length > 0 && trimmedName.length <= 100
  const dirtyAll = dirty || nameDirty
  const canSave = !archived && dirtyAll && nameValid && remaining > 0 && !saving
  const saveLabel = hasNew
    ? dirty && nameDirty
      ? '保存更改并新建对话'
      : '保存并新建对话'
    : dirty && nameDirty
      ? '保存全部更改'
      : dirty
        ? '保存成员'
        : '保存名称'

  useEffect(() => {
    onDirtyChange?.(!archived && dirtyAll)
  }, [dirtyAll, archived])

  useEffect(
    () => () => {
      onDirtyChange?.(false)
    },
    [],
  )

  function infoFor(a: Agent) {
    return options?.agents.find((x) => x.id === a)
  }

  async function save() {
    if (!canSave) return
    setSaving(true)
    setError('')
    try {
      let base = room
      if (nameDirty) {
        const renamed = await onRename(trimmedName, setError)
        if (!renamed) {
          setSaving(false)
          return
        }
        base = renamed
        onSaved(renamed)
      }
      if (!dirty) {
        onDirtyChange?.(false)
        close()
        return
      }
      const updated = await api<Room>(backend, `rooms/${base.id}/members`, {
        changes,
        initial_prompt: hasNew ? initialPrompt : '',
      })
      onDirtyChange?.(false)
      onSaved(updated)
      close()
    } catch (e) {
      setError((e as Error).message)
      setSaving(false)
    }
  }

  function choose(agent: Agent, next: Choice | undefined) {
    setDraft((old) => ({ ...old, [agent]: next }))
  }

  const bookmarks: AgentBookmark[] = agents.map((a) => {
    const current = room.members?.[a]
    const wants = draft[a]
    const info = infoFor(a)
    if (archived) {
      return current
        ? { agent: a, tone: 'ok', status: '已添加', detail: current.title }
        : { agent: a, tone: 'idle', status: '未添加', detail: '' }
    }
    if (current && !wants) return { agent: a, tone: 'removed', status: '待移除', detail: current.title }
    if (current && wants) {
      if (wants.kind === 'existing' && wants.session.id === current.id) {
        return { agent: a, tone: 'ok', status: '当前对话', detail: current.title }
      }
      return wants.kind === 'new'
        ? { agent: a, tone: 'pending', status: '待更换 · 新建', detail: wants.project.name }
        : { agent: a, tone: 'pending', status: '待更换', detail: wants.session.title }
    }
    if (!current && wants) {
      return wants.kind === 'new'
        ? { agent: a, tone: 'pending', status: '待添加 · 新建', detail: wants.project.name }
        : { agent: a, tone: 'pending', status: '待添加', detail: wants.session.title }
    }
    if (info?.error) return { agent: a, tone: 'error', status: '不可用', detail: info.error }
    return {
      agent: a,
      tone: 'idle',
      status: '未添加',
      detail: info?.can_create ? '可添加已有或新建对话' : '仅可添加已有对话',
    }
  })

  function summaryFor(a: Agent): string {
    const current = room.members?.[a]
    const wants = draft[a]
    const info = infoFor(a)
    if (!options) return loading ? '读取中…' : '读取中…'
    if (info?.error && !current && !wants) return '暂不可用'
    if (wants?.kind === 'new') return `新建 · ${wants.project.name}`
    if (wants?.kind === 'existing') {
      if (current && wants.session.id === current.id) return '当前对话'
      return current ? '将更换为所选对话' : '将添加所选对话'
    }
    if (current) return '未选择（将移除）'
    return info?.can_create ? '请选择已有对话或新建' : '请选择已有对话'
  }

  const archivedPane = (a: Agent) => {
    const current = room.members?.[a]
    return (
      <section className={'picker ' + a}>
        <h3>
          <Avatar who={a} />
          {label[a]} <small>{current ? '已添加' : '未添加'}</small>
        </h3>
        {current ? (
          <div className="boundDetail">
            <b>{current.title}</b>
            <span>
              {current.project} · {current.path}
            </span>
            <div className="snippet">
              <code>{current.id}</code>
              <CopyText text={current.id} />
            </div>
          </div>
        ) : (
          <p className="muted">未添加会话</p>
        )}
      </section>
    )
  }

  return (
    <div className="memberManager studioManager">
      {!archived && (
        <div className="nameInput studioName">
          <label htmlFor="detail-room-name">工作室名称</label>
          <div className="renameRow">
            <input
              id="detail-room-name"
              value={name}
              maxLength={100}
              disabled={saving}
              placeholder="输入工作室名称"
              onChange={(e) => onNameChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void save()
                }
              }}
            />
          </div>
        </div>
      )}
      {!nameValid && !archived && <p role="alert">工作室名称不能为空</p>}
      <div className="studioBody">
        <AgentBookmarks items={bookmarks} active={activeAgent} onSelect={setActiveAgent} />
        <div className="pickerPane">
          {!archived &&
            agents.map((a) => {
              const current = room.members?.[a]
              if (a !== activeAgent || !current) return null
              const wants = draft[a]
              const unchanged = wants?.kind === 'existing' && wants.session.id === current.id
              const changed = wants?.kind === 'new' || wants?.kind === 'existing'
              return (
                <div
                  key={'binding-' + a}
                  className={'currentBinding ' + (!wants ? 'markedRemove ' : '') + (unchanged ? '' : 'changed')}
                >
                  <div className="bindingMain">
                    <span className="bindingTag">
                      {!wants ? '待移除' : unchanged ? '当前绑定' : '待更换'}
                    </span>
                    <b title={current.title}>{current.title}</b>
                    <span className="bindingProject">{current.project}</span>
                  </div>
                  <div className="bindingOps">
                    <CopyText text={current.id} />
                    {changed && !unchanged && (
                      <button
                        type="button"
                        className="bare smallBtn"
                        onClick={() => choose(a, { kind: 'existing', session: current })}
                      >
                        撤销更换
                      </button>
                    )}
                    {!wants && (
                      <button
                        type="button"
                        className="bare smallBtn"
                        onClick={() => choose(a, { kind: 'existing', session: current })}
                      >
                        撤销移除
                      </button>
                    )}
                    {wants && (
                      <button
                        type="button"
                        className="bare smallBtn dangerText"
                        onClick={() => choose(a, undefined)}
                      >
                        <Trash2 size={14} />
                        移除此成员
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          {agents.map((a) => (
            <div className="pickerSlot" key={a} hidden={a !== activeAgent}>
              {archived ? (
                archivedPane(a)
              ) : (
                <AgentPicker
                  agent={a}
                  info={infoFor(a)}
                  choice={draft[a]}
                  loading={loading && !options}
                  occupied={occupied}
                  summary={summaryFor(a)}
                  onChoose={(next) => choose(a, next)}
                />
              )}
            </div>
          ))}
        </div>
      </div>
      {hasNew && !archived && (
        <div className="initialPromptBox compactPrompt">
          <label htmlFor="manage-initial-prompt">
            初始 Prompt（选填 · 将发送给新建的 {newAgents.map((a) => label[a]).join('、')} 对话）
          </label>
          <textarea
            id="manage-initial-prompt"
            aria-label="初始 Prompt"
            rows={2}
            maxLength={12000}
            value={initialPrompt}
            placeholder="保存后立即投递到新建对话（会自动附带一句简短的 StudioWire 通信提示）"
            onChange={(e) => setInitialPrompt(e.target.value)}
          />
        </div>
      )}
      {!archived && remaining === 0 && (
        <p role="alert" className="manageWarning">
          工作室至少保留一个 Agent 会话。
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <footer className="studioFooter manageFooter">
        <div className="footerLeading">{footerLeading}</div>
        {!archived && (
          <>
            <span className="footerSpacer" />
            <button
              type="button"
              className="bare"
              onClick={() => void reload()}
              disabled={loading || saving}
            >
              <RefreshCw size={16} />
              刷新列表
            </button>
            <span className="footerHint">
              {dirtyAll && nameValid
                ? hasNew
                  ? `待保存：${changesSummary(changes, newAgents)}`
                  : `有 ${Object.keys(changes).length + (nameDirty ? 1 : 0)} 项未保存更改`
                : '草稿已是最新'}
            </span>
            <button
              type="button"
              className="primary"
              disabled={!canSave}
              onClick={() => void save()}
            >
              {saving ? (hasNew ? '正在保存…' : '保存中…') : saveLabel}
            </button>
          </>
        )}
      </footer>
    </div>
  )
}

function changesSummary(
  changes: Record<string, { session_id?: string; project_id?: string }>,
  newAgents: Agent[],
): string {
  const count = Object.keys(changes).length
  if (newAgents.length === 1) return `新建 ${label[newAgents[0]]} 对话`
  return `${count} 项更改`
}
