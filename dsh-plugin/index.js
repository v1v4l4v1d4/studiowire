/**
 * StudioWire bridge: a Host-only DSH plugin that lets StudioWire on this
 * machine list DSH projects and conversations, create conversations in a
 * project, deliver prompts into a conversation, and lets DSH agents reply
 * through studio_peers / studio_send.
 */
import { createServer, request } from 'node:http'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import manifest from './package.json' with { type: 'json' }

export const name = 'studiowire-bridge'
export const inject = ['tools', 'sessionController', 'workspaceRegistry']

const MAX_BODY = 64 * 1024
const TURN_ERROR_DETAIL = '最近回合执行失败'
const WORKING_FALLBACK_TTL_MS = 30 * 60 * 1000
const FAILED_FALLBACK_TTL_MS = 24 * 60 * 60 * 1000

function createTurnTracker() {
  return {
    workingTurns: new Map(),
    failedTurns: new Map(),
    endedTurns: new Map(),
    readEpoch: 0,
  }
}

// DSH emits session/event with (session, event). turn/start and turn/end are
// durable event envelopes; error is the only failed turn outcome. Epochs let a
// catalog read distinguish events that arrived while its list() call was in
// flight from older tracker entries that can be reconciled against the list.
function recordSessionEvent(tracker, session, event) {
  const sid = session?.id
  if (!tracker || !sid || !event) return
  const epoch = tracker.readEpoch
  if (event.type === 'turn/start') {
    const turn = typeof event.data?.turn === 'number' ? event.data.turn : null
    tracker.workingTurns.set(sid, { turn, epoch, at: Date.now(), live: false })
    tracker.failedTurns.delete(sid)
    tracker.endedTurns.delete(sid)
  } else if (event.type === 'turn/end') {
    const turn = event.data?.turn
    const current = tracker.workingTurns.get(sid)
    if (current && typeof turn === 'number' && typeof current.turn === 'number' && turn < current.turn) return
    tracker.workingTurns.delete(sid)
    const error = event.data?.reason?.kind === 'error'
    tracker.endedTurns.set(sid, { epoch, at: Date.now(), error })
    if (error) tracker.failedTurns.set(sid, { epoch, at: Date.now(), detail: TURN_ERROR_DETAIL })
    else tracker.failedTurns.delete(sid)
  }
}

function resolveSessionState(id, row, tracker, readEpoch, now) {
  const liveRunning = row?.running === true
  let working = tracker.workingTurns.get(id)
  if (working) {
    if (liveRunning) {
      working.live = true
    } else if (working.epoch < readEpoch && (working.live || row?.agentAvailable === false)) {
      // The list snapshot is newer than this turn and no live agent is running:
      // the turn/end event was missed (or the session detached). Reconcile it.
      tracker.workingTurns.delete(id)
      working = undefined
    } else if (now - working.at > WORKING_FALLBACK_TTL_MS) {
      tracker.workingTurns.delete(id)
      working = undefined
    }
  }
  let ended = tracker.endedTurns.get(id)
  if (ended && ended.epoch < readEpoch) {
    tracker.endedTurns.delete(id)
    ended = undefined
  }
  let failed = tracker.failedTurns.get(id)
  if (failed && now - failed.at > FAILED_FALLBACK_TTL_MS) {
    tracker.failedTurns.delete(id)
    failed = undefined
  }
  if (ended) {
    // The turn ended while this list request was in flight; the event is newer
    // than the summary snapshot.
    if (ended.error) return { state: 'error', state_detail: failed?.detail || TURN_ERROR_DETAIL }
    return { state: 'idle' }
  }
  if (liveRunning || working) return { state: 'working' }
  if (failed) return { state: 'error', state_detail: failed.detail || TURN_ERROR_DETAIL }
  return { state: 'idle' }
}

function defaultSocket() {
  const home = process.env.STUDIOWIRE_HOME || join(homedir(), '.local', 'share', 'studiowire')
  return join(home, 'dsh.sock')
}

