import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from './index.js'
import manifest from './package.json' with { type: 'json' }

function call(socketPath, method, path, payload) {
  return new Promise((resolve, reject) => {
    const raw = payload === undefined ? undefined : Buffer.from(JSON.stringify(payload))
    const req = request({ socketPath, method, path, headers: raw ? { 'Content-Type': 'application/json', 'Content-Length': raw.length } : {} }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }))
    })
    req.on('error', reject)
    req.end(raw)
  })
}

async function waitFor(check, timeout = 2000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  throw new Error('timed out waiting for condition')
}

function makeHarness(dir, overrides = {}) {
  const tools = new Map()
  const cleanups = []
  const listeners = new Map()
  const state = { running: overrides.running === true, agentAvailable: overrides.agentAvailable !== false, present: true }
  const calls = { created: [], prompts: [], promptedSignals: [] }
  const project = '6123728b-72b1-442b-847a-4c386503cfe9'
  const ws = { id: project, title: 'studiowire', defaultEnvironmentId: 'env-1', sessionIds: ['session-live', 'session-archived', 'session-sub', 'session-side', 'session-blank'] }
  const ctx = {
    logger: { info() {}, warn() {} },
    effect(fn) { cleanups.push(fn()) },
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, [])
      listeners.get(name).push(fn)
    },
    emit(name, ...args) {
      for (const fn of listeners.get(name) || []) fn(...args)
    },
    tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
    sessionController: {
      async list() {
        const items = [
          ...(state.present ? [{ sessionId: 'session-live', cwd: '/work/proj', running: state.running, agentAvailable: state.agentAvailable, projections: { values: { title: '已命名对话' } } }] : []),
          { sessionId: 'session-archived', cwd: '/work/proj', projections: { values: { title: '归档' } } },
          { sessionId: 'session-sub', cwd: '/work/proj', parentSessionId: 'session-live', projections: { values: { title: '子对话' } } },
          { sessionId: 'session-side', cwd: '/work/proj', origin: 'side', projections: { values: { title: '侧边对话' } } },
          { sessionId: 'session-blank', cwd: '/work/proj', blank: true, projections: { values: { title: 'New Session' } } },
        ]
        return { items }
      },
      async create(req) {
        calls.created.push(req)
        if (overrides.createError) throw new Error(overrides.createError)
        return { sessionId: 'session-created' }
      },
      async prompt(req, signal) {
        calls.prompts.push(req)
        calls.promptedSignals.push(signal)
        if (overrides.promptError) throw new Error(overrides.promptError)
        return { accepted: true }
      },
    },
    workspaceRegistry: {
      archivedSessionIds: ['session-archived'],
      environments: { mainDirectory: (id) => { if (id !== 'env-1') throw new Error('unknown'); return '/work/proj' } },
      list: () => [ws],
      get: (id) => (id === project ? ws : undefined),
    },
  }
  return { ctx, tools, cleanups, calls, project, state }
}

