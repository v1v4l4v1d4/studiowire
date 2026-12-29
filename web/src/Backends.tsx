import { t } from './i18n'
import { useEffect, useRef, useState } from 'react'
import { Check, ChevronsUpDown, Pencil, Plus, Radio, Settings2, Trash2 } from 'lucide-react'
import {
  agents,
  Mark,
  Modal,
  nonce,
  parseBackendURL,
  probeBackend,
  type Agent,
  type Backend,
  type State,
} from './shared'

export const BACKENDS_KEY = 'studiowire.backends'
const ACTIVE_KEY = 'studiowire.activeBackend'
const ROOMS_KEY = 'studiowire.rooms'
export const SEEN_KEY = 'studiowire.seen'
const STICKY_KEY = 'studiowire.stickyMentions'

export type SeenMap = Record<string, Record<string, number>>

export function loadSeenMap(): SeenMap {
  try {
    const raw = JSON.parse(localStorage.getItem(SEEN_KEY) || '{}')
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  } catch {
    return {}
  }
}

export function saveSeenMap(map: SeenMap) {
  localStorage.setItem(SEEN_KEY, JSON.stringify(map))
}

export function getStickyMention(backendId: string, roomId: string): Agent | null {
  try {
    const raw = JSON.parse(localStorage.getItem(STICKY_KEY) || '{}')
    const v = raw?.[`${backendId}:${roomId}`]
    return (agents as readonly string[]).includes(v) ? (v as Agent) : null
  } catch {
    return null
  }
}

export function setStickyMention(backendId: string, roomId: string, who: Agent | null) {
  try {
    const raw = JSON.parse(localStorage.getItem(STICKY_KEY) || '{}')
    const map = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
    const k = `${backendId}:${roomId}`
    if (who) map[k] = who
    else delete map[k]
    localStorage.setItem(STICKY_KEY, JSON.stringify(map))
  } catch {}
}

export function clearBackendStickyMentions(backendId: string) {
  try {
    const raw = JSON.parse(localStorage.getItem(STICKY_KEY) || '{}')
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
    const prefix = backendId + ':'
    for (const k of Object.keys(raw)) {
      if (k.startsWith(prefix)) delete raw[k]
    }
    localStorage.setItem(STICKY_KEY, JSON.stringify(raw))
  } catch {}
}

export function loadBackends(): Backend[] {
  try {
    const raw = JSON.parse(localStorage.getItem(BACKENDS_KEY) || '[]')
    if (!Array.isArray(raw)) return []
    return raw.filter(
      (b): b is Backend =>
        b &&
        typeof b.id === 'string' &&
        typeof b.name === 'string' &&
        typeof b.url === 'string' &&
        typeof b.key === 'string' &&
        b.id.length > 0 &&
        b.url.length > 0,
    )
  } catch {
    return []
  }
}

export function saveBackends(list: Backend[]) {
  localStorage.setItem(BACKENDS_KEY, JSON.stringify(list))
}

export function loadActiveId(list: Backend[]): string {
  const saved = localStorage.getItem(ACTIVE_KEY) || ''
  return list.some((b) => b.id === saved) ? saved : list[0]?.id || ''
}

export function saveActiveId(id: string) {
  if (id) localStorage.setItem(ACTIVE_KEY, id)
  else localStorage.removeItem(ACTIVE_KEY)
}

export function loadRoomMap(): Record<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem(ROOMS_KEY) || '{}')
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  } catch {
    return {}
  }
}

export function saveRoomMap(map: Record<string, string>) {
  localStorage.setItem(ROOMS_KEY, JSON.stringify(map))
}

function defaultOriginURL() {
  return location.protocol === 'http:' || location.protocol === 'https:'
    ? location.origin
    : 'http://127.0.0.1:12307'
}

function BackendForm({
  backends,
  editing,
  initialUrl = '',
  submitLabel,
  onCancelEdit,
  onSaved,
}: {
  backends: Backend[]
  editing?: Backend
  initialUrl?: string
  submitLabel: string
  onCancelEdit?: () => void
  onSaved: (backend: Backend, initial: State) => void
}) {
  const [url, setUrl] = useState(editing?.url ?? initialUrl)
  const [key, setKey] = useState(editing?.key ?? '')
  const [name, setName] = useState(editing?.name ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    setUrl(editing?.url ?? initialUrl)
    setKey(editing?.key ?? '')
    setName(editing?.name ?? '')
    setError('')
  }, [editing?.id, initialUrl])

  return (
    <form
      className="backendForm"
      onSubmit={async (e) => {
        e.preventDefault()
        setError('')
        let parsed: { url: string; defaultName: string }
        try {
          parsed = parseBackendURL(url)
          if (editing && backends.some((b) => b.id !== editing.id && b.url === parsed.url)) {
            throw Error(t('duplicate_endpoint'))
          }
        } catch (err) {
          setError((err as Error).message)
          return
        }
        const cleanKey = key.trim()
        setBusy(true)
        try {
          const initial = await probeBackend({ url: parsed.url, key: cleanKey })
          const existing = !editing ? backends.find((b) => b.url === parsed.url) : undefined
          const cleanName = name.trim() || (existing ? existing.name : '') || parsed.defaultName
          const saved: Backend = {
            id: editing?.id || existing?.id || nonce(),
            url: parsed.url,
            key: cleanKey,
            name: cleanName,
          }
          onSaved(saved, initial)
          if (!editing) {
            setUrl('')
            setKey('')
            setName('')
          }
        } catch (err) {
          setError((err as Error).message || t('connect_again'))
        } finally {
          setBusy(false)
        }
      }}
    >
      <label className="field">
        <span>{t('endpoint')}</span>
        <input
          aria-label={t('endpoint')}
          type="text"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="http://127.0.0.1:12307"
          autoComplete="off"
          spellCheck={false}
          required
        />
      </label>
      <label className="field">
        <span>{t('access_key')}</span>
        <input
          aria-label={t('access_key')}
          type="password"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder={t('key_placeholder')}
          autoComplete="off"
        />
      </label>
      <label className="field">
        <span>{t('node_name')}</span>
        <input
          aria-label={t('node_name')}
          type="text"
          value={name}
          maxLength={40}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('node_placeholder')}
          autoComplete="off"
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <div className="formActions">
        {editing && onCancelEdit && (
          <button type="button" className="bare" onClick={onCancelEdit} disabled={busy}>
            {t('cancel_edit')}
          </button>
        )}
        <button className="primary" disabled={busy}>
          {busy ? t('connecting_wait') : submitLabel}
        </button>
      </div>
    </form>
  )
}

