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

export const name = 'studiowire-bridge'
export const inject = ['tools', 'sessionController', 'workspaceRegistry']

const VERSION = '1.0.0'
const MAX_BODY = 64 * 1024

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

async function readCatalog(ctx) {
  const registry = ctx.workspaceRegistry
  const archived = new Set(registry.archivedSessionIds || [])
  const summary = await ctx.sessionController.list({}, timeout(10_000))
  const rows = new Map((summary?.items || []).map((item) => [item.sessionId, item]))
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
      const session = {
        id,
        project_id: workspace.id,
        project: workspace.title,
        path,
        title: normalizeTitle(row.projections?.values?.title),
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
    mode: 'queue',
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

function startServer(ctx, socketPath) {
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
        writeJSON(res, 200, { ok: true, service: 'studiowire-dsh-bridge', version: VERSION })
        return
      }
      if (req.method === 'GET' && url.pathname === '/catalog') {
        writeJSON(res, 200, await readCatalog(ctx))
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

function callStudio(socketPath, path, payload, signal) {
  return new Promise((resolve, reject) => {
    if (!payload.source) {
      reject(new Error('无法识别当前 DSH 会话，请在已加入 StudioWire 工作室的对话中调用'))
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
      },
    }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8').trim()
        if (res.statusCode !== 200) {
          reject(new Error(text || 'StudioWire 拒绝了请求'))
          return
        }
        try {
          resolve(JSON.parse(text))
        } catch {
          reject(new Error('StudioWire 返回了无效响应'))
        }
      })
    })
    const abort = () => req.destroy(new Error('已取消'))
    signal?.addEventListener('abort', abort, { once: true })
    req.on('error', (error) => {
      signal?.removeEventListener('abort', abort)
      reject(new Error(`无法连接 StudioWire 服务：${error.message}`))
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
    description: '查询当前 DSH 会话所在的 StudioWire 工作室：成员会话、消息记录及可用收件人。',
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
    description: '通过 StudioWire 给当前工作室发信。收到来自 [User] 的 StudioWire 消息时，用 to=user 把答复发回网页；发给其他 Agent 时 to 填工作室成员的 ID（如 codex、antigravity）；省略 to 则发给除自己外的所有成员。',
    host: 'independent',
    parameters: {
      type: 'object',
      properties: {
        to: { type: 'string', description: '收件人：user、all 或工作室成员 ID（codex、antigravity）。省略时发给其他 Agent。' },
        message: { type: 'string', description: '消息正文' },
        request_id: { type: 'string', description: '每条新消息的唯一 ID，1 到 80 个英文数字下划线或连字符，重试沿用相同 ID' },
      },
      required: ['message', 'request_id'],
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      if (!args || typeof args.message !== 'string' || !args.message.trim()) throw new Error('消息正文不能为空')
      if (typeof args.request_id !== 'string' || !args.request_id) throw new Error('缺少 request_id')
      const id = exec.agent?.id
      const data = await callStudio(agentSocket, '/send', {
        provider: 'dsh',
        source: id || '',
        to: typeof args.to === 'string' ? args.to : '',
        key: args.request_id,
        message: args.message,
      }, exec.signal)
      if (data.status !== 'queued' && data.status !== 'accepted' && data.status !== 'posted') {
        throw new Error(`消息 #${data.id ?? '?'} ${data.status ?? 'unknown'} ${data.detail ?? ''}`.trim())
      }
      return JSON.stringify(data)
    },
  })
}

export function apply(ctx, config = {}) {
  const socketPath = typeof config?.socketPath === 'string' && config.socketPath
    ? config.socketPath
    : defaultSocket()
  const agentSocket = join(dirname(socketPath), 'agent.sock')
  ctx.effect(() => startServer(ctx, socketPath), 'studiowire-bridge: local socket')
  registerTools(ctx, agentSocket)
}