function timeout(ms) {
  return AbortSignal.timeout(ms)
}

function normalizeTitle(value) {
  if (typeof value !== 'string') return '未命名对话'
  const clean = value.trim()
  return clean || '未命名对话'
}

async function readCatalog(ctx, tracker = createTurnTracker()) {
  const readEpoch = ++tracker.readEpoch
  const registry = ctx.workspaceRegistry
  const archived = new Set(registry.archivedSessionIds || [])
  const summary = await ctx.sessionController.list({}, timeout(10_000))
  const rows = new Map((summary?.items || []).map((item) => [item.sessionId, item]))
  const now = Date.now()
  // Fallback cleanup for sessions that disappeared without a disposal event.
  for (const map of [tracker.workingTurns, tracker.failedTurns, tracker.endedTurns]) {
    for (const id of map.keys()) {
      if (!rows.has(id)) map.delete(id)
    }
  }
  const projects = []
  const sessions = []
  for (const workspace of registry.list()) {
    let root = ''
    try {
      root = registry.environments.mainDirectory(workspace.defaultEnvironmentId)
    } catch {
      root = ''
    }
    const list = []
    for (const id of workspace.sessionIds || []) {
      if (archived.has(id)) continue
      const row = rows.get(id)
      if (!row) continue
      // Match the DSH Web sidebar: hide blank New Session placeholders and
      // synthetic side/subagent conversations, keeping ordinary started chats.
      if (row.blank === true) continue
      if (row.origin === 'subagent' || row.origin === 'side' || row.parentSessionId) continue
      const path = row.cwd || root
      const live = resolveSessionState(id, row, tracker, readEpoch, now)
      const session = {
        id,
        project_id: workspace.id,
        project: workspace.title,
        path,
        title: normalizeTitle(row.projections?.values?.title),
        state: live.state,
        ...(live.state === 'error' ? { state_detail: live.state_detail } : {}),
      }
      list.push(session)
      sessions.push(session)
    }
    projects.push({
      id: workspace.id,
      name: workspace.title,
      path: root,
      sessions: list,
    })
  }
  return { sessions, projects }
}

async function createConversation(ctx, projectId) {
  if (typeof projectId !== 'string' || !projectId.trim()) {
    throw new Error('请选择一个 DSH 项目')
  }
  const workspace = ctx.workspaceRegistry.get(projectId)
  if (!workspace) throw new Error('未找到该项目，请刷新 DSH 项目列表')
  const result = await ctx.sessionController.create({ workspaceId: workspace.id })
  if (!result || typeof result.sessionId !== 'string' || !result.sessionId) {
    throw new Error('DSH 未返回新建对话 ID')
  }
  return { session_id: result.sessionId }
}

async function deliverPrompt(ctx, sessionId, body) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    throw new Error('无效的 DSH 会话 ID')
  }
  if (typeof body !== 'string' || !body.trim()) {
    throw new Error('消息正文不能为空')
  }
  if ((ctx.workspaceRegistry.archivedSessionIds || []).includes(sessionId)) {
    throw new Error('该 DSH 对话已归档，无法接收消息')
  }
  const result = await ctx.sessionController.prompt({
    requestId: randomUUID(),
    sessionId,
    // StudioWire messages should enter the active DSH turn at its next step
    // (idle sessions start immediately), matching Web's busyEnter=steer.
    mode: 'steer',
    content: [{ type: 'text', text: body }],
  }, timeout(25_000))
  if (!result?.accepted) throw new Error('DSH 未接受该消息')
  return { accepted: true }
}

function readJSON(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new Error('请求过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (!chunks.length) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new Error('请求格式错误'))
      }
    })
    req.on('error', reject)
  })
}

function writeJSON(res, status, value) {
  const raw = JSON.stringify(value)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(raw),
    'Cache-Control': 'no-store',
  })
  res.end(raw)
}

