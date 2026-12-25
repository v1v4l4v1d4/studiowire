import { t } from './i18n'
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
  const changeCount = Object.keys(changes).length + Number(nameDirty)
  const nameValid = trimmedName.length > 0 && trimmedName.length <= 100
  const dirtyAll = dirty || nameDirty
  const canSave = !archived && dirtyAll && nameValid && remaining > 0 && !saving
  const saveLabel = hasNew
    ? dirty && nameDirty
      ? t('save_and_create_all')
      : t('save_and_create')
    : dirty && nameDirty
      ? t('save_all')
      : dirty
        ? t('save_members')
        : t('save_name')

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
        ? { agent: a, tone: 'ok', status: t('added'), detail: current.title }
        : { agent: a, tone: 'idle', status: t('not_added'), detail: '' }
    }
    if (current && !wants)
      return { agent: a, tone: 'removed', status: t('removing'), detail: current.title }
    if (current && wants) {
      if (wants.kind === 'existing' && wants.session.id === current.id) {
        return { agent: a, tone: 'ok', status: t('current_tab'), detail: current.title }
      }
      return wants.kind === 'new'
        ? { agent: a, tone: 'pending', status: t('replace_new'), detail: wants.project.name }
        : { agent: a, tone: 'pending', status: t('replacing'), detail: wants.session.title }
    }
    if (!current && wants) {
      return wants.kind === 'new'
        ? { agent: a, tone: 'pending', status: t('add_new'), detail: wants.project.name }
        : { agent: a, tone: 'pending', status: t('adding'), detail: wants.session.title }
    }
    if (info?.error)
      return { agent: a, tone: 'error', status: t('unavailable'), detail: info.error }
    return {
      agent: a,
      tone: 'idle',
      status: t('not_added'),
      detail: info?.can_create ? t('existing_or_new') : t('only_existing'),
    }
  })

  function summaryFor(a: Agent): string {
    const current = room.members?.[a]
    const wants = draft[a]
    const info = infoFor(a)
    if (!options) return t('loading')
    if (info?.error && !current && !wants) return t('temporarily_unavailable')
    if (wants?.kind === 'new') return t('new_project_session', wants.project.name)
    if (wants?.kind === 'existing') {
      if (current && wants.session.id === current.id) return t('current_session')
      return current ? t('will_replace') : t('will_add')
    }
    if (current) return t('will_remove')
    return info?.can_create ? t('select_or_new') : t('select_existing')
  }

  const archivedPane = (a: Agent) => {
    const current = room.members?.[a]
    return (
      <section className={'picker ' + a}>
        <h3>
          <Avatar who={a} />
          {label[a]} <small>{current ? t('added') : t('not_added')}</small>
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
          <p className="muted">{t('no_session')}</p>
        )}
      </section>
    )
  }

  return (
    <div className="memberManager studioManager">
      {!archived && (
        <div className="nameInput studioName">
          <label htmlFor="detail-room-name">{t('studio_name')}</label>
          <div className="renameRow">
            <input
              id="detail-room-name"
              value={name}
              maxLength={100}
              disabled={saving}
              placeholder={t('name_hint')}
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
      {!nameValid && !archived && <p role="alert">{t('empty_name')}</p>}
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
                  className={
                    'currentBinding ' +
                    (!wants ? 'markedRemove ' : '') +
                    (unchanged ? '' : 'changed')
                  }
                >
                  <div className="bindingMain">
                    <span className="bindingTag">
                      {!wants ? t('removing') : unchanged ? t('current_binding') : t('replacing')}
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
                        {t('undo_replace')}
                      </button>
                    )}
                    {!wants && (
                      <button
                        type="button"
                        className="bare smallBtn"
                        onClick={() => choose(a, { kind: 'existing', session: current })}
                      >
                        {t('undo_remove')}
                      </button>
                    )}
                    {wants && (
                      <button
                        type="button"
                        className="bare smallBtn dangerText"
                        onClick={() => choose(a, undefined)}
                      >
                        <Trash2 size={14} />
                        {t('remove_member')}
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
            {t('initial_label', newAgents.map((a) => label[a]).join(t('separator')))}
          </label>
          <textarea
            id="manage-initial-prompt"
            aria-label={t('initial_prompt')}
            rows={2}
            maxLength={12000}
            value={initialPrompt}
            placeholder={t('initial_save_hint')}
            onChange={(e) => setInitialPrompt(e.target.value)}
          />
        </div>
      )}
      {!archived && remaining === 0 && (
        <p role="alert" className="manageWarning">
          {t('keep_one')}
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
              {t('refresh_list')}
            </button>
            <span className="footerHint">
              {dirtyAll && nameValid
                ? hasNew
                  ? t('pending', changesSummary(changes, newAgents))
                  : t(changeCount === 1 ? 'pending_single' : 'pending_count', changeCount)
                : t('up_to_date')}
            </span>
            <button
              type="button"
              className="primary"
              disabled={!canSave}
              onClick={() => void save()}
            >
              {saving ? (hasNew ? t('saving_changes') : t('saving')) : saveLabel}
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
  if (newAgents.length === 1) return t('new_for', label[newAgents[0]])
  return t(count === 1 ? 'one_change' : 'change_count', count)
}
