import { locale, t } from './i18n'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Check,
  ChevronsUpDown,
  Download,
  KeyRound,
  LogOut,
  Monitor,
  Plus,
  Trash2,
} from 'lucide-react'
import { CopyText, Mark, Modal, type Backend } from './shared'
import './hub.css'

type Node = { id: string; name: string; online: boolean }
type Identity = {
  email: string
  name?: string
  avatar?: string
  nodes: Node[]
  google: boolean
  android: boolean
}
export type Cloud = Identity & { backends: Backend[]; reload: () => Promise<void> }

async function request<T>(path: string, data?: object): Promise<T> {
  const r = await fetch('/hub/' + path, {
    signal: AbortSignal.timeout(20000),
    method: data ? 'POST' : 'GET',
    headers: { 'X-StudioWire': '1', 'Content-Type': 'application/json', 'Accept-Language': locale },
    body: data ? JSON.stringify(data) : undefined,
  })
  if (r.status === 204) return undefined as T
  const body = await r.json()
  if (!r.ok) throw new Error(body.error || t('connect_failed'))
  return body
}

function SignIn({ account, reload }: { account: Identity; reload: Cloud['reload'] }) {
  const [useCode, setUseCode] = useState(!account.google)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(
    location.search.includes('login=failed') ? t('google_failed') : '',
  )
  return (
    <div className="hubPage">
      <div className="hubCard">
        <div className="brand">
          <Mark />
          StudioWire
        </div>
        <h1>{t('sign_in_heading')}</h1>
        <p className="muted">{t('sign_in_hint')}</p>
        {account.google && (
          <a className="primary hubGoogle" href="/hub/google">
            {t('google')}
          </a>
        )}
        {account.google && (
          <button
            className="hubToggle"
            aria-expanded={useCode}
            onClick={() => setUseCode(!useCode)}
          >
            <KeyRound size={16} />
            {t('use_code')}
          </button>
        )}
        {useCode && (
          <form
            onSubmit={async (e) => {
              e.preventDefault()
              const fields = new FormData(e.currentTarget)
              setBusy(true)
              setError('')
              try {
                await request('login', Object.fromEntries(fields))
                await reload()
              } catch (e) {
                setError((e as Error).message)
              } finally {
                setBusy(false)
              }
            }}
          >
            <label>
              {t('email')}
              <input
                type="email"
                name="email"
                required
                autoComplete="email"
                placeholder="name@example.com"
              />
            </label>
            <label>
              {t('code')}
              <input
                type="password"
                name="code"
                required
                autoComplete="one-time-code"
                placeholder={t('code_hint')}
              />
            </label>
            <button className="primary" disabled={busy}>
              {t('sign_in')}
            </button>
          </form>
        )}
        {error && (
          <p className="hubWarning" role="alert">
            {error}
          </p>
        )}
        {account.android && <APK />}
      </div>
    </div>
  )
}

function APK() {
  return (
    <a className="hubDownload" href="/StudioWire.apk" download>
      <Download size={16} />
      {t('android_download')}
    </a>
  )
}

