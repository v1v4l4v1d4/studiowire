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
  RefreshCw,
  Trash2,
} from 'lucide-react'
import { CopyText, Mark, Modal, type Backend } from './shared'
import './hub.css'

const INSTALL_CMD = 'curl -fsSL https://sophist.dev/install.sh | sh'
const PENDING_ENROLL_KEY = 'sw_pending_enroll'

function takeInitialEnrollCode(): string {
  const params = new URLSearchParams(location.search)
  const fromQuery = (params.get('enroll') || '').trim()
  if (fromQuery) {
    sessionStorage.setItem(PENDING_ENROLL_KEY, fromQuery)
    params.delete('enroll')
    const qs = params.toString()
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash)
    return fromQuery
  }
  return sessionStorage.getItem(PENDING_ENROLL_KEY) || ''
}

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

function SignIn({
  account,
  reload,
  pendingEnroll,
}: {
  account: Identity
  reload: Cloud['reload']
  pendingEnroll: boolean
}) {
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
        <p className="muted">{pendingEnroll ? t('sign_in_to_enroll') : t('sign_in_hint')}</p>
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

function DeviceEnrollModal({
  code,
  email,
  onClear,
  onApproved,
}: {
  code: string
  email: string
  onClear: () => void
  onApproved: () => Promise<void>
}) {
  const [deviceName, setDeviceName] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    request<{ name: string }>('device/info?code=' + encodeURIComponent(code))
      .then((res) => {
        if (active) {
          setDeviceName(res.name)
          setLoading(false)
        }
      })
      .catch((e: Error) => {
        if (active) {
          setError(e.message || t('enroll_expired'))
          setLoading(false)
        }
      })
    return () => {
      active = false
    }
  }, [code])

  async function decline() {
    setBusy(true)
    try {
      await request('device/cancel', { code })
    } catch {
      // Ignore already-expired tickets when dismissing.
    } finally {
      setBusy(false)
      onClear()
    }
  }

  async function approve() {
    setBusy(true)
    setError('')
    try {
      await request('device/approve', { code })
      onClear()
      await onApproved()
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal title={t('approve_device_title')} close={() => void decline()}>
      <div className="hubApproveBody">
        {loading ? (
          <p className="muted">{t('connecting_wait')}</p>
        ) : deviceName ? (
          <>
            <div className="hubApproveDevice">
              <Monitor size={20} />
              <div>
                <b>{deviceName}</b>
                <small>{t('approve_device_account', email)}</small>
              </div>
            </div>
            <p className="muted">{t('approve_device_hint')}</p>
            {error && (
              <p className="hubWarning" role="alert">
                {error}
              </p>
            )}
            <div className="hubApproveActions">
              <button type="button" className="bare" disabled={busy} onClick={() => void decline()}>
                {t('cancel')}
              </button>
              <button type="button" className="primary" disabled={busy} onClick={() => void approve()}>
                <Check size={16} />
                {t('approve_device_confirm')}
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="hubWarning" role="alert">
              {error || t('enroll_expired')}
            </p>
            <div className="hubApproveActions">
              <button type="button" className="primary" onClick={onClear}>
                {t('dismiss')}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}

export function HubRoot({ children }: { children: (cloud: Cloud) => ReactNode }) {
  const [me, setMe] = useState<Identity>()
  const [failed, setFailed] = useState(false)
  const [enrollCode, setEnrollCode] = useState(takeInitialEnrollCode)
  const seq = useRef(0)
  function clearEnroll() {
    sessionStorage.removeItem(PENDING_ENROLL_KEY)
    setEnrollCode('')
  }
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
    if (!document.hidden) void reload()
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
  if (!me.email) return <SignIn account={me} reload={reload} pendingEnroll={!!enrollCode} />
  const cloud = {
    ...me,
    reload,
    backends: me.nodes.map(({ id, name }) => ({ id, name, key: '', url: '/hub/nodes/' + id })),
  }
  const enrollModal = enrollCode ? (
    <DeviceEnrollModal
      code={enrollCode}
      email={me.email}
      onClear={clearEnroll}
      onApproved={reload}
    />
  ) : null
  if (!me.nodes.length)
    return (
      <div className="hubPage">
        <div className="hubCard hubFirstCard">
          <div className="brand">
            <Mark />
            StudioWire
          </div>
          <h1>{t('first_node')}</h1>
          <p className="muted hubFirstSub">{t('first_node_hint')}</p>
          <NodeList cloud={cloud} autoExpandAdd />
        </div>
        {enrollModal}
      </div>
    )
  return (
    <>
      {children(cloud)}
      {enrollModal}
    </>
  )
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
  autoExpandAdd = false,
}: {
  embedded?: boolean
  autoExpandAdd?: boolean
  cloud: Cloud
  active?: Backend
  select?: (id: string) => void
}) {
  const [command, setCommand] = useState('')
  const [pending, confirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const autoIssued = useRef(false)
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
  async function issueEnroll() {
    await run(async () => {
      const info = await request<{ hub: string; token: string }>('enroll', {})
      setCommand('studiowire up --hub ' + info.hub + ' --token ' + info.token)
    })
  }
  useEffect(() => {
    if (!autoExpandAdd || autoIssued.current || command) return
    autoIssued.current = true
    void issueEnroll()
  }, [autoExpandAdd])
  useEffect(() => {
    if (!command) return
    const expireTimer = setTimeout(() => setCommand(''), 600000)
    const pollTimer = setInterval(() => {
      if (!document.hidden) void cloud.reload()
    }, 3000)
    return () => {
      clearTimeout(expireTimer)
      clearInterval(pollTimer)
    }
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
      {!command ? (
        <button className="primary" disabled={busy} onClick={() => void issueEnroll()}>
          <Plus size={17} />
          {t('add_node')}
        </button>
      ) : (
        <div className="hubAddGuide" role="region" aria-label={t('add_node')}>
          <div className="hubGuideHead">
            <div className="hubOsTabs" role="tablist" aria-label={t('os_platform')}>
              <button type="button" role="tab" aria-selected="true" className="hubOsTab active">
                macOS
              </button>
              <button
                type="button"
                role="tab"
                aria-selected="false"
                disabled
                className="hubOsTab disabled"
              >
                Linux
                <span className="hubSoon">{t('coming_soon')}</span>
              </button>
            </div>
            <button
              type="button"
              className="bare hubRenewBtn"
              disabled={busy}
              onClick={() => void issueEnroll()}
            >
              <RefreshCw size={14} />
              {t('renew_command')}
            </button>
          </div>
          <div className="hubStep">
            <div className="hubStepHead">
              <span className="hubStepNum">1</span>
              <b>{t('install_cli_step')}</b>
            </div>
            <div className="hubInstallCode">
              <code>{INSTALL_CMD}</code>
              <CopyText text={INSTALL_CMD} />
            </div>
          </div>
          <div className="hubStep">
            <div className="hubStepHead">
              <span className="hubStepNum">2</span>
              <b>{t('connect_node_step')}</b>
            </div>
            <div className="hubCode">
              <code>{command}</code>
              <CopyText text={command} />
            </div>
          </div>
          <p className="hubCommandHint">{t('command_hint')}</p>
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