function startServer(ctx, socketPath, tracker = createTurnTracker()) {
  mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 })
  if (existsSync(socketPath)) {
    try {
      unlinkSync(socketPath)
    } catch {
      // A stale socket owned by another user cannot be replaced; listen reports the failure.
    }
  }
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://studiowire')
      if (req.method === 'GET' && url.pathname === '/health') {
        writeJSON(res, 200, { ok: true, service: 'studiowire-dsh-bridge', version: manifest.version })
        return
      }
      if (req.method === 'GET' && url.pathname === '/catalog') {
        writeJSON(res, 200, await readCatalog(ctx, tracker))
        return
      }
      if (req.method === 'POST' && url.pathname === '/create') {
        const body = await readJSON(req)
        writeJSON(res, 200, await createConversation(ctx, body.project_id))
        return
      }
      if (req.method === 'POST' && url.pathname === '/deliver') {
        const body = await readJSON(req)
        writeJSON(res, 200, await deliverPrompt(ctx, body.session_id, body.body))
        return
      }
      writeJSON(res, 404, { error: '未找到该接口' })
    } catch (error) {
      writeJSON(res, 400, { error: error instanceof Error ? error.message : String(error) })
    }
  })
  server.on('clientError', (_error, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
  })
  server.on('error', (error) => {
    ctx.logger?.warn?.(`studiowire-bridge: ${error.message}`)
  })
  server.listen(socketPath, () => {
    try {
      chmodSync(socketPath, 0o600)
    } catch {
      // The socket is already private to the profile directory on most systems.
    }
    ctx.logger?.info?.(`studiowire-bridge: listening on ${socketPath}`)
  })
  return () => {
    try {
      server.close()
    } catch {
      // Already closed.
    }
    try {
      if (existsSync(socketPath)) unlinkSync(socketPath)
    } catch {
      // Best-effort cleanup.
    }
  }
}

// Tool descriptions follow the host. The node translates catalog errors for
// the browser or phone making the request.
const hostLocale = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || Intl.DateTimeFormat().resolvedOptions().locale
const chinese = /^zh(?:[-_]|$)/i.test(hostLocale)
const local = (en, zh) => chinese ? zh : en

function callStudio(socketPath, path, payload, signal) {
  return new Promise((resolve, reject) => {
    if (!payload.source) {
      reject(new Error(local('Cannot identify the current DSH session. Run this in a linked studio.', '无法识别当前 DSH 会话，请在已加入 StudioWire 工作室的对话中调用')))
      return
    }
    const raw = Buffer.from(JSON.stringify(payload))
    const req = request({
      socketPath,
      path,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': raw.length,
        'X-StudioWire': '1',
        'Accept-Language': chinese ? 'zh' : 'en',
      },
    }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8').trim()
        if (res.statusCode !== 200) {
          reject(new Error(text || local('StudioWire rejected the request.', 'StudioWire 拒绝了请求')))
          return
        }
        try {
          resolve(JSON.parse(text))
        } catch {
          reject(new Error(local('Invalid StudioWire response.', 'StudioWire 返回了无效响应')))
        }
      })
    })
    const abort = () => req.destroy(new Error(local('Cancelled', '已取消')))
    signal?.addEventListener('abort', abort, { once: true })
    req.on('error', (error) => {
      signal?.removeEventListener('abort', abort)
      reject(new Error(local('Cannot reach StudioWire: ', '无法连接 StudioWire 服务：') + error.message))
    })
    req.on('close', () => signal?.removeEventListener('abort', abort))
    req.end(raw)
  })
}