export function BackendSetup({ onSaved }: { onSaved: (backend: Backend, initial: State) => void }) {
  return (
    <div className="login">
      <div className="setupCard">
        <div className="setupHead">
          <Mark />
          <h1>StudioWire</h1>
          <p>{t('setup_hint')}</p>
          <code>{t('key_file')}</code>
        </div>
        <BackendForm
          backends={[]}
          initialUrl={defaultOriginURL()}
          submitLabel={t('add_connect')}
          onSaved={onSaved}
        />
      </div>
    </div>
  )
}

export function BackendSwitcher({
  backends,
  active,
  offline,
  statusText,
  onSelect,
  onOpenModal,
}: {
  backends: Backend[]
  active: Backend
  offline: boolean
  statusText: string
  onSelect: (id: string) => void
  onOpenModal: (edit?: Backend) => void
}) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointer = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className="nodePicker" ref={box}>
      <button
        type="button"
        className={'nodeTrigger ' + (offline ? 'off' : '')}
        aria-label={t('switch_backend')}
        aria-expanded={open}
        title={`${active.name} (${active.url}) · ${statusText}`}
        onClick={() => setOpen(!open)}
      >
        <Radio size={15} />
        <span className="nodeName">{active.name}</span>
        <ChevronsUpDown size={14} />
      </button>
      {open && (
        <div className="nodePopover" role="menu" aria-label={t('backend_list')}>
          <div className="nodePopoverHead">{t('node_count', backends.length)}</div>
          <div className="nodeList">
            {backends.map((b) => {
              const current = b.id === active.id
              return (
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={current}
                  key={b.id}
                  className={'nodeOption ' + (current ? 'current' : '')}
                  onClick={() => {
                    setOpen(false)
                    onSelect(b.id)
                  }}
                >
                  <span className="nodeOptionMeta">
                    <b>{b.name}</b>
                    <small>{b.url}</small>
                  </span>
                  {current && <Check size={15} />}
                </button>
              )
            })}
          </div>
          <div className="nodeActions">
            <button
              type="button"
              className="bare"
              onClick={() => {
                setOpen(false)
                onOpenModal()
              }}
            >
              <Plus size={15} />
              {t('add_node')}
            </button>
            <button
              type="button"
              className="bare"
              onClick={() => {
                setOpen(false)
                onOpenModal()
              }}
            >
              <Settings2 size={15} />
              {t('manage_nodes')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export function BackendModal({
  backends,
  activeId,
  initialEdit,
  close,
  onSelect,
  onSaved,
  onRemove,
}: {
  backends: Backend[]
  activeId: string
  initialEdit?: Backend
  close: () => void
  onSelect: (id: string) => void
  onSaved: (backend: Backend, initial: State) => void
  onRemove: (id: string) => void
}) {
  const [editing, setEditing] = useState<Backend | undefined>(initialEdit)

  return (
    <Modal title={t('backends')} close={close}>
      <section className="nodeFormSection">
        <h3>{editing ? t('edit_node', editing.name) : t('new_node')}</h3>
        <BackendForm
          backends={backends}
          editing={editing}
          submitLabel={editing ? t('save_connect') : t('add_connect')}
          onCancelEdit={() => setEditing(undefined)}
          onSaved={(b, initial) => {
            setEditing(undefined)
            onSaved(b, initial)
            close()
          }}
        />
      </section>
      <section className="savedNodesSection">
        <h3>{t('saved_nodes', backends.length)}</h3>
        <div className="savedNodes">
          {backends.map((b) => {
            const current = b.id === activeId
            return (
              <div key={b.id} className={'savedNode ' + (current ? 'current' : '')}>
                <div className="savedNodeMeta">
                  <div className="savedNodeTitle">
                    <b>{b.name}</b>
                    {current && <span className="badge">{t('active')}</span>}
                    <span className="keyBadge">{b.key ? t('key_tag') : t('keyless')}</span>
                  </div>
                  <code>{b.url}</code>
                </div>
                <div className="savedNodeOps">
                  {!current && (
                    <button
                      type="button"
                      className="bare"
                      onClick={() => {
                        onSelect(b.id)
                        close()
                      }}
                    >
                      {t('switch_to')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon"
                    aria-label={t('edit_named', b.name)}
                    title={t('edit')}
                    onClick={() => setEditing(b)}
                  >
                    <Pencil size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon danger"
                    aria-label={t('delete_named', b.name)}
                    title={t('delete')}
                    onClick={() => {
                      if (editing?.id === b.id) setEditing(undefined)
                      onRemove(b.id)
                    }}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      </section>
    </Modal>
  )
}
