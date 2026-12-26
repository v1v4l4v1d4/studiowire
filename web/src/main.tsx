import { t, locale } from './i18n'
import { useState, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { Archive, ChevronDown, CircleHelp, Menu, Plus, Trash2, Waypoints, X } from 'lucide-react'
import {
  api,
  ApiError,
  Avatar,
  CopyText,
  Mark,
  Modal,
  roomAgents,
  roomSubtitle,
  type Backend,
  type Room,
  type State,
} from './shared'
import {
  BackendModal,
  BackendSetup,
  BackendSwitcher,
  clearBackendStickyMentions,
  loadActiveId,
  loadBackends,
  loadRoomMap,
  loadSeenMap,
  saveActiveId,
  saveBackends,
  saveRoomMap,
  saveSeenMap,
  setStickyMention,
  type SeenMap,
} from './Backends'
import { Chat } from './Chat'
import { ImageCache, MediaContext } from './Media'
import { Create } from './Create'
import './style.css'
import { HubRoot, HubDashboard, NodeDialog, SwitchNode, type Cloud } from './Hub'

document.documentElement.lang = locale
document.title = t('document_title')

function Guide({ close }: { close: () => void }) {
  return (
    <Modal title={t('collaborate')} close={close}>
      <div className="guide">
        <p>{t('guide_intro')}</p>
        <h3>
          <Avatar who="codex" />
          Codex
        </h3>
        <p>{t('guide_codex')}</p>
        {[
          'studiowire peers',
          "studiowire send --to user -- '" + t('guide_done') + "'",
          "studiowire send -- '" + t('guide_review') + "'",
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
        <p>{t('guide_agy')}</p>
        <h3>
          <Avatar who="dsh" />
          DSH
        </h3>
        <p>{t('guide_dsh')}</p>
        <p>{t('guide_status')}</p>
      </div>
    </Modal>
  )
}

type NodeView = {
  backendId: string
  state?: State
  failed?: boolean
  authError?: string
}

function App({ cloud }: { cloud?: Cloud }) {
  const [localBackends, setBackends] = useState<Backend[]>(() => (cloud ? [] : loadBackends()))
  const backends = cloud?.backends ?? localBackends
  const [images] = useState(() => new ImageCache())
  const params = new URLSearchParams(location.search)
  const linked = cloud?.nodes.find((n) => n.id === params.get('node'))
  // Android opens the console with room=, and a chat with room=<id>.
  const [dashboard, setDashboard] = useState(() => !!cloud && params.get('room') === '')
  const [activeId, setActiveId] = useState<string>(() => linked?.id || loadActiveId(backends))
  const [roomMap, setRoomMap] = useState<Record<string, string>>(() => {
    const rooms = loadRoomMap()
    if (linked && params.get('room')) rooms[linked.id] = params.get('room')!
    return rooms
  })
  useEffect(() => {
    if (!cloud) return
    const path = dashboard ? '/?node=' + encodeURIComponent(activeId) + '&room=' : '/'
    if (location.pathname + location.search !== path) history.replaceState(null, '', path)
  }, [dashboard, activeId])
  const [seenMap, setSeenMap] = useState<SeenMap>(loadSeenMap)
  const [view, setView] = useState<NodeView>()
  const [createModal, setCreateModal] = useState<null | { room?: Room }>(null)
  const [guide, setGuide] = useState(false)
  const [menu, setMenu] = useState(false)
  const [archive, toggleArchive] = useState(false)
  const [nodeModal, setNodeModal] = useState<null | { edit?: Backend }>(null)
  const [deleteTarget, setDeleteTarget] = useState<Room | null>(null)
  const [deletingRoom, setDeletingRoom] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const seq = useRef(0)

  const active = backends.find((b) => b.id === activeId) || backends[0]
  const nodeLabel = active && (cloud ? active.name : active.name + t('parenthesized', active.url))
  const currentView = active && view?.backendId === active.id ? view : undefined
  const state = currentView?.state
  const failed = !!currentView?.failed
  const authError = currentView?.authError || ''
  const offline = failed || !!authError || !state
  const statusText = authError
    ? t('auth_failed')
    : failed
      ? t('service_down')
      : state
        ? t('connected')
        : t('connecting')

  const selected = active ? roomMap[active.id] || '' : ''
  const rooms = state?.rooms || []
  const current = dashboard
    ? undefined
    : rooms.find((r) => r.id === selected) || rooms.find((r) => !r.archived)

  const activeRef = useRef(active)
  activeRef.current = active

  function ensureBaselineSeen(backendId: string, list: Room[]) {
    setSeenMap((prev) => {
      if (prev[backendId]) return prev
      const base: Record<string, number> = {}
      for (const r of list) base[r.id] = r.last_incoming_id || 0
      const next = { ...prev, [backendId]: base }
      saveSeenMap(next)
      return next
    })
  }

  function markRoomSeen(backendId: string, room: Room) {
    const incoming = room.last_incoming_id || 0
    setSeenMap((prev) => {
      const nodeSeen = prev[backendId] || {}
      if ((nodeSeen[room.id] ?? -1) >= incoming) return prev
      const next = {
        ...prev,
        [backendId]: { ...nodeSeen, [room.id]: incoming },
      }
      saveSeenMap(next)
      return next
    })
  }

  async function refresh() {
    const target = activeRef.current
    if (!target) return false
    const n = ++seq.current
    try {
      const data = await api<State>(target, 'rooms')
      if (n === seq.current && activeRef.current?.id === target.id) {
        ensureBaselineSeen(target.id, data.rooms)
        setView({ backendId: target.id, state: data })
        return true
      }
    } catch (e) {
      if (n === seq.current && activeRef.current?.id === target.id) {
        if (e instanceof ApiError && e.status === 401) {
          if (cloud) void cloud.reload()
          setView({ backendId: target.id, authError: e.message })
        } else {
          setView((old) => ({
            backendId: target.id,
            state: old?.backendId === target.id ? old.state : undefined,
            failed: true,
          }))
        }
      }
    }
    return false
  }

  useEffect(() => {
    if (cloud) return
    const onStorage = () => {
      const fresh = loadBackends()
      setBackends(fresh)
      setActiveId((prev) => (fresh.some((b) => b.id === prev) ? prev : loadActiveId(fresh)))
      setRoomMap(loadRoomMap())
      setSeenMap(loadSeenMap())
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  useEffect(() => {
    if (!active) return
    // A slow mobile round trip must finish before another poll supersedes it.
    let polling = false
    const poll = async () => {
      if (polling || document.hidden) return
      polling = true
      try {
        await refresh()
      } finally {
        polling = false
      }
    }
    void poll()
    const timer = setInterval(poll, 1500)
    document.addEventListener('visibilitychange', poll)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', poll)
    }
  }, [active?.id, active?.url, active?.key])

  useEffect(() => {
    if (active && current && roomMap[active.id] !== current.id && !roomMap[active.id]) {
      const next = { ...roomMap, [active.id]: current.id }
      saveRoomMap(next)
      setRoomMap(next)
    }
  }, [active?.id, current?.id])

  useEffect(() => {
    if (current?.archived) toggleArchive(true)
  }, [current?.id, current?.archived])

  useEffect(() => {
    if (active && current && !document.hidden) {
      markRoomSeen(active.id, current)
    }
  }, [active?.id, current?.id, current?.last_incoming_id])

  function upsertBackend(saved: Backend, initial: State, activate = true) {
    const exists = backends.some((b) => b.id === saved.id)
    const next = exists
      ? backends.map((b) => (b.id === saved.id ? saved : b))
      : [...backends, saved]
    saveBackends(next)
    setBackends(next)
    ensureBaselineSeen(saved.id, initial.rooms)
    if (activate || active?.id === saved.id) {
      seq.current++
      saveActiveId(saved.id)
      setActiveId(saved.id)
      setCreateModal(null)
      setMenu(false)
      setView({ backendId: saved.id, state: initial })
    }
  }

  function switchBackend(id: string) {
    if (id === active?.id) return
    seq.current++
    saveActiveId(id)
    setActiveId(id)
    setCreateModal(null)
    setDeleteTarget(null)
    setMenu(false)
    toggleArchive(false)
  }

  function removeBackend(id: string) {
    const next = backends.filter((b) => b.id !== id)
    saveBackends(next)
    setBackends(next)
    const nextRooms = { ...roomMap }
    delete nextRooms[id]
    saveRoomMap(nextRooms)
    setRoomMap(nextRooms)
    clearBackendStickyMentions(id)
    setSeenMap((prev) => {
      const nextSeen = { ...prev }
      delete nextSeen[id]
      saveSeenMap(nextSeen)
      return nextSeen
    })
    if (!next.length) {
      seq.current++
      saveActiveId('')
      setActiveId('')
      setView(undefined)
      setNodeModal(null)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
      return
    }
    if (active?.id === id) {
      seq.current++
      saveActiveId(next[0].id)
      setActiveId(next[0].id)
      setCreateModal(null)
      setView(undefined)
    }
  }

  function selectRoom(r: Room) {
    if (!active) return
    setDashboard(false)
    const next = { ...roomMap, [active.id]: r.id }
    saveRoomMap(next)
    setRoomMap(next)
    markRoomSeen(active.id, r)
    setMenu(false)
    if (r.archived) toggleArchive(true)
  }

  function applyRoom(r: Room) {
    if (!active) return
    const targetId = active.id
    setView((old) => {
      const prevRooms = old?.backendId === targetId ? old.state?.rooms || [] : []
      const exists = prevRooms.some((x) => x.id === r.id)
      return {
        backendId: targetId,
        state: {
          rooms: exists ? prevRooms.map((x) => (x.id === r.id ? r : x)) : [r, ...prevRooms],
          sidecar: old?.backendId === targetId ? !!old.state?.sidecar : false,
          binary_upload: old?.backendId === targetId && !!old.state?.binary_upload,
        },
      }
    })
  }

  function handleRoomDeleted(roomId: string) {
    if (!active) return
    const targetId = active.id
    const nextRooms = rooms.filter((x) => x.id !== roomId)
    const fallback = nextRooms.find((x) => !x.archived) || nextRooms[0]
    setStickyMention(targetId, roomId, null)
    setRoomMap((prev) => {
      if (
        prev[targetId] &&
        prev[targetId] !== roomId &&
        nextRooms.some((x) => x.id === prev[targetId])
      ) {
        return prev
      }
      const next = { ...prev }
      if (fallback) next[targetId] = fallback.id
      else delete next[targetId]
      saveRoomMap(next)
      return next
    })
    setSeenMap((prev) => {
      const nodeSeen = prev[targetId]
      if (!nodeSeen || !(roomId in nodeSeen)) return prev
      const rest = { ...nodeSeen }
      delete rest[roomId]
      const next = { ...prev, [targetId]: rest }
      saveSeenMap(next)
      return next
    })
    if (!nextRooms.some((x) => x.archived)) toggleArchive(false)
    setView((old) => {
      if (old?.backendId !== targetId || !old.state) return old
      return {
        ...old,
        state: {
          ...old.state,
          rooms: old.state.rooms.filter((x) => x.id !== roomId),
        },
      }
    })
    void refresh()
  }

  async function confirmSidebarDelete() {
    if (!active || !deleteTarget || deletingRoom) return
    setDeletingRoom(true)
    setDeleteError('')
    try {
      await api(active, 'rooms/' + deleteTarget.id + '/delete', {})
      const deletedId = deleteTarget.id
      setDeleteTarget(null)
      handleRoomDeleted(deletedId)
    } catch (e) {
      setDeleteError((e as Error).message)
    } finally {
      setDeletingRoom(false)
    }
  }

  function create() {
    setMenu(false)
    setCreateModal({})
  }

  function roomButton(r: Room) {
    const subtitle = roomSubtitle(r)
    const showProject = dashboard || subtitle.trim().toLowerCase() !== r.name.trim().toLowerCase()
    const nodeSeen = active ? seenMap[active.id] : undefined
    const unread =
      !r.archived &&
      r.id !== current?.id &&
      nodeSeen !== undefined &&
      (r.last_incoming_id || 0) > (nodeSeen[r.id] ?? 0)
    const btn = (
      <button
        key={r.archived ? undefined : r.id}
        className={'room ' + (r.id === current?.id ? 'active' : '')}
        aria-current={r.id === current?.id ? 'page' : undefined}
        title={showProject ? r.name + ' · ' + subtitle : r.name}
        onClick={() => selectRoom(r)}
      >
        <span className="pair">
          {roomAgents(r).map((a) => (
            <Avatar who={a} key={a} />
          ))}
        </span>
        <span className="roomText">
          <b>{r.name}</b>
          {showProject && <small>{subtitle}</small>}
        </span>
        {r.prompts?.some(p => p.blocking) ? (
          <span className="unreadDot needsAnswer" aria-label={t('question_wait')} title={t('question_wait')} />
        ) : (unread || !!r.prompts?.length) && <span className="unreadDot" aria-label={t('unread')} title={t('has_unread')} />}
      </button>
    )
    if (!r.archived) return btn
    return (
      <div key={r.id} className="roomRow">
        {btn}
        <button
          type="button"
          className="icon danger roomDelete"
          aria-label={t('delete_archived', r.name)}
          title={t('delete_studio')}
          onClick={() => {
            setDeleteError('')
            setDeleteTarget(r)
          }}
        >
          <Trash2 size={15} />
        </button>
      </div>
    )
  }

  if (!active) {
    return <BackendSetup onSaved={(b, initial) => upsertBackend(b, initial, true)} />
  }

  const archived = rooms.filter((r) => r.archived)
  const roomList = (
    <nav>
      <div className="sectionTitle">
        {t('studios')}
        <span>{rooms.length - archived.length}</span>
      </div>
      {rooms.filter((r) => !r.archived).map(roomButton)}
      {state && rooms.length === archived.length && <p className="muted">{t('no_active')}</p>}
      {!!archived.length && (
        <>
          <button
            className="bare archive"
            aria-expanded={archive}
            onClick={() => toggleArchive(!archive)}
          >
            <Archive size={15} />
            {t('archived')} · {archived.length}
            <ChevronDown size={15} />
          </button>
          {archive && archived.map(roomButton)}
        </>
      )}
    </nav>
  )
  return (
    <>
      {dashboard && cloud ? (
        <HubDashboard
          cloud={cloud}
          active={active}
          select={switchBackend}
          create={create}
          ready={!!state && !offline}
          status={statusText}
        >
          {roomList}
        </HubDashboard>
      ) : (
        <div className="desk">
          {menu && (
            <button
              className="scrim mobile"
              aria-label={t('close_menu')}
              onClick={() => setMenu(false)}
            />
          )}
          <aside className={menu ? 'open' : ''}>
            <div className="brand">
              <Mark />
              StudioWire
              <button
                className="icon mobile"
                aria-label={t('close_studios')}
                onClick={() => setMenu(false)}
              >
                <X />
              </button>
            </div>
            <button className="primary new" onClick={create} disabled={!state || !!authError}>
              <Plus size={19} />
              {t('create_studio')}
            </button>
            {roomList}
            <div className="sideFoot">
              <button
                className="bare"
                onClick={() => {
                  setMenu(false)
                  setGuide(true)
                }}
              >
                <CircleHelp size={17} />
                {t('guide')}
              </button>
              <div className="status">
                {cloud ? (
                  <SwitchNode
                    active={active}
                    offline={offline}
                    open={() => {
                      setNodeModal({})
                      void cloud.reload()
                    }}
                  />
                ) : (
                  <BackendSwitcher
                    backends={backends}
                    active={active}
                    offline={offline}
                    statusText={statusText}
                    onSelect={switchBackend}
                    onOpenModal={(edit) => {
                      setMenu(false)
                      setNodeModal({ edit })
                    }}
                  />
                )}
                {state && !offline && !state.sidecar && (!current || !!current.members.antigravity?.id) && (
                  <span title={t('agy_offline_hint')} className="sidecarTag off">
                    <Waypoints size={15} />
                    {t('agy_offline')}
                  </span>
                )}
              </div>
            </div>
          </aside>
          {current ? (
            <MediaContext.Provider value={images}>
              <Chat
                binaryUpload={!!state?.binary_upload}
                key={'chat:' + active.id + ':' + current.id}
                backend={active}
                room={current}
                rooms={rooms}
                openMenu={() => setMenu(true)}
                onRoomUpdated={applyRoom}
                onRoomDeleted={handleRoomDeleted}
                refresh={refresh}
                sidecar={!!state?.sidecar}
              />
            </MediaContext.Provider>
          ) : (
            <main className="blank">
              <button
                aria-label={t('studio_menu')}
                className="icon mobile"
                onClick={() => setMenu(true)}
              >
                <Menu />
              </button>
              <div className="welcome">
                <div className="art">
                  <Avatar who="codex" />
                  <span>···</span>
                  <Avatar who="antigravity" />
                  <span>···</span>
                  <Avatar who="dsh" />
                </div>
                <h1>
                  {authError
                    ? t('node_auth')
                    : failed
                      ? t('node_connection')
                      : state
                        ? t('first_studio')
                        : t('loading_studio')}
                </h1>
                <p>
                  {authError
                    ? `${nodeLabel}${t('punctuation')}${authError}`
                    : failed
                      ? t('reconnecting', nodeLabel)
                      : state
                        ? t('first_hint', active.name)
                        : ''}
                </p>
                {authError || failed ? (
                  <button className="primary" onClick={() => setNodeModal({ edit: active })}>
                    {cloud ? t('manage_nodes') : t('configure_node')}
                  </button>
                ) : (
                  state && (
                    <button className="primary" onClick={create}>
                      <Plus size={18} />
                      {t('select_session')}
                    </button>
                  )
                )}
              </div>
            </main>
          )}
        </div>
      )}
      {createModal && (
        <Create
          key={'create:' + active.id + ':new'}
          backend={active}
          rooms={rooms}
          close={() => setCreateModal(null)}
          saved={(r) => {
            setCreateModal(null)
            selectRoom(r)
            applyRoom(r)
            void refresh()
          }}
        />
      )}
      {guide && <Guide close={() => setGuide(false)} />}
      {deleteTarget && (
        <Modal
          title={t('delete_studio')}
          close={() => {
            if (!deletingRoom) setDeleteTarget(null)
          }}
        >
          <div className="deleteModalBody">
            <p>{t('delete_prompt', deleteTarget.name)}</p>
            {deleteError && <p role="alert">{deleteError}</p>}
          </div>
          <div className="formActions">
            <button
              type="button"
              className="bare"
              disabled={deletingRoom}
              onClick={() => setDeleteTarget(null)}
            >
              {t('cancel')}
            </button>
            <button
              type="button"
              className="primary dangerPrimary"
              disabled={deletingRoom}
              onClick={() => void confirmSidebarDelete()}
            >
              {t('confirm_delete')}
            </button>
          </div>
        </Modal>
      )}
      {nodeModal && cloud && (
        <NodeDialog
          cloud={cloud}
          active={active}
          select={switchBackend}
          close={() => setNodeModal(null)}
        />
      )}
      {nodeModal && !cloud && (
        <BackendModal
          backends={backends}
          activeId={active.id}
          initialEdit={nodeModal.edit}
          close={() => setNodeModal(null)}
          onSelect={switchBackend}
          onSaved={(b, initial) => upsertBackend(b, initial, true)}
          onRemove={removeBackend}
        />
      )}
    </>
  )
}

// Some Android WebViews resolve both vh and dvh to zero. Use the actual
// viewport in those engines, including after keyboard and orientation changes.
function initViewportHeight() {
  const probe = document.createElement('div')
  probe.style.cssText = 'position:fixed;visibility:hidden;height:var(--view-height)'
  document.body.append(probe)
  const supported = probe.offsetHeight > 0
  probe.remove()
  if (supported) return
  const update = () => {
    const viewport = window.visualViewport
    const height = viewport && viewport.scale === 1 ? viewport.height : window.innerHeight
    if (height > 0) document.documentElement.style.setProperty('--view-height', height + 'px')
  }
  update()
  window.addEventListener('resize', update)
  window.visualViewport?.addEventListener('resize', update)
}
initViewportHeight()
sessionStorage.removeItem('keySW')
localStorage.removeItem('room')
createRoot(document.getElementById('root')!).render(
  document.querySelector('meta[name="studiowire-hub"]') ? (
    <HubRoot>{(cloud) => <App key={cloud.email} cloud={cloud} />}</HubRoot>
  ) : (
    <App />
  ),
)