function registerTools(ctx, agentSocket) {
  const output = {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: String(value) }],
  }
  ctx.tools.register({
    name: 'studio_peers',
    description: local('List members and available recipients in the current StudioWire studio.', '查询当前 DSH 会话所在工作室的成员和可用收件人。'),
    host: 'independent',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output,
    async execute(_args, exec) {
      const id = exec.agent?.id
      const data = await callStudio(agentSocket, '/peers', { provider: 'dsh', source: id || '' }, exec.signal)
      return JSON.stringify(data)
    },
  })
  ctx.tools.register({
    name: 'studio_send',
    description: local(
      'Send a StudioWire message. Use to=user to reply to [User], an agent ID to reach one agent, or omit to for all other agents. Use Markdown links [name](/abs/path) when sharing local files for the user to inspect.',
      '通过 StudioWire 给当前工作室发信。用 to=user 回复 [User]，指定 Agent ID 回复对应成员，省略 to 发给所有其他 Agent。需要用户查看本机文件时请用 Markdown 链接 [文件名](/绝对路径)。',
    ),
    host: 'independent',
    parameters: {
      type: 'object',
      properties: {
        to: { type: 'string', description: local('Recipient ID (user, all, codex or antigravity). Defaults to all other agents.', '收件人可填 user、all 或工作室成员 ID（codex、antigravity）。省略时发给其他 Agent。') },
        message: { type: 'string', description: local('Message text', '消息正文') },
        images: {
          type: 'array',
          items: { type: 'string' },
          description: local(
            'Optional local image paths on this Mac (PNG/JPG/WEBP/GIF, up to 9), sent with the message.',
            '可选本机图片路径列表（PNG/JPG/WEBP/GIF，最多 9 张），随消息一并发送。',
          ),
        },
        request_id: { type: 'string', description: local('Optional idempotency ID (1–80 letters, digits, underscores or hyphens) for retrying the same message. Auto-generated when omitted.', '可选幂等 ID（1 到 80 个英文数字下划线或连字符），仅在重试同一条消息时传入；省略则自动生成。') },
      },
      required: ['message'],
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      if (args?.images !== undefined && !Array.isArray(args.images)) throw new Error(local('images must be an array of local image paths.', 'images 必须为本机图片路径数组'))
      if (!args || typeof args.message !== 'string' || (!args.message.trim() && !(Array.isArray(args.images) && args.images.length))) throw new Error(local('Enter a message.', '消息正文不能为空'))
      if (args.request_id !== undefined && typeof args.request_id !== 'string') throw new Error(local('Invalid request_id', '无效的 request_id'))
      const requestId = (typeof args.request_id === 'string' && args.request_id.trim()) || randomUUID()
      const id = exec.agent?.id
      const data = await callStudio(agentSocket, '/send', {
        provider: 'dsh',
        source: id || '',
        to: typeof args.to === 'string' ? args.to : '',
        key: requestId,
        message: args.message,
        images: Array.isArray(args.images) ? args.images : undefined,
      }, exec.signal)
      if (data.status !== 'queued' && data.status !== 'accepted' && data.status !== 'posted') {
        throw new Error(`${local('Message', '消息')} #${data.id ?? '?'} ${data.status ?? 'unknown'} ${data.detail ?? ''}`.trim())
      }
      return JSON.stringify(data)
    },
  })
}

export function apply(ctx, config = {}) {
  const tracker = createTurnTracker()
  if (typeof ctx.on === 'function') {
    const options = { global: true }
    ctx.on('session/event', (session, event) => recordSessionEvent(tracker, session, event), options)
    ctx.on('session/disposed', (session) => {
      const sid = session?.id
      if (!sid) return
      tracker.workingTurns.delete(sid)
      tracker.failedTurns.delete(sid)
      tracker.endedTurns.delete(sid)
    }, options)
    ctx.on('agent/disposed', (payload) => {
      const sid = payload?.agent?.id ?? payload?.id
      if (sid) {
        tracker.workingTurns.delete(sid)
        tracker.endedTurns.delete(sid)
      }
    }, options)
  }
  const socketPath = typeof config?.socketPath === 'string' && config.socketPath
    ? config.socketPath
    : defaultSocket()
  const agentSocket = join(dirname(socketPath), 'agent.sock')
  ctx.effect(() => startServer(ctx, socketPath, tracker), 'studiowire-bridge: local socket')
  registerTools(ctx, agentSocket)
}
