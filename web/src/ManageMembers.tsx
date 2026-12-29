import { t } from './i18n'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { GripVertical, RefreshCw, Trash2, X } from 'lucide-react'
import { AgentBookmarks, AgentPicker, type AgentBookmark, type Choice } from './MemberPicker'
import { formatPinTime, PinKindIcon, pinKindLabel } from './Pins'
import {
  agents,
  api,
  Avatar,
  CopyText,
  label,
  type Agent,
  type Backend,
  type Catalog,
  type Pin,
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
  onPinsUpdated,
  onOpenPin,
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
  onPinsUpdated?: (room: Room) => void
  onOpenPin?: (pin: Pin) => void
}) {
  const [options, setOptions] = useState<Catalog>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<Draft>(() => initialDraft(room))
  const [activeAgent, setActiveAgent] = useState<Agent>(() => firstPresent(room))
  const [initialPrompt, setInitialPrompt] = useState('')
  const [saving, setSaving] = useState(false)
  const [tab, setTab] = useState<'agents' | 'pins'>('agents')
  const [pins, setPins] = useState<Pin[]>(() => [...(room.pins || [])])
  const pinsRef = useRef<Pin[]>(pins)
  const pinRowsRef = useRef<Map<number, HTMLDivElement>>(new Map())
  const pinManagerRef = useRef<HTMLDivElement>(null)
  const pinListRef = useRef<HTMLDivElement>(null)
  const suppressPinClickRef = useRef(false)
  const pendingDropSettleRef = useRef<{ id: number; residualDy: number } | null>(null)
  const [dragVisual, setDragVisual] = useState<{
    id: number
    fromIndex: number
    overIndex: number
    step: number
  } | null>(null)
  const pinDragRef = useRef<{
    id: number
    pointerId: number
    fromIndex: number
    overIndex: number
    startY: number
    lastClientY: number
    startScrollTop: number
    moved: boolean
    step: number
    minDelta: number
    maxDelta: number
    centers: number[]
    original: Pin[]
    rafId: number
  } | null>(null)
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
    setTab('agents')
    setInitialPrompt('')
    setError('')
    setOptions(undefined)
    void reload()
  }, [room.id])

  useEffect(() => {
    if (pinDragRef.current) return
    const incoming = [...(room.pins || [])]
    const prev = pinsRef.current
    if (
      prev.length === incoming.length &&
      prev.every(
        (p, idx) =>
          p.id === incoming[idx].id &&
          p.position === incoming[idx].position &&
          p.title === incoming[idx].title &&
          p.kind === incoming[idx].kind,
      )
    ) {
      return
    }
    pinsRef.current = incoming
    setPins(incoming)
  }, [room.pins])

  useEffect(
    () => () => {
      if (pinDragRef.current?.rafId) cancelAnimationFrame(pinDragRef.current.rafId)
    },
    [],
  )

  useLayoutEffect(() => {
    const settle = pendingDropSettleRef.current
    if (!settle) return
    pendingDropSettleRef.current = null
    const el = pinRowsRef.current.get(settle.id)
    if (!el) return
    if (Math.abs(settle.residualDy) < 1.5) {
      el.style.transition = ''
      el.style.transform = ''
      return
    }
    el.style.transition = 'none'
    el.style.transform = `translate3d(0, ${settle.residualDy}px, 0)`
    void el.offsetHeight
    el.style.transition = 'transform 140ms cubic-bezier(0.2, 0.9, 0.2, 1)'
    el.style.transform = ''
    const cleanup = () => {
      el.style.transition = ''
    }
    el.addEventListener('transitionend', cleanup, { once: true })
  }, [pins, dragVisual])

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

  async function saveNameOnly() {
    if (!nameValid || !nameDirty || saving || archived) return
    setSaving(true)
    setError('')
    try {
      const renamed = await onRename(trimmedName, setError)
      if (renamed) onSaved(renamed)
    } finally {
      setSaving(false)
    }
  }

  async function reorderPins(next: Pin[], fallback: Pin[]) {
    pinsRef.current = next
    setPins(next)
    try {
      const updated = await api<Room>(backend, `rooms/${room.id}/pins/reorder`, {
        ids: next.map((pin) => pin.id),
      })
      const confirmed = [...(updated.pins || [])]
      pinsRef.current = confirmed
      setPins(confirmed)
      onPinsUpdated?.(updated)
    } catch (e) {
      pinsRef.current = fallback
      setPins(fallback)
      setError((e as Error).message)
    }
  }

  async function removePin(pinId: number) {
    setError('')
    try {
      const updated = await api<Room>(backend, `rooms/${room.id}/pins/delete`, { id: pinId })
      const confirmed = [...(updated.pins || [])]
      pinsRef.current = confirmed
      setPins(confirmed)
      onPinsUpdated?.(updated)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  function applyPinDragPosition(drag: NonNullable<typeof pinDragRef.current>) {
    const scrollTop = pinListRef.current?.scrollTop ?? drag.startScrollTop
    const rawDy = drag.lastClientY - drag.startY + (scrollTop - drag.startScrollTop)
    const dy = Math.max(drag.minDelta, Math.min(drag.maxDelta, rawDy))
    const el = pinRowsRef.current.get(drag.id)
    if (el) {
      el.style.transition = 'none'
      el.style.transform = `translate3d(0, ${dy}px, 0) scale(1.012)`
    }
    const liveCenter = drag.centers[drag.fromIndex] + dy
    let over = drag.fromIndex
    if (dy > 0) {
      for (let i = drag.fromIndex + 1; i < drag.centers.length; i++) {
        if (liveCenter > drag.centers[i]) over = i
      }
    } else if (dy < 0) {
      for (let i = drag.fromIndex - 1; i >= 0; i--) {
        if (liveCenter < drag.centers[i]) over = i
      }
    }
    if (over !== drag.overIndex) {
      drag.overIndex = over
      setDragVisual({ id: drag.id, fromIndex: drag.fromIndex, overIndex: over, step: drag.step })
    }
  }

  function startPinAutoScroll() {
    const tick = () => {
      const drag = pinDragRef.current
      const list = pinListRef.current
      if (!drag || !drag.moved || !list) return
      const rect = list.getBoundingClientRect()
      const edge = 38
      let speed = 0
      if (drag.lastClientY < rect.top + edge) {
        speed = -Math.min(10, Math.ceil(((rect.top + edge - drag.lastClientY) / edge) * 9))
      } else if (drag.lastClientY > rect.bottom - edge) {
        speed = Math.min(10, Math.ceil(((drag.lastClientY - (rect.bottom - edge)) / edge) * 9))
      }
      if (speed !== 0) {
        const before = list.scrollTop
        list.scrollTop += speed
        if (list.scrollTop !== before) applyPinDragPosition(drag)
      }
      drag.rafId = requestAnimationFrame(tick)
    }
    const drag = pinDragRef.current
    if (drag) {
      if (drag.rafId) cancelAnimationFrame(drag.rafId)
      drag.rafId = requestAnimationFrame(tick)
    }
  }

  function startPinDrag(
    event: React.PointerEvent<HTMLElement>,
    pin: Pin,
    fromGrip = false,
  ) {
    if (archived || event.button !== 0) return
    const targetEl = event.target as HTMLElement | null
    if (targetEl?.closest('.pinRemoveBtn')) return
    if (!fromGrip && targetEl?.closest('.pinGrip')) return
    const list = pinsRef.current
    const fromIndex = list.findIndex((p) => p.id === pin.id)
    if (fromIndex < 0 || list.length < 2) return
    const rects: DOMRect[] = []
    for (const p of list) {
      const el = pinRowsRef.current.get(p.id)
      if (!el) return
      rects.push(el.getBoundingClientRect())
    }
    if (fromGrip) {
      event.preventDefault()
      event.stopPropagation()
      try {
        pinManagerRef.current?.setPointerCapture?.(event.pointerId)
      } catch {}
    }
    const tops = rects.map((r) => r.top)
    const heights = rects.map((r) => r.height)
    const centers = rects.map((r) => r.top + r.height / 2)
    const gap =
      fromIndex + 1 < list.length
        ? tops[fromIndex + 1] - (tops[fromIndex] + heights[fromIndex])
        : tops[fromIndex] - (tops[fromIndex - 1] + heights[fromIndex - 1])
    const step = heights[fromIndex] + Math.max(0, gap)
    const minDelta = tops[0] - tops[fromIndex] - 6
    const maxDelta =
      tops[list.length - 1] +
      heights[list.length - 1] -
      (tops[fromIndex] + heights[fromIndex]) +
      6
    const draggedEl = pinRowsRef.current.get(pin.id)
    if (draggedEl) {
      draggedEl.style.transition = 'none'
      draggedEl.style.transform = ''
    }
    pinDragRef.current = {
      id: pin.id,
      pointerId: event.pointerId,
      fromIndex,
      overIndex: fromIndex,
      startY: event.clientY,
      lastClientY: event.clientY,
      startScrollTop: pinListRef.current?.scrollTop ?? 0,
      moved: false,
      step,
      minDelta,
      maxDelta,
      centers,
      original: list.slice(),
      rafId: 0,
    }
  }

  function movePinDrag(event: React.PointerEvent<HTMLDivElement>) {
    const drag = pinDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    drag.lastClientY = event.clientY
    if (!drag.moved) {
      if (Math.abs(event.clientY - drag.startY) < 4) return
      drag.moved = true
      suppressPinClickRef.current = true
      try {
        pinManagerRef.current?.setPointerCapture?.(event.pointerId)
      } catch {}
      setDragVisual({
        id: drag.id,
        fromIndex: drag.fromIndex,
        overIndex: drag.overIndex,
        step: drag.step,
      })
      startPinAutoScroll()
    }
    event.preventDefault()
    applyPinDragPosition(drag)
  }

  function endPinDrag(event: React.PointerEvent<HTMLDivElement>, cancelled = false) {
    const drag = pinDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    if (drag.rafId) cancelAnimationFrame(drag.rafId)
    pinDragRef.current = null
    try {
      pinManagerRef.current?.releasePointerCapture?.(event.pointerId)
    } catch {}
    const draggedEl = pinRowsRef.current.get(drag.id)
    if (!drag.moved) {
      if (draggedEl) {
        draggedEl.style.transition = ''
        draggedEl.style.transform = ''
      }
      return
    }
    window.setTimeout(() => {
      suppressPinClickRef.current = false
    }, 0)
    const scrollTop = pinListRef.current?.scrollTop ?? drag.startScrollTop
    const dy = Math.max(
      drag.minDelta,
      Math.min(drag.maxDelta, drag.lastClientY - drag.startY + (scrollTop - drag.startScrollTop)),
    )
    if (cancelled) {
      pendingDropSettleRef.current = { id: drag.id, residualDy: dy }
      setDragVisual(null)
      return
    }
    const over = drag.overIndex
    const residualDy = dy - (over - drag.fromIndex) * drag.step
    pendingDropSettleRef.current = { id: drag.id, residualDy }
    setDragVisual(null)
    if (over !== drag.fromIndex) {
      const finalOrder = drag.original.slice()
      const [moving] = finalOrder.splice(drag.fromIndex, 1)
      finalOrder.splice(over, 0, moving)
      void reorderPins(finalOrder, drag.original)
    }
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
      <div className="studioTabs" role="tablist" aria-label={t('studio_sections')}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'agents'}
          className={'studioTab' + (tab === 'agents' ? ' active' : '')}
          onClick={() => setTab('agents')}
        >
          {t('agent_members')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'pins'}
          className={'studioTab' + (tab === 'pins' ? ' active' : '')}
          onClick={() => setTab('pins')}
        >
          {t('pin')}
          {pins.length ? ` (${pins.length})` : ''}
        </button>
      </div>
      <div
        className="studioTabPanel"
        role="tabpanel"
        aria-label={tab === 'agents' ? t('agent_members') : t('pin')}
      >
      {tab === 'agents' ? (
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
      ) : (
        <div
          className={'pinManager' + (dragVisual ? ' isDragging' : '')}
          ref={pinManagerRef}
          onPointerMove={movePinDrag}
          onPointerUp={(event) => endPinDrag(event)}
          onPointerCancel={(event) => endPinDrag(event, true)}
          onClickCapture={(event) => {
            if (suppressPinClickRef.current) {
              event.preventDefault()
              event.stopPropagation()
            }
          }}
        >
          {!pins.length ? (
            <p className="pinEmpty">{t('pin_empty')}</p>
          ) : (
            <div
              className={'pinManageList' + (dragVisual ? ' isDragging' : '')}
              ref={pinListRef}
            >
              {pins.map((pin, idx) => {
                const isDragged = dragVisual?.id === pin.id
                let siblingShift = 0
                if (dragVisual && !isDragged) {
                  const { fromIndex, overIndex, step } = dragVisual
                  if (fromIndex < overIndex && idx > fromIndex && idx <= overIndex) {
                    siblingShift = -step
                  } else if (fromIndex > overIndex && idx >= overIndex && idx < fromIndex) {
                    siblingShift = step
                  }
                }
                return (
                  <div
                    key={pin.id}
                    ref={(el) => {
                      if (el) pinRowsRef.current.set(pin.id, el)
                      else pinRowsRef.current.delete(pin.id)
                    }}
                    className={'pinRow' + (isDragged ? ' dragging' : '')}
                    style={
                      !isDragged && dragVisual
                        ? { transform: siblingShift ? `translate3d(0, ${siblingShift}px, 0)` : 'translate3d(0, 0, 0)' }
                        : undefined
                    }
                    data-pin-id={pin.id}
                    onPointerDown={(event) => startPinDrag(event, pin, false)}
                  >
                    <button
                      type="button"
                      className="pinGrip"
                      aria-label={t('pin_reorder')}
                      title={t('pin_reorder')}
                      onPointerDown={(event) => startPinDrag(event, pin, true)}
                    >
                      <GripVertical size={16} aria-hidden="true" />
                    </button>
                    <span className={'pinKindBadge ' + pin.kind}>
                      <PinKindIcon kind={pin.kind} size={13} />
                      {pinKindLabel(pin.kind)}
                    </span>
                    <button
                      type="button"
                      className="pinRowTitle"
                      title={pin.title}
                      onClick={() => {
                        if (!onOpenPin) return
                        onDirtyChange?.(false)
                        onOpenPin(pin)
                      }}
                    >
                      {pin.title}
                    </button>
                    <time className="pinRowTime">{formatPinTime(pin.time)}</time>
                    <button
                      type="button"
                      className="icon pinRemoveBtn"
                      aria-label={t('pin_remove_named', pin.title)}
                      title={t('pin_remove_named', pin.title)}
                      onClick={() => void removePin(pin.id)}
                    >
                      <X size={15} />
                    </button>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
      </div>
      {hasNew && !archived && tab === 'agents' && (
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
      {!archived && remaining === 0 && tab === 'agents' && (
        <p role="alert" className="manageWarning">
          {t('keep_one')}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <footer className="studioFooter manageFooter">
        <div className="footerLeading">{footerLeading}</div>
        {!archived && tab === 'agents' && (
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
        {!archived && tab === 'pins' && nameDirty && (
          <>
            <span className="footerSpacer" />
            <span className="footerHint">
              {t(changeCount === 1 ? 'pending_single' : 'pending_count', changeCount)}
            </span>
            <button
              type="button"
              className="primary"
              disabled={!nameValid || saving}
              onClick={() => void saveNameOnly()}
            >
              {saving ? t('saving') : t('save_name')}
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