test('catalog, create and deliver through the local bridge', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sw-dsh-test-'))
  const socketPath = join(dir, 'dsh.sock')
  const h = makeHarness(dir)
  try {
    apply(h.ctx, { socketPath })
    await waitFor(() => existsSync(socketPath))
    const health = await call(socketPath, 'GET', '/health')
    assert.equal(health.status, 200)
    assert.equal(health.body.ok, true)
    assert.match(health.body.version, /^\d+\.\d+\.\d+$/)
    assert.equal(health.body.version, manifest.version)
    const catalog = await call(socketPath, 'GET', '/catalog')
    assert.equal(catalog.status, 200)
    assert.equal(catalog.body.projects.length, 1)
    assert.equal(catalog.body.projects[0].name, 'studiowire')
    assert.equal(catalog.body.projects[0].path, '/work/proj')
    assert.deepEqual(catalog.body.sessions.map((s) => s.id), ['session-live'])
    assert.deepEqual(catalog.body.sessions[0], { id: 'session-live', project_id: h.project, project: 'studiowire', path: '/work/proj', title: '已命名对话', state: 'idle' })

    const created = await call(socketPath, 'POST', '/create', { project_id: h.project })
    assert.equal(created.status, 200)
    assert.deepEqual(created.body, { session_id: 'session-created' })
    assert.deepEqual(h.calls.created, [{ workspaceId: h.project }])
    const badCreate = await call(socketPath, 'POST', '/create', { project_id: 'missing' })
    assert.equal(badCreate.status, 400)
    assert.match(badCreate.body.error, /未找到/)

    const accepted = await call(socketPath, 'POST', '/deliver', { session_id: 'session-live', body: 'hello from StudioWire' })
    assert.equal(accepted.status, 200)
    assert.deepEqual(accepted.body, { accepted: true })
    assert.equal(h.calls.prompts.length, 1)
    const prompt = h.calls.prompts[0]
    assert.equal(prompt.sessionId, 'session-live')
    assert.equal(prompt.mode, 'steer')
    assert.deepEqual(prompt.content, [{ type: 'text', text: 'hello from StudioWire' }])
    assert.equal(typeof prompt.requestId, 'string')
    assert.ok(prompt.requestId.length > 10)
    assert.ok(h.calls.promptedSignals[0] instanceof AbortSignal)
    const archived = await call(socketPath, 'POST', '/deliver', { session_id: 'session-archived', body: 'x' })
    assert.equal(archived.status, 400)
    assert.match(archived.body.error, /归档/)
    const empty = await call(socketPath, 'POST', '/deliver', { session_id: 'session-live', body: '  ' })
    assert.equal(empty.status, 400)
    assert.equal(h.calls.prompts.length, 1)
  } finally {
    for (const cleanup of h.cleanups) cleanup()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('deliver steers both running and idle DSH sessions without queueing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sw-dsh-steer-'))
  const socketPath = join(dir, 'dsh.sock')
  const h = makeHarness(dir, { running: true })
  try {
    apply(h.ctx, { socketPath })
    await waitFor(() => existsSync(socketPath))
    const running = await call(socketPath, 'POST', '/deliver', { session_id: 'session-live', body: 'insert into current turn' })
    assert.equal(running.status, 200)
    assert.deepEqual(running.body, { accepted: true })
    h.state.running = false
    const idle = await call(socketPath, 'POST', '/deliver', { session_id: 'session-live', body: 'start an idle session' })
    assert.equal(idle.status, 200)
    assert.deepEqual(idle.body, { accepted: true })
    assert.equal(h.calls.prompts.length, 2)
    assert.deepEqual(h.calls.prompts.map((prompt) => prompt.mode), ['steer', 'steer'])
    assert.deepEqual(h.calls.prompts.map((prompt) => prompt.content), [
      [{ type: 'text', text: 'insert into current turn' }],
      [{ type: 'text', text: 'start an idle session' }],
    ])
    assert.notEqual(h.calls.prompts[0].requestId, h.calls.prompts[1].requestId)
  } finally {
    for (const cleanup of h.cleanups) cleanup()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('studio_peers and studio_send tools talk to the StudioWire agent socket', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sw-dsh-tool-'))
  const socketPath = join(dir, 'dsh.sock')
  const agentSocket = join(dir, 'agent.sock')
  const seen = []
  let sendStatus = 'accepted'
  let language
  const studio = createServer((req, res) => {
    language = req.headers['accept-language']
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      seen.push({ path: req.url, payload })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      if (req.url === '/peers') res.end(JSON.stringify({ id: 'room-1', members: { dsh: { id: 'session-live' } }, recipients: ['user', 'codex'] }))
      else res.end(JSON.stringify({ id: 7, from: 'dsh', to: payload.to || 'all', status: sendStatus, detail: sendStatus === 'accepted' ? '' : '目标不可用' }))
    })
  })
  const h = makeHarness(dir)
  await new Promise((resolve) => studio.listen(agentSocket, resolve))
  try {
    apply(h.ctx, { socketPath })
    await waitFor(() => existsSync(socketPath))
    const peers = h.tools.get('studio_peers')
    const send = h.tools.get('studio_send')
    assert.ok(peers && send)
    const exec = { agent: { id: 'session-live' }, signal: new AbortController().signal }
    const rawPeers = await peers.execute({}, exec)
    assert.match(language, /^(en|zh)$/)
    const zh = language === 'zh'
    assert.match(peers.description, zh ? /查询当前/ : /List members/)
    assert.deepEqual(JSON.parse(rawPeers).recipients, ['user', 'codex'])
    assert.deepEqual(seen[0], { path: '/peers', payload: { provider: 'dsh', source: 'session-live' } })
    assert.equal((await peers.execute({}, exec)).includes('room-1'), true)

    const sent = JSON.parse(await send.execute({ to: 'user', message: 'done', request_id: 'req-1' }, exec))
    assert.equal(sent.status, 'accepted')
    assert.deepEqual(seen.at(-1), { path: '/send', payload: { provider: 'dsh', source: 'session-live', to: 'user', key: 'req-1', message: 'done' } })
    await send.execute({ message: 'broadcast', request_id: 'req-2' }, exec)
    assert.equal(seen.at(-1).payload.to, '')

    sendStatus = 'failed'
    await assert.rejects(() => send.execute({ message: 'x', request_id: 'req-3' }, exec), /目标不可用/)
    sendStatus = 'accepted'
    await assert.rejects(() => send.execute({ message: ' ', request_id: 'req-4' }, exec), zh ? /正文不能为空/ : /Enter a message/)
    await assert.rejects(() => send.execute({ message: 'x', images: '/tmp/a.png' }, exec), /images/)
    await send.execute({ message: 'with images', images: ['/tmp/a.png', '/tmp/b.png'], request_id: 'req-images' }, exec)
    assert.deepEqual(seen.at(-1).payload.images, ['/tmp/a.png', '/tmp/b.png'])
    assert.equal(seen.at(-1).payload.key, 'req-images')
    await send.execute({ message: '', images: ['/tmp/a.png'], request_id: 'req-image-only' }, exec)
    assert.deepEqual(seen.at(-1).payload.images, ['/tmp/a.png'])
    assert.equal(seen.at(-1).payload.message, '')
    assert.deepEqual(send.parameters.required, ['message'])
    await send.execute({ to: 'user', message: 'auto-id' }, exec)
    assert.match(seen.at(-1).payload.key, /^[0-9a-f-]{36}$/i)
    await assert.rejects(() => send.execute({ message: 'x', request_id: 123 }, exec), /request_id/)
    await assert.rejects(() => peers.execute({}, { agent: undefined, signal: exec.signal }), zh ? /无法识别当前 DSH 会话/ : /Cannot identify the current DSH session/)
    // The tool surface advertised to the model is a plain JSON schema string output.
    assert.equal(send.output.schema.type, 'string')
    assert.deepEqual(send.output.render({}, 'ok'), [{ type: 'text', text: 'ok' }])
  } finally {
    for (const cleanup of h.cleanups) cleanup()
    await new Promise((resolve) => studio.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runtime state follows running rows and session turn events', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sw-dsh-state-'))
  const socketPath = join(dir, 'dsh.sock')
  const h = makeHarness(dir)
  try {
    apply(h.ctx, { socketPath })
    await waitFor(() => existsSync(socketPath))
    const catalogLive = async () => {
      const catalog = await call(socketPath, 'GET', '/catalog')
      assert.equal(catalog.status, 200)
      return catalog.body.sessions[0]
    }
    const catalogState = async () => (await catalogLive()).state
    const event = (type, data, id = 'session-live') => h.ctx.emit('session/event', { id }, { type, data })
    assert.equal(await catalogState(), 'idle')
    assert.equal('state_detail' in (await catalogLive()), false)
    // sessionController.list().items[].running is the live source from DSH.
    h.state.running = true
    const live = await catalogLive()
    assert.equal(live.state, 'working')
    assert.equal('state_detail' in live, false)
    // Top-level sessions[] and projects[].sessions[] carry identical state.
    const both = (await call(socketPath, 'GET', '/catalog')).body
    assert.deepEqual(both.projects[0].sessions[0].state, both.sessions[0].state)
    h.state.running = false
    assert.equal(await catalogState(), 'idle')

    // A turn/start event tracks the turn immediately, even before a list
    // refresh observes the live agent status.
    event('turn/start', { turn: 1 })
    assert.equal(await catalogState(), 'working')
    h.state.running = true
    assert.equal(await catalogState(), 'working')
    // Fallback cleanup: the live list is authoritative once a previously
    // confirmed turn disappears without a turn/end event.
    h.state.running = false
    assert.equal(await catalogState(), 'idle')
    h.ctx.emit('session/disposed', { id: 'session-live' })

    // A live row wins over a remembered failed turn until a new turn starts.
    h.state.running = true
    event('turn/start', { turn: 1 })
    h.ctx.emit('session/event', { id: 'session-live' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: 'provider failed', code: 'UNKNOWN' } } } })
    assert.equal(await catalogState(), 'working')
    h.state.running = false
    const failed = await catalogLive()
    assert.equal(failed.state, 'error')
    assert.equal(failed.state_detail, '最近回合执行失败')
    assert.equal((await catalogLive()).state, 'error')
    // Starting the next turn clears the previous error and tracks it afresh.
    event('turn/start', { turn: 2 })
    const recovered = await catalogLive()
    assert.equal(recovered.state, 'working')
    assert.equal('state_detail' in recovered, false)
    h.state.running = true
    assert.equal(await catalogState(), 'working')
    // A stale end event from an older turn must not clear the active turn.
    h.ctx.emit('session/event', { id: 'session-live' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error' } } })
    assert.equal(await catalogState(), 'working')
    // A completed turn with no newer work returns to idle.
    h.ctx.emit('session/event', { id: 'session-live' }, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
    h.state.running = false
    assert.equal(await catalogState(), 'idle')
    assert.equal('state_detail' in (await catalogLive()), false)

    // Non-error terminal reasons clear a previous failure, and events without
    // a session or unrelated event names are ignored safely.
    event('turn/start', { turn: 3 })
    h.ctx.emit('session/event', { id: 'session-live' }, { type: 'turn/end', data: { turn: 3, reason: { kind: 'aborted', reason: { kind: 'user' } } } })
    assert.equal(await catalogState(), 'idle')
    h.ctx.emit('session/event', undefined, { type: 'turn/end', data: { reason: { kind: 'error' } } })
    h.ctx.emit('session/event', { id: 'session-live' }, { type: 'message/delta' })
    assert.equal(await catalogState(), 'idle')

    // Disposal clears working/error state; a row that vanishes from list()
    // also prunes tracker entries so a reattached idle session is not stale.
    event('turn/start', { turn: 4 })
    assert.equal(await catalogState(), 'working')
    h.ctx.emit('agent/disposed', { agent: { id: 'session-live' } })
    assert.equal(await catalogState(), 'idle')
    event('turn/start', { turn: 5 })
    assert.equal(await catalogState(), 'working')
    h.state.present = false
    assert.equal((await call(socketPath, 'GET', '/catalog')).body.sessions.length, 0)
    h.state.present = true
    assert.equal(await catalogState(), 'idle')
  } finally {
    for (const cleanup of h.cleanups) cleanup()
    rmSync(dir, { recursive: true, force: true })
  }
})
