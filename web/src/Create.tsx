import { t } from './i18n'
import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import {
  AgentBookmarks,
  AgentPicker,
  projectsFor,
  choiceLabel,
  type AgentBookmark,
  type Choice,
} from './MemberPicker'
import {
  agents,
  api,
  label,
  Modal,
  type Agent,
  type Backend,
  type Catalog,
  type Room,
} from './shared'

export function Create({
  backend,
  rooms,
  close,
  saved,
}: {
  backend: Backend
  rooms: Room[]
  close: () => void
  saved: (room: Room) => void
}) {
  const [options, setOptions] = useState<Catalog>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [name, setName] = useState('')
  const [initialPrompt, setInitialPrompt] = useState('')
  const [pair, setPair] = useState<Partial<Record<Agent, Choice>>>({})
  const [activeAgent, setActiveAgent] = useState<Agent>('codex')
  const [saving, setSaving] = useState(false)

  const occupied = (a: Agent, id: string) =>
    rooms.find((r) => !r.archived && r.members?.[a]?.id === id)

  function infoFor(a: Agent) {
    return options?.agents.find((x) => x.id === a)
  }

  function isValidChoice(a: Agent): boolean {
    const c = pair[a]
    if (!c) return false
    const info = infoFor(a)
    if (!info || !info.available || info.error) return false
    const list = projectsFor(info)
    if (c.kind === 'new') {
      return !!info.can_create && list.some((p) => p.id === c.project.id && !p.existing_only)
    }
    return (
      !occupied(a, c.session.id) && list.some((p) => p.sessions.some((s) => s.id === c.session.id))
    )
  }

  const hasAnyValid = agents.some((a) => isValidChoice(a))
  const allChosenValid = agents.every((a) => !pair[a] || isValidChoice(a))
  const selectedCount = agents.filter((a) => pair[a]).length
  const ready = !!options && hasAnyValid && allChosenValid
  const newAgents = agents.filter((a) => pair[a]?.kind === 'new')
  const hasNewSession = newAgents.length > 0

  async function reload() {
    setLoading(true)
    setError('')
    try {
      const fresh = await api<Catalog>(backend, 'sessions')
      setOptions(fresh)
      setPair((old) => {
        const next: Partial<Record<Agent, Choice>> = {}
        for (const a of agents) {
          const prev = old[a]
          if (!prev) continue
          const projs = projectsFor(fresh.agents.find((x) => x.id === a))
          if (prev.kind === 'new') {
            const p = projs.find((x) => x.id === prev.project.id)
            if (p && !p.existing_only && fresh.agents.find((x) => x.id === a)?.can_create)
              next[a] = { kind: 'new', project: p }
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
    void reload()
  }, [])

  useEffect(() => {
    if (!options) return
    const current = infoFor(activeAgent)
    if (current && (!current.available || current.error)) {
      const next = agents.find((a) => {
        const info = infoFor(a)
        return info && info.available && !info.error
      })
      if (next) setActiveAgent(next)
    }
  }, [options])

  async function save() {
    if (!ready || saving) return
    setSaving(true)
    setError('')
    try {
      const members: Record<string, { session_id?: string; project_id?: string }> = {}
      for (const a of agents) {
        const choice = pair[a]
        if (!choice) continue
        members[a] =
          choice.kind === 'existing'
            ? { session_id: choice.session.id }
            : { project_id: choice.project.id }
      }
      saved(
        await api<Room>(backend, 'rooms', {
          name,
          members,
          initial_prompt: hasNewSession ? initialPrompt : '',
        }),
      )
    } catch (e) {
      setError((e as Error).message)
      setSaving(false)
    }
  }

  const bookmarks: AgentBookmark[] = agents.map((a) => {
    const info = infoFor(a)
    const choice = pair[a]
    if (!options)
      return { agent: a, tone: 'idle', status: loading ? t('loading') : t('waiting'), detail: '' }
    if (info?.error)
      return { agent: a, tone: 'error', status: t('unavailable'), detail: info.error }
    if (choice?.kind === 'new')
      return { agent: a, tone: 'pending', status: t('new_session'), detail: choice.project.name }
    if (choice?.kind === 'existing')
      return { agent: a, tone: 'ok', status: t('selected'), detail: choice.session.title }
    return {
      agent: a,
      tone: 'idle',
      status: t('not_selected'),
      detail: info?.can_create ? t('choose_or_create') : t('existing_only'),
    }
  })

  return (
    <Modal className="studioDialog" close={close} title={t('create_studio')}>
      <div className="nameInput studioName">
        <label htmlFor="room-name">{t('studio_name')}</label>
        <input
          id="room-name"
          value={name}
          maxLength={100}
          placeholder={t('default_name')}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="studioBody">
        <AgentBookmarks items={bookmarks} active={activeAgent} onSelect={setActiveAgent} />
        <div className="pickerPane">
          {agents.map((a) => {
            const info = infoFor(a)
            return (
              <div className="pickerSlot" key={a} hidden={a !== activeAgent}>
                <AgentPicker
                  agent={a}
                  info={info}
                  choice={pair[a]}
                  loading={loading && !options}
                  occupied={occupied}
                  summary={
                    !options
                      ? t('loading')
                      : info?.error && !pair[a]
                        ? t('temporarily_unavailable')
                        : choiceLabel(pair[a], !!info?.can_create)
                  }
                  onChoose={(next) => setPair((old) => ({ ...old, [a]: next }))}
                />
              </div>
            )
          })}
        </div>
      </div>
      {hasNewSession && (
        <div className="initialPromptBox compactPrompt">
          <label htmlFor="initial-prompt">
            {t('initial_label', newAgents.map((a) => label[a]).join(t('separator')))}
          </label>
          <textarea
            id="initial-prompt"
            aria-label={t('initial_prompt')}
            rows={2}
            maxLength={12000}
            value={initialPrompt}
            placeholder={t('initial_hint')}
            onChange={(e) => setInitialPrompt(e.target.value)}
          />
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <footer className="studioFooter">
        <button className="bare" onClick={reload} disabled={loading || saving}>
          <RefreshCw size={16} />
          {t('refresh_list')}
        </button>
        <span className="footerSpacer" />
        <span className="footerHint">
          {ready
            ? t(selectedCount === 1 ? 'selected_single' : 'selected_count', selectedCount)
            : t('choose_first')}
        </span>
        <button className="primary" disabled={!ready || saving || loading} onClick={save}>
          {saving ? (hasNewSession ? t('creating') : t('saving')) : t('finish_create')}
        </button>
      </footer>
    </Modal>
  )
}
