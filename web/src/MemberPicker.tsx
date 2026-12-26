import { t } from './i18n'
import { useState } from 'react'
import { Check, ChevronDown, ChevronRight, Folder, LockKeyhole, Plus, Search } from 'lucide-react'
import {
  Avatar,
  label,
  type Agent,
  type AgentCatalog,
  type Project,
  type Room,
  type Session,
} from './shared'

export type Choice = { kind: 'existing'; session: Session } | { kind: 'new'; project: Project }

export type BookmarkTone = 'idle' | 'ok' | 'pending' | 'removed' | 'error'

export type AgentBookmark = {
  agent: Agent
  tone: BookmarkTone
  status: string
  detail: string
}

export function projectsFor(info: AgentCatalog | undefined): Project[] {
  return (info?.projects || []).map((p) => ({ ...p, sessions: p.sessions || [] }))
}

export function choiceLabel(
  choice: Choice | undefined,
  canCreate: boolean,
  optional = true,
): string {
  if (choice?.kind === 'new') return t('new_project_session', choice.project.name)
  if (choice?.kind === 'existing') return t('one_selected')
  return optional
    ? canCreate
      ? t('optional_create')
      : t('optional_existing')
    : canCreate
      ? t('pick_create')
      : t('pick_existing')
}

export function AgentBookmarks({
  items,
  active,
  onSelect,
}: {
  items: AgentBookmark[]
  active: Agent
  onSelect: (agent: Agent) => void
}) {
  return (
    <nav className="agentRail" aria-label={t('bookmarks')}>
      <div className="agentRailTitle">{t('bookmarks')}</div>
      {items.map((item) => (
        <button
          type="button"
          key={item.agent}
          data-agent={item.agent}
          className={'agentBookmark ' + item.tone + (item.agent === active ? ' active' : '')}
          aria-pressed={item.agent === active}
          aria-label={`${label[item.agent]}${t('punctuation')}${item.status}${item.detail ? ' · ' + item.detail : ''}`}
          title={`${label[item.agent]} · ${item.status}${item.detail ? ' · ' + item.detail : ''}`}
          onClick={() => onSelect(item.agent)}
        >
          <Avatar who={item.agent} />
          <span className="bookmarkText">
            <span className="bookmarkHead">
              <b>{label[item.agent]}</b>
              <span className="bookmarkDot" aria-hidden="true" />
            </span>
            <small className="bookmarkStatus">{item.status}</small>
            <small className="bookmarkDetail">{item.detail}</small>
          </span>
        </button>
      ))}
    </nav>
  )
}

export function AgentPicker({
  agent,
  info,
  choice,
  onChoose,
  occupied,
  summary,
  loading,
}: {
  agent: Agent
  info?: AgentCatalog
  choice?: Choice
  onChoose: (choice: Choice | undefined) => void
  occupied: (agent: Agent, id: string) => Room | undefined
  summary?: string
  loading?: boolean
}) {
  const [q, setQ] = useState('')
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const canCreate = info?.can_create ?? agent !== 'codex'
  const query = q.trim().toLowerCase()
  const allProjects = projectsFor(info)
  const visibleProjects = allProjects
    .map((proj) => {
      if ((!canCreate || proj.existing_only) && proj.sessions.length === 0) return null
      const projMatches = !query || [proj.name, proj.path].join(' ').toLowerCase().includes(query)
      const matchedSessions = projMatches
        ? proj.sessions
        : proj.sessions.filter((s) =>
            [s.title, s.id, s.path].join(' ').toLowerCase().includes(query),
          )
      if (!canCreate && matchedSessions.length === 0) return null
      if (!projMatches && matchedSessions.length === 0) return null
      return { ...proj, sessions: matchedSessions }
    })
    .filter((p): p is Project => !!p)

  return (
    <section className={'picker ' + agent}>
      <h3>
        <Avatar who={agent} />
        {label[agent]} <small>{summary ?? choiceLabel(choice, canCreate)}</small>
      </h3>
      <label className="search">
        <Search size={16} />
        <input
          aria-label={t('search_agent', label[agent])}
          placeholder={t('find_session')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </label>
      <div className="sessions">
        {visibleProjects.map((proj, idx) => {
          const empty = proj.sessions.length === 0
          const isOpen =
            !empty && (!!query || (expanded[proj.id] ?? (allProjects.length <= 5 || idx < 2)))
          const isNewSelected = choice?.kind === 'new' && choice.project.id === proj.id
          return (
            <div key={proj.id} className="projectNode">
              <div className="projectRow">
                <button
                  type="button"
                  className={
                    'projectHeader ' +
                    (empty ? 'emptyProject ' : '') +
                    (empty && isNewSelected ? 'selected' : '')
                  }
                  aria-expanded={empty ? undefined : isOpen}
                  title={empty ? t('new_in_empty') : undefined}
                  onClick={() => {
                    if (empty) {
                      if (canCreate) {
                        onChoose(isNewSelected ? undefined : { kind: 'new', project: proj })
                      }
                      return
                    }
                    setExpanded((prev) => ({ ...prev, [proj.id]: !isOpen }))
                  }}
                >
                  {empty ? (
                    <span className="chevronPlaceholder" aria-hidden="true" />
                  ) : isOpen ? (
                    <ChevronDown size={15} />
                  ) : (
                    <ChevronRight size={15} />
                  )}
                  <Folder size={15} />
                  <span className="projectMeta">
                    <b>{proj.name}</b>
                    <small title={proj.path}>{proj.path}</small>
                  </span>
                  <span className="projectCount">{proj.sessions.length}</span>
                </button>
                {canCreate && !proj.existing_only && (
                  <button
                    type="button"
                    className={'newProjectBtn ' + (isNewSelected ? 'selected' : '')}
                    aria-pressed={isNewSelected}
                    aria-label={t('new_in', proj.name)}
                    title={t('new_in', proj.name)}
                    onClick={() =>
                      onChoose(isNewSelected ? undefined : { kind: 'new', project: proj })
                    }
                  >
                    {isNewSelected ? <Check size={14} /> : <Plus size={14} />}
                    {t('new_session')}
                  </button>
                )}
              </div>
              {isOpen && proj.sessions.length > 0 && (
                <div className="projectChildren">
                  {proj.sessions.map((s) => {
                    const taken = occupied(agent, s.id)
                    const selected =
                      choice?.kind === 'existing' && choice.session.id === s.id && !taken
                    return (
                      <button
                        type="button"
                        className={'option optionRow ' + (selected ? 'selected' : '')}
                        key={s.id}
                        disabled={!!taken}
                        aria-pressed={selected}
                        title={s.id}
                        onClick={() =>
                          onChoose(selected ? undefined : { kind: 'existing', session: s })
                        }
                      >
                        <span className="optionMain">
                          <b title={s.title}>{s.title}</b>
                          {taken && <span className="dim">{t('already_in', taken.name)}</span>}
                        </span>
                        <code>{s.id}</code>
                        <span className="optionMark" aria-hidden="true">
                          {selected ? (
                            <Check size={17} />
                          ) : taken ? (
                            <LockKeyhole size={14} />
                          ) : null}
                        </span>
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
            {loading || !info
              ? t('loading')
              : info.error ||
                (query
                  ? t('nothing_found')
                  : canCreate
                    ? t('no_projects')
                    : t('no_sessions', label[agent]))}
          </p>
        )}
      </div>
    </section>
  )
}