export function HubRoot({ children }: { children: (cloud: Cloud) => ReactNode }) {
  const [me, setMe] = useState<Identity>()
  const [failed, setFailed] = useState(false)
  const seq = useRef(0)
  async function reload() {
    const id = ++seq.current
    try {
      const next = await request<Identity>('me')
      if (seq.current === id) {
        setMe(next)
        setFailed(false)
      }
    } catch {
      if (seq.current === id) setFailed(true)
    }
  }
  useEffect(() => {
    void reload()
    const refresh = () => {
      if (!document.hidden) void reload()
    }
    const timer = setInterval(refresh, 10000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])
  if (!me)
    return (
      <div className="hubPage">
        <div className="hubCard">
          <div className="brand">
            <Mark />
            StudioWire
          </div>
          {failed ? (
            <button className="primary" onClick={reload}>
              {t('retry_connection')}
            </button>
          ) : (
            t('connecting_wait')
          )}
        </div>
      </div>
    )
  if (!me.email) return <SignIn account={me} reload={reload} />
  const cloud = {
    ...me,
    reload,
    backends: me.nodes.map(({ id, name }) => ({ id, name, key: '', url: '/hub/nodes/' + id })),
  }
  if (!me.nodes.length)
    return (
      <div className="hubPage">
        <div className="hubCard">
          <div className="brand">
            <Mark />
            StudioWire
          </div>
          <h1>{t('first_node')}</h1>
          <NodeList cloud={cloud} />
        </div>
      </div>
    )
  return children(cloud)
}

export function HubDashboard({
  cloud,
  active,
  select,
  create,
  ready,
  status,
  children,
}: {
  cloud: Cloud
  active: Backend
  select: (id: string) => void
  create: () => void
  ready: boolean
  status: string
  children: ReactNode
}) {
  return (
    <div className="hubDashboard">
      <h1>
        <Mark />
        {t('console')}
      </h1>
      <section>
        <h2>{t('my_nodes')}</h2>
        <NodeList cloud={cloud} active={active} select={select} embedded />
      </section>
      <section className="hubRooms">
        <div className="hubRoomHeading">
          <div>
            <h2>{active.name}</h2>
            <span className="muted">{status}</span>
          </div>
          <button className="primary" disabled={!ready} onClick={create}>
            <Plus size={16} />
            {t('create_studio')}
          </button>
        </div>
        {children}
      </section>
    </div>
  )
}

export function SwitchNode({
  active,
  offline,
  open,
}: {
  active: Backend
  offline: boolean
  open: () => void
}) {
  return (
    <button className="hubSwitch" onClick={open} aria-label={t('manage_node', active.name)}>
      <span className={'hubDot' + (offline ? ' down' : '')} />
      <b>{active.name}</b>
      <ChevronsUpDown size={16} />
    </button>
  )
}
export function NodeDialog({
  cloud,
  active,
  select,
  close,
}: {
  cloud: Cloud
  active: Backend
  select: (id: string) => void
  close: () => void
}) {
  return (
    <Modal title={t('my_nodes')} close={close}>
      <NodeList
        cloud={cloud}
        active={active}
        select={(id) => {
          select(id)
          close()
        }}
      />
    </Modal>
  )
}
function AccountProfile({ email, name, avatar }: Identity) {
  const [failed, setFailed] = useState(false)
  return (
    <div className="hubProfile">
      <div className="hubAvatar" aria-hidden="true">
        {avatar && !failed ? (
          <img
            src={'/hub/avatar/' + encodeURIComponent(avatar)}
            alt=""
            onError={() => setFailed(true)}
          />
        ) : (
          Array.from(name || email)[0]?.toUpperCase()
        )}
      </div>
      <div className="hubIdentity">
        {name && <strong dir="auto">{name}</strong>}
        <span dir="ltr">{email}</span>
      </div>
    </div>
  )
}

function NodeList({
  cloud,
  active,
  select,
  embedded = false,
}: {
  embedded?: boolean
  cloud: Cloud
  active?: Backend
  select?: (id: string) => void
}) {
  const [command, setCommand] = useState('')
  const [pending, confirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function run(operation: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await operation()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    if (!command) return
    const timer = setTimeout(() => setCommand(''), 600000)
    return () => clearTimeout(timer)
  }, [command])
  return (
    <div className="hubNodes">
      <AccountProfile key={cloud.email + ':' + cloud.avatar} {...cloud} />
      {cloud.nodes.map((n) => (
        <div key={n.id} className={'hubRow' + (active?.id === n.id ? ' current' : '')}>
          <button className="hubPick" onClick={() => select?.(n.id)}>
            <Monitor size={20} />
            <b>{n.name}</b>
            {active?.id === n.id && <Check size={16} />}
            <span className={'hubDot' + (n.online ? '' : ' down')} />
            {n.online ? t('online') : t('offline')}
          </button>
          <button
            className="icon"
            aria-label={t('remove_named', n.name)}
            onClick={() => confirm(n.id)}
          >
            <Trash2 size={16} />
          </button>
          {pending === n.id && (
            <div className="hubConfirm">
              <p>{t('remove_info')}</p>
              <button onClick={() => confirm('')}>{t('cancel')}</button>
              <button
                disabled={busy}
                className="hubWarning"
                onClick={() =>
                  run(async () => {
                    await request('nodes/' + n.id + '/remove', {})
                    confirm('')
                    await cloud.reload()
                  })
                }
              >
                {t('confirm_remove')}
              </button>
            </div>
          )}
        </div>
      ))}
      <button
        className="primary"
        disabled={busy}
        onClick={() =>
          run(async () => {
            const info = await request<{ hub: string; token: string }>('enroll', {})
            setCommand('studiowire node join --hub ' + info.hub + ' --token ' + info.token)
          })
        }
      >
        <Plus size={17} />
        {command ? t('renew_command') : t('add_node')}
      </button>
      {command && (
        <div>
          <p>{t('command_hint')}</p>
          <div className="hubCode">
            <code>{command}</code>
            <CopyText text={command} />
          </div>
        </div>
      )}
      {error && (
        <p className="hubWarning" role="alert">
          {error}
        </p>
      )}
      {!embedded && (
        <div className="hubActions">
          {cloud.android && <APK />}
          <button
            disabled={busy}
            onClick={() =>
              run(async () => {
                await request('logout', {})
                location.replace('/')
              })
            }
          >
            <LogOut size={16} />
            {t('logout')}
          </button>
        </div>
      )}
    </div>
  )
}
