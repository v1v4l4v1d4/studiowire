import { test, expect, chromium } from '@playwright/test'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

for (const language of ['en-US', 'zh-TW', 'de-DE']) {
  test('Hub language and sign-in error · ' + language, async ({ browser }) => {
    const zh = language.startsWith('zh')
    const page = await browser.newPage({ locale: language, viewport: { width: 375, height: 760 } })
    try {
      await page.goto('http://127.0.0.1:22310/')
      await expect(page.locator('html')).toHaveAttribute('lang', zh ? 'zh-CN' : 'en')
      await page.getByLabel(zh ? '登录邮箱' : 'Email').fill('demo@example.com')
      const code = page.getByLabel(zh ? '一次性登录码' : 'One-time code')
      await code.fill('invalid-code')
      const submit = page.getByRole('button', { name: zh ? '登录' : 'Sign in', exact: true })
      await submit.click()
      await expect(page.getByRole('alert')).toHaveText(
        zh ? '登录码无效或已过期' : 'The sign-in code is invalid or expired.',
      )
      if (language !== 'en-US') return
      await code.fill('fixture-locale')
      await submit.click()
      const input = page.getByLabel('Message text')
      await expect(input).toBeVisible()
      await input.fill('English UI · 保留原文')
      await page.getByRole('button', { name: 'Send message' }).click()
      await expect(page.getByText('English UI · 保留原文', { exact: true })).toBeVisible()
      await page.locator('article.line.user').last().hover()
      await page.getByRole('button', { name: 'Details', exact: true }).last().click()
      await page.getByRole('button', { name: 'More actions', exact: true }).click()
      await expect(page.getByRole('menuitem', { name: 'View raw text', exact: true })).toBeVisible()
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: 'Studio menu', exact: true }).click()
      await expect(page.locator('aside .sideDocsLink')).toHaveAttribute(
        'href',
        'https://sophist.dev/docs/?lang=en',
      )
      await page.getByRole('button', { name: 'Hide studios', exact: true }).click()
      await page.getByRole('button', { name: 'Manage studio', exact: true }).click()
      await expect(page.getByRole('dialog').getByLabel('Studio name')).toBeVisible()
      const dialog = page.getByRole('dialog')
      await expect(dialog).toContainText('Current session')
      await expect(dialog).toContainText('会话 mini-c1')
      await expect(dialog).toContainText('Select or create a session')
      expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      const { nodes } = await (await page.request.get('http://127.0.0.1:22310/hub/me')).json()
      const route = 'http://127.0.0.1:22310/hub/nodes/' + nodes[0].id + '/api/rooms'
      for (const [lang, message] of [
        ['zh-HK', '请至少选择或新建一个会话'],
        ['en', 'Select or create at least one session.'],
      ]) {
        const response = await page.request.post(route, {
          headers: { 'X-StudioWire': '1', 'Accept-Language': lang },
          data: { members: {} },
        })
        expect(response.status()).toBe(400)
        expect((await response.json()).error).toBe(message)
      }
    } finally {
      await page.close()
    }
  })
}

test('多后端切换、默认全员广播、绿色扇形与打钩进度弹层及 @ 指定收件人', async ({}, info) => {
  // Open frontend from 22307 on a non-loopback hostname, and manage two cross-origin backends (22308 & 22309).
  const url = 'http://studio.localhost:22307/'
  const profile = info.outputPath('profile')
  const launch = () => chromium.launchPersistentContext(profile, { locale: 'zh-CN' })
  let context = await launch()
  try {
    const page = context.pages()[0]
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(url)

    await expect(page.getByLabel('后端地址')).toHaveValue('http://studio.localhost:22307')
    await page.getByRole('button', { name: '添加并连接' }).click()
    await expect(page.getByRole('alert')).toContainText('需要访问密钥')

    await page.getByLabel('后端地址').fill('http://studio.localhost:22308/')
    await page.getByLabel('访问密钥').fill('wrong-key')
    await page.getByRole('button', { name: '添加并连接' }).click()
    await expect(page.getByRole('alert')).toContainText('访问密钥不正确')

    await page.getByLabel('访问密钥').fill(' alpha-key ')
    await page.getByLabel('节点名称').fill('Mac Studio')
    await page.getByRole('button', { name: '添加并连接' }).click()

    const switcher = page.getByRole('button', { name: '切换后端节点' })
    await expect(switcher).toContainText('Mac Studio')
    await expect(page.locator('.sidecarTag')).toHaveCount(0)

    // Create a room on backend 1 (22308, both Codex & Antigravity online) via Project -> Session tree.
    await page.getByRole('button', { name: '创建工作室' }).click()
    await page.getByLabel('工作室名称').fill('Alpha 工作室')
    const codexPicker = page.locator('dialog[open] .picker.codex')
    await expect(codexPicker.locator('.newProjectBtn')).toHaveCount(1)
    await codexPicker.locator('.projectNode', { hasText: 'emptyproj' }).locator('.newProjectBtn').click()
    await expect(page.getByLabel('初始 Prompt')).toBeVisible()
    await page.getByRole('button', { name: '会话 n1-c1 n1-c1', exact: true }).click()
    await expect(page.getByLabel('初始 Prompt')).toHaveCount(0)
    await page.locator('dialog[open] .agentBookmark[data-agent="antigravity"]').click()
    await page.getByRole('button', { name: '会话 n1-a1 n1-a1', exact: true }).click()
    await page.getByRole('button', { name: '完成创建' }).click()
    await expect(page.getByRole('heading', { name: 'Alpha 工作室' })).toBeVisible()

    // 1) Default send without @ broadcasts to everyone -> 2/2 green checkmark circle.
    const input = page.getByLabel('消息正文')
    await input.fill('大家好，默认双端广播')
    await input.press('Enter')
    const fullCheck = page.getByRole('button', { name: '全部已发送（2/2）' })
    await expect(fullCheck).toBeVisible()
    await expect(fullCheck).toHaveAttribute('data-state', 'done')
    await fullCheck.click()
    const card1 = page.getByRole('region', { name: '消息投递详情' })
    await expect(card1).toContainText('2已发送')
    await expect(card1).toContainText('0未发送')
    await expect(card1).toContainText('Codex')
    await expect(card1).toContainText('Antigravity')

    // Add backend 2 (22309, Antigravity Sidecar offline -> partial 1/2 sector pie on broadcast!).
    await switcher.click()
    await page.getByRole('button', { name: '添加节点' }).click()
    const dialog = page.locator('dialog[open]')
    await dialog.getByLabel('后端地址').fill('studio.localhost:22309')
    await dialog.getByLabel('访问密钥').fill('beta-key')
    await dialog.getByLabel('节点名称').fill('MacBook')
    await dialog.getByRole('button', { name: '添加并连接' }).click()

    await expect(switcher).toContainText('MacBook')
    await expect(page.locator('.sidecarTag')).toHaveClass(/off/)
    await expect(page.locator('.sidecarTag')).toContainText('Antigravity 未就绪')

    await page.getByRole('button', { name: '创建工作室' }).click()
    await page.getByLabel('工作室名称').fill('Beta 工作室')
    await page.getByRole('button', { name: '会话 n2-c1 n2-c1', exact: true }).click()
    await page.locator('dialog[open] .agentBookmark[data-agent="antigravity"]').click()
    await page.getByRole('button', { name: '会话 n2-a1 n2-a1', exact: true }).click()
    await page.getByRole('button', { name: '完成创建' }).click()

    // 2) Broadcast on 22309: Codex delivered (1), Antigravity failed (1) -> green 1/2 sector pie!
    const betaInput = page.getByLabel('消息正文')
    await betaInput.fill('测试半成功扇形')
    await betaInput.press('Enter')
    const halfPie = page.getByRole('button', { name: '已发送 1/2' })
    await expect(halfPie).toBeVisible()
    await expect(halfPie).toHaveAttribute('data-state', 'partial')
    await halfPie.click()
    const card2 = page.getByRole('region', { name: '消息投递详情' })
    await expect(card2).toContainText('1已发送')
    await expect(card2).toContainText('1未发送')
    await expect(card2).toContainText('Sidecar 离线')

    // 3) Rich-text @mention popup + image upload + sticky @mention after send!
    const png1x1 = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    )
    await page.getByLabel('选择附件文件').setInputFiles({
      name: 'demo.png',
      mimeType: 'image/png',
      buffer: png1x1,
    })
    await expect(page.locator('.draftThumb')).toHaveCount(1)
    await page.getByRole('button', { name: '预览 demo.png' }).click()
    await expect(dialog.locator('.lightbox img')).toHaveAttribute('alt', 'demo.png')
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('.draftThumb')).toHaveCount(1)
    await betaInput.click()
    await betaInput.pressSequentially('@')
    const mentionList = page.getByRole('listbox', { name: '选择提及对象' })
    await expect(mentionList).toBeVisible()
    await mentionList.getByRole('option', { name: /Codex/ }).click()
    await expect(betaInput.locator('.mentionToken[data-mention="codex"]')).toHaveText('@Codex')
    await betaInput.pressSequentially('单独发给 Codex 看图')
    await betaInput.press('Enter')

    const singleCheck = page.getByRole('button', { name: '全部已发送（1/1）' })
    await expect(singleCheck).toBeVisible()
    await expect(singleCheck).toHaveAttribute('data-state', 'done')
    await expect(page.locator('.markdown .mentionText').last()).toHaveText('@Codex')
    // Sticky @Codex remains in input box after send!
    await expect(betaInput.locator('.mentionToken[data-mention="codex"]')).toHaveText('@Codex')
    await expect(page.getByRole('button', { name: '发送消息' })).toBeDisabled()

    const msgImg = page.locator('.msgThumb img')
    await expect(msgImg).toBeVisible()
    await expect.poll(() => msgImg.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1)
    await page.getByRole('button', { name: '查看图片 demo.png' }).click()
    await expect(page.locator('.lightbox img')).toBeVisible()
    await page.locator('.artifactViewer').getByRole('button', { name: '关闭' }).click()

    // Persist sticky @Codex and nodes across browser restart, then manually clear sticky @Codex and verify reload stays empty!
    await context.close()
    context = await launch()
    const reopened = context.pages()[0]
    await reopened.goto(url)
    const reopenedSwitcher = reopened.getByRole('button', { name: '切换后端节点' })
    await expect(reopenedSwitcher).toContainText('MacBook')
    await expect(reopened.getByRole('heading', { name: 'Beta 工作室' })).toBeVisible()
    const reopenedInput = reopened.getByLabel('消息正文')
    await expect(reopenedInput.locator('.mentionToken[data-mention="codex"]')).toHaveText('@Codex')

    // Clear sticky @Codex manually with Backspace -> reload -> verify input stays empty without @Codex!
    await reopenedInput.click()
    await reopenedInput.press('End')
    await reopenedInput.press('Backspace')
    await reopenedInput.press('Backspace')
    await expect(reopenedInput.locator('.mentionToken')).toHaveCount(0)
    await reopened.reload()
    await expect(reopened.getByLabel('消息正文').locator('.mentionToken')).toHaveCount(0)

    await reopenedSwitcher.click()
    await reopened.getByRole('menuitemradio', { name: /Mac Studio/ }).click()
    await expect(reopened.getByRole('heading', { name: 'Alpha 工作室' })).toBeVisible()

    await reopenedSwitcher.click()
    await reopened.getByRole('button', { name: '管理节点' }).click()
    const manage = reopened.locator('dialog[open]')
    await manage.getByRole('button', { name: '删除 MacBook' }).click()
    await manage.getByRole('button', { name: '删除 Mac Studio' }).click()
    await expect(reopened.getByRole('button', { name: '添加并连接' })).toBeVisible()
    expect(errors).toEqual([])
  } finally {
    await context.close()
  }
})

test('单边创建、后续添加新会话成员、粘性 @、翻页、筛选与移动端兼容', async ({ page, request }) => {
  const errors: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/')
  await page.getByRole('button', { name: '添加并连接' }).click()
  await expect(page.getByRole('button', { name: '切换后端节点' })).toContainText('127.0.0.1:22307')
  const mark = page.locator('.brand img')
  await expect(mark).toHaveAttribute('src', './assets/studiowire.svg')
  await expect(mark).toHaveJSProperty('complete', true)
  expect(await mark.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
  await expect(page.locator('link[rel="icon"][type="image/svg+xml"]')).toHaveAttribute(
    'href',
    './assets/studiowire.svg',
  )
  const button = (name: string) => page.getByRole('button', { name, exact: true })

  // 1) Create a single-sided Codex room first (Codex only lists existing sessions; Antigravity supports creating new sessions)!
  await button('创建工作室').click()
  await expect(button('完成创建')).toBeDisabled()
  const createDialog = page.locator('dialog[open]')
  await expect(createDialog.locator('.agentRail .agentBookmark')).toHaveCount(3)
  await expect(createDialog.locator('.picker.codex .newProjectBtn')).toHaveCount(0)
  await expect(
    createDialog.locator('.picker.codex .projectNode', { hasText: 'emptyproj' }),
  ).toHaveCount(0)
  await expect(createDialog.locator('.picker.antigravity .newProjectBtn')).toHaveCount(2)
  await expect(createDialog.locator('.picker.dsh .newProjectBtn')).toHaveCount(2)
  await page.getByLabel('工作室名称').fill('双端联调')
  await button('会话 c2 c2').click()
  await expect(button('完成创建')).toBeEnabled()
  await button('完成创建').click()
  await expect(page.getByRole('heading', { name: '双端联调' })).toBeVisible()
  await expect(page.locator('.title .memberCount')).toHaveText('（2）')
  await expect(page.locator('.duo')).toHaveCount(0)
  await expect(page.locator('.composer .hint')).toHaveText('Shift + Enter 换行')

  const soloAvatarBox = (await page.locator('nav .room .pair svg').boundingBox())!
  const soloTitleBox = (await page.locator('nav .room .roomText').boundingBox())!
  expect(Math.round(soloAvatarBox.width)).toBe(32)

  // In single-person studio, sending without @ delivers only to Codex (1/1), and @ menu only has Codex.
  const input = page.getByLabel('消息正文')
  await input.click()
  await input.pressSequentially('@')
  const soloMenu = page.getByRole('listbox', { name: '选择提及对象' })
  await expect(soloMenu).toBeVisible()
  await expect(soloMenu.getByRole('option')).toHaveCount(1)
  await input.press('Escape')
  await input.press('Backspace')

  // Multi-line overflow + Shift+Enter at bottom must auto-scroll .richInput to keep the new empty line caret visible!
  for (let ln = 1; ln <= 8; ln++) {
    await input.pressSequentially('第' + ln + '行测试内容')
    if (ln < 8) await input.press('Shift+Enter')
  }
  const beforeBreak = await input.evaluate((el) => ({
    scrollTop: el.scrollTop,
    clientHeight: el.clientHeight,
    scrollHeight: el.scrollHeight,
  }))
  expect(beforeBreak.scrollHeight).toBeGreaterThan(beforeBreak.clientHeight)
  await input.press('Shift+Enter')
  const afterBreak1 = await input.evaluate((el) => ({
    scrollTop: el.scrollTop,
    clientHeight: el.clientHeight,
    scrollHeight: el.scrollHeight,
  }))
  expect(afterBreak1.scrollTop).toBeGreaterThan(beforeBreak.scrollTop)
  expect(afterBreak1.scrollTop + afterBreak1.clientHeight).toBeGreaterThanOrEqual(
    afterBreak1.scrollHeight - 6,
  )
  await input.press('Shift+Enter')
  const afterBreak2 = await input.evaluate((el) => ({
    scrollTop: el.scrollTop,
    clientHeight: el.clientHeight,
    scrollHeight: el.scrollHeight,
  }))
  expect(afterBreak2.scrollTop).toBeGreaterThan(afterBreak1.scrollTop)
  expect(afterBreak2.scrollTop + afterBreak2.clientHeight).toBeGreaterThanOrEqual(
    afterBreak2.scrollHeight - 6,
  )

  await input.fill('单边首条消息')
  await input.press('Enter')
  await expect(page.getByRole('button', { name: '全部已发送（1/1）' })).toBeVisible()

  // 2) Open "..." to manage the studio: Codex is already present; add Antigravity via a new conversation in emptyproj with initial prompt.
  await button('管理工作室').click()
  const addDialog = page.locator('dialog[open]')
  await expect(addDialog.getByRole('heading', { name: '管理工作室' })).toBeVisible()
  const codexBookmark = addDialog.locator('.agentBookmark[data-agent="codex"]')
  const agyBookmark = addDialog.locator('.agentBookmark[data-agent="antigravity"]')
  await expect(codexBookmark).toContainText('Codex')
  await expect(codexBookmark).toContainText('当前对话')
  await expect(codexBookmark).toContainText('会话 c2')
  await expect(addDialog.locator('.agentRail .agentBookmark')).toHaveCount(3)
  await expect(agyBookmark).toContainText('未添加')
  // No per-agent add button in the top bar anymore; adding lives inside "...".
  await expect(page.locator('.title .addTopBtn')).toHaveCount(0)
  // Clicking the Antigravity bookmark switches the right pane directly to its picker.
  await agyBookmark.click()
  await expect(addDialog.locator('.picker.codex')).toBeHidden()
  const agyPicker = addDialog.locator('.picker.antigravity')
  await expect(agyPicker).toBeVisible()
  // Empty projects have no misleading expand arrow: clicking the row itself picks new conversation.
  const emptyProjectNode = agyPicker.locator('.projectNode', { hasText: 'emptyproj' })
  await expect(emptyProjectNode.locator('.projectHeader svg')).toHaveCount(1)
  await expect(
    agyPicker.locator('.projectNode').filter({ hasText: '会话 a1' }).locator('.projectHeader svg'),
  ).toHaveCount(2)
  await emptyProjectNode.locator('.projectHeader').click()
  await expect(emptyProjectNode.locator('.newProjectBtn')).toHaveAttribute('aria-pressed', 'true')
  await expect(agyBookmark).toContainText('待添加 · 新建')
  await expect(addDialog.getByLabel('初始 Prompt')).toBeVisible()
  await addDialog.getByLabel('初始 Prompt').fill('请先阅读架构说明')
  await addDialog.getByRole('button', { name: '保存并新建对话' }).click()
  await expect(addDialog).toHaveCount(0)

  // Room now has 3 participants (1 user + 2 agents), and the initial prompt appears in timeline delivered to Antigravity!
  await expect(page.locator('.title .memberCount')).toHaveText('（3）')
  await expect(page.getByText('请先阅读架构说明')).toBeVisible()
  const duoTitleBox = (await page.locator('nav .room .roomText').boundingBox())!
  expect(Math.round(duoTitleBox.x)).toBe(Math.round(soloTitleBox.x))

  // Test double-click inline studio title rename AND modal rename in "管理工作室"!
  await page.getByRole('heading', { name: '双端联调' }).dblclick()
  const inlineTitle = page.getByLabel('编辑工作室名称')
  await expect(inlineTitle).toHaveValue('双端联调')
  await expect(inlineTitle).toBeFocused()
  await expect(inlineTitle).toHaveCSS('outline-style', 'none')
  await expect(inlineTitle).toHaveCSS('box-shadow', 'none')
  await inlineTitle.fill('双端联调 Pro')
  await inlineTitle.press('Enter')
  await expect(page.getByRole('heading', { name: '双端联调 Pro' })).toBeVisible()
  await expect(page.locator('nav .room b').first()).toHaveText('双端联调 Pro')

  await button('管理工作室').click()
  const detailDialog = page.locator('dialog[open]')
  await detailDialog.getByLabel('工作室名称').fill('双端联调')
  await detailDialog.getByRole('button', { name: '保存名称' }).click()
  await expect(detailDialog).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '双端联调' })).toBeVisible()
  await expect(page.locator('nav .room b').first()).toHaveText('双端联调')

  await button('创建工作室').click()
  await expect(page.getByRole('button', { name: /会话 c2 已加入/ })).toBeDisabled()
  await expect(button('会话 c1 c1')).toBeEnabled()
  await button('关闭').click()

  // 3) Test @mention & sticky @Antigravity retention, then clear sticky & broadcast!
  await input.click()
  await input.pressSequentially('@')
  await page
    .getByRole('listbox', { name: '选择提及对象' })
    .getByRole('option', { name: /Antigravity/ })
    .click()
  await expect(input.locator('.mentionToken[data-mention="antigravity"]')).toHaveText(
    '@Antigravity',
  )
  await input.pressSequentially('hello agy')
  await button('发送消息').click()
  await expect(input.locator('.mentionToken[data-mention="antigravity"]')).toHaveText(
    '@Antigravity',
  )
  // Clear sticky @Antigravity via Backspace twice, then broadcast to both (2/2)!
  await input.press('Backspace')
  await input.press('Backspace')
  await expect(input.locator('.mentionToken')).toHaveCount(0)
  await input.pressSequentially('双端同收消息')
  await expect(button('发送消息')).toBeEnabled()
  await input.press('Enter')
  await expect(page.getByRole('button', { name: '全部已发送（2/2）' })).toBeVisible()

  // 4) Create a second room to verify recency reordering, unread green dot, and top-toolbar "我参与 / 全部" filter.
  const headers = { 'X-StudioWire': '1' }
  const firstRooms = await (await request.get('/api/rooms', { headers })).json()
  const firstId = firstRooms.rooms[0].id

  await button('创建工作室').click()
  const secondCreate = page.locator('dialog[open]')
  // Search terms survive Agent bookmark switches; only the active pane is visible.
  await secondCreate.locator('.agentBookmark[data-agent="dsh"]').click()
  const dshSearch = secondCreate.getByLabel('搜索 DSH')
  await expect(secondCreate.locator('.picker.dsh')).toBeVisible()
  await expect(secondCreate.locator('.picker.codex')).toBeHidden()
  await dshSearch.fill('emptyproj')
  await secondCreate.locator('.agentBookmark[data-agent="codex"]').click()
  await secondCreate.locator('.agentBookmark[data-agent="dsh"]').click()
  await expect(dshSearch).toHaveValue('emptyproj')
  await dshSearch.fill('')
  await secondCreate.locator('.agentBookmark[data-agent="codex"]').click()
  await page.getByLabel('工作室名称').fill('临时二号组')
  await button('会话 c1 c1').click()
  await secondCreate.locator('.agentBookmark[data-agent="antigravity"]').click()
  await button('会话 a2 a2').click()
  await button('完成创建').click()
  await expect(page.getByRole('heading', { name: '临时二号组' })).toBeVisible()
  await expect(page.locator('nav .room b').first()).toHaveText('临时二号组')

  await request.post('/api/rooms/' + firstId + '/messages', {
    headers,
    data: { to: 'codex', key: 'trigger-sim', body: '[sim-reply] 触发后台回复' },
  })
  await expect(page.locator('nav .room b').first()).toHaveText('双端联调')
  await expect(page.locator('nav .room').first().locator('.unreadDot')).toBeVisible()

  // Active room cannot be deleted without archiving first; archived room can be deleted cleanly.
  const rejectActiveDelete = await request.post('/api/rooms/' + firstId + '/delete', { headers })
  expect(rejectActiveDelete.status()).toBe(409)

  await button('管理工作室').click()
  await button('归档工作室').click()
  await button('确认归档').click()
  await expect(page.locator('nav .archive')).toContainText('已归档 · 1')
  await button('删除工作室').click()
  await button('确认删除').click()
  await expect(page.locator('nav .room', { hasText: '临时二号组' })).toHaveCount(0)
  await expect(page.locator('nav .archive')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '双端联调' })).toBeVisible()
  await expect(page.locator('nav .room .unreadDot')).toHaveCount(0)

  await expect(page.getByText('Agent 内部讨论消息')).toBeVisible()
  await expect(page.getByText('Agent 回复给我的消息')).toBeVisible()
  await expect(page.getByText('已发到工作室')).toHaveCount(0)

  // Verify left/right rail alignment between message stream, composer, and sidebar footer controls!
  const composerBox = (await page.locator('.composer').boundingBox())!
  const agentFaceBox = (await page.locator('.line:not(.user) .face').first().boundingBox())!
  const userBubbleBox = (await page.locator('.line.user .bubble').first().boundingBox())!
  expect(Math.abs(agentFaceBox.x - composerBox.x)).toBeLessThanOrEqual(2)
  expect(
    Math.abs(userBubbleBox.x + userBubbleBox.width - (composerBox.x + composerBox.width)),
  ).toBeLessThanOrEqual(2)

  const newBtnBox = (await button('创建工作室').boundingBox())!
  const nodeTriggerBox = (await button('切换后端节点').boundingBox())!
  expect(Math.round(nodeTriggerBox.x)).toBe(Math.round(newBtnBox.x))
  expect(Math.round(nodeTriggerBox.x + nodeTriggerBox.width)).toBe(
    Math.round(newBtnBox.x + newBtnBox.width),
  )
  await button('筛选消息').click()
  await page.getByRole('menuitemradio', { name: /我参与/ }).click()
  await expect(page.getByText('Agent 内部讨论消息')).toHaveCount(0)
  await expect(page.getByText('Agent 回复给我的消息')).toBeVisible()
  await page.getByRole('button', { name: '筛选消息' }).click()
  await page.getByRole('menuitemradio', { name: /全部/ }).click()
  await expect(page.getByText('Agent 内部讨论消息')).toBeVisible()

  const id = firstId
  const send = async (n: number) => {
    const r = await request.post('/api/rooms/' + id + '/messages', {
      headers,
      data: { to: 'codex', key: 'page' + n, body: '历史消息 ' + n },
    })
    expect(r.ok()).toBeTruthy()
  }
  for (let i = 0; i < 62; i++) await send(i)
  await page.reload()
  await expect(page.getByText('历史消息 61')).toBeInViewport()
  const pane = page.locator('.feed')
  await pane.evaluate((el) => (el.scrollTop = 0))
  await button('加载更早消息').click()
  await expect(page.getByText('hello agy')).toHaveCount(1)
  await expect(button('回到最新')).toBeVisible()
  const jumpBox = (await button('回到最新').boundingBox())!
  const jumpComposerBox = (await page.locator('.composer').boundingBox())!
  expect(
    Math.abs(jumpBox.x + jumpBox.width / 2 - (jumpComposerBox.x + jumpComposerBox.width / 2)),
  ).toBeLessThanOrEqual(2)
  const pos = await pane.evaluate((el) => el.scrollTop)
  await send(62)
  await expect(page.getByText('历史消息 62')).toHaveCount(1)
  expect(await pane.evaluate((el) => el.scrollTop)).toBe(pos)
  await button('回到最新').click()
  await send(63)
  await expect(page.getByText('历史消息 63')).toBeInViewport()

  // Mobile viewport: test @ popup touch/click selection, upward-flipped delivery popover fit, and sticky layout.
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByText('历史消息 63')).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await expect(page.locator('.title .memberCount')).toHaveText('（3）')
  await expect(page.locator('.title')).toHaveCSS('position', 'sticky')
  expect((await page.locator('.title').boundingBox())!.height).toBeLessThanOrEqual(50)
  expect((await page.locator('.dock').boundingBox())!.height).toBeLessThan(80)
  await page.evaluate(() => window.scrollBy(0, -700))
  await expect(button('回到最新')).toBeInViewport()
  expect((await page.locator('.title').boundingBox())!.y).toBe(0)
  await expect(input).toBeInViewport()
  const scroll = await page.evaluate(() => scrollY)
  await send(64)
  await expect(page.getByText('历史消息 64')).toHaveCount(1)
  expect(await page.evaluate(() => scrollY)).toBe(scroll)
  await button('进入全屏').click()
  await expect(button('退出全屏')).toBeVisible()
  expect(await page.evaluate(() => !!document.fullscreenElement)).toBe(true)
  await button('退出全屏').click()
  await expect(button('进入全屏')).toBeVisible()
  await button('回到最新').click()
  await expect(page.getByText('历史消息 64')).toBeInViewport()

  await input.click()
  await input.pressSequentially('@')
  const mobileList = page.getByRole('listbox', { name: '选择提及对象' })
  await expect(mobileList).toBeVisible()
  await mobileList.getByRole('option', { name: /Antigravity/ }).click()
  await input.pressSequentially('手机端提及测试')
  await input.evaluate(async (el) => {
    const canvas = document.createElement('canvas')
    canvas.width = 800
    canvas.height = 480
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!)))
    const clipboardData = new DataTransfer()
    clipboardData.items.add(new File([blob], 'paste.png', { type: 'image/png' }))
    el.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }),
    )
  })
  await button('预览 paste.png').click()
  const preview = page.locator('.lightbox img')
  await expect(preview).toBeInViewport({ ratio: 1 })
  await expect(preview).toHaveAttribute('alt', 'paste.png')
  expect((await preview.boundingBox())!.width).toBeGreaterThan(200)
  await page.locator('dialog[open]').getByRole('button', { name: '关闭' }).click()
  await expect(input).toContainText('手机端提及测试')
  await expect(input.locator('.mentionToken')).toHaveText('@Antigravity')
  await button('移除 paste.png').click()
  await expect(page.locator('.draftThumb')).toHaveCount(0)
  await expect(preview).toHaveCount(0)
  await button('发送消息').click()
  await expect(page.getByText('手机端提及测试')).toBeVisible()
  const latest = page.locator('article').filter({ hasText: '手机端提及测试' })
  await latest.getByRole('button', { name: '全部已发送（1/1）' }).click()
  const mobileCard = page.getByRole('region', { name: '消息投递详情' })
  await expect(mobileCard).toBeVisible()
  await expect(mobileCard).toHaveClass(/up/)
  const cardBox = (await mobileCard.boundingBox())!
  const dockBox = (await page.locator('.dock').boundingBox())!
  expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(dockBox.y)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)

  // Keep the same receipt open while its button moves between the two sticky bars.
  await page.mouse.move(1, 1)
  await page.keyboard.press('Escape')
  const badge = page.locator('article').filter({ hasText: '历史消息 55' }).locator('.deliveryBtn')
  await badge.evaluate((el) =>
    window.scrollBy(0, el.getBoundingClientRect().bottom - innerHeight + 100),
  )
  await badge.click()
  await expect(mobileCard).toBeInViewport({ ratio: 1 })
  const above = (await mobileCard.boundingBox())!
  expect(above.y + above.height).toBeLessThan((await badge.boundingBox())!.y)
  await badge.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 70))
  await expect(mobileCard).toBeInViewport({ ratio: 1 })
  const anchor = (await badge.boundingBox())!
  expect((await mobileCard.boundingBox())!.y).toBeGreaterThan(anchor.y + anchor.height)

  await button('工作室菜单').click()
  await expect(page.getByRole('button', { name: '切换后端节点' })).toBeVisible()
  await button('创建工作室').click()
  const mobileCreate = page.locator('dialog[open]')
  await expect(mobileCreate.locator('.pickerSlot:not([hidden]) h3')).toContainText('Codex')
  await mobileCreate.locator('.agentBookmark[data-agent="antigravity"]').click()
  await expect(mobileCreate.getByRole('heading', { name: /Antigravity/ })).toBeVisible()
  await button('关闭').click()
  await button('管理工作室').click()
  await button('归档工作室').click()
  await button('确认归档').click()
  await expect(input).toHaveCount(0)
  await expect(page.getByText('历史消息 63')).toBeVisible()
  await button('工作室菜单').click()
  await button('创建工作室').click()
  await expect(button('会话 c2 c2')).toBeEnabled()
  expect(errors).toEqual([])
})

test('消息中的长标题、行内和块级公式、金额与代码在手机和桌面正常显示', async ({
  page,
  request,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (e) => {
    if (e.type() === 'error') errors.push(e.text())
  })
  const headers = { 'X-StudioWire': '1' }
  const room = await (
    await request.post('/api/rooms', {
      headers,
      data: { name: '公式排版', codex: 'c1', antigravity: 'a2' },
    })
  ).json()
  expect(room.id).toBeTruthy()
  const message = [
    '### 测试 `0420` 在 `200ms` 下的 `process_events` 处理时间过长，当前 `18.6%`，目标 `8%`，最低 `5%`',
    '',
    String.raw`行内 $E=mc^2$ 和 \(\sqrt{a^2+b^2}\)，价格 $5 到 $10。计算 $2 x + 1$。`,
    '',
    String.raw`$$\frac{1}{2}+\frac{1}{3}=\frac{5}{6}$$`,
    '',
    '$$',
    String.raw`\int_0^1 x^2\,dx=\frac13`,
    '$$',
    String.raw`\[\sum_{k=1}^{n} k=\frac{n(n+1)}{2}\]`,
    '\\[',
    String.raw`\begin{aligned}a &= b+c \\ d &= e-f\end{aligned}`,
    '\\]',
    '$$' + Array(12).fill('a_{i}').join(' + ') + '$$',
    '',
    '示例 ' + '\x60$$a+b$$\x60',
    '\x60\x60\x60js',
    String.raw`const text = "$x$ 或 \[a+b\]"`,
    '\x60\x60\x60',
  ].join('\n')
  const response = await request.post('/api/rooms/' + room.id + '/messages', {
    headers,
    data: { to: 'codex', key: 'math', body: message },
  })
  expect((await response.json()).body).toBe(message)
  await page.setViewportSize({ width: 360, height: 720 })
  await page.goto('/')
  await page.getByRole('button', { name: '添加并连接' }).click()
  const md = page.locator('.markdown')
  const heading = md.locator('h3')
  await expect(heading.locator('code')).toHaveCount(6)
  await expect(heading).toHaveCSS('display', 'block')
  const lines = await heading.evaluate(
    (el) => el.offsetHeight / parseFloat(getComputedStyle(el).lineHeight),
  )
  expect(lines).toBeGreaterThan(1)
  expect(lines).toBeLessThan(6)
  expect(await heading.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await expect(md.locator('.katex')).toHaveCount(8)
  await expect(md.locator('p > .katex')).toHaveCount(3)
  await expect(md.locator('p > .katex annotation').last()).toHaveText('2 x + 1')
  await expect(md.locator('.katex-display')).toHaveCount(5)
  await expect(md.locator('.katex-error')).toHaveCount(0)
  await expect(md.locator('.katex-display .mfrac').first()).toBeVisible()
  await expect(md).toContainText('价格 $5 到 $10。')
  await expect(md.locator('p code')).toHaveText('$$a+b$$')
  await expect(md.locator('pre code')).toContainText(String.raw`$x$ 或 \[a+b\]`)
  await page.evaluate(() => document.fonts.ready)
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollHeight - innerHeight - scrollY))
    .toBeLessThan(2)
  expect(
    await md
      .locator('.katex-display')
      .last()
      .evaluate((el) => el.scrollWidth > el.clientWidth),
  ).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(page.locator('aside')).toBeVisible()
  await expect(page.locator('.title .memberCount')).toHaveText('（3）')
  await expect(md.locator('.katex-display')).toHaveCount(5)
  expect(errors).toEqual([])
})

test('DSH 会话加入工作室、在已有项目下新建对话、更换/移除成员与动态头像', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  await page.getByRole('button', { name: '添加并连接' }).click()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const roomRow = () => page.locator('nav .room').filter({ hasText: 'DSH 协作组' })

  // 1) Create a Codex-only studio; DSH is listed as an available agent type after Agy.
  await button('创建工作室').click()
  const createDialog = page.locator('dialog[open]')
  await expect(createDialog.locator('.picker')).toHaveCount(3)
  await expect(createDialog.locator('.picker').nth(0)).toHaveClass(/codex/)
  await expect(createDialog.locator('.picker').nth(1)).toHaveClass(/antigravity/)
  await expect(createDialog.locator('.picker').nth(2)).toHaveClass(/dsh/)
  await expect(createDialog.locator('.picker.dsh .newProjectBtn')).toHaveCount(2)
  await expect(createDialog.locator('.agentRail .agentBookmark')).toHaveCount(3)
  await expect(createDialog.locator('.agentBookmark[data-agent="dsh"]')).toContainText('未选择')
  // No nested buttons after moving "新建对话" onto the project row.
  await expect(createDialog.locator('button button')).toHaveCount(0)
  // At 1280x800 the active list has real room: at least 380px of visible sessions.
  const createSessionsHeight = (await createDialog
    .locator('.pickerSlot:not([hidden]) .sessions')
    .boundingBox())!.height
  expect(createSessionsHeight).toBeGreaterThanOrEqual(380)
  // Bookmark switch reveals DSH's own full-height picker and keeps search terms when returning.
  await createDialog.locator('.agentBookmark[data-agent="dsh"]').click()
  const createDsh = createDialog.locator('.picker.dsh')
  await expect(createDsh).toBeVisible()
  await expect(createDialog.locator('.picker.codex')).toBeHidden()
  await createDialog.getByLabel('搜索 DSH').fill('studiowire')
  await createDialog.locator('.agentBookmark[data-agent="codex"]').click()
  await createDialog.locator('.agentBookmark[data-agent="dsh"]').click()
  await expect(createDialog.getByLabel('搜索 DSH')).toHaveValue('studiowire')
  await createDialog.getByLabel('搜索 DSH').fill('')
  await createDialog.locator('.agentBookmark[data-agent="codex"]').click()
  await page.getByLabel('工作室名称').fill('DSH 协作组')
  await button('会话 c2 c2').click()
  await button('完成创建').click()
  await expect(page.getByRole('heading', { name: 'DSH 协作组' })).toBeVisible()
  await expect(roomRow().locator('.pair svg')).toHaveCount(1)
  await expect(roomRow().locator('.pair svg.codex')).toHaveCount(1)
  await expect(roomRow().locator('.pair svg.dsh')).toHaveCount(0)
  // No hard-coded "add Agy/DSH" button in the top-right bar.
  await expect(page.locator('.title .addTopBtn')).toHaveCount(0)

  // 2) Manage via "...": add DSH by creating a new conversation under an existing DSH project.
  await button('管理工作室').click()
  let dialog = page.locator('dialog[open]')
  await expect(dialog.getByRole('heading', { name: '管理工作室' })).toBeVisible()
  const dshSlot = dialog.locator('.agentBookmark[data-agent="dsh"]')
  const agySlot = dialog.locator('.agentBookmark[data-agent="antigravity"]')
  await expect(dshSlot).toContainText('未添加')
  // First present member (Codex) is active by default; clicking the DSH bookmark swaps the right pane in one step.
  await expect(dialog.locator('.picker.codex')).toBeVisible()
  await dshSlot.click()
  const dshPicker = dialog.locator('.picker.dsh')
  await expect(dshPicker).toBeVisible()
  await expect(dialog.locator('.picker.codex')).toBeHidden()
  const manageSessionsHeight = (await dshPicker.locator('.sessions').boundingBox())!.height
  expect(manageSessionsHeight).toBeGreaterThanOrEqual(380)
  await expect(dshPicker.locator('.projectNode').filter({ hasText: 'emptyproj' })).toHaveCount(1)
  await dshPicker
    .locator('.projectNode', { hasText: 'emptyproj' })
    .locator('.newProjectBtn')
    .click()
  await expect(dshSlot).toContainText('待添加 · 新建')
  await dialog.getByLabel('初始 Prompt').fill('你好 DSH 新对话')
  await dialog.getByRole('button', { name: '保存并新建对话' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.title .memberCount')).toHaveText('（3）')
  await expect(page.getByText('你好 DSH 新对话')).toBeVisible()
  // The onboarding prompt was delivered only to the newly created DSH conversation.
  const onboard = page.locator('article').filter({ hasText: '你好 DSH 新对话' })
  await expect(onboard).toContainText('DSH')
  await expect(onboard.getByRole('button', { name: '全部已发送（1/1）' })).toBeVisible()

  // Sidebar studio avatar is composed from the agents actually in use (Codex + DSH, no Agy).
  await expect(roomRow().locator('.pair svg')).toHaveCount(2)
  await expect(roomRow().locator('.pair svg').nth(0)).toHaveClass(/avatar codex/)
  await expect(roomRow().locator('.pair svg').nth(1)).toHaveClass(/avatar dsh/)

  // 3) @ mention popup includes DSH; send only to DSH and keep sticky @DSH.
  const input = page.getByLabel('消息正文')
  await input.click()
  await input.pressSequentially('@')
  const mentionList = page.getByRole('listbox', { name: '选择提及对象' })
  await expect(mentionList.getByRole('option')).toHaveCount(3)
  await mentionList.getByRole('option', { name: /DSH/ }).click()
  await expect(input.locator('.mentionToken[data-mention="dsh"]')).toHaveText('@DSH')
  await input.pressSequentially('继续任务')
  await button('发送消息').click()
  await expect(input.locator('.mentionToken[data-mention="dsh"]')).toHaveText('@DSH')
  const sent = page.locator('article').filter({ hasText: '继续任务' })
  await expect(sent.getByRole('button', { name: '全部已发送（1/1）' })).toBeVisible()
  await input.press('Backspace')
  await input.press('Backspace')

  // 4) Modify the DSH conversation selection to an existing DSH conversation, then save.
  await button('管理工作室').click()
  dialog = page.locator('dialog[open]')
  let dshCard = dialog.locator('.agentBookmark[data-agent="dsh"]')
  await expect(dshCard).toContainText('当前对话')
  await expect(dshCard).toContainText(/新建会话 new-dsh-\d+/)
  await dshCard.click()
  const dshPickerAgain = dialog.locator('.picker.dsh')
  await expect(dshPickerAgain.locator('.option[aria-pressed="true"]')).toContainText(
    /新建会话 new-dsh-\d+/,
  )
  await expect(dshPickerAgain.locator('.option').filter({ hasText: '会话 d1' })).toBeVisible()
  await dshPickerAgain.locator('.option').filter({ hasText: '会话 d1' }).click()
  await expect(dshCard).toContainText('待更换')
  await expect(dshCard).toContainText('会话 d1')
  await expect(dialog.locator('.currentBinding')).toContainText('待更换')
  await expect(dialog.locator('.currentBinding')).toContainText(/新建会话 new-dsh-\d+/)
  await expect(dialog.getByRole('button', { name: '保存成员' })).toBeEnabled()
  await dialog.getByRole('button', { name: '保存成员' }).click()
  await expect(dialog).toHaveCount(0)
  await button('管理工作室').click()
  dialog = page.locator('dialog[open]')
  dshCard = dialog.locator('.agentBookmark[data-agent="dsh"]')
  await expect(dshCard).toContainText('当前对话')
  await expect(dshCard).toContainText('会话 d1')
  await dshCard.click()
  await expect(dialog.locator('.currentBinding')).toContainText('会话 d1')
  await expect(dialog.locator('.currentBinding .copy')).toHaveCount(1)

  // 5) Add Agy as a third agent type -> three-avatar studio header in Codex, Agy, DSH order.
  const agyBookmark = dialog.locator('.agentBookmark[data-agent="antigravity"]')
  await agyBookmark.click()
  const agyPicker = dialog.locator('.picker.antigravity')
  await expect(agyPicker).toBeVisible()
  await expect(dialog.locator('.picker.dsh')).toBeHidden()
  await agyPicker.locator('.option').filter({ hasText: '会话 a1' }).click()
  await expect(agyBookmark).toContainText('待添加')
  await expect(agyBookmark).toContainText('会话 a1')
  // Rename and member changes are saved together by one explicit action.
  await dialog.getByLabel('工作室名称').fill('DSH 协作组 Pro')
  await expect(dialog.getByRole('button', { name: '保存全部更改' })).toBeEnabled()
  await dialog.getByRole('button', { name: '保存全部更改' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'DSH 协作组 Pro' })).toBeVisible()
  await expect(page.locator('.title .memberCount')).toHaveText('（4）')
  await expect(roomRow().locator('.pair svg')).toHaveCount(3)
  await expect(roomRow().locator('.pair svg').nth(0)).toHaveClass(/avatar codex/)
  await expect(roomRow().locator('.pair svg').nth(1)).toHaveClass(/avatar antigravity/)
  await expect(roomRow().locator('.pair svg').nth(2)).toHaveClass(/avatar dsh/)
  // Broadcast now reaches all three agents with separate receipts.
  await input.fill('三端广播检查')
  await input.press('Enter')
  await expect(page.getByRole('button', { name: '全部已发送（3/3）' })).toBeVisible()

  // 6) Remove DSH from the studio through "...", save, and the avatar updates immediately.
  await button('管理工作室').click()
  dialog = page.locator('dialog[open]')
  dshCard = dialog.locator('.agentBookmark[data-agent="dsh"]')
  await dshCard.click()
  await dialog
    .locator('.currentBinding')
    .getByRole('button', { name: /移除此成员/ })
    .click()
  await expect(dshCard).toContainText('待移除')
  await expect(dialog.locator('.currentBinding')).toContainText('待移除')
  await expect(
    dialog.locator('.currentBinding').getByRole('button', { name: '撤销移除' }),
  ).toBeVisible()
  await dialog.getByRole('button', { name: '保存成员' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.title .memberCount')).toHaveText('（3）')
  await expect(roomRow().locator('.pair svg')).toHaveCount(2)
  await expect(roomRow().locator('.pair svg.antigravity')).toHaveCount(1)
  await expect(roomRow().locator('.pair svg.dsh')).toHaveCount(0)
  // Sending now reaches only Codex and Agy (2/2), proving DSH was really removed.
  await input.fill('移除 DSH 后广播')
  await input.press('Enter')
  await expect(page.getByRole('button', { name: '全部已发送（2/2）' })).toBeVisible()
  // Mobile: the bookmark rail becomes three top tabs and the dialog fits without horizontal overflow.
  await page.setViewportSize({ width: 390, height: 844 })
  await button('管理工作室').click()
  const mobileDialog = page.locator('dialog[open]')
  await expect(mobileDialog.locator('.agentRail .agentBookmark')).toHaveCount(3)
  const firstTab = (await mobileDialog.locator('.agentBookmark').nth(0).boundingBox())!
  const secondTab = (await mobileDialog.locator('.agentBookmark').nth(1).boundingBox())!
  expect(Math.round(firstTab.y)).toBe(Math.round(secondTab.y))
  expect(secondTab.x).toBeGreaterThan(firstTab.x)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  const dotsFit = async () => {
    for (const tab of await mobileDialog.locator('.agentBookmark').all()) {
      const box = (await tab.boundingBox())!
      const dot = (await tab.locator('.bookmarkDot').boundingBox())!
      expect(dot.x + dot.width).toBeLessThanOrEqual(box.x + box.width - 3)
      const title = (await tab.locator('.bookmarkHead b').boundingBox())!
      expect(title.x + title.width).toBeLessThanOrEqual(dot.x - 1)
    }
  }
  await dotsFit()
  const dshTab = mobileDialog.locator('.agentBookmark[data-agent="dsh"]')
  await expect(dshTab).toContainText('未添加')
  await dshTab.click()
  await expect(mobileDialog.locator('.picker.dsh')).toBeVisible()
  expect(
    await mobileDialog
      .locator('.picker.dsh .newProjectBtn')
      .first()
      .evaluate((el) => el.getBoundingClientRect().right <= window.innerWidth),
  ).toBe(true)
  // Even at 360px the three tabs keep the status dots inside their capsules; avatars collapse away.
  await page.setViewportSize({ width: 360, height: 800 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
  await dotsFit()
  await expect(mobileDialog.locator('.agentBookmark .avatar').first()).toBeHidden()
  await button('关闭').click()
  expect(errors).toEqual([])
})

test('控制台展示 Google 资料，头像不可用时显示首字母，旧账号保留邮箱', async ({ page }) => {
  const email = 'long.personal.account.name.for.mobile@example.com'
  let profile = { name: '高海 High', avatar: 'photo1' }
  await page.route('**/hub/me', (route) => route.fulfill({ json: { email, nodes: [], ...profile } }))
  await page.route('**/hub/avatar/photo1', (route) =>
    route.fulfill({
      contentType: 'image/png',
      body: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    }),
  )
  await page.setViewportSize({ width: 360, height: 740 })
  await page.goto('http://127.0.0.1:22310/')
  const photo = page.locator('.hubAvatar')
  await expect(page.getByText(profile.name)).toBeVisible()
  await expect(page.getByText(email)).toBeVisible()
  await expect(photo.locator('img')).toHaveJSProperty('naturalWidth', 1)
  await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 360)
  profile = { name: 'Alice', avatar: 'not-found' }
  await page.reload()
  await expect(photo).toHaveText('A')
  profile = { name: '', avatar: '' }
  await page.reload()
  await expect(photo).toHaveText('L')
  await expect(page.getByText(email)).toBeVisible()
})

test('同一图片 ID 在不同节点和账号间隔离，切回时命中缓存', async ({ page }) => {
  const nodes = ['one', 'two'].map((id) => ({ id, name: id, online: true }))
  let email = 'first@example.com'
  await page.route('**/hub/me', (route) => route.fulfill({ json: { email, nodes } }))
  await page.route('**/api/rooms', (route) =>
    route.fulfill({
      json: {
        rooms: [{ id: 'room', name: 'Room', members: { codex: { id: 'c1', project: 'work' } } }],
        sidecar: true,
      },
    }),
  )
  await page.route('**/api/rooms/room/messages*', (route) =>
    route.fulfill({
      json: [
        {
          id: 1,
          time: 1,
          from: 'codex',
          to: 'user',
          status: 'posted',
          body: 'test',
          images: [{ id: '2026-12-25/a.png', name: 'a.png' }],
        },
      ],
    }),
  )
  const requests: string[] = []
  await page.route('**/api/media/**', (route) => {
    const node = route.request().url().split('/nodes/')[1].split('/')[0]
    requests.push(email + '/' + node)
    return route.fulfill({
      contentType: 'image/png',
      body: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    })
  })
  await page.goto('http://127.0.0.1:22310/')
  const thumb = page.locator('.msgThumb img')
  await expect(thumb).toBeVisible()
  for (const node of ['two', 'one']) {
    await page.getByRole('button', { name: /管理节点/ }).click()
    await page.getByRole('button', { name: new RegExp(node + '.*在线') }).click()
    await expect(page.getByRole('button', { name: '管理节点 · ' + node })).toBeVisible()
    await expect(thumb).toBeVisible()
  }
  expect(requests).toEqual(['first@example.com/one', 'first@example.com/two'])
  email = 'next@example.com'
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect
    .poll(() => requests)
    .toEqual(['first@example.com/one', 'first@example.com/two', 'next@example.com/one'])
})

test('Hub 登录、节点切换、发消息、持久登录和移除', async ({ page }) => {
  const endpoint = 'http://127.0.0.1:22310/'
  const urls: string[] = []
  page.on('request', (r) => urls.push(r.url()))
  await page.goto(endpoint)
  await page.getByLabel('登录邮箱').fill('demo@example.com')
  await page.getByLabel('一次性登录码').fill('fixture-login')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'mini studio' })).toBeVisible()
  const input = page.getByLabel('消息正文')
  await input.fill('Hub 转发测试')
  await input.press('Enter')
  const message = page.getByRole('article').filter({ hasText: 'Hub 转发测试' })
  await expect(message.getByRole('button', { name: '全部已发送（1/1）' })).toBeVisible()
  await page.getByRole('button', { name: /管理节点/ }).click()
  await page.getByRole('button', { name: /air.*在线/ }).click()
  await expect(page.getByRole('heading', { name: 'air studio' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'air studio' })).toBeVisible()
  await page.getByRole('button', { name: /管理节点/ }).click()
  await page.getByRole('button', { name: '添加节点' }).click()
  await expect(page.getByRole('tab', { name: 'macOS' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('tab', { name: /Linux/ })).toBeDisabled()
  await expect(page.locator('.hubInstallCode')).toContainText('https://sophist.dev/install.sh')
  await expect(page.locator('.hubCode')).toContainText('studiowire up --hub')
  await page.getByRole('button', { name: '移除 air' }).click()
  await page.getByRole('button', { name: '确认移除' }).click()
  await expect(page.getByRole('heading', { name: 'mini studio' })).toBeVisible()
  await expect(page.getByText('Hub 转发测试', { exact: true })).toBeVisible()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.getByRole('button', { name: '退出登录' }).click()
  await expect(page.getByLabel('登录邮箱')).toBeVisible()
  expect(urls.every((url) => url.startsWith(endpoint) || url.startsWith('data:'))).toBeTruthy()
})

test('Android 空 room 进入控制台，零高度视口下弹窗、图片和多行输入可用', async ({ page }) => {
  const endpoint = 'http://127.0.0.1:22310/'
  await page.setViewportSize({ width: 390, height: 820 })
  // Android WebView may report a valid visual viewport while all CSS vh units are zero.
  await page.route('**/assets/*.css', async (route) => {
    const response = await route.fetch()
    const css = (await response.text()).replace(/\b\d+d?vh\b/g, '0px')
    await route.fulfill({ response, body: css })
  })
  await page.goto(endpoint)
  await page.getByLabel('登录邮箱').fill('demo@example.com')
  await page.getByLabel('一次性登录码').fill('fixture-mobile-login')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'mini studio' })).toBeVisible()
  const { nodes } = await (await page.request.get(endpoint + 'hub/me')).json()
  const mini = nodes.find((n: { name: string }) => n.name === 'mini')
  const { rooms } = await (
    await page.request.get(endpoint + 'hub/nodes/' + mini.id + '/api/rooms')
  ).json()
  const url = endpoint + '?node=' + mini.id + '&room='
  const before: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('/messages')) before.push(r.url())
  })
  await page.goto(url)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await expect(page.getByRole('heading', { name: '控制台' })).toBeVisible()
  await expect(page.locator('.hubDashboard .room').first()).toBeVisible()
  await expect(page.locator('.chat')).toHaveCount(0)
  await button('创建工作室').click()
  const dialog = page.locator('dialog[open]')
  await expect(dialog.getByLabel('工作室名称')).toBeVisible()
  expect((await dialog.boundingBox())!.height).toBeGreaterThan(400)
  await button('关闭').click()
  await page.reload()
  await expect(page.locator('.hubDashboard .room').first()).toBeVisible()
  expect(before).toEqual([])
  await page.locator('.hubDashboard .room').first().click()
  await expect(page.getByRole('heading', { name: 'mini studio' })).toBeVisible()
  await page.goto(url + rooms[0].id)
  await expect(page.getByRole('heading', { name: 'mini studio' })).toBeVisible()
  await button('工作室菜单').click()
  await button('管理节点 · mini').click()
  await expect(dialog.getByRole('heading', { name: '我的节点' })).toBeVisible()
  expect((await dialog.boundingBox())!.height).toBeGreaterThan(180)
  const screenshot = await page.screenshot()
  await page.setViewportSize({ width: 390, height: 455 })
  await expect
    .poll(async () => dialog.evaluate((el) => parseFloat(getComputedStyle(el).maxHeight)))
    .toBeLessThan(455)
  await button('关闭').click()
  await button('关闭菜单').click({ position: { x: 370, y: 180 } })
  const input = page.getByLabel('消息正文')
  await input.fill('第一行')
  await input.press('Shift+Enter')
  await page.keyboard.insertText('第二行')
  expect(
    await input.evaluate((el) => el.scrollHeight === el.clientHeight && el.clientHeight > 45),
  ).toBeTruthy()
  const image = await page.screenshot({ clip: { x: 0, y: 0, width: 200, height: 250 } })
  const picker = page.getByLabel('选择附件文件')
  const photos = Array.from({ length: 10 }, (_, i) => ({
    name: `mobile-${i + 1}.png`,
    mimeType: 'image/png',
    buffer: i === 8 ? screenshot : image,
  }))
  await picker.setInputFiles(photos.slice(0, 4))
  await expect(page.locator('.draftThumb')).toHaveCount(4)
  await picker.setInputFiles(photos.slice(4))
  await expect(page.getByText('单条消息最多附加 9 个附件')).toBeVisible()
  await expect(page.locator('.draftThumb')).toHaveCount(4)
  await picker.setInputFiles(photos.slice(4, 9))
  await expect(page.locator('.draftThumb')).toHaveCount(9)
  await expect(button('添加附件')).toBeDisabled()
  const strip = page.locator('.draftImages')
  expect(await strip.evaluate((el) => el.scrollWidth > el.clientWidth)).toBeTruthy()
  await button('移除 mobile-9.png').click()
  await expect(button('添加附件')).toBeEnabled()
  await picker.setInputFiles(photos[8])
  await expect(page.locator('.draftThumb')).toHaveCount(9)
  const mediaRequests: string[] = []
  page.on('request', (req) => {
    if (req.url().includes('/api/media/')) mediaRequests.push(req.url())
  })
  const upload = page.waitForRequest(
    (req) => req.method() === 'POST' && req.url().endsWith('/messages'),
  )
  await button('发送消息').click()
  expect((await upload).headers()['content-type']).toContain('multipart/form-data; boundary=')
  const thumbnails = page.locator('.msgImages').last().locator('.msgThumb')
  await expect(thumbnails).toHaveCount(9)
  await expect.poll(() => mediaRequests.length).toBe(9)
  expect(mediaRequests.every((url) => url.endsWith('?thumb=1'))).toBe(true)
  const height = (el: HTMLImageElement) => el.naturalHeight
  await expect.poll(() => thumbnails.last().locator('img').evaluate(height)).toBe(512)
  const rows = await thumbnails.evaluateAll(
    (els) => new Set(els.map((el) => el.getBoundingClientRect().y)).size,
  )
  expect(rows).toBe(3)
  await button('查看图片 mobile-9.png').click()
  const preview = dialog.locator('.lightbox img')
  await expect(preview).toBeVisible()
  expect((await preview.boundingBox())!.height).toBeGreaterThan(100)
  expect(await preview.evaluate(height)).toBe(820)
  expect(mediaRequests).toHaveLength(10)
  expect(mediaRequests[9]).not.toContain('?thumb')
  await button('关闭').click()
  await button('查看图片 mobile-9.png').click()
  await expect.poll(() => preview.evaluate(height)).toBe(820)
  expect(mediaRequests).toHaveLength(10)
})

test('紧凑侧栏容纳十个工作室，项目去重、头像对齐和长列表滚动', async ({ page }) => {
  const rooms = Array.from({ length: 26 }, (_, index) => ({
    id: 'room-' + index,
    name: index === 1 ? 'STUDIO' : '工作室 ' + index,
    members: Object.fromEntries(
      ['codex', 'antigravity', 'dsh']
        .slice(0, (index % 3) + 1)
        .map((agent) => [
          agent,
          { id: agent + index, project: 'studio', path: '/work/studio', title: '会话' },
        ]),
    ),
    archived: index >= 24,
    revision: 1,
  }))
  await page.route('**/api/rooms', (route) => route.fulfill({ json: { rooms, sidecar: true } }))
  await page.route('**/messages*', (route) => route.fulfill({ json: [] }))
  await page.setViewportSize({ width: 376, height: 750 })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('/')
  await button('添加并连接').click()
  await button('工作室菜单').click()
  const nav = page.locator('aside nav')
  const rows = nav.locator('.room')
  await expect(rows).toHaveCount(24)
  await expect(rows.first()).toHaveAttribute('aria-current', 'page')
  await expect(rows.first().locator('small')).toHaveText('studio')
  await expect(rows.nth(1).locator('small')).toHaveCount(0)
  const boxes = await rows.evaluateAll((els) =>
    els.slice(0, 10).map((el) => ({
      height: el.getBoundingClientRect().height,
      x: el.querySelector('b')!.getBoundingClientRect().left,
    })),
  )
  expect(boxes.every((b) => b.height >= 48 && b.x === boxes[0].x)).toBe(true)
  await expect(rows.nth(9)).toBeInViewport({ ratio: 1 })
  await nav.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await expect(button('创建工作室')).toBeInViewport({ ratio: 1 })
  await expect(button('切换后端节点')).toBeInViewport({ ratio: 1 })
  await button('已归档 · 2').click()
  await expect(nav.locator('.roomRow')).toHaveCount(2)
  await rows.nth(23).click()
  await expect(page.getByRole('heading', { name: '工作室 23' })).toBeVisible()
  await button('工作室菜单').click()
  await expect(rows.nth(23)).toHaveAttribute('aria-current', 'page')
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(page.locator('.chat .title')).toBeInViewport({ ratio: 1 })
  await expect(button('关闭菜单')).toBeHidden()
})

test.describe('手机消息编辑器', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 780 } })

  test('底部工具栏、回车换行、展开收起保留光标与附件、发送后回到常规高度', async ({
    page,
    request,
  }) => {
    const url = 'http://127.0.0.1:22308'
    const headers = { 'X-StudioWire': '1', Authorization: 'Bearer alpha-key' }
    const room = await (
      await request.post(url + '/api/rooms', {
        headers,
        data: { name: '手机编辑', codex: 'n1-c2', antigravity: 'n1-a2' },
      })
    ).json()
    expect(room.id).toBeTruthy()
    await request.post(url + '/api/rooms/' + room.id + '/messages', {
      headers,
      data: { to: 'codex', key: 'history', body: '工作室里的已有消息。'.repeat(100) },
    })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await page.goto('/')
    await page.getByLabel('后端地址').fill(url)
    await page.getByLabel('访问密钥').fill('alpha-key')
    await button('添加并连接').tap()
    await expect(page.getByRole('heading', { name: '手机编辑' })).toBeVisible()
    const input = page.getByLabel('消息正文')
    const send = button('发送消息')
    const mention = button('提及成员')
    const expand = button('展开输入框')
    const collapse = button('收起输入框')
    const androidBack = () =>
      page.evaluate(() => window.dispatchEvent(new Event('studiowire:back', { cancelable: true })))
    await input.tap()
    await page.setViewportSize({ width: 390, height: 464 })
    await page.keyboard.insertText('第一行')
    for (const icon of [mention, button('添加附件'), expand, send]) {
      await expect(icon).toHaveCSS('-webkit-tap-highlight-color', 'rgba(0, 0, 0, 0)')
    }
    const line = (await input.boundingBox())!
    const toolbar = (await send.boundingBox())!
    expect(toolbar.y).toBeGreaterThan(line.y + line.height)
    expect((await expand.boundingBox())!.x).toBeGreaterThanOrEqual(line.x + line.width)
    for (const action of [mention, button('添加附件')]) {
      const box = (await action.boundingBox())!
      expect(Math.abs(box.y - toolbar.y)).toBeLessThan(5)
      expect(box.x).toBeLessThan(toolbar.x)
    }
    await input.press('Enter')
    await page.keyboard.insertText('第二行')
    expect(await input.innerText()).toBe('第一行\n第二行')
    for (let i = 0; i < 3; i++) await input.press('ArrowLeft')
    await mention.tap()
    await page.getByRole('option', { name: /Antigravity/ }).tap()
    await expect(input).toBeFocused()
    await page.keyboard.insertText('正文')
    await expect(input).toHaveText(/第一行\s*@Antigravity 正文第二行/)
    for (let i = 0; i < 3; i++) await input.press('ArrowRight')
    await page.keyboard.insertText('这是一条比较长的消息。'.repeat(12))
    const draft = await input.innerText()
    const compact = (await input.boundingBox())!
    expect(compact.height).toBeGreaterThan(line.height * 2)
    expect(await input.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
    await expand.tap()
    await expect(input).toBeFocused()
    await expect(collapse).toBeInViewport({ ratio: 1 })
    expect((await input.boundingBox())!.height).toBeGreaterThan(compact.height * 2)
    await expect(send).toBeInViewport({ ratio: 1 })
    expect(Math.abs((await send.boundingBox())!.y - toolbar.y)).toBeLessThan(2)
    await mention.tap()
    await expect(page.getByRole('listbox')).toBeInViewport({ ratio: 1 })
    expect(await androidBack()).toBe(false)
    await expect(page.getByRole('listbox')).toBeHidden()
    await expect(mention).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(collapse).toBeVisible()
    expect(await input.innerText()).toBe(draft)
    await page.getByLabel('选择附件文件').setInputFiles({
      name: '随附截图.png',
      mimeType: 'image/png',
      buffer: await page.screenshot(),
    })
    await expect(button('预览 随附截图.png')).toBeInViewport()
    await button('预览 随附截图.png').tap()
    await expect(page.locator('.lightbox img')).toBeVisible()
    expect(await androidBack()).toBe(false)
    await expect(page.locator('.lightbox img')).toBeHidden()
    await expect(collapse).toBeVisible()
    await collapse.tap()
    await expect(input).toBeFocused()
    await expect(button('预览 随附截图.png')).toBeInViewport()
    await page.keyboard.insertText('完')
    expect(await input.innerText()).toBe(draft + '完')
    await expand.tap()
    expect(await androidBack()).toBe(false)
    await expect(expand).toBeVisible()
    expect(await input.innerText()).toBe(draft + '完')
    expect(await androidBack()).toBe(true)
    await expand.tap()
    await page.setViewportSize({ width: 360, height: 350 })
    await expect(collapse).toBeInViewport({ ratio: 1 })
    await expect(send).toBeInViewport({ ratio: 1 })
    const message = page.waitForRequest(
      (r) => r.method() === 'POST' && r.url().endsWith('/messages'),
    )
    await send.tap()
    const requestSent = await message
    expect(requestSent.headers()['content-type']).toContain('multipart/form-data; boundary=')
    expect(await (await requestSent.response())!.json()).toMatchObject({
      body: draft + '完',
      to: 'antigravity',
      images: [{ name: '随附截图.png' }],
    })
    await expect(expand).toBeInViewport()
    await expect(input.locator('.mentionToken')).toHaveText('@Antigravity')
    await expect(button('查看图片 随附截图.png')).toBeVisible()
    await expect(send).toBeDisabled()
  })
})

test('消息评论定位原文、持久保存、合并发送和独立删除', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('http://127.0.0.1:22310/')
  await page.getByLabel('登录邮箱').fill('demo@example.com')
  await page.getByLabel('一次性登录码').fill('fixture-comments')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  const input = page.getByLabel('消息正文')
  await input.fill('🍎 重复词\n\n第二行 **重复词** 和 `branch_id`')
  await input.press('Enter')
  const bubble = page.locator('.bubble').filter({ hasText: '第二行' }).last()
  await page.mouse.move(2, 2)
  await expect
    .poll(() =>
      page
        .locator('.msgTools')
        .last()
        .evaluate((el) => getComputedStyle(el).opacity),
    )
    .toBe('0')
  await bubble.hover()
  await expect(page.locator('.openReader').last()).toBeVisible()
  await expect
    .poll(() =>
      page
        .locator('.msgTools')
        .last()
        .evaluate((el) => getComputedStyle(el).opacity),
    )
    .toBe('1')
  await bubble.dblclick()
  const reader = page.locator('.messageReader')
  async function annotate(selector: string, value: string) {
    const span = reader.locator(selector).first()
    const selectionRight = await span.evaluate((el) => {
      const r = document.createRange()
      r.selectNodeContents(el.firstChild!)
      const s = getSelection()!
      s.removeAllRanges()
      s.addRange(r)
      return r.getBoundingClientRect().right
    })
    const pop = reader.locator('.notePopover')
    const copyBtn = pop.getByRole('button', { name: '复制', exact: true })
    const commentBtn = pop.getByRole('button', { name: '评论', exact: true })
    await expect(copyBtn).toBeVisible()
    await expect(commentBtn).toBeVisible()
    await expect(copyBtn.locator('svg')).toHaveCount(1)
    await expect(commentBtn.locator('svg')).toHaveCount(1)
    const popBox = await pop.boundingBox()
    const hostBox = (await reader.locator('.modal').boundingBox())!
    expect(popBox!.x).toBeGreaterThanOrEqual(hostBox.x + 8)
    if (selectionRight >= hostBox.x + 10 + popBox!.width) {
      expect(Math.abs(popBox!.x + popBox!.width - selectionRight)).toBeLessThanOrEqual(6)
    }
    await commentBtn.click()
    const commentBox = reader.getByLabel('输入评论')
    await expect(commentBox).toHaveCSS('resize', 'vertical')
    await commentBox.fill(value)
    await commentBox.press('Enter')
    await expect(commentBox).toHaveCount(0)
  }
  await annotate('strong [data-source]', '这里为什么重复')
  await annotate('code [data-source]', '改成短 ID')
  await expect(reader.locator('mark')).toHaveCount(2)

  // Hovering a comment highlight no longer shows a floating [编辑 | 删除] capsule.
  // Clicking the highlight opens its comment card, where editing happens inline with cursor at end.
  const secondMark = reader.locator('code mark')
  await secondMark.hover()
  await page.waitForTimeout(160)
  await expect(page.locator('.commentQuickPill')).toHaveCount(0)
  await secondMark.click()
  const activeCommentCard = page.locator('.noteCard.active').filter({ hasText: '改成短 ID' }).first()
  await expect(activeCommentCard).toBeVisible()
  await activeCommentCard.getByRole('button', { name: '编辑评论', exact: true }).click()
  const editArea = activeCommentCard.getByLabel('输入评论')
  await expect(editArea).toBeFocused()
  await expect(editArea).toHaveValue('改成短 ID')
  expect(
    await editArea.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd]),
  ).toEqual([6, 6])
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('（统一风格）')
  await expect(editArea).toHaveValue('改成短 ID\n（统一风格）')
  await page.keyboard.press('Enter')
  await expect(editArea).toHaveCount(0)

  const openNoteList = page.locator('dialog.noteList[open]')
  if (await openNoteList.count()) {
    await openNoteList.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(openNoteList).toHaveCount(0)
  }
  await reader.getByLabel('关闭', { exact: true }).click()
  await page.locator('.draftNote').click()
  await expect(page.locator('.noteList')).toContainText('第 3 行')
  await expect(page.locator('.noteList')).toContainText('改成短 ID\n（统一风格）')
  await page.locator('.noteList').getByLabel('关闭', { exact: true }).click()
  const sent = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/messages'),
  )
  await input.press('Enter')
  const response = await sent
  expect((await response.json()).comment_batch).toHaveLength(2)
  await expect(page.locator('.draftNote')).toHaveCount(0)
  await page.reload()
  await expect(bubble.locator('strong mark')).toHaveText('重复词')
  await expect(bubble.locator('mark')).toHaveCount(2)
  await bubble.locator('strong mark').click()
  const list = page.locator('.noteList')
  await expect(list).toContainText('这里为什么重复')
  await list.getByRole('button', { name: '删除' }).click()
  await list.getByRole('button', { name: '确认删除' }).click()
  await expect(reader.locator('mark')).toHaveCount(1)
  await page.reload()
  await expect(bubble.locator('mark')).toHaveText('branch_id')
  await expect(page.locator('.draftNote')).toHaveCount(0)
  await expect(reader).toBeVisible()
  await page.locator('.bubble .noteChip').last().click()
  await expect(list).toContainText('这里为什么重复')
  await list.getByLabel('关闭', { exact: true }).click()
  await reader.getByLabel('关闭', { exact: true }).click()
  await page.setViewportSize({ width: 390, height: 780 })
  await bubble.locator('mark').click()
  await list.getByRole('button', { name: '添加到输入框' }).click()
  await list.getByLabel('关闭', { exact: true }).click()
  await reader.getByRole('button', { name: '更多操作', exact: true }).click()
  await reader.getByRole('menuitem', { name: '查看原文', exact: true }).click()
  await expect(reader.locator('.sourceText mark')).toHaveText('branch_id')
  await reader.getByLabel('关闭', { exact: true }).click()
  await page.locator('.draftNote').click()
  await list.getByRole('button', { name: '从本次发送移除' }).click()
  await expect(page.locator('.draftNote')).toHaveCount(0)
  await expect(bubble.locator('mark')).toHaveText('branch_id')
  expect(errors).toEqual([])
})

test('Hub 浏览器设备接入 (?enroll=) 跨登录保留并一键批准', async ({ page }) => {
  const endpoint = 'http://127.0.0.1:22310/'
  const devRes = await page.request.post(endpoint + 'hub/device', {
    headers: { 'X-StudioWire': '1' },
    data: { name: 'Mac-Studio-M4' },
  })
  expect(devRes.status()).toBe(200)
  const ticket = (await devRes.json()) as { poll_token: string; code: string; url: string }

  await page.goto(ticket.url)
  await expect(page.getByText('登录后即可确认接入你的 Mac。')).toBeVisible()
  expect(page.url()).not.toContain('enroll=')

  await page.getByLabel('登录邮箱').fill('demo@example.com')
  await page.getByLabel('一次性登录码').fill('fixture-enroll-login')
  await page.getByRole('button', { name: '登录', exact: true }).click()

  const modal = page.getByRole('dialog')
  await expect(modal.getByRole('heading', { name: '确认接入这台设备？' })).toBeVisible()
  await expect(modal).toContainText('Mac-Studio-M4')
  await modal.getByRole('button', { name: '确认接入' }).click()
  await expect(modal).toHaveCount(0)

  const pollRes = await page.request.post(endpoint + 'hub/device/poll', {
    headers: { 'X-StudioWire': '1' },
    data: { poll_token: ticket.poll_token },
  })
  expect(pollRes.status()).toBe(200)
  const enrolled = (await pollRes.json()) as { id: string; token: string }
  expect(enrolled.id).toBeTruthy()
  expect(enrolled.token).toBeTruthy()

  // Clean up the test device so node count stays clean.
  await page.request.post(endpoint + 'hub/nodes/' + enrolled.id + '/remove', {
    headers: { 'X-StudioWire': '1' },
    data: {},
  })
})

test('工作室标题栏实时状态环展示工作、空闲、异常并点击插入 @Agent', async ({ page }) => {
  const room = {
    id: 'status-room',
    name: '运行态工作室',
    archived: false,
    revision: 1,
    members: {
      codex: { id: 'status-c', project: 'status', path: '/work/status', title: 'Codex live', state: 'working' },
      antigravity: {
        id: 'status-a',
        project: 'status',
        path: '/work/status',
        title: 'Antigravity live',
        state: 'idle',
      },
      dsh: {
        id: 'status-d',
        project: 'status',
        path: '/work/status',
        title: 'DSH live',
        state: 'error',
        state_detail: '最近回合执行失败',
      },
    },
  }
  await page.route('**/api/rooms', (route) =>
    route.fulfill({ json: { rooms: [room], sidecar: true, binary_upload: true } }),
  )
  await page.route('**/messages*', (route) => route.fulfill({ json: [] }))
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  await page.getByRole('button', { name: '添加并连接', exact: true }).click()
  const bar = page.locator('.titleTools .agentStatusBar')
  await expect(bar).toBeVisible()
  const orbs = page.locator('.statusOrb')
  await expect(orbs).toHaveCount(3)
  await expect(page.locator('.statusOrb[data-agent="codex"]')).toHaveAttribute('data-state', 'working')
  await expect(page.locator('.statusOrb[data-agent="antigravity"]')).toHaveAttribute('data-state', 'idle')
  await expect(page.locator('.statusOrb[data-agent="dsh"]')).toHaveAttribute('data-state', 'error')
  await expect(page.locator('.statusOrb[data-agent="codex"]')).toHaveAttribute('aria-label', 'Codex · 工作中')
  await expect(page.locator('.statusOrb[data-agent="antigravity"]')).toHaveAttribute(
    'aria-label',
    'Antigravity · 空闲',
  )
  await expect(page.locator('.statusOrb[data-agent="dsh"]')).toHaveAttribute(
    'aria-label',
    'DSH · 异常：最近回合执行失败',
  )
  // The ring geometry and colors differ per runtime state.
  await expect(page.locator('.statusOrb[data-agent="codex"] .statusOrbArc')).toHaveCount(1)
  await expect(page.locator('.statusOrb[data-agent="codex"] .statusOrbArc')).toHaveAttribute(
    'stroke',
    '#e59400',
  )
  await expect(page.locator('.statusOrb[data-agent="codex"] .statusOrbArc')).toHaveAttribute(
    'stroke-dasharray',
    '58 42',
  )
  await expect(
    page.locator('.statusOrb[data-agent="antigravity"] .statusOrbRing circle'),
  ).toHaveAttribute('stroke', '#00a67e')
  await expect(page.locator('.statusOrb[data-agent="dsh"] .statusOrbError')).toHaveAttribute(
    'stroke',
    '#d9482b',
  )
  const orbBox = await page.locator('.statusOrb[data-agent="codex"]').boundingBox()
  expect(orbBox?.width).toBe(30)
  expect(orbBox?.height).toBe(30)
  // Clicking inserts the mention and switches when another agent is selected.
  const input = page.getByLabel('消息正文')
  await page.locator('.statusOrb[data-agent="dsh"]').click()
  await expect(input.locator('.mentionToken[data-mention="dsh"]')).toHaveText('@DSH')
  await page.locator('.statusOrb[data-agent="codex"]').click()
  await expect(input.locator('.mentionToken[data-mention="codex"]')).toHaveText('@Codex')
  await expect(input.locator('.mentionToken[data-mention="dsh"]')).toHaveCount(0)
  await expect(input).toBeFocused()
  // Compact mobile header uses the smaller 26px orbs and still keeps one bar.
  await page.setViewportSize({ width: 390, height: 844 })
  const mobileBox = await page.locator('.statusOrb[data-agent="codex"]').boundingBox()
  expect(mobileBox?.width).toBe(26)
  expect(mobileBox?.height).toBe(26)
  await expect(bar).toBeVisible()
})

test('Artifacts 本机文件预览、划词/图片批注与打包发送', async ({ page }) => {
  const dir = mkdtempSync(join(tmpdir(), 'sw-artifact-e2e-'))
  const plan = join(dir, 'plan.md')
  const code = join(dir, 'main.go')
  const html = join(dir, 'page.html')
  const diagram = join(dir, 'diagram.svg')
  writeFileSync(
    plan,
    [
      '# Artifact launch plan',
      '',
      'This **release checklist** covers the viewer.',
      '',
      '- [ ] Review rollback steps',
      '- [x] Test sandboxed HTML',
      '',
      '$E = mc^2$',
      '',
    ].join('\n'),
  )
  writeFileSync(code, 'package main\n\nfunc main() {\n\tprintln("artifact viewer")\n}\n')
  writeFileSync(
    html,
    [
      '<!doctype html>',
      '<html><head><style>body{font-family:sans-serif;padding:24px;background:#fffdf8}.card{padding:16px;border:2px solid #24222c;border-radius:12px;max-width:280px}</style></head>',
      '<body>',
      '<h1 id="title">Artifact demo</h1>',
      '<div class="card"><span id="status-dot" class="dot" style="display:inline-block;width:12px;height:12px;background:#00a67e"></span><p>Hello <strong>sandbox</strong></p><button id="action">Clicked</button></div>',
      "<script>document.body.dataset.ran='yes';document.getElementById('action').addEventListener('click',()=>{document.getElementById('action').dataset.clicked='yes'})</script>",
      '</body></html>',
      '',
    ].join('\n'),
  )
  writeFileSync(
    diagram,
    '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300"><rect width="400" height="300" rx="18" fill="#f1edff"/><rect x="42" y="54" width="190" height="54" rx="14" fill="#ffdc62" stroke="#24222c" stroke-width="4"/><rect x="72" y="150" width="250" height="84" rx="18" fill="#98eacb" stroke="#24222c" stroke-width="4"/><circle cx="314" cy="88" r="30" fill="#c4adff" stroke="#24222c" stroke-width="4"/></svg>',
  )
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(error.message))
  try {
    await page.setViewportSize({ width: 1280, height: 820 })
    await page.goto('http://127.0.0.1:22310/')
    await page.getByLabel('登录邮箱').fill('demo@example.com')
    await page.getByLabel('一次性登录码').fill('fixture-artifacts')
    await page.getByRole('button', { name: '登录', exact: true }).click()
    const input = page.getByLabel('消息正文')
    await expect(input).toBeVisible()
    const body = `三份文件和一张图：[设计文档](${plan}) · [入口代码](file://${code}#L3) · [交互页面](file://${html})\n\n![示意图](file://${diagram})`
    await input.fill(body)
    await input.press('Enter')
    const bubble = page.locator('.bubble').filter({ hasText: '三份文件和一张图' }).last()
    await expect(bubble).toBeVisible()
    await expect(bubble.locator('.artifactLink')).toHaveCount(3)
    const inlineImage = bubble.locator('.artifactInlineImage img')
    await expect(inlineImage).toBeVisible()
    await expect.poll(() => inlineImage.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(400)

    // Verify zero image unmount/remount flicker across /api/rooms polling cycles.
    const initialSrc = await inlineImage.evaluate((el: HTMLImageElement) => {
      ;(el as any).__swKeepMounted = true
      return el.currentSrc || el.src
    })
    await page.waitForResponse((res) => new URL(res.url()).pathname.endsWith('/api/rooms') && res.status() === 200)
    await page.waitForTimeout(80)
    expect(await inlineImage.evaluate((el: HTMLImageElement) => (el as any).__swKeepMounted === true)).toBe(true)
    expect(await inlineImage.evaluate((el: HTMLImageElement) => el.currentSrc || el.src)).toBe(initialSrc)

    const viewer = page.locator('section.artifactPane.artifactViewer, dialog.artifactViewer[open]')
    const closeViewer = () => viewer.getByRole('button', { name: '关闭', exact: true }).click()
    async function annotate(sourceLocator: ReturnType<typeof viewer.locator>, quote: string, text: string) {
      await sourceLocator.evaluateAll((els, selectedQuote) => {
        for (const el of els) {
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
          let node: Node | null
          while ((node = walker.nextNode())) {
            const index = node.nodeValue?.indexOf(selectedQuote) ?? -1
            if (index >= 0) {
              const range = document.createRange()
              range.setStart(node, index)
              range.setEnd(node, index + selectedQuote.length)
              const selection = getSelection()!
              selection.removeAllRanges()
              selection.addRange(range)
              document.dispatchEvent(new Event('selectionchange'))
              return
            }
          }
        }
        throw new Error('quote not found')
      }, quote)
      const pop = viewer.locator('.notePopover')
      await expect(pop.getByRole('button', { name: '复制', exact: true })).toBeVisible()
      await pop.getByRole('button', { name: '评论', exact: true }).click()
      await expect(viewer.locator('.notePopover.writing blockquote')).toContainText(quote)
      await viewer.getByLabel('输入评论').fill(text)
      await viewer.getByRole('button', { name: '保存评论' }).click()
      await expect(viewer.getByLabel('输入评论')).toHaveCount(0)
    }

    // Markdown: opens in right-side split pane on wide desktop without opening a new tab.
    expect(page.context().pages()).toHaveLength(1)
    await bubble.getByRole('link', { name: '设计文档' }).click()
    expect(page.context().pages()).toHaveLength(1)
    await expect(page.locator('section.artifactPane.artifactViewer')).toBeVisible()
    await expect(page.locator('dialog.artifactViewer[open]')).toHaveCount(0)
    const chatBox = await page.locator('main.chat').boundingBox()
    const paneBox = await page.locator('section.artifactPane.artifactViewer').boundingBox()
    expect(paneBox!.x).toBeGreaterThanOrEqual(chatBox!.x + chatBox!.width)
    await expect(viewer.getByRole('heading', { name: 'plan.md' })).toBeVisible()
    await expect(viewer.locator('.artifactMarkdown h1')).toHaveText('Artifact launch plan')
    await expect(viewer.locator('.artifactMarkdown strong')).toHaveText('release checklist')
    await expect(viewer.locator('.artifactMarkdown .katex')).toHaveCount(1)
    // Expand to modal dialog and dock back to side split pane; narrow/mobile uses modal dialog.
    await viewer.getByRole('button', { name: '弹窗展开', exact: true }).click()
    await expect(page.locator('dialog.artifactViewer[open]')).toBeVisible()
    await viewer.getByRole('button', { name: '侧栏分屏', exact: true }).click()
    await expect(page.locator('section.artifactPane.artifactViewer')).toBeVisible()
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.locator('dialog.artifactViewer[open]')).toBeVisible()
    await page.setViewportSize({ width: 1280, height: 820 })
    await expect(page.locator('section.artifactPane.artifactViewer')).toBeVisible()

    // (i) Info popover sits directly below the (i) button and copies full path when clicked.
    const infoBtn = viewer.getByRole('button', { name: '文件与页面信息', exact: true })
    await infoBtn.click()
    const infoPop = viewer.locator('.inspectorInfoPopover')
    await expect(infoPop).toBeVisible()
    await expect(infoPop.locator('code')).toHaveText(realpathSync(plan))
    await expect(infoPop).toContainText('markdown')
    const infoBtnBox = (await infoBtn.boundingBox())!
    const infoPopBox = (await infoPop.boundingBox())!
    expect(infoPopBox.y - (infoBtnBox.y + infoBtnBox.height)).toBeGreaterThanOrEqual(2)
    expect(infoPopBox.y - (infoBtnBox.y + infoBtnBox.height)).toBeLessThanOrEqual(12)
    expect(infoPopBox.x).toBeLessThanOrEqual(infoBtnBox.x + 4)
    expect(infoPopBox.x + infoPopBox.width).toBeGreaterThanOrEqual(infoBtnBox.x + infoBtnBox.width)
    await infoPop.locator('.inspectorInfoPath').click()
    await expect(infoPop).toContainText('已复制 ✓')
    await page.keyboard.press('Escape')
    await expect(infoPop).toHaveCount(0)

    await viewer.getByRole('button', { name: '更多操作', exact: true }).click()
    await viewer.getByRole('menuitem', { name: '查看源码', exact: true }).click()
    await expect(viewer.locator('.artifactSource .artifactLine')).toHaveCount(9)
    await expect(viewer.locator('.artifactSource .artifactLineNo').nth(2)).toHaveText('3')
    await annotate(viewer.locator('.artifactSource .artifactLineText'), 'release checklist', '文档这里补充回滚步骤')
    await expect(viewer.locator('.dockCountBadge')).toHaveText('1')
    // Switching back to rendered Markdown preview shows the yellow highlight in-place and supports adding/deleting preview highlights.
    await viewer.getByRole('button', { name: '更多操作', exact: true }).click()
    await viewer.getByRole('menuitem', { name: '查看预览', exact: true }).click()
    const mdChecklistMark = viewer
      .locator('.artifactMarkdown mark.artifactMark')
      .filter({ hasText: 'release checklist' })
    await expect(mdChecklistMark).toBeVisible()
    await annotate(viewer.locator('.artifactMarkdown'), 'Review rollback steps', '回滚步骤需演练')
    const mdRollbackMark = viewer
      .locator('.artifactMarkdown mark.artifactMark')
      .filter({ hasText: 'Review rollback steps' })
    await expect(mdRollbackMark).toBeVisible()
    await expect(viewer.locator('.dockCountBadge')).toHaveText('2')
    await mdRollbackMark.hover()
    await expect(page.locator('.commentQuickPill')).toHaveCount(0)
    await mdRollbackMark.click()
    const rollbackCard = page.locator('.noteCard.active').filter({ hasText: '回滚步骤需演练' })
    await expect(rollbackCard).toBeVisible()
    await rollbackCard.getByRole('button', { name: '删除', exact: true }).click()
    await rollbackCard.getByRole('button', { name: '确认删除', exact: true }).click()
    await expect(mdRollbackMark).toHaveCount(0)
    await expect(viewer.locator('.dockCountBadge')).toHaveText('1')
    const rollbackNoteList = page.locator('dialog.noteList[open]')
    if (await rollbackNoteList.count()) {
      await rollbackNoteList.getByRole('button', { name: '关闭', exact: true }).click()
      await expect(rollbackNoteList).toHaveCount(0)
    }
    await closeViewer()
    await expect(page.locator('.draftNote')).toContainText('1 条评论')

    // Source code link with #L3 opens at that line and gets a text range comment.
    await bubble.getByRole('link', { name: '入口代码' }).click()
    await expect(viewer.getByRole('heading', { name: 'main.go' })).toBeVisible()
    await expect(viewer.locator('.artifactSource .artifactLine.target')).toHaveCount(1)
    await expect(viewer.locator('.artifactSource .artifactLine.target .artifactLineNo')).toHaveText('3')
    await annotate(viewer.locator('.artifactSource .artifactLineText'), 'func main() {', '入口函数补注释')
    await closeViewer()
    await expect(page.locator('.draftNote')).toContainText('2 条评论')

    // HTML artifact runs inline scripts inside the isolated frame with no CSP errors,
    // preserves rendered HTML when expanding from split-pane to modal dialog and docking back,
    // and supports refreshing latest HTML content from disk via "..." -> "刷新页面".
    await bubble.getByRole('link', { name: '交互页面' }).click()
    await expect(viewer.getByRole('heading', { name: 'page.html' })).toBeVisible()
    const frame = page.frameLocator('iframe.artifactFrame')
    await expect(frame.locator('h1')).toHaveText('Artifact demo')
    await expect(frame.locator('body')).toHaveAttribute('data-ran', 'yes')
    await viewer.getByRole('button', { name: '弹窗展开', exact: true }).click()
    await expect(page.locator('dialog.artifactViewer[open]')).toBeVisible()
    await expect(frame.locator('h1')).toHaveText('Artifact demo')
    await expect(frame.locator('body')).toHaveAttribute('data-ran', 'yes')
    await viewer.getByRole('button', { name: '侧栏分屏', exact: true }).click()
    await expect(page.locator('section.artifactPane.artifactViewer')).toBeVisible()
    await expect(frame.locator('h1')).toHaveText('Artifact demo')
    const originalHtml = [
      '<!doctype html>',
      '<html><head><style>body{font-family:sans-serif;padding:24px;background:#fffdf8}.card{padding:16px;border:2px solid #24222c;border-radius:12px;max-width:280px}</style></head>',
      '<body>',
      '<h1 id="title">Artifact demo</h1>',
      '<div class="card"><span id="status-dot" class="dot" style="display:inline-block;width:12px;height:12px;background:#00a67e"></span><p>Hello <strong>sandbox</strong></p><button id="action">Clicked</button></div>',
      "<script>document.body.dataset.ran='yes';document.getElementById('action').addEventListener('click',()=>{document.getElementById('action').dataset.clicked='yes'})</script>",
      '</body></html>',
      '',
    ].join('\n')
    writeFileSync(html, originalHtml.replace('Artifact demo', 'Artifact demo refreshed'))
    await viewer.getByRole('button', { name: '更多操作', exact: true }).click()
    await viewer.getByRole('menuitem', { name: '刷新页面', exact: true }).click()
    await expect(frame.locator('h1')).toHaveText('Artifact demo refreshed')
    writeFileSync(html, originalHtml)
    await viewer.getByRole('button', { name: '更多操作', exact: true }).click()
    await viewer.getByRole('menuitem', { name: '刷新页面', exact: true }).click()
    await expect(frame.locator('h1')).toHaveText('Artifact demo')
    const titleElement = await frame.locator('h1').elementHandle()
    await titleElement!.evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      const selection = getSelection()!
      selection.removeAllRanges()
      selection.addRange(range)
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    await viewer.locator('.notePopover').getByRole('button', { name: '评论', exact: true }).click()
    await expect(viewer.locator('.notePopover.writing blockquote')).toContainText('Artifact demo')
    await viewer.getByLabel('输入评论').fill('标题文案确认')
    await viewer.getByRole('button', { name: '保存评论' }).click()
    await expect(viewer.getByLabel('输入评论')).toHaveCount(0)
    // Floating vertical dock icons provide concise hover tooltips '框选' and '评论'.
    const dockBtns = viewer.locator('.inspectorFloatDock .dockIconBtn')
    await expect(dockBtns).toHaveCount(2)
    await expect(dockBtns.nth(0)).toHaveAttribute('data-tip', '框选')
    await expect(dockBtns.nth(1)).toHaveAttribute('data-tip', '评论')

    // Select-region mode on an empty element uses its CSS selector instead of bare tagName, and records tag signature.
    await viewer.getByRole('button', { name: '框选区域', exact: true }).click()
    await expect(frame.locator('html')).toHaveClass(/sw-region/)
    await frame.locator('#status-dot').click()
    await viewer.locator('.notePopover').getByRole('button', { name: '评论', exact: true }).click()
    await expect(viewer.locator('.notePopover.writing blockquote')).toContainText('span#status-dot')
    await viewer.locator('.notePopover.writing').getByRole('button', { name: '取消', exact: true }).click()
    await frame.locator('.card').click()
    await viewer.locator('.notePopover').getByRole('button', { name: '评论', exact: true }).click()
    await expect(viewer.locator('.notePopover.writing blockquote')).toContainText('Hello sandbox')
    await viewer.getByLabel('输入评论').fill('这个卡片留白收一下')
    await viewer.getByRole('button', { name: '保存评论' }).click()
    await expect(viewer.getByLabel('输入评论')).toHaveCount(0)
    await expect(viewer.locator('.dockCountBadge')).toHaveText('2')
    // Exit region mode: text comment uses .sw-text-mark underline without .sw-pin; region comment on .card has circular numbered pin (1).
    await viewer.getByRole('button', { name: '框选区域', exact: true }).click()
    await expect(frame.locator('html')).not.toHaveClass(/sw-region/)
    await expect(frame.locator('.sw-text-mark')).toHaveCount(1)
    await expect(frame.locator('.sw-pin')).toHaveCount(1)
    const cardPin = frame.locator('.sw-pin').first()
    await expect(cardPin).toHaveText('1')
    await cardPin.hover()
    await page.waitForTimeout(160)
    await expect(page.locator('.commentQuickPill')).toHaveCount(0)
    await cardPin.click()
    const regionCard = page.locator('.noteCard.active').filter({ hasText: '这个卡片留白收一下' })
    await expect(regionCard).toBeVisible()
    await expect(regionCard.locator('.noteRegionBadge')).toHaveText('1')
    await expect(regionCard.getByRole('button', { name: '编辑评论', exact: true })).toBeVisible()
    const regionNoteList = page.locator('dialog.noteList[open]')
    if (await regionNoteList.count()) {
      await regionNoteList.getByRole('button', { name: '关闭', exact: true }).click()
      await expect(regionNoteList).toHaveCount(0)
    }
    await closeViewer()
    await expect(page.locator('.draftNote')).toContainText('4 条评论')

    // Linked image artifact: defaults to Browse Mode (zoom + grab-pan); clicking "框选区域" switches to Annotate Mode in the current zoom/pan state.
    await bubble.locator('.artifactInlineImage').click()
    await expect(viewer.getByRole('heading', { name: 'diagram.svg' })).toBeVisible()
    const imageWrap = viewer.locator('.artifactImageWrap')
    const image = imageWrap.locator('img')
    await expect(image).toBeVisible()
    await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(400)
    const regionToggle = viewer.getByRole('button', { name: '框选区域', exact: true })
    await expect(regionToggle).toHaveAttribute('aria-pressed', 'false')
    await expect(imageWrap).toHaveClass(/browseMode/)
    expect(await imageWrap.evaluate((el) => getComputedStyle(el).cursor)).toBe('grab')

    const initialBox = (await imageWrap.boundingBox())!
    expect(initialBox.width).toBeGreaterThan(180)
    expect(initialBox.height).toBeGreaterThan(100)
    // In Browse Mode, dragging grabs and pans (cursor: grabbing) and never spawns a region box.
    await page.mouse.move(initialBox.x + initialBox.width * 0.5, initialBox.y + initialBox.height * 0.5)
    await page.mouse.down()
    await expect(imageWrap).toHaveClass(/panning/)
    expect(await imageWrap.evaluate((el) => getComputedStyle(el).cursor)).toBe('grabbing')
    await page.mouse.move(initialBox.x + initialBox.width * 0.35, initialBox.y + initialBox.height * 0.4, { steps: 4 })
    await page.mouse.up()
    await expect(viewer.locator('.artifactImageDraft')).toHaveCount(0)

    // Double-click zooms in to 220% in Browse Mode, showing the top-center translucent oval pill, and dragging pans the zoomed image.
    await page.mouse.dblclick(initialBox.x + initialBox.width * 0.55, initialBox.y + initialBox.height * 0.55)
    const zoomResetBtn = viewer.locator('.imageZoomOval')
    await expect(zoomResetBtn).toBeVisible()
    await expect(zoomResetBtn).toHaveText('220%')
    const stageBox = (await viewer.locator('.artifactStageImage').boundingBox())!
    const ovalBox = (await zoomResetBtn.boundingBox())!
    expect(Math.abs(ovalBox.x + ovalBox.width / 2 - (stageBox.x + stageBox.width / 2))).toBeLessThanOrEqual(4)
    await page.mouse.move(stageBox.x + stageBox.width * 0.5, stageBox.y + stageBox.height * 0.5)
    await page.mouse.down()
    await page.mouse.move(stageBox.x + stageBox.width * 0.5 - 36, stageBox.y + stageBox.height * 0.5 - 24, { steps: 5 })
    await page.mouse.up()
    const zoomedTransform = await imageWrap.evaluate((el: HTMLElement) => el.style.transform)
    expect(zoomedTransform).toContain('scale(2.2)')
    expect(zoomedTransform).not.toContain('translate3d(0px, 0px, 0)')

    // Entering Annotate Mode ("框选区域") keeps the current zoomed & panned transform intact!
    await regionToggle.click()
    await expect(regionToggle).toHaveAttribute('aria-pressed', 'true')
    await expect(imageWrap).toHaveClass(/regionMode/)
    expect(await imageWrap.evaluate((el) => getComputedStyle(el).cursor)).toBe('crosshair')
    expect(await imageWrap.evaluate((el: HTMLElement) => el.style.transform)).toBe(zoomedTransform)

    // Double-clicking the top-center zoom oval resets zoom & pan back to unmoved 100% while staying in Annotate Mode.
    await zoomResetBtn.dblclick()
    await expect(zoomResetBtn).toHaveCount(0)
    await expect(regionToggle).toHaveAttribute('aria-pressed', 'true')
    const box = (await imageWrap.boundingBox())!
    // Plain right-click or plain left-click without dragging does not spawn a region box.
    await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.4, { button: 'right' })
    await expect(viewer.locator('.artifactImageDraft')).toHaveCount(0)
    await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.4)
    await expect(viewer.locator('.artifactImageDraft')).toHaveCount(0)
    // Dragging a region then right-clicking cancels the region immediately.
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.25)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 5 })
    await page.mouse.up()
    await expect(viewer.locator('.artifactImageDraft')).toBeVisible()
    await page.evaluate(() => {
      ;(window as any).__swLastContextPrevented = null
      document.addEventListener(
        'contextmenu',
        (e) => {
          setTimeout(() => {
            ;(window as any).__swLastContextPrevented = e.defaultPrevented
          }, 0)
        },
        { once: true, capture: true },
      )
    })
    await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.4, { button: 'right' })
    await expect(viewer.locator('.artifactImageDraft')).toHaveCount(0)
    await expect(viewer.locator('.notePopover')).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => (window as any).__swLastContextPrevented)).toBe(true)
    // Dragging -> clicking Comment -> typing -> right-clicking textarea preserves draft; clicking form Cancel clears .artifactImageDraft.
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.25)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 5 })
    await page.mouse.up()
    await viewer.locator('.notePopover').getByRole('button', { name: '评论', exact: true }).click()
    await viewer.getByLabel('输入评论').fill('临时草稿')
    await viewer.getByLabel('输入评论').click({ button: 'right' })
    await expect(viewer.getByLabel('输入评论')).toHaveValue('临时草稿')
    await viewer.locator('.notePopover.writing').getByRole('button', { name: '取消', exact: true }).click()
    await expect(viewer.locator('.artifactImageDraft')).toHaveCount(0)
    // Dragging a region then clicking outside the image (on the top header) also dismisses it.
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.25)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 5 })
    await page.mouse.up()
    await expect(viewer.locator('.artifactImageDraft')).toBeVisible()
    await viewer.locator('header.inspectorHeader h2').click()
    await expect(viewer.locator('.artifactImageDraft')).toHaveCount(0)
    // Zoom in with wheel, keep zoomed state in Annotate Mode, drag a region and save comment -> zoom & pan stay preserved!
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5)
    await page.mouse.wheel(0, -260)
    await expect(viewer.locator('.imageZoomOval')).toBeVisible()
    const transformBeforeComment = await imageWrap.evaluate((el: HTMLElement) => el.style.transform)
    const zoomedBox = (await imageWrap.boundingBox())!
    await page.mouse.move(zoomedBox.x + zoomedBox.width * 0.22, zoomedBox.y + zoomedBox.height * 0.28)
    await page.mouse.down()
    await page.mouse.move(zoomedBox.x + zoomedBox.width * 0.72, zoomedBox.y + zoomedBox.height * 0.76, { steps: 6 })
    await page.mouse.up()
    await expect(viewer.locator('.artifactImageDraft')).toBeVisible()
    await expect(viewer.locator('.notePopover').getByRole('button', { name: '取消', exact: true })).toBeVisible()
    await viewer.locator('.notePopover').getByRole('button', { name: '评论', exact: true }).click()
    await expect(viewer.locator('.notePopover.writing blockquote')).toContainText('图片区域')
    await viewer.getByLabel('输入评论').fill('这里标注按钮位置')
    await viewer.getByRole('button', { name: '保存评论' }).click()
    await expect(viewer.locator('.artifactImageMark')).toHaveCount(1)
    await expect(viewer.locator('.artifactImageMark span')).toHaveText('1')
    expect(await imageWrap.evaluate((el: HTMLElement) => el.style.transform)).toBe(transformBeforeComment)
    await expect(viewer.locator('.dockCountBadge')).toHaveText('1')
    // Clicking the floating comment button opens NoteList with the unified whole-image direct comment composer.
    await viewer.getByRole('button', { name: '1 条评论', exact: true }).click()
    await expect(page.locator('.noteList').getByPlaceholder('直接评论整张图片…')).toBeVisible()
    await page.locator('.noteList').getByLabel('关闭', { exact: true }).click()
    await closeViewer()
    await expect(page.locator('.draftNote')).toContainText('5 条评论')

    // Draft list distinguishes file comments by basename, line range or kind.
    await page.locator('.draftNote').click()
    const draftList = page.locator('.noteList')
    for (const text of ['plan.md', 'main.go', 'page.html', 'diagram.svg', '第 3 行', 'image']) {
      await expect(draftList).toContainText(text)
    }
    for (const text of ['文档这里补充回滚步骤', '入口函数补注释', '标题文案确认', '这个卡片留白收一下', '这里标注按钮位置']) {
      await expect(draftList).toContainText(text)
    }
    await draftList.getByLabel('关闭', { exact: true }).click()
    await expect(draftList).toHaveCount(0)

    // Send one message with all five artifact comments attached and frozen.
    const sent = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' && response.url().endsWith('/messages'),
    )
    await input.fill('已附上文件批注')
    await input.press('Enter')
    const response = await sent
    expect(response.status()).toBe(200)
    const message = await response.json()
    expect(message.comment_batch).toHaveLength(5)
    expect(message.comment_batch.map((note: { target_kind: string }) => note.target_kind)).toEqual([
      'markdown',
      'text',
      'html',
      'html',
      'image',
    ])
    expect(message.comment_batch.map((note: { target_path: string }) => note.target_path)).toEqual([
      expect.stringMatching(/plan\.md$/),
      expect.stringMatching(/main\.go$/),
      expect.stringMatching(/page\.html$/),
      expect.stringMatching(/page\.html$/),
      expect.stringMatching(/diagram\.svg$/),
    ])
    expect(message.comment_batch[0].line).toBe(3)
    expect(message.comment_batch[1].line).toBe(3)
    expect(message.comment_batch[2].line).toBeGreaterThan(0)
    const regionMeta = JSON.parse(message.comment_batch[3].target_meta)
    expect(regionMeta.w).toBeGreaterThan(0.15)
    expect(regionMeta.selector).toContain('card')
    expect(regionMeta.tag).toBe('<p>')
    const imageMeta = JSON.parse(message.comment_batch[4].target_meta)
    expect(imageMeta.x).toBeGreaterThan(0.1)
    expect(imageMeta.w).toBeGreaterThan(0.3)
    expect(imageMeta.h).toBeGreaterThan(0.3)
    await expect(page.locator('.draftNote')).toHaveCount(0)
    const sentBubble = page.locator('.bubble').filter({ hasText: '已附上文件批注' }).last()
    await expect(sentBubble.locator('.noteChip')).toContainText('5 条评论')
    const sentChipBox = (await sentBubble.locator('.noteChip').boundingBox())!
    const sentTextBox = (await sentBubble.locator('.markdown').boundingBox())!
    expect(sentChipBox.y + sentChipBox.height).toBeLessThanOrEqual(sentTextBox.y)
    // The sent artifact comments remain in room history.
    const history = await (await page.request.get(response.url())).json()
    const saved = history.find((item: { id: number }) => item.id === message.id)
    expect(saved.comment_batch).toHaveLength(5)
    expect(errors).toEqual([])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Codex 提问跟随工作室刷新，保留草稿并处理已关闭和只读请求', async ({ page }) => {
  const form = {
    id: 'form', kind: 'form', blocking: true,
    questions: [
      { title: '缩略图用多宽？', custom: true, options: [
        { label: '480 px', description: '流量更省，适合手机' },
        { label: '960 px', description: '细节更多，适合大屏' },
      ] },
      { title: '点开大图时怎么加载原图？', custom: true, options: [
        { label: '自动加载', description: '直接显示清晰原图' },
        { label: '手动加载', description: '点「查看原图」再加载' },
      ] },
    ],
  }
  const prompts: unknown[] = [form]
  const room = { id: 'q', name: '电话线', archived: false, revision: 1, prompts,
    members: { codex: { id: 'c', project: 'sw', path: '/work/sw', title: '图片优化', state: 'working' } },
  }
  const replies: unknown[] = []
  await page.route('**/api/rooms', route => route.fulfill({ json: { rooms: [room], sidecar: true } }))
  await page.route('**/messages*', route => route.fulfill({ json: [] }))
  await page.route('**/api/rooms/q/answers', route => {
    replies.push(route.request().postDataJSON())
    prompts.shift()
    return route.fulfill({ json: { submitted: true } })
  })
  await page.goto('/')
  await page.getByRole('button', { name: '添加并连接', exact: true }).click()
  const bar = page.locator('.questionBar')
  const sheet = page.locator('.questionSheet')
  await expect(bar).toContainText('等你回答')
  await expect(page.locator('.statusOrb')).toHaveAttribute('data-state','waiting')
  await expect(page.locator('.needsAnswer')).toBeVisible()
  await bar.click()
  await expect(sheet).toBeVisible()
  await expect(page.locator('.composer')).toBeVisible()
  await sheet.getByText('960 px').click()
  await sheet.getByText('自定义').last().click()
  await sheet.locator('textarea').fill('仅 Wi-Fi 自动加载')
  await page.keyboard.press('Escape')
  await page.setViewportSize({width:390, height:844})
  await bar.click()
  await expect(sheet.locator('textarea')).toHaveValue('仅 Wi-Fi 自动加载')
  await expect(page.locator('.composer')).toBeHidden()
  await sheet.getByText('选项').click()
  await expect(sheet.getByText('提交回答')).toBeInViewport()
  await sheet.getByText('自定义').last().click()
  await sheet.getByText('提交回答').click()
  await expect(sheet).toBeHidden()
  await expect(bar).toBeHidden()
  expect(replies).toEqual([{id:'form', answers:['960 px','仅 Wi-Fi 自动加载']}])
  prompts.push({ ...form, id:'optional', kind:'async', blocking:false }, {id:'approval', kind:'approval', blocking:true})
  await bar.click()
  await sheet.getByLabel('下一项').click()
  await expect(sheet).toContainText('仅可在桌面端处理')
  await expect(sheet.getByText('提交回答')).toHaveCount(0)
  await sheet.getByLabel('上一项').click()
  await sheet.getByText('忽略').click()
  await expect(sheet).toContainText('等待审批')
  expect(replies[1]).toEqual({id:'optional',dismiss:true})
  await sheet.getByLabel('收起').click()
  prompts.splice(0,1,form)
  await expect(bar).toContainText('等你回答')
  await bar.click()
  prompts.length = 0
  await expect(sheet).toContainText('已处理或已失效')
  await expect(sheet.locator('.askOption').first()).toBeDisabled()
  await sheet.getByText('关闭').click()
  await expect(bar).toBeHidden()
  expect(replies).toHaveLength(2)
})

test('多Agent组合头像、Agent消息右侧投递环、58px方形缩略图渐进大图与拖拽选完出气泡', async ({
  page,
}) => {
  const thumbPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  )
  const fullPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAQAAADYv8WvAAAADklEQVR42mNk+M/AQAIAAfsB/1882wAAAAAASUVORK5CYII=',
    'base64',
  )
  const rooms = [
    {
      id: 'r3',
      name: '三方协作室',
      members: {
        codex: { id: 'c3', project: 'core', path: '/p/core', title: 'Codex', state: 'idle' },
        antigravity: { id: 'a3', project: 'web', path: '/p/web', title: 'Agy', state: 'working' },
        dsh: { id: 'd3', project: 'app', path: '/p/app', title: 'DSH', state: 'idle' },
      },
      archived: false,
      revision: 1,
    },
    {
      id: 'r2',
      name: '双人工作室',
      members: {
        codex: { id: 'c2', project: 'core', path: '/p/core', title: 'Codex', state: 'idle' },
        antigravity: { id: 'a2', project: 'web', path: '/p/web', title: 'Agy', state: 'idle' },
      },
      archived: false,
      revision: 1,
    },
    {
      id: 'r1',
      name: '单人工作室',
      members: {
        codex: { id: 'c1', project: 'solo', path: '/p/solo', title: 'Codex', state: 'idle' },
      },
      archived: false,
      revision: 1,
    },
  ]
  const messages = [
    {
      id: 11,
      from: 'antigravity',
      to: 'dsh',
      body: '请按照规格更新 Android 端头像与选区悬浮小气泡，完成后同步结果。',
      status: 'accepted',
      deliveries: [{ to: 'dsh', status: 'accepted' }],
      time: Date.now() - 60000,
    },
    {
      id: 12,
      from: 'codex',
      to: 'user',
      body: '收到附件电路图，正在识别第 1 题与第 2 题串联并联结构。',
      images: [{ id: '2026-12-27/circuit.png', name: 'circuit.png' }],
      status: 'posted',
      time: Date.now() - 20000,
    },
  ]
  let releaseFull!: () => void
  const fullGate = new Promise<void>((resolve) => {
    releaseFull = resolve
  })

  await page.setViewportSize({ width: 1280, height: 820 })
  await page.addInitScript(() => {
    localStorage.setItem(
      'studiowire.backends',
      JSON.stringify([{ id: 'local', name: 'Mac Studio', url: location.origin, key: '' }]),
    )
    localStorage.setItem('studiowire.activeBackend', 'local')
  })
  await page.route('**/api/rooms', (route) =>
    route.fulfill({ json: { rooms, sidecar: true, binary_upload: true } }),
  )
  await page.route('**/api/rooms/*/messages*', (route) => route.fulfill({ json: messages }))
  await page.route('**/api/rooms/*/artifact*', (route) =>
    route.fulfill({
      json: {
        path: '/Users/demo/circuit.png',
        name: 'circuit.png',
        kind: 'image',
        size: 4096,
        mime: 'image/png',
        comments: [],
      },
    }),
  )
  await page.route('**/api/media/**', async (route) => {
    if (route.request().url().includes('thumb=1')) {
      await route.fulfill({ body: thumbPng, contentType: 'image/png' })
    } else {
      await fullGate
      await route.fulfill({ body: fullPng, contentType: 'image/png' })
    }
  })

  await page.goto('http://127.0.0.1:22307/')
  const sideStatus = page.locator('aside .sideFoot .status')
  const sideDocs = page.locator('aside .sideDocsLink')
  await expect(sideDocs).toHaveAttribute('href', 'https://sophist.dev/docs/?lang=zh')
  const statusBox = (await sideStatus.boundingBox())!
  const docsBox = (await sideDocs.boundingBox())!
  expect(docsBox.y).toBeGreaterThanOrEqual(statusBox.y + statusBox.height - 2)
  expect(docsBox.width).toBeLessThan(96)
  expect(
    Math.abs(docsBox.x + docsBox.width / 2 - (statusBox.x + statusBox.width / 2)),
  ).toBeLessThanOrEqual(4)

  // 1) Sidebar 3 / 2 / 1 agent cluster footprint & dimensions.
  for (const count of [3, 2, 1]) {
    const pair = page.locator(`aside .pair[data-count="${count}"]`)
    const box = await pair.boundingBox()
    expect(box?.width).toBe(36)
    expect(box?.height).toBe(36)
  }
  const triFirst = await page.locator('aside .pair[data-count="3"] svg').first().boundingBox()
  expect(triFirst?.width).toBe(22)

  // 2) Agent -> Agent message renders delivery ring on the RIGHT of bubble, no bottom status text.
  const peerLine = page.locator('article.line.antigravity')
  await expect(peerLine).not.toContainText('已提交')
  const peerBubbleBox = (await peerLine.locator('.bubble').boundingBox())!
  const peerRingBox = (await peerLine.locator('.deliveryBtn').boundingBox())!
  expect(peerRingBox.x).toBeGreaterThan(peerBubbleBox.x + peerBubbleBox.width)
  await peerLine.locator('.deliveryBtn').click()
  const deliveryCard = page.getByRole('region', { name: '消息投递详情' })
  await expect(deliveryCard).toContainText('DSH')
  await expect(deliveryCard).toContainText('已提交')
  await page.keyboard.press('Escape')

  // 3) Agent -> User message has NO delivery ring and renders 58x58 square attachment thumbnail.
  const toUserLine = page.locator('article.line.codex')
  await expect(toUserLine.locator('.deliveryBtn')).toHaveCount(0)
  const thumbBtn = toUserLine.locator('.attachThumb')
  const thumbBox = (await thumbBtn.boundingBox())!
  expect(thumbBox.width).toBe(58)
  expect(thumbBox.height).toBe(58)

  // 4) Progressive full-image preview: displays cached 1x1 thumbnail immediately, then upgrades to 2x2 full original.
  await thumbBtn.click()
  const viewerPane = page.locator('section.artifactPane.artifactViewer')
  await expect(viewerPane.getByRole('button', { name: '返回', exact: true })).toHaveCount(0)
  const viewerImg = viewerPane.locator('.artifactImageWrap img')
  await expect(viewerImg).toBeVisible()
  await expect.poll(() => viewerImg.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1)
  await expect(viewerPane.locator('.artifactImgLoadingBadge')).toBeVisible()
  releaseFull()
  await expect.poll(() => viewerImg.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(2)
  await expect(viewerPane.locator('.artifactImgLoadingBadge')).toHaveCount(0)
  await viewerPane.getByRole('button', { name: '关闭', exact: true }).click()

  // 5) Wide screen: Reader opens as right-side split pane; selection bubble stays hidden during pointer drag, then pops up after pointerup.
  await peerLine.locator('.bubble').dblclick()
  const readerPane = page.locator('section.artifactPane.messageReader')
  await expect(readerPane).toBeVisible()
  await expect(page.locator('dialog.messageReader[open]')).toHaveCount(0)
  await expect(readerPane.getByRole('button', { name: '返回', exact: true })).toHaveCount(0)
  const chatBox = (await page.locator('main.chat').boundingBox())!
  const readerBox = (await readerPane.boundingBox())!
  expect(readerBox.x).toBeGreaterThanOrEqual(chatBox.x + chatBox.width)
  const readerText = readerPane.locator('.readerScroll .markdown p').first()
  const pBox = (await readerText.boundingBox())!
  await page.mouse.move(pBox.x + 12, pBox.y + 10)
  await page.mouse.down()
  await readerText.evaluate((el) => {
    const r = document.createRange()
    r.selectNodeContents(el.querySelector('[data-source]')!.firstChild!)
    const s = getSelection()!
    s.removeAllRanges()
    s.addRange(r)
  })
  await page.waitForTimeout(220)
  await expect(readerPane.locator('.notePopover')).toHaveCount(0)
  await page.mouse.up()
  await expect(readerPane.locator('.notePopover')).toBeVisible()

  // 6) Timeline image click on ANOTHER message replaces the stack (depth = 1, no Back button).
  await thumbBtn.click()
  await expect(viewerPane).toBeVisible()
  await expect(readerPane).toHaveCount(0)
  await expect(viewerPane.getByRole('button', { name: '返回', exact: true })).toHaveCount(0)

  // 7) Inspector Navigation Stack (wide split pane): Message Details -> click image inside -> Back returns to Message Details -> Close closes entire stack.
  await toUserLine.locator('.bubble').dblclick()
  await expect(readerPane).toContainText('Codex · 消息 #12')
  await readerPane.locator('.attachThumb').click()
  await expect(viewerPane).toBeVisible()
  await expect(viewerPane.getByRole('button', { name: '返回', exact: true })).toBeVisible()
  await viewerPane.getByRole('button', { name: '返回', exact: true }).click()
  await expect(readerPane).toContainText('Codex · 消息 #12')
  await expect(readerPane.getByRole('button', { name: '返回', exact: true })).toHaveCount(0)
  await readerPane.locator('.attachThumb').click()
  await expect(viewerPane.getByRole('button', { name: '返回', exact: true })).toBeVisible()
  await viewerPane.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(page.locator('section.artifactPane')).toHaveCount(0)

  // 8) Inspector Navigation Stack (narrow modal): single dialog with Back & Close-all.
  await page.setViewportSize({ width: 390, height: 844 })
  await toUserLine.locator('.bubble').dblclick()
  const modalReader = page.locator('dialog.messageReader[open]')
  await expect(modalReader).toBeVisible()
  await modalReader.locator('.attachThumb').click()
  const modalViewer = page.locator('dialog.artifactViewer[open]')
  await expect(modalViewer).toBeVisible()
  await expect(page.locator('dialog[open]')).toHaveCount(1)
  await expect(modalViewer.getByRole('button', { name: '返回', exact: true })).toBeVisible()
  await modalViewer.getByRole('button', { name: '返回', exact: true }).click()
  await expect(modalReader).toBeVisible()
  await modalReader.locator('.attachThumb').click()
  await modalViewer.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(page.locator('dialog[open]')).toHaveCount(0)
})

test('本机 localhost 端口显式授权反代预览：不透明沙箱交互、ES Module / POST 转发、DOM 节点框选批注与归档回收', async ({
  browser,
}) => {
  let count = 0
  const localApp = createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://localhost')
    if (u.pathname === '/app') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(`<!doctype html>
<html>
<head>
  <link rel="stylesheet" href="/app.css">
  <script type="module" src="/app.js"></script>
</head>
<body>
  <h1 id="headline">Localhost Live App</h1>
  <p id="storage-status">pending</p>
  <p id="hash-status">no-hash</p>
  <button id="run-btn" class="cta" type="button">触发计数请求</button>
  <output id="counter-out">计数: 0</output>
  <a id="goto-next" href="/dir/next?step=2#review">进入下一步</a>
</body>
</html>`)
      return
    }
    if (u.pathname === '/dir/next') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(`<!doctype html>
<html>
<head><link rel="stylesheet" href="/app.css"></head>
<body>
  <h2 id="next-heading">/dir/next Order Review</h2>
  <a id="back-app" href="/app?view=live#/orders/42">返回首页</a>
</body>
</html>`)
      return
    }
    if (u.pathname === '/app.css') {
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' })
      res.end('body { font-family: system-ui, sans-serif; padding: 18px; } .cta { padding: 8px 14px; }')
      return
    }
    if (u.pathname === '/app.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' })
      res.end(`import { step } from "/lib.js";
localStorage.setItem("sw_demo", "ok");
document.getElementById("storage-status").textContent = "storage:" + localStorage.getItem("sw_demo");
document.getElementById("hash-status").textContent = "hash:" + (window.location.hash || "none");
document.getElementById("run-btn").addEventListener("click", async () => {
  const r = await fetch("/api/counter", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ delta: step }),
  });
  const data = await r.json();
  document.getElementById("counter-out").textContent = "计数: " + data.count;
});`)
      return
    }
    if (u.pathname === '/lib.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' })
      res.end('export const step = 1;')
      return
    }
    if (u.pathname === '/api/counter' && req.method === 'POST') {
      let raw = ''
      req.on('data', (chunk) => (raw += chunk))
      req.on('end', () => {
        const parsed = JSON.parse(raw || '{}')
        count += Number(parsed.delta || 1)
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ count }))
      })
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
  await new Promise<void>((resolve) => localApp.listen(0, '127.0.0.1', () => resolve()))
  const port = (localApp.address() as AddressInfo).port
  const previewHref = `http://localhost:${port}/app?view=live#/orders/42`

  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1360, height: 860 } })
  try {
    await page.goto('http://127.0.0.1:22310/')
    await page.getByLabel('登录邮箱').fill('demo@example.com')
    await page.getByLabel('一次性登录码').fill('fixture-localhost-preview')
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await expect(page.getByLabel('消息正文')).toBeVisible()

    const { nodes } = await (await page.request.get('http://127.0.0.1:22310/hub/me')).json()
    const nodeBase = `http://127.0.0.1:22310/hub/nodes/${nodes[0].id}/api`
    const roomsData = await (
      await page.request.get(`${nodeBase}/rooms`, { headers: { 'X-StudioWire': '1' } })
    ).json()
    const roomId = roomsData.rooms[0].id

    // 1) Before any agent message in the room mentions the port, /artifact blocks it with 403; node's own console port (22311) is also blocked 403.
    const unauthorizedRes = await page.request.get(
      `${nodeBase}/rooms/${roomId}/artifact?path=${encodeURIComponent(previewHref)}`,
      { headers: { 'X-StudioWire': '1', 'Accept-Language': 'zh-CN' } },
    )
    expect(unauthorizedRes.status()).toBe(403)
    expect((await unauthorizedRes.json()).error).toContain('未在当前活动工作室的 Agent 消息中授权')

    const selfPortRes = await page.request.get(
      `${nodeBase}/rooms/${roomId}/artifact?path=${encodeURIComponent('http://localhost:22311/')}`,
      { headers: { 'X-StudioWire': '1', 'Accept-Language': 'zh-CN' } },
    )
    expect(selfPortRes.status()).toBe(403)
    expect((await selfPortRes.json()).error).toContain('自身服务端口')

    // User-only plain message mentioning the port STILL must NOT self-authorize it (403).
    const composer = page.getByLabel('消息正文')
    const firstPost = page.waitForResponse(
      (res) => res.request().method() === 'POST' && res.url().endsWith('/messages'),
    )
    await composer.fill(
      `我先自己贴一下链接${previewHref}看看，文档（https://sophist.dev/docs），代码说明 \`/a/b/c\` 与 \`${previewHref}\``,
    )
    await composer.press('Enter')
    await firstPost
    const userFirstLine = page.locator('article.line.user').filter({ hasText: '我先自己贴一下链接' })
    await expect(userFirstLine).toBeVisible()
    // Bare http(s):// links right next to Chinese text/punctuation trim cleanly, while backticked `/a/b/c` and URLs stay literal inline code.
    await expect(userFirstLine.locator('a.artifactLink')).toHaveText(previewHref)
    await expect(userFirstLine.locator('a[target="_blank"]')).toHaveAttribute(
      'href',
      'https://sophist.dev/docs',
    )
    await expect(userFirstLine.locator('a > code')).toHaveCount(0)
    const stillUnauthorized = await page.request.get(
      `${nodeBase}/rooms/${roomId}/artifact?path=${encodeURIComponent(previewHref)}`,
      { headers: { 'X-StudioWire': '1', 'Accept-Language': 'zh-CN' } },
    )
    expect(stillUnauthorized.status()).toBe(403)

    // 2) Agent explicitly sends the localhost link -> now authorized! Click it to open in the right-side ArtifactViewer split pane.
    const secondPost = page.waitForResponse(
      (res) => res.request().method() === 'POST' && res.url().endsWith('/messages'),
    )
    await composer.fill(`请启动预览 [sim-preview:${previewHref}]`)
    await composer.press('Enter')
    await secondPost

    const externalLink = page.locator('article.line.codex a', { hasText: 'https://sophist.dev/docs' })
    await expect(externalLink).toHaveAttribute('target', '_blank')

    const localLink = page.locator('article.line.codex a.artifactLink', { hasText: '打开本地应用' })
    await expect(localLink).toBeVisible()
    await localLink.click()

    const viewer = page.locator('section.artifactPane.artifactViewer')
    await expect(viewer).toBeVisible()
    await viewer.getByRole('button', { name: '更多操作', exact: true }).click()
    const moreMenu = viewer.locator('.inspectorMoreMenu')
    await expect(moreMenu).toBeVisible()
    await expect(moreMenu.getByRole('menuitem', { name: /停止预览/ })).toHaveCount(0)
    await expect(moreMenu.getByRole('menuitem', { name: 'Pin', exact: true })).toBeVisible()
    await expect(moreMenu.getByRole('menuitem', { name: '刷新页面', exact: true })).toBeVisible()
    await expect(moreMenu.getByRole('menuitem', { name: '复制地址', exact: true })).toBeVisible()
    await expect(moreMenu.getByRole('menuitem', { name: '浏览器打开', exact: true })).toHaveAttribute(
      'href',
      new RegExp(`^/hub/preview/${nodes[0].id}/[a-f0-9]{48}/app\\?view=live#/orders/42$`),
    )
    // Verify all 4 menu option icons have identical size and labels are strictly left-aligned.
    const iconSizes = await moreMenu.locator('.inspectorMoreIcon svg').evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect()
        return { w: Math.round(r.width), h: Math.round(r.height) }
      }),
    )
    expect(iconSizes).toEqual([
      { w: 15, h: 15 },
      { w: 15, h: 15 },
      { w: 15, h: 15 },
      { w: 15, h: 15 },
    ])
    const labelXs = await moreMenu.locator('.inspectorMoreLabel').evaluateAll((els) =>
      els.map((el) => Math.round(el.getBoundingClientRect().left)),
    )
    expect(new Set(labelXs).size).toBe(1)
    await page.keyboard.press('Escape')
    await expect(moreMenu).toHaveCount(0)

    const iframeEl = viewer.locator('iframe.artifactFrame')
    await expect(iframeEl).toHaveAttribute('sandbox', 'allow-scripts allow-forms')

    const frame = viewer.frameLocator('iframe.artifactFrame')
    await expect(frame.locator('#headline')).toHaveText('Localhost Live App')
    await expect(frame.locator('#storage-status')).toHaveText('storage:ok')
    await expect(frame.locator('#hash-status')).toHaveText('hash:#/orders/42')

    // Jump across the preview in one event. Resizing must not reload the frame or swallow the next click.
    const separator = page.getByRole('separator', { name: '调整对话与查看区宽度' })
    const handle = (await separator.boundingBox())!
    const y = handle.y + handle.height / 2
    const originalFrame = await iframeEl.elementHandle()
    await page.mouse.move(handle.x + 2, y)
    await page.mouse.down()
    await page.mouse.move(handle.x + 122, y)
    await expect.poll(async () => (await separator.boundingBox())!.x - handle.x).toBeCloseTo(120, 0)
    await page.mouse.up()
    await expect(iframeEl).not.toHaveCSS('pointer-events', 'none')
    expect(await originalFrame!.evaluate((el) => el.isConnected)).toBe(true)

    // 3) Live interaction inside the opaque sandboxed iframe (POST /api/counter through Hub -> WSS Link -> Node -> 127.0.0.1).
    await frame.locator('#run-btn').click()
    await expect(frame.locator('#counter-out')).toHaveText('计数: 1')

    // 4) Turn on Select region ("框选区域"), pick the button DOM node, save a comment, verify pin + clicking it activates its card (no hover quick capsule).
    await viewer.getByRole('button', { name: '框选区域', exact: true }).click()
    await frame.locator('#run-btn').click()
    const popover = viewer.locator('.notePopover')
    await expect(popover).toBeVisible()
    await popover.getByRole('button', { name: '评论', exact: true }).click()
    await popover.getByPlaceholder('输入评论').fill('按钮改成主色调')
    await popover.getByRole('button', { name: '保存评论', exact: true }).click()

    await expect(viewer.locator('.dockCountBadge')).toHaveText('1')
    // Turn off regionMode: hovering the pin still shows no quick capsule; clicking it activates the matching card.
    await viewer.getByRole('button', { name: '框选区域', exact: true }).click()
    const pin = frame.locator('.sw-pin').first()
    await expect(pin).toHaveText('1')
    await pin.hover()
    await page.waitForTimeout(160)
    await expect(page.locator('.commentQuickPill')).toHaveCount(0)
    await pin.click()
    const runCard = page.locator('.noteCard.active').filter({ hasText: '按钮改成主色调' })
    await expect(runCard).toBeVisible()
    await expect(runCard.locator('.noteRegionBadge')).toHaveText('1')
    await expect(runCard.getByRole('button', { name: '编辑评论', exact: true })).toBeVisible()
    const runNoteList = page.locator('dialog.noteList[open]')
    if (await runNoteList.count()) {
      await runNoteList.getByRole('button', { name: '关闭', exact: true }).click()
      await expect(runNoteList).toHaveCount(0)
    }

    // 5) Navigate to subpage /dir/next?step=2#review inside the same preview iframe:
    //    header/(i)-path/open-tab sync immediately, old /app pin is NOT drawn on /dir/next, and saving a comment binds target_path to /dir/next!
    await frame.locator('#goto-next').click()
    await expect(frame.locator('#next-heading')).toHaveText('/dir/next Order Review')
    await expect(viewer.locator('header h2')).toHaveAttribute('title', `localhost:${port}/dir/next#review`)
    await viewer.getByRole('button', { name: '文件与页面信息', exact: true }).click()
    await expect(viewer.locator('.inspectorInfoPopover code')).toHaveText(
      `http://localhost:${port}/dir/next?step=2#review`,
    )
    await page.keyboard.press('Escape')
    await viewer.getByRole('button', { name: '更多操作', exact: true }).click()
    await expect(viewer.getByRole('menuitem', { name: '浏览器打开', exact: true })).toHaveAttribute(
      'href',
      new RegExp(`^/hub/preview/${nodes[0].id}/[a-f0-9]{48}/dir/next\\?step=2#review$`),
    )
    await page.keyboard.press('Escape')
    await expect(frame.locator('.sw-pin')).toHaveCount(0)

    await viewer.getByRole('button', { name: '框选区域', exact: true }).click()
    await expect(frame.locator('.sw-pin')).toHaveCount(0)
    await frame.locator('#next-heading').click()
    await expect(popover).toBeVisible()
    await popover.getByRole('button', { name: '评论', exact: true }).click()
    await popover.getByPlaceholder('输入评论').fill('二级页标题字号调小')
    await popover.getByRole('button', { name: '保存评论', exact: true }).click()

    await expect(viewer.locator('.dockCountBadge')).toHaveText('1')
    await expect(frame.locator('.sw-pin')).toHaveCount(1)
    const nextArtifactJson = await (
      await page.request.get(
        `${nodeBase}/rooms/${roomId}/artifact?path=${encodeURIComponent(`http://localhost:${port}/dir/next?step=2#review`)}`,
        { headers: { 'X-StudioWire': '1' } },
      )
    ).json()
    expect(nextArtifactJson.comments).toHaveLength(1)
    expect(nextArtifactJson.comments[0].target_path).toBe(
      `http://localhost:${port}/dir/next?step=2#review`,
    )
    expect(nextArtifactJson.comments[0].quote).toBe('/dir/next Order Review')

    // 6) Backend /preview/revoke immediately revokes the capability token (403);
    //    re-opening mints a fresh token, and archiving the studio room also immediately revokes it (403).
    const previewSrc = (await iframeEl.getAttribute('src'))!
    expect((await page.request.get(`http://127.0.0.1:22310${previewSrc}`)).status()).toBe(200)
    await viewer.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(page.locator('section.artifactPane')).toHaveCount(0)
    const revokeRes = await page.request.post(`${nodeBase}/rooms/${roomId}/preview/revoke`, {
      headers: { 'X-StudioWire': '1' },
      data: { path: previewHref },
    })
    expect(revokeRes.status()).toBe(200)
    const afterExplicitStop = await page.request.get(`http://127.0.0.1:22310${previewSrc}`)
    expect(afterExplicitStop.status()).toBe(403)

    // Re-opening from the active studio message mints a fresh token, and archiving the studio room also immediately revokes it (403).
    await localLink.click()
    await expect(viewer).toBeVisible()
    const freshPreviewSrc = (await viewer.locator('iframe.artifactFrame').getAttribute('src'))!
    expect(freshPreviewSrc).not.toBe(previewSrc)
    await viewer.getByRole('button', { name: '关闭', exact: true }).click()
    const archiveRes = await page.request.post(`${nodeBase}/rooms/${roomId}/archive`, {
      headers: { 'X-StudioWire': '1' },
      data: {},
    })
    expect(archiveRes.status()).toBe(200)
    const afterArchive = await page.request.get(`http://127.0.0.1:22310${freshPreviewSrc}`)
    expect(afterArchive.status()).toBe(403)
  } finally {
    await page.close()
    await new Promise<void>((resolve) => localApp.close(() => resolve()))
  }
})

test('长消息、Markdown/源码与 HTML 预览滚动到底部添加评论后保持当前滚动位置不跳回顶部（宽屏与移动端）', async ({
  page,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'sw-scroll-keep-'))
  const longMd = join(dir, 'long-doc.md')
  const longHtml = join(dir, 'long-page.html')
  writeFileSync(
    longMd,
    Array.from({ length: 70 }, (_, i) => `## 章节 ${i + 1}\n\n这是第 ${i + 1} 节长文档段落内容，用于验证滚动到底部发评论不跳回顶部。`).join('\n\n') + '\n',
  )
  writeFileSync(
    longHtml,
    [
      '<!doctype html><html><head><style>body{font-family:sans-serif;padding:20px}section{margin:24px 0;padding:18px;border:1px solid #ccc;border-radius:10px}</style></head><body>',
      ...Array.from(
        { length: 45 },
        (_, i) => `<section id="sec-${i + 1}"><h3>HTML 区块 ${i + 1}</h3><p>网页底部锚点段落 ${i + 1}</p></section>`,
      ),
      '</body></html>',
    ].join('\n'),
  )
  try {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('http://127.0.0.1:22310/')
    await page.getByLabel('登录邮箱').fill('demo@example.com')
    await page.getByLabel('一次性登录码').fill('fixture-scroll-preserve')
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await expect(page.getByRole('button', { name: '创建工作室' })).toBeVisible()
    const { nodes } = await (await page.request.get('http://127.0.0.1:22310/hub/me')).json()
    const createRes = await page.request.post(
      `http://127.0.0.1:22310/hub/nodes/${nodes[0].id}/api/rooms`,
      {
        headers: { 'X-StudioWire': '1' },
        data: { name: 'scroll studio', members: { codex: { session_id: 'mini-c1' } } },
      },
    )
    expect(createRes.status()).toBe(200)
    await page.reload()
    const input = page.getByLabel('消息正文')
    await expect(input).toBeVisible()

    const longBody = [
      `附件：[长文档](file://${longMd}) · [长网页](file://${longHtml})`,
      ...Array.from({ length: 65 }, (_, i) => `第 ${i + 1} 段：长消息滚动验证内容节点段落编号 P-${i + 1}。`),
    ].join('\n\n')
    await input.fill(longBody)
    await input.press('Enter')

    const bubble = page.locator('.bubble').filter({ hasText: 'P-65' }).last()
    await expect(bubble).toBeVisible()

    async function selectQuoteIn(root: ReturnType<typeof page.locator>, quote: string) {
      await root.evaluate((el, q) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        let n: Node | null
        while ((n = walker.nextNode())) {
          const idx = n.nodeValue?.indexOf(q) ?? -1
          if (idx >= 0) {
            const range = document.createRange()
            range.setStart(n, idx)
            range.setEnd(n, idx + q.length)
            const s = getSelection()!
            s.removeAllRanges()
            s.addRange(range)
            document.dispatchEvent(new Event('selectionchange'))
            return
          }
        }
        throw new Error('quote not found: ' + q)
      }, quote)
    }

    // 1) Long message Reader on wide desktop split-pane: scroll to bottom -> save comment -> scrollTop preserved!
    await bubble.dblclick()
    const readerPane = page.locator('section.artifactPane.messageReader')
    await expect(readerPane).toBeVisible()
    const readerScroll = readerPane.locator('.readerScroll')
    const desktopBottomScroll = await readerScroll.evaluate((el) => {
      el.scrollTop = el.scrollHeight
      return el.scrollTop
    })
    expect(desktopBottomScroll).toBeGreaterThan(500)
    await selectQuoteIn(readerScroll, 'P-64')
    await readerPane.locator('.notePopover').getByRole('button', { name: '评论', exact: true }).click()
    expect(Math.abs((await readerScroll.evaluate((el) => el.scrollTop)) - desktopBottomScroll)).toBeLessThanOrEqual(4)
    await readerPane.getByLabel('输入评论').fill('底部第 64 段批注')
    await readerPane.getByRole('button', { name: '保存评论' }).click()
    await expect(readerPane.getByLabel('输入评论')).toHaveCount(0)
    await expect(readerPane.locator('.dockCountBadge')).toHaveText('1')
    expect(Math.abs((await readerScroll.evaluate((el) => el.scrollTop)) - desktopBottomScroll)).toBeLessThanOrEqual(4)

    // 2) Long message Reader on mobile narrow viewport (modal dialog): scroll to bottom -> save comment -> scrollTop preserved!
    await page.setViewportSize({ width: 390, height: 844 })
    const modalReader = page.locator('dialog.messageReader[open]')
    await expect(modalReader).toBeVisible()
    const modalReaderScroll = modalReader.locator('.readerScroll')
    const mobileBottomScroll = await modalReaderScroll.evaluate((el) => {
      el.scrollTop = el.scrollHeight
      return el.scrollTop
    })
    expect(mobileBottomScroll).toBeGreaterThan(500)
    await selectQuoteIn(modalReaderScroll, 'P-65')
    await modalReader.locator('.notePopover').getByRole('button', { name: '评论', exact: true }).click()
    await modalReader.getByLabel('输入评论').fill('移动端底部第 65 段批注')
    await modalReader.getByRole('button', { name: '保存评论' }).click()
    await expect(modalReader.getByLabel('输入评论')).toHaveCount(0)
    await expect(modalReader.locator('.dockCountBadge')).toHaveText('2')
    expect(Math.abs((await modalReaderScroll.evaluate((el) => el.scrollTop)) - mobileBottomScroll)).toBeLessThanOrEqual(4)
    await modalReader.getByRole('button', { name: '关闭', exact: true }).click()

    // 3) Long Markdown preview & Source view on mobile modal: scroll to bottom -> save comment -> scrollTop preserved!
    await bubble.getByRole('link', { name: '长文档' }).click()
    const modalViewer = page.locator('dialog.artifactViewer[open]')
    await expect(modalViewer).toBeVisible()
    const mdScroll = modalViewer.locator('.artifactMarkdownScroll')
    await expect(mdScroll).toContainText('章节 70')
    const mdBottomScroll = await mdScroll.evaluate((el) => {
      el.scrollTop = el.scrollHeight
      return el.scrollTop
    })
    expect(mdBottomScroll).toBeGreaterThan(500)
    await selectQuoteIn(mdScroll, '第 70 节长文档段落内容')
    await modalViewer.locator('.notePopover').getByRole('button', { name: '评论', exact: true }).click()
    await modalViewer.getByLabel('输入评论').fill('Markdown 预览底部批注')
    await modalViewer.getByRole('button', { name: '保存评论' }).click()
    await expect(modalViewer.getByLabel('输入评论')).toHaveCount(0)
    expect(Math.abs((await mdScroll.evaluate((el) => el.scrollTop)) - mdBottomScroll)).toBeLessThanOrEqual(4)

    await modalViewer.getByRole('button', { name: '更多操作', exact: true }).click()
    await modalViewer.getByRole('menuitem', { name: '查看源码', exact: true }).click()
    const srcScroll = modalViewer.locator('.artifactSource')
    await expect(srcScroll).toContainText('章节 70')
    const srcBottomScroll = await srcScroll.evaluate((el) => {
      el.scrollTop = el.scrollHeight
      return el.scrollTop
    })
    expect(srcBottomScroll).toBeGreaterThan(500)
    await selectQuoteIn(srcScroll, '章节 69')
    await modalViewer.locator('.notePopover').getByRole('button', { name: '评论', exact: true }).click()
    await modalViewer.getByLabel('输入评论').fill('源码视图底部批注')
    await modalViewer.getByRole('button', { name: '保存评论' }).click()
    await expect(modalViewer.getByLabel('输入评论')).toHaveCount(0)
    expect(Math.abs((await srcScroll.evaluate((el) => el.scrollTop)) - srcBottomScroll)).toBeLessThanOrEqual(4)
    await modalViewer.getByRole('button', { name: '关闭', exact: true }).click()

    // 4) Long HTML preview: scroll iframe to bottom -> text comment AND region comment both keep iframe window.scrollY intact!
    await page.setViewportSize({ width: 1280, height: 800 })
    await bubble.getByRole('link', { name: '长网页' }).click()
    const htmlViewer = page.locator('section.artifactPane.artifactViewer')
    await expect(htmlViewer).toBeVisible()
    const frame = htmlViewer.frameLocator('iframe.artifactFrame')
    await expect(frame.locator('#sec-45')).toBeVisible()
    const sec45 = await frame.locator('#sec-45 p').elementHandle()
    const htmlBottomScroll = await sec45!.evaluate((el) => {
      window.scrollTo(0, document.documentElement.scrollHeight)
      const range = document.createRange()
      range.selectNodeContents(el)
      const s = getSelection()!
      s.removeAllRanges()
      s.addRange(range)
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      return window.scrollY
    })
    expect(htmlBottomScroll).toBeGreaterThan(500)
    await htmlViewer.locator('.notePopover').getByRole('button', { name: '评论', exact: true }).click()
    await htmlViewer.getByLabel('输入评论').fill('HTML 底部文字批注')
    await htmlViewer.getByRole('button', { name: '保存评论' }).click()
    await expect(htmlViewer.getByLabel('输入评论')).toHaveCount(0)
    await expect(frame.locator('.sw-pin')).toHaveCount(0)
    await expect(frame.locator('.sw-text-mark')).toHaveCount(1)
    const afterTextScrollY = await sec45!.evaluate(() => window.scrollY)
    expect(Math.abs(afterTextScrollY - htmlBottomScroll)).toBeLessThanOrEqual(4)

    await htmlViewer.getByRole('button', { name: '框选区域', exact: true }).click()
    await frame.locator('#sec-44').click()
    await htmlViewer.locator('.notePopover').getByRole('button', { name: '评论', exact: true }).click()
    await htmlViewer.getByLabel('输入评论').fill('HTML 底部区块批注')
    await htmlViewer.getByRole('button', { name: '保存评论' }).click()
    await expect(htmlViewer.getByLabel('输入评论')).toHaveCount(0)
    await expect(frame.locator('.sw-pin')).toHaveCount(1)
    await expect(frame.locator('.sw-pin').first()).toHaveText('1')
    await expect(frame.locator('.sw-region-box')).toHaveCount(1)
    const afterRegionScrollY = await sec45!.evaluate(() => window.scrollY)
    expect(Math.abs(afterRegionScrollY - htmlBottomScroll)).toBeLessThanOrEqual(4)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('输入框附件：大图自适应压缩、文档、音频与客户端压缩视频并排正方形展示，发送后排队显示正方形并支持预览批注', async ({
  browser,
}) => {
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1320, height: 860 } })
  await page.goto('http://127.0.0.1:22310/')
  await page.getByLabel('登录邮箱').fill('demo@example.com')
  await page.getByLabel('一次性登录码').fill('fixture-attachments-mixed')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByLabel('消息正文')).toBeVisible()

  const docBuffer = Buffer.from(
    '# 附件能力验收单\n\n- 支持图片压缩、文档、音频与视频并排正方形展示\n- 视频与大图均先在客户端压缩再上传\n',
    'utf8',
  )

  // Generate a 0.25s 8kHz 16-bit mono PCM WAV audio buffer in Node.
  const wavSamples = 2000
  const wavBuffer = Buffer.alloc(44 + wavSamples * 2)
  wavBuffer.write('RIFF', 0)
  wavBuffer.writeUInt32LE(36 + wavSamples * 2, 4)
  wavBuffer.write('WAVEfmt ', 8)
  wavBuffer.writeUInt32LE(16, 16)
  wavBuffer.writeUInt16LE(1, 20)
  wavBuffer.writeUInt16LE(1, 22)
  wavBuffer.writeUInt32LE(8000, 24)
  wavBuffer.writeUInt32LE(16000, 28)
  wavBuffer.writeUInt16LE(2, 32)
  wavBuffer.writeUInt16LE(16, 34)
  wavBuffer.write('data', 36)
  wavBuffer.writeUInt32LE(wavSamples * 2, 40)
  for (let i = 0; i < wavSamples; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / 8000) * 14000)
    wavBuffer.writeInt16LE(sample, 44 + i * 2)
  }

  // Generate a real 3200x2400 high-resolution opaque PNG photo AND a 1600x900 video inside Chromium.
  const { largePngBase64, sourceVideoBase64 } = await page.evaluate(async () => {
    const imgCanvas = document.createElement('canvas')
    imgCanvas.width = 3200
    imgCanvas.height = 2400
    const ictx = imgCanvas.getContext('2d')!
    const grad = ictx.createLinearGradient(0, 0, 3200, 2400)
    grad.addColorStop(0, '#1f2937')
    grad.addColorStop(0.5, '#4338ca')
    grad.addColorStop(1, '#f59e0b')
    ictx.fillStyle = grad
    ictx.fillRect(0, 0, 3200, 2400)
    for (let i = 0; i < 180; i++) {
      ictx.fillStyle = `hsl(${(i * 37) % 360} 75% 58%)`
      ictx.fillRect((i * 173) % 3000, (i * 131) % 2200, 220, 160)
    }
    const pngDataUrl = imgCanvas.toDataURL('image/png')
    const largePngBase64 = pngDataUrl.slice(pngDataUrl.indexOf(',') + 1)

    const canvas = document.createElement('canvas')
    canvas.width = 1600
    canvas.height = 900
    const ctx = canvas.getContext('2d')!
    const stream = canvas.captureStream(24)
    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8')
      ? 'video/webm;codecs=vp8'
      : 'video/webm'
    const rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 4_000_000 })
    const chunks: BlobPart[] = []
    rec.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunks.push(ev.data)
    }
    rec.start(60)
    for (let frame = 0; frame < 10; frame++) {
      ctx.fillStyle = frame % 2 === 0 ? '#312c45' : '#4a3f72'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.fillStyle = '#ffdc62'
      ctx.fillRect(140 + frame * 80, 220, 420, 320)
      await new Promise((r) => setTimeout(r, 45))
    }
    const blob = await new Promise<Blob>((resolve) => {
      rec.onstop = () => resolve(new Blob(chunks, { type: 'video/webm' }))
      rec.stop()
    })
    for (const tr of stream.getTracks()) tr.stop()
    const buf = new Uint8Array(await blob.arrayBuffer())
    let binary = ''
    for (let i = 0; i < buf.length; i++) binary += String.fromCharCode(buf[i])
    return { largePngBase64, sourceVideoBase64: btoa(binary) }
  })
  const rawLargePngBuf = Buffer.from(largePngBase64, 'base64')
  const rawVideoBuf = Buffer.from(sourceVideoBase64, 'base64')

  await page.getByLabel('选择附件文件').setInputFiles([
    { name: '高清原图.png', mimeType: 'image/png', buffer: rawLargePngBuf },
    { name: '附件验收单.md', mimeType: 'text/markdown', buffer: docBuffer },
    { name: '语音备忘.wav', mimeType: 'audio/wav', buffer: wavBuffer },
    { name: '高分录屏.webm', mimeType: 'video/webm', buffer: rawVideoBuf },
  ])

  const draftTiles = page.locator('.draftImages .draftThumb')
  await expect(draftTiles).toHaveCount(4)

  // Wait for client-side image & video compression to complete.
  await expect(page.locator('.draftThumb .tileVideoProgress')).toHaveCount(0, { timeout: 15000 })
  await expect(page.getByRole('button', { name: '预览 高清原图.jpg' })).toBeVisible({ timeout: 10000 })
  await expect(page.locator('.draftThumb .tilePlayBadge')).toBeVisible()
  await expect(page.locator('.draftThumb .tileVideoPoster')).toBeVisible()
  await expect(page.locator('.draftThumb .tileDoc')).toContainText('MD')
  await expect(page.locator('.draftThumb .tileAudio')).toContainText('WAV')
  await expect(page.locator('.draftThumb .tileAudioName')).toHaveText('语音备忘.wav')

  // Verify all 4 composer tiles are square 58x58 and aligned horizontally.
  const draftBoxes = await draftTiles.evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect()
      return { w: Math.round(r.width), h: Math.round(r.height), y: Math.round(r.y) }
    }),
  )
  expect(draftBoxes).toEqual([
    { w: 58, h: 58, y: draftBoxes[0].y },
    { w: 58, h: 58, y: draftBoxes[0].y },
    { w: 58, h: 58, y: draftBoxes[0].y },
    { w: 58, h: 58, y: draftBoxes[0].y },
  ])

  // Draft document preview lightbox works before sending.
  await page.getByRole('button', { name: '预览 附件验收单.md' }).click()
  await expect(page.locator('dialog[open] .draftDocPreview')).toContainText('附件能力验收单')
  await page.keyboard.press('Escape')

  const composer = page.getByLabel('消息正文')
  await composer.fill('请查收压缩图片、文档、音频和压缩录屏')
  const postRespPromise = page.waitForResponse(
    (res) => res.request().method() === 'POST' && res.url().endsWith('/messages'),
  )
  await composer.press('Enter')
  const postResp = await postRespPromise
  expect(postResp.status()).toBe(200)
  const sentJson = await postResp.json()
  expect(sentJson.images.map((x: { kind: string }) => x.kind)).toEqual([
    'image',
    'document',
    'audio',
    'video',
  ])
  expect(sentJson.images[0].name).toBe('高清原图.jpg')

  const sentBubble = page
    .locator('article.line.user')
    .filter({ hasText: '请查收压缩图片、文档、音频和压缩录屏' })
  const sentTiles = sentBubble.locator('.msgImages .attachThumb')
  await expect(sentTiles).toHaveCount(4)

  // Verify all 4 sent bubble tiles are 58x58 squares queued side-by-side in a row.
  const sentBoxes = await sentTiles.evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect()
      return { w: Math.round(r.width), h: Math.round(r.height), y: Math.round(r.y) }
    }),
  )
  expect(sentBoxes).toEqual([
    { w: 58, h: 58, y: sentBoxes[0].y },
    { w: 58, h: 58, y: sentBoxes[0].y },
    { w: 58, h: 58, y: sentBoxes[0].y },
    { w: 58, h: 58, y: sentBoxes[0].y },
  ])

  // 1) Click compressed image tile -> confirms 3200x2400 PNG was downscaled to 2048x1536 JPG and shrank significantly!
  await sentBubble.getByRole('button', { name: '查看图片 高清原图.jpg' }).click()
  const viewer = page.locator('section.artifactPane.artifactViewer')
  await expect(viewer).toBeVisible()
  const fullImg = viewer.locator('.artifactImageWrap img')
  await expect
    .poll(() => fullImg.evaluate((el: HTMLImageElement) => el.naturalWidth))
    .toBe(2048)
  expect(await fullImg.evaluate((el: HTMLImageElement) => el.naturalHeight)).toBe(1536)

  // 2) Click sent audio tile -> opens audio player in ArtifactViewer and supports timestamped audio comment!
  await sentBubble.getByRole('button', { name: '查看 语音备忘.wav' }).click()
  const audioEl = viewer.locator('audio.artifactAudio')
  await expect(audioEl).toBeVisible()
  await viewer.getByRole('button', { name: '评论', exact: true }).click()
  await page.getByPlaceholder(/在当前时间点/).fill('这段音频开头很清晰')
  await page.getByRole('button', { name: '添加评论' }).click()
  await expect(page.locator('dialog[open]')).toContainText('这段音频开头很清晰')
  await page.keyboard.press('Escape')
  await expect(viewer.locator('.dockCountBadge')).toHaveText('1')

  // 3) Click sent Markdown document square tile -> opens rendered Markdown in ArtifactViewer!
  await sentBubble.getByRole('button', { name: '查看 附件验收单.md' }).click()
  await expect(viewer).toContainText('附件能力验收单')

  // 4) Click sent compressed video square tile -> opens video in ArtifactViewer and confirms downscaled 1280x720 dimensions!
  await sentBubble.getByRole('button', { name: /查看 高分录屏\.(mp4|webm)/ }).click()
  const videoEl = viewer.locator('video.artifactVideo')
  await expect(videoEl).toBeVisible()
  await expect
    .poll(() =>
      videoEl.evaluate((v: HTMLVideoElement) => (v.readyState >= 1 ? v.videoWidth : 0)),
    )
    .toBe(1280)
  expect(await videoEl.evaluate((v: HTMLVideoElement) => v.videoHeight)).toBe(720)
  await page.close()
})

test('Pin 查看器菜单、悬浮书签抽屉与管理面板双 Tab 重排移除', async ({ page }) => {
  const now = Date.now()
  let nextPinId = 106
  const oldMessage = {
    id: 5,
    from: 'codex',
    to: 'user',
    body: '旧消息内容：这是早于最近一页的历史消息。',
    status: 'posted',
    time: now - 90000,
  }
  const recentMessages = [
    {
      id: 41,
      from: 'codex',
      to: 'user',
      body: '第一条长消息：请把重试策略和回退路径整理成清晰方案，并补充异常处理说明。',
      status: 'posted',
      time: now - 20000,
    },
    {
      id: 42,
      from: 'codex',
      to: 'user',
      body: '第二条消息：验证书签抽屉。',
      status: 'posted',
      time: now - 10000,
    },
  ]
  let room: any = {
    id: 'pin-room',
    name: '书签工作室',
    archived: false,
    revision: 1,
    prompts: [],
    members: {
      codex: { id: 'pc', project: 'sw', path: '/work/sw', title: 'Codex', state: 'idle' },
    },
    pins: [
      {
        id: 105,
        target_type: 'message',
        message_id: 5,
        kind: 'message',
        sender: 'codex',
        title: 'Codex #5 · 旧消息内容',
        position: 0,
        time: now - 80000,
      },
      {
        id: 106,
        target_type: 'artifact',
        message_id: 5,
        path: '/work/spec.md',
        kind: 'doc',
        sender: 'codex',
        title: 'spec.md',
        position: 1,
        time: now - 70000,
      },
    ],
  }
  const artifact = {
    path: '/work/spec.md',
    name: 'spec.md',
    kind: 'markdown',
    size: 42,
    mime: 'text/markdown',
    content: '# Spec\n\n这是 **规格文档**。',
    comments: [],
  }
  const added: any[] = []
  const deleted: any[] = []
  const reordered: number[][] = []
  const sortPins = () => {
    room.pins = room.pins
      .slice()
      .sort((a: any, b: any) => a.position - b.position || a.id - b.id)
    room.pins.forEach((pin: any, position: number) => {
      pin.position = position
    })
  }

  await page.setViewportSize({ width: 1280, height: 820 })
  await page.addInitScript(() => {
    localStorage.setItem(
      'studiowire.backends',
      JSON.stringify([{ id: 'local', name: 'Mac Studio', url: location.origin, key: '' }]),
    )
    localStorage.setItem('studiowire.activeBackend', 'local')
  })
  await page.route('**/api/rooms', (route) =>
    route.fulfill({ json: { rooms: [room], sidecar: true, binary_upload: true } }),
  )
  await page.route('**/api/rooms/pin-room/messages**', (route) => {
    const before = new URL(route.request().url()).searchParams.get('before')
    return route.fulfill({ json: before ? [oldMessage] : recentMessages })
  })
  await page.route('**/api/rooms/pin-room/artifact**', (route) =>
    route.fulfill({ json: artifact }),
  )
  await page.route('**/api/sessions', (route) => route.fulfill({ json: { agents: [] } }))
  await page.route('**/api/rooms/pin-room/pins**', (route) => {
    const request = route.request()
    const pathname = new URL(request.url()).pathname
    const data = request.postDataJSON() as any
    if (pathname.endsWith('/pins/delete')) {
      deleted.push(data)
      room = {
        ...room,
        pins: room.pins.filter((pin: any) => pin.id !== data.id),
        revision: room.revision + 1,
      }
    } else if (pathname.endsWith('/pins/reorder')) {
      reordered.push(data.ids)
      const byId = new Map<number, any>(room.pins.map((pin: any) => [pin.id, pin]))
      const pins = (data.ids as number[]).map((id, position) => ({
        ...byId.get(id),
        position,
      }))
      room = { ...room, pins, revision: room.revision + 1 }
    } else {
      added.push(data)
      const pin = {
        id: ++nextPinId,
        target_type: data.target_type,
        message_id: data.message_id,
        path: data.path,
        kind: data.kind,
        sender: data.sender,
        media_id: data.media_id,
        line: data.line,
        end_line: data.end_line,
        title: data.title,
        position: room.pins.length,
        time: Date.now(),
      }
      room = { ...room, pins: [...room.pins, pin], revision: room.revision + 1 }
    }
    sortPins()
    return route.fulfill({ json: room })
  })

  await page.goto('/')
  const list = page.locator('.pinList')
  await expect(list).toBeVisible()
  await expect(page.locator('.pinTab')).toHaveCount(2)
  expect(await list.evaluate((el) => getComputedStyle(el).maxHeight)).toBe('282px')
  await expect(page.locator('.pinDrawer')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(page.locator('.pinDrawer')).toHaveCSS('border-top-width', '0px')
  await expect(page.locator('.pinDrawer')).toHaveCSS('overflow-x', 'visible')
  await expect(page.locator('.pinTab').nth(0)).toHaveCSS('height', '29px')
  await expect(page.locator('.pinTab').nth(0)).toHaveCSS('width', '74px')
  await expect(page.locator('.pinTab').nth(1)).toHaveCSS('width', '68px')
  await expect(page.locator('.pinTab').nth(1)).toHaveCSS('margin-top', '-1px')
  await expect(page.locator('.pinTab').nth(0)).toHaveCSS('color', 'rgb(33, 43, 48)')
  expect(
    await page
      .locator('.pinTab')
      .nth(0)
      .evaluate((el) => getComputedStyle(el).getPropertyValue('--pin-bg').trim()),
  ).toBe('#b8c6ce')
  expect(
    await page
      .locator('.pinTab')
      .nth(1)
      .evaluate((el) => getComputedStyle(el).getPropertyValue('--pin-bg').trim()),
  ).toBe('#4f4643')
  expect(
    await page.locator('.pinTabTitle').nth(0).evaluate((el) => getComputedStyle(el).textOverflow),
  ).toBe('clip')
  await expect(page.locator('.pinTab').nth(0).locator('.pinTabTitle')).toHaveText('旧消息内容')
  const firstTicket = page.locator('.pinTab').nth(0).locator('svg.pinTicket')
  await expect(firstTicket).toHaveCount(1)
  expect(await firstTicket.getAttribute('viewBox')).toBe('0 0 74 29')
  const firstTicketStroke = firstTicket.locator('path').nth(1)
  expect(await firstTicketStroke.getAttribute('d')).toContain('M 74 0.6')
  expect(await firstTicketStroke.getAttribute('d')).toContain('A 2.1 2.1 0 0 1')
  expect(await firstTicketStroke.getAttribute('d')).not.toContain('Z')
  expect(await firstTicketStroke.getAttribute('stroke-width')).toBe('1.15')
  await expect(page.getByRole('button', { name: '收起书签', exact: true })).toHaveCSS(
    'width',
    '46px',
  )
  await expect(page.getByRole('button', { name: '收起书签', exact: true })).toHaveCSS(
    'height',
    '23px',
  )
  await expect(page.getByRole('button', { name: '收起书签', exact: true })).toHaveCSS(
    'margin-top',
    '-1px',
  )
  await expect(page.locator('.pinTab').nth(0)).toHaveAttribute(
    'title',
    /^\[消息\] Codex #5/,
  )

  // 1) Click a bookmarked old message: fetch only the needed older page and open Reader.
  await page.locator('.pinTab').nth(0).click()
  const oldReader = page.locator('section.artifactPane.messageReader')
  await expect(oldReader).toBeVisible()
  await expect(oldReader).toContainText('旧消息内容：这是早于最近一页的历史消息。')
  const activeMessagePin = page.locator('.pinTab.active')
  await expect(activeMessagePin).toContainText('旧消息内容')
  await expect(activeMessagePin).toHaveCSS('width', '79px')
  await expect(activeMessagePin).toHaveCSS('color', 'rgb(36, 32, 24)')
  await expect(activeMessagePin).toHaveCSS('font-weight', '800')
  expect(await activeMessagePin.evaluate((el) => getComputedStyle(el).filter)).toContain(
    'drop-shadow',
  )
  expect(
    await activeMessagePin.evaluate((el) => getComputedStyle(el).getPropertyValue('--pin-bg').trim()),
  ).toBe('#fbde92')
  expect(await activeMessagePin.locator('svg.pinTicket').getAttribute('viewBox')).toBe('0 0 79 29')
  expect(
    await activeMessagePin.locator('svg.pinTicket path').nth(1).getAttribute('stroke-width'),
  ).toBe('1.4')

  // 2) Collapse the drawer, verify per-room memory across reload, then expand.
  await page.getByRole('button', { name: '收起书签', exact: true }).click()
  await expect(page.locator('.pinList')).toHaveCount(0)
  const expandedCapsule = page.getByRole('button', { name: '展开书签', exact: true })
  await expect(expandedCapsule).toBeVisible()
  await expect(expandedCapsule).toHaveCSS('width', '58px')
  await expect(expandedCapsule).toHaveCSS('height', '29px')
  await expect(expandedCapsule).toHaveCSS('color', 'rgb(251, 222, 146)')
  expect(await expandedCapsule.locator('svg.pinTicket').getAttribute('viewBox')).toBe('0 0 58 29')
  await page.reload()
  await expect(page.getByRole('button', { name: '展开书签', exact: true })).toBeVisible()
  await expect(page.locator('.pinList')).toHaveCount(0)
  await expect(page.locator('section.artifactPane.messageReader')).toContainText('旧消息内容')
  await page.getByRole('button', { name: '展开书签', exact: true }).click()
  await expect(page.locator('.pinList')).toBeVisible()

  // 3) Artifact pin in the viewer menu: Unpin first (remove), then Pin again (add).
  await page.locator('.pinTab').filter({ hasText: 'spec.md' }).click()
  const viewer = page.locator('section.artifactPane.artifactViewer')
  await expect(viewer).toBeVisible()
  await expect(viewer).toContainText('规格文档')
  await viewer.getByRole('button', { name: '更多操作', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: '取消 Pin', exact: true })).toBeVisible()
  await page.getByRole('menuitem', { name: '取消 Pin', exact: true }).click()
  await expect.poll(() => deleted.length).toBe(1)
  expect(deleted[0]).toEqual({ id: 106 })
  await expect(page.locator('.pinTab')).toHaveCount(1)
  await viewer.getByRole('button', { name: '更多操作', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Pin', exact: true }).click()
  await expect.poll(() => added.length).toBe(1)
  expect(added[0]).toMatchObject({
    target_type: 'artifact',
    path: '/work/spec.md',
    kind: 'doc',
    sender: 'codex',
    title: 'spec.md',
  })
  await expect(page.locator('.pinTab')).toHaveCount(2)
  await expect(page.locator('.pinTab.active')).toContainText('spec.md')

  // 4) Message pin in Reader menu: Pin, Unpin, then Pin again.
  await viewer.getByRole('button', { name: '关闭', exact: true }).click()
  const row = page.locator('article.line').filter({ hasText: '第一条长消息' }).last()
  await row.locator('.bubble').hover()
  await row.locator('.openReader').click()
  const reader = page.locator('section.artifactPane.messageReader')
  await expect(reader).toContainText('第一条长消息')
  await reader.getByRole('button', { name: '更多操作', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Pin', exact: true }).click()
  await expect.poll(() => added.length).toBe(2)
  expect(added[1]).toMatchObject({
    target_type: 'message',
    message_id: 41,
    kind: 'message',
  })
  expect(added[1].title).toContain('Codex #41')
  await expect(page.locator('.pinTab')).toHaveCount(3)
  await reader.getByRole('button', { name: '更多操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '取消 Pin', exact: true }).click()
  await expect.poll(() => deleted.length).toBe(2)
  await expect(page.locator('.pinTab')).toHaveCount(2)
  await reader.getByRole('button', { name: '更多操作', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Pin', exact: true }).click()
  await expect(page.locator('.pinTab')).toHaveCount(3)
  await reader.getByRole('button', { name: '关闭', exact: true }).click()

  // 5) Manage studio: double tabs, no old static title, Pin list drag reorder/remove/open.
  await page.getByRole('button', { name: '管理工作室', exact: true }).click()
  const dialog = page.locator('dialog[open]')
  await expect(dialog.getByRole('tab', { name: 'Agent 成员', exact: true })).toBeVisible()
  await expect(dialog.getByRole('tab', { name: /^Pin/ })).toBeVisible()
  await expect(dialog.getByText('Agent 书签')).toHaveCount(0)
  await expect(dialog.locator('.studioTabs')).toHaveCSS('gap', '0px')
  await expect(dialog.getByRole('tab', { name: 'Agent 成员', exact: true })).toHaveCSS(
    'background-color',
    'rgb(255, 255, 255)',
  )
  await dialog.getByRole('tab', { name: /^Pin/ }).click()
  const panel = dialog.getByRole('tabpanel')
  await expect(panel).toBeVisible()
  await expect(dialog.getByRole('tab', { name: /^Pin/ })).toHaveCSS(
    'background-color',
    'rgb(255, 255, 255)',
  )
  await expect(dialog.getByRole('tab', { name: 'Agent 成员', exact: true })).toHaveCSS(
    'background-color',
    'rgb(241, 239, 247)',
  )
  await expect(panel).toHaveCSS('border-top-left-radius', '0px')
  await expect(dialog.locator('.pinManager')).toHaveCSS('border-top-width', '0px')
  const rows = dialog.locator('.pinRow')
  await expect(rows).toHaveCount(3)
  await expect(dialog.getByRole('button', { name: '刷新列表', exact: true })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: /归档工作室/ })).toBeVisible()
  for (let i = 0; i < 3; i++) {
    await expect(rows.nth(i).locator('.pinRowTime')).toHaveText(
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/,
    )
    await expect(rows.nth(i).locator('.pinKindBadge')).toBeVisible()
  }
  const initialIds = await rows.evaluateAll((els) =>
    els.map((el) => el.getAttribute('data-pin-id')),
  )
  expect(initialIds).toHaveLength(3)
  const gripBox = (await rows.nth(0).locator('.pinGrip').boundingBox())!
  const lastBox = (await rows.nth(2).boundingBox())!
  await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(gripBox.x + gripBox.width / 2, lastBox.y + lastBox.height + 8, {
    steps: 10,
  })
  await page.mouse.up()
  await expect.poll(() => reordered.length).toBe(1)
  const expectedOrder = [initialIds[1], initialIds[2], initialIds[0]]
  expect(reordered[0].map(String)).toEqual(expectedOrder)
  await expect
    .poll(() => rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-pin-id'))))
    .toEqual(expectedOrder)

  await dialog.locator(`.pinRow[data-pin-id="${initialIds[0]}"] .pinRemoveBtn`).click()
  await expect.poll(() => deleted.length).toBe(3)
  await expect(rows).toHaveCount(2)
  await dialog.locator(`.pinRow[data-pin-id="${initialIds[1]}"] .pinRowTitle`).click()
  await expect(dialog).toHaveCount(0)
  const openViewer = page.locator('section.artifactPane.artifactViewer')
  await expect(openViewer).toBeVisible()
  await expect(openViewer).toContainText('规格文档')
})

test('窄屏英文界面滚动时书签保持可见，确认清空后迟到的附件不会恢复', async ({ browser }) => {
  const page = await browser.newPage({
    locale: 'en-US', isMobile: true, hasTouch: true, viewport: { width: 320, height: 640 },
  })
  try {
    const room = {
      id: 'narrow', name: 'Mobile', revision: 1, archived: false,
      members: { codex: { id: 'c', project: 'Demo', title: 'Demo' } },
      pins: Array.from({ length: 6 }, (_, i) => ({
        id: i + 1, message_id: i + 1, target_type: 'message', kind: 'message', title: 'Note ' + i,
      })),
    }
    const messages = Array.from({ length: 18 }, (_, i) => ({
      id: i + 1, from: 'codex', to: 'user', status: 'posted', time: Date.now(),
      body: 'Message ' + (i + 1),
    }))
    await page.addInitScript(() => {
      localStorage.setItem('studiowire.backends', JSON.stringify([
        { id: 'local', name: 'Demo', url: location.origin, key: '' },
      ]))
      localStorage.setItem('studiowire.activeBackend', 'local')
    })
    await page.route('**/api/rooms', (route) => route.fulfill({ json: { rooms: [room] } }))
    await page.route('**/api/rooms/narrow/messages**', (route) => route.fulfill({ json: messages }))
    await page.goto('http://127.0.0.1:22307/')
    const tickets = page.locator('.pinList')
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(200)
    await expect(tickets).toBeInViewport({ ratio: 1 })
    const top = (await tickets.boundingBox())!.y
    const header = (await page.locator('.chat .title').boundingBox())!
    expect(top).toBeGreaterThanOrEqual(header.y + header.height)
    await page.evaluate(() => window.scrollTo(0, 0))
    await expect.poll(async () => (await tickets.boundingBox())!.y).toBe(top)
    await page.locator('.pinCollapseBtn').tap()
    await page.getByLabel('Message text').fill('Keep until confirmed')
    await page.locator('input[type=file]').first().setInputFiles({
      name: 'delayed.md', mimeType: 'text/markdown', buffer: Buffer.from('test'),
    })
    await expect(page.locator('.draftThumb')).toHaveCount(1)
    await page.waitForFunction(() => localStorage.getItem('studiowire.workspace.v1')?.includes('Keep until confirmed'))
    // Hold the real IndexedDB result until after Clear, simulating slow attachment storage.
    await page.addInitScript(() => {
      const get = IDBObjectStore.prototype.get
      IDBObjectStore.prototype.get = function (key) {
        const request = get.call(this, key)
        if (this.name === 'draftImages') {
          request.addEventListener('success', (event) => {
            event.stopImmediatePropagation()
            if (request.result?.length) document.body.dataset.held = 'yes'
            window.addEventListener('release-draft', () => request.onsuccess?.call(request, event), { once: true })
          })
        }
        return request
      }
    })
    await page.reload()
    await expect(page.locator('body')).toHaveAttribute('data-held', 'yes')
    await expect(page.locator('.pinCapsule')).toBeInViewport({ ratio: 1 })
    await page.getByRole('button', { name: 'Clear draft', exact: true }).tap()
    await expect(page.getByRole('alertdialog')).toBeInViewport({ ratio: 1 })
    const clear = page.getByRole('button', { name: 'Clear', exact: true })
    await expect(clear).toBeInViewport({ ratio: 1 })
    await clear.tap()
    await page.evaluate(() => window.dispatchEvent(new Event('release-draft')))
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await expect(page.locator('.draftThumb')).toHaveCount(0)
    await expect(page.getByLabel('Message text')).toHaveText('')
    await expect(page.locator('.clearDraftBtn')).toHaveCount(0)
  } finally {
    await page.close()
  }
})

test('切房与刷新恢复草稿、附件、待发批注、右侧查看器/模式、筛选与滚动位置并一键清空', async ({
  page,
}) => {
  const now = Date.now()
  const roomA: any = {
    id: 'a',
    name: '工作室 A',
    archived: false,
    revision: 1,
    prompts: [],
    members: {
      codex: { id: 'ca', project: 'alpha', path: '/work/alpha', title: 'Codex A', state: 'idle' },
    },
  }
  const roomB: any = {
    id: 'b',
    name: '工作室 B',
    archived: false,
    revision: 1,
    prompts: [],
    members: {
      codex: { id: 'cb', project: 'beta', path: '/work/beta', title: 'Codex B', state: 'idle' },
    },
  }
  const messagesA = Array.from({ length: 31 }, (_, index) => ({
    id: index + 1,
    from: 'codex',
    to: 'user',
    body: `第 ${index + 1} 条消息：用于测试切房与刷新后的滚动位置恢复，请保持当前阅读位置。`,
    status: 'posted',
    time: now - (40 - index) * 1000,
  }))
  messagesA.push({
    id: 32,
    from: 'codex',
    to: 'user',
    body: '请检查 **草稿需求** 并查看 [指南](/work/guide.md)。',
    status: 'posted',
    time: now,
  })
  const messagesB = [
    {
      id: 1,
      from: 'codex',
      to: 'user',
      body: '工作室 B 的消息',
      status: 'posted',
      time: now - 5000,
    },
  ]
  const artifact = {
    path: '/work/guide.md',
    name: 'guide.md',
    kind: 'markdown',
    size: 80,
    mime: 'text/markdown',
    content: '# 指南\n\n这是 **源码模式** 的正文。\n',
    comments: [],
  }
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.addInitScript(() => {
    localStorage.setItem(
      'studiowire.backends',
      JSON.stringify([{ id: 'local', name: 'Mac Studio', url: location.origin, key: '' }]),
    )
    localStorage.setItem('studiowire.activeBackend', 'local')
  })
  await page.route('**/api/rooms', (route) =>
    route.fulfill({ json: { rooms: [roomA, roomB], sidecar: true, binary_upload: true } }),
  )
  await page.route('**/api/rooms/*/messages**', (route) => {
    const request = route.request()
    const pathname = new URL(request.url()).pathname
    if (request.method() === 'POST') {
      return route.fulfill({
        json: {
          id: 901,
          from: 'user',
          to: 'all',
          body: '待发送批注',
          status: 'accepted',
          time: Date.now(),
        },
      })
    }
    return route.fulfill({
      json: pathname.includes('/rooms/a/') ? messagesA : messagesB,
    })
  })
  await page.route('**/api/rooms/a/artifact**', (route) => route.fulfill({ json: artifact }))
  await page.route('**/api/rooms/a/comments', (route) => {
    const data = route.request().postDataJSON() as any
    return route.fulfill({
      json: {
        id: 1001,
        message_id: data.message_id,
        from: 'user',
        start: data.start,
        end: data.end,
        quote: data.quote,
        line: 1,
        last_line: 1,
        text: data.text,
        time: Date.now(),
      },
    })
  })

  await page.goto('/')
  await expect(page.getByRole('heading', { name: '工作室 A' })).toBeVisible()
  const richRow = page.locator('article.line').filter({ hasText: '草稿需求' }).last()
  await richRow.locator('.bubble').dblclick()
  const reader = page.locator('section.artifactPane.messageReader')
  await expect(reader).toBeVisible()

  // Queue an unsent comment in Reader.
  const span = reader.locator('strong [data-source]').first()
  await span.evaluate((el) => {
    const range = document.createRange()
    range.selectNodeContents(el.firstChild!)
    const selection = getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })
  const pop = reader.locator('.notePopover')
  await expect(pop.getByRole('button', { name: '评论', exact: true })).toBeVisible()
  await pop.getByRole('button', { name: '评论', exact: true }).click()
  await reader.getByLabel('输入评论').fill('待发送批注保留')
  await reader.getByLabel('输入评论').press('Enter')
  await expect(reader.getByLabel('输入评论')).toHaveCount(0)
  await expect(page.locator('.draftNote')).toContainText('1 条评论')

  // Push the linked Markdown artifact above the message reader and persist source mode.
  await reader.getByRole('link', { name: '指南', exact: true }).click()
  const viewer = page.locator('section.artifactPane.artifactViewer')
  await expect(viewer).toBeVisible()
  await expect(viewer).toContainText('这是')
  await viewer.getByRole('button', { name: '更多操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '查看源码', exact: true }).click()
  await viewer.getByRole('button', { name: '更多操作', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: '查看预览', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')

  // Filter, mentions, multi-line text, and a pending attachment.
  await page.locator('.filterBtn').click()
  await page.getByRole('menuitemradio', { name: /我参与/ }).click()
  await expect(page.locator('.filterBtn')).toHaveClass(/active/)
  const input = page.getByLabel('消息正文')
  await page.locator('.statusOrb[data-agent="codex"]').click()
  await expect(input.locator('.mentionToken[data-mention="codex"]')).toHaveText('@Codex')
  await page.keyboard.type('第一行草稿')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('第二行保留')
  await page.getByLabel('选择附件文件').setInputFiles({
    name: 'draft-notes.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# 草稿附件'),
  })
  await expect(page.locator('.draftImages .draftThumb')).toHaveCount(1)
  await expect(page.locator('.draftThumb')).toContainText('MD')

  // Scroll the timeline away from the bottom and let persistence settle.
  const feed = page.locator('.feed')
  await expect(feed).toContainText('第 1 条消息')
  const savedScroll = await feed.evaluate((el) => {
    const max = el.scrollHeight - el.clientHeight
    const target = Math.max(24, Math.floor(max * 0.4))
    el.scrollTop = target
    el.dispatchEvent(new Event('scroll'))
    return el.scrollTop
  })
  expect(savedScroll).toBeGreaterThan(24)
  await page.waitForTimeout(450)

  const assertRestored = async (label: string) => {
    const restoredViewer = page.locator('section.artifactPane.artifactViewer')
    await expect(restoredViewer, label).toBeVisible()
    await expect(restoredViewer, label).toContainText('这是')
    await restoredViewer.getByRole('button', { name: '更多操作', exact: true }).click()
    await expect(page.getByRole('menuitem', { name: '查看预览', exact: true }), label).toBeVisible()
    await page.keyboard.press('Escape')
    const restoredInput = page.getByLabel('消息正文')
    await expect(restoredInput.locator('.mentionToken[data-mention="codex"]')).toHaveText('@Codex')
    const text = (await restoredInput.innerText()).replace(/\u00a0/g, ' ')
    expect(text, label).toContain('第一行草稿\n第二行保留')
    await expect(page.locator('.draftImages .draftThumb')).toHaveCount(1)
    await expect(page.locator('.draftThumb')).toContainText('MD')
    await expect(page.locator('.draftNote')).toContainText('1 条评论')
    await expect(page.locator('.filterBtn')).toHaveClass(/active/)
    await expect(page.locator('.feed')).toContainText('第 1 条消息')
    await expect
      .poll(async () => Math.abs((await page.locator('.feed').evaluate((el) => el.scrollTop)) - savedScroll), {
        timeout: 5000,
      })
      .toBeLessThanOrEqual(12)
  }

  // Switch room and back.
  // Leave immediately, before the 250 ms debounced draft write.
  await input.press('End')
  await page.keyboard.insertText('立即切房')
  await page.locator('aside .room').filter({ hasText: '工作室 B' }).click()
  await expect(page.getByRole('heading', { name: '工作室 B' })).toBeVisible()
  await page.locator('aside .room').filter({ hasText: '工作室 A' }).click()
  await expect(page.getByRole('heading', { name: '工作室 A' })).toBeVisible()
  await assertRestored('switch-room')
  await expect(input).toContainText('立即切房')

  // Full page reload.
  await page.reload()
  await expect(page.getByRole('heading', { name: '工作室 A' })).toBeVisible()
  await assertRestored('reload')

  // Clear draft button opens a confirmation popover; only clicking Clear performs the clear.
  const cleared = page.getByLabel('消息正文')
  const erase = page.getByRole('button', { name: '清空草稿', exact: true })
  await erase.click()
  const confirm = page.locator('.clearDraftPopover')
  await expect(confirm).toBeVisible()
  await expect(confirm).toContainText('清空当前草稿？')
  await expect(cleared.locator('.mentionToken')).toHaveText('@Codex')
  await expect(page.locator('.draftImages .draftThumb')).toHaveCount(1)
  await expect(page.locator('.draftNote')).toContainText('1 条评论')
  await confirm.getByRole('button', { name: '取消', exact: true }).click()
  await expect(confirm).toHaveCount(0)
  await expect(cleared.locator('.mentionToken')).toHaveText('@Codex')
  await erase.click()
  await expect(confirm).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(confirm).toHaveCount(0)
  await expect(cleared.locator('.mentionToken')).toHaveText('@Codex')
  await erase.click()
  await expect(confirm).toBeVisible()
  await page.locator('.composer').click({ position: { x: 5, y: 5 } })
  await expect(confirm).toHaveCount(0)
  await expect(cleared.locator('.mentionToken')).toHaveText('@Codex')
  await erase.click()
  await expect(confirm).toBeVisible()
  await confirm.getByRole('button', { name: '清空', exact: true }).click()
  await expect(confirm).toHaveCount(0)
  await expect(cleared.locator('.mentionToken')).toHaveCount(0)
  expect((await cleared.innerText()).trim()).toBe('')
  await expect(page.locator('.draftImages .draftThumb')).toHaveCount(0)
  await expect(page.locator('.draftNote')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '清空草稿', exact: true })).toHaveCount(0)
  await page.waitForTimeout(350)
  await page.reload()
  await expect(page.getByRole('heading', { name: '工作室 A' })).toBeVisible()
  await expect(page.getByLabel('消息正文').locator('.mentionToken')).toHaveCount(0)
  expect((await page.getByLabel('消息正文').innerText()).trim()).toBe('')
  await expect(page.locator('.draftImages .draftThumb')).toHaveCount(0)
  await expect(page.locator('.draftNote')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '清空草稿', exact: true })).toHaveCount(0)
})

test('真实 Hub + Node SQLite 全链路 Pin 持久化、重排与移除', async ({ browser }) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'sw-pin-e2e-')))
  const docPath = join(dir, 'architecture-notes.md')
  const codePath = join(dir, 'worker.go')
  writeFileSync(docPath, '# 架构纪要\n\n这是真实后端读取的 **Markdown 文档**。\n')
  writeFileSync(codePath, 'package main\n\nfunc main() {\n\tprintln("ok")\n}\n')
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 840 } })
  let createdRoomId = ''
  let nodeBase = ''
  try {
    await page.goto('http://127.0.0.1:22310/')
    await page.getByLabel('登录邮箱').fill('demo@example.com')
    await page.getByLabel('一次性登录码').fill('fixture-pin-fullstack')
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await expect(page.getByLabel('消息正文')).toBeVisible()
    const { nodes } = await (await page.request.get('http://127.0.0.1:22310/hub/me')).json()
    nodeBase = `http://127.0.0.1:22310/hub/nodes/${nodes[0].id}/api`
    const catalog = await (await page.request.get(`${nodeBase}/sessions`)).json()
    const creatable = catalog.agents.find((a: any) => a.can_create && a.projects?.length)
    const createRes = await page.request.post(`${nodeBase}/rooms`, {
      headers: { 'X-StudioWire': '1' },
      data: {
        name: '全链路书签验收室',
        members: { [creatable.id]: { project_id: creatable.projects[0].id } },
      },
    })
    expect(createRes.status()).toBe(200)
    createdRoomId = (await createRes.json()).id
    await page.reload()
    await page.locator('aside .room').filter({ hasText: '全链路书签验收室' }).click()
    await expect(page.getByRole('heading', { name: '全链路书签验收室' })).toBeVisible()

    // Send a real message linking both a Markdown document and a Go source file.
    const input = page.getByLabel('消息正文')
    await input.fill(`请对照 [架构纪要.md](${docPath}) 与 [worker.go](${codePath}) 完成本轮评审。`)
    await input.press('Enter')
    const sentRow = page.locator('article.line').filter({ hasText: '完成本轮评审' }).last()
    await expect(sentRow).toBeVisible()

    // 1) Pin the message via Reader ⋯ menu -> persists to real SQLite room_pins via Hub WebSocket link!
    await expect(sentRow.locator('.openReader')).toBeAttached()
    await sentRow.locator('.bubble').hover()
    await sentRow.locator('.openReader').click()
    const reader = page.locator('section.artifactPane.messageReader')
    await expect(reader).toBeVisible()
    await reader.getByRole('button', { name: '更多操作', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Pin', exact: true }).click()
    await expect(page.locator('.pinTab')).toHaveCount(1)

    // 2) Open linked Markdown doc & Go code file, pin both -> 3 real SQLite pins in order [message, doc, code].
    await reader.getByRole('link', { name: '架构纪要.md', exact: true }).click()
    const viewer = page.locator('section.artifactPane.artifactViewer')
    await expect(viewer).toContainText('Markdown 文档')
    await viewer.getByRole('button', { name: '更多操作', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Pin', exact: true }).click()
    await expect(page.locator('.pinTab')).toHaveCount(2)

    await sentRow.getByRole('link', { name: 'worker.go', exact: true }).click()
    await expect(viewer).toContainText('package main')
    await viewer.getByRole('button', { name: '更多操作', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Pin', exact: true }).click()
    await expect(page.locator('.pinTab')).toHaveCount(3)

    // 3) Reload browser -> GET /api/rooms from SQLite restores all 3 pins in creation order AND reopens worker.go!
    await page.reload()
    await expect(page.getByRole('heading', { name: '全链路书签验收室' })).toBeVisible()
    await expect(page.locator('.pinTab')).toHaveCount(3)
    await expect(page.locator('.pinTab').nth(0)).toHaveAttribute('title', /^\[消息\]/)
    await expect(page.locator('.pinTab').nth(1)).toHaveAttribute('title', /^\[文档\] architecture-notes\.md/)
    await expect(page.locator('.pinTab').nth(2)).toHaveAttribute('title', /^\[代码\] worker\.go/)
    await expect(page.locator('section.artifactPane.artifactViewer')).toContainText('package main')
    await page.getByLabel('消息正文').fill('草稿保留并展示一键清空按钮')
    await expect(page.getByRole('button', { name: '清空草稿', exact: true })).toBeVisible()

    // 4) Open Manage Studio -> Pin (3) tab -> drag worker.go to top -> reload confirms SQLite persisted new order!
    await page.getByRole('button', { name: '管理工作室', exact: true }).click()
    const manage = page.locator('dialog[open]')
    await manage.getByRole('tab', { name: 'Pin (3)', exact: true }).click()
    const pinRows = manage.locator('.pinRow')
    await expect(pinRows).toHaveCount(3)
    const lastGrip = (await pinRows.nth(2).locator('.pinGrip').boundingBox())!
    const lastRowInitialBox = (await pinRows.nth(2).boundingBox())!
    const firstRowBox = (await pinRows.nth(0).boundingBox())!
    const dragStartX = lastGrip.x + lastGrip.width / 2
    const dragStartY = lastGrip.y + lastGrip.height / 2
    await page.mouse.move(dragStartX, dragStartY)
    await page.mouse.down()
    // Move halfway up first: verify the dragged Pin card physically follows the cursor 1:1 mid-drag!
    const midDeltaY = -58
    await page.mouse.move(dragStartX, dragStartY + midDeltaY, { steps: 6 })
    const midBox = (await manage.locator('.pinRow.dragging').boundingBox())!
    expect(Math.abs(midBox.y - lastRowInitialBox.y - midDeltaY)).toBeLessThanOrEqual(6)
    await page.mouse.move(dragStartX, firstRowBox.y - 6, { steps: 8 })
    await page.mouse.up()
    await expect(pinRows.nth(0)).toContainText('worker.go')
    await manage.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(page.locator('.pinTab').nth(0)).toContainText('worker.go')

    await page.reload()
    await expect(page.locator('.pinTab').nth(0)).toContainText('worker.go')

    // 5) Unpin worker.go from viewer ⋯ menu -> SQLite deletes it cleanly.
    await page.locator('.pinTab').nth(0).click()
    await page.locator('section.artifactPane.artifactViewer').getByRole('button', { name: '更多操作', exact: true }).click()
    await page.getByRole('menuitem', { name: '取消 Pin', exact: true }).click()
    await expect(page.locator('.pinTab')).toHaveCount(2)
  } finally {
    if (createdRoomId && nodeBase) {
      await page.request.post(`${nodeBase}/rooms/${createdRoomId}/archive`, {
        headers: { 'X-StudioWire': '1' },
        data: {},
      })
    }
    await page.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('桌面端 @ 提及按钮常驻，点击展开成员列表并插入 @Agent', async ({ page }) => {
  const room = {
    id: 'a',
    name: '桌面提及工作室',
    archived: false,
    revision: 1,
    last_incoming_id: 0,
    members: {
      codex: { id: 'ca', project: 'p', path: '/work/a', title: 'Codex', state: 'idle' },
      antigravity: { id: 'ag', project: 'p', path: '/work/a', title: 'Antigravity', state: 'idle' },
    },
  }
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.addInitScript(() => {
    localStorage.setItem(
      'studiowire.backends',
      JSON.stringify([{ id: 'local', name: 'Mac Studio', url: location.origin, key: '' }]),
    )
    localStorage.setItem('studiowire.activeBackend', 'local')
    localStorage.setItem('studiowire.rooms', JSON.stringify({ local: 'a' }))
  })
  await page.route('**/api/rooms', (route) =>
    route.fulfill({ json: { rooms: [room], sidecar: true, binary_upload: true } }),
  )
  await page.route('**/api/rooms/*/messages**', (route) => route.fulfill({ json: [] }))
  await page.goto('/')
  await expect(page.getByRole('heading', { name: room.name })).toBeVisible()
  const input = page.getByLabel('消息正文')
  const mention = page.getByRole('button', { name: '提及成员', exact: true })
  await expect(mention).toBeVisible()
  await expect(mention).toHaveAttribute('title', '提及成员')
  await expect(mention).toHaveAttribute('aria-expanded', 'false')
  const attach = page.getByRole('button', { name: '添加附件', exact: true })
  expect((await mention.boundingBox())!.x).toBeLessThan((await attach.boundingBox())!.x)

  await mention.click()
  await expect(mention).toHaveAttribute('aria-expanded', 'true')
  await expect(mention).toHaveCSS('background-color', 'rgb(234, 225, 255)')
  await expect(mention).toHaveCSS('color', 'rgb(36, 34, 44)')
  const list = page.getByRole('listbox', { name: '选择提及对象' })
  await expect(list).toBeVisible()
  await list.getByRole('option', { name: /Codex/ }).click()
  await expect(input.locator('.mentionToken[data-mention="codex"]')).toHaveText('@Codex')
  await expect(list).toHaveCount(0)
  await expect(mention).toHaveAttribute('aria-expanded', 'false')
})

test('桌面大屏侧边栏可收起展开并持久化，不显示跨工作室角标且不影响移动抽屉', async ({ page }) => {
  const now = Date.now()
  const roomA = {
    id: 'a',
    name: '桌面工作室 A',
    archived: false,
    revision: 1,
    last_incoming_id: 1,
    members: { codex: { id: 'ca', project: 'p', path: '/work/a', title: 'A', state: 'idle' } },
  }
  const roomB = {
    id: 'b',
    name: '工作中的工作室 B',
    archived: false,
    revision: 1,
    last_incoming_id: 5,
    members: { codex: { id: 'cb', project: 'p', path: '/work/b', title: 'B', state: 'working' } },
  }
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.addInitScript(() => {
    localStorage.setItem(
      'studiowire.backends',
      JSON.stringify([{ id: 'local', name: 'Mac Studio', url: location.origin, key: '' }]),
    )
    localStorage.setItem('studiowire.activeBackend', 'local')
    localStorage.setItem('studiowire.rooms', JSON.stringify({ local: 'a' }))
    localStorage.setItem('studiowire.seen', JSON.stringify({ local: { a: 1, b: 0 } }))
  })
  await page.route('**/api/rooms', (route) =>
    route.fulfill({ json: { rooms: [roomA, roomB], sidecar: true, binary_upload: true } }),
  )
  await page.route('**/api/rooms/*/messages**', (route) =>
    route.fulfill({
      json: [
        {
          id: 1,
          from: 'codex',
          to: 'user',
          body: '侧边栏收起测试消息',
          status: 'posted',
          time: now - 1000,
        },
      ],
    }),
  )
  await page.goto('/')
  await expect(page.getByRole('heading', { name: '桌面工作室 A' })).toBeVisible()
  const workingRow = page.locator('aside .room').filter({ hasText: roomB.name })
  await expect(workingRow.locator('.roomBadge[data-status="working"]')).toBeVisible()
  const beforeWidth = (await page.locator('main.chat').boundingBox())!.width
  const collapse = page.getByRole('button', { name: '收起侧边栏', exact: true })
  await expect(collapse).toBeVisible()
  await collapse.click()
  await expect(page.locator('.desk')).toHaveClass(/sidebarCollapsed/)
  await expect(page.locator('aside')).toBeHidden()
  const expand = page.getByRole('button', { name: '展开侧边栏', exact: true })
  await expect(expand).toBeVisible()
  await expect(expand.locator('.roomBadge')).toHaveCount(0)
  const collapsedWidth = (await page.locator('main.chat').boundingBox())!.width
  expect(collapsedWidth).toBeGreaterThan(beforeWidth + 150)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('studiowire.layout.v1') || '{}').sidebarCollapsed)).toBe(true)

  await page.reload()
  await expect(page.getByRole('heading', { name: '桌面工作室 A' })).toBeVisible()
  await expect(page.locator('.desk')).toHaveClass(/sidebarCollapsed/)
  await expect(page.locator('aside')).toBeHidden()
  const expandReloaded = page.getByRole('button', { name: '展开侧边栏', exact: true })
  await expect(expandReloaded).toBeVisible()
  await expect(expandReloaded.locator('.roomBadge')).toHaveCount(0)
  await page.setViewportSize({ width: 760, height: 740 })
  await expect(expandReloaded).toHaveCount(0)
  await page.locator('.studioMenu').click()
  await expect(page.locator('aside.open')).toBeVisible()
  await page.getByRole('button', { name: '收起工作室列表', exact: true }).click()
  await page.setViewportSize({ width: 761, height: 740 })
  await expect(expandReloaded).toBeVisible()
  await expandReloaded.click()
  await expect(page.locator('aside')).toBeVisible()
  await expect(page.locator('.desk')).not.toHaveClass(/sidebarCollapsed/)
  await expect(page.getByRole('button', { name: '收起侧边栏', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '展开侧边栏', exact: true })).toHaveCount(0)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('studiowire.layout.v1') || '{}').sidebarCollapsed)).toBe(false)

  // Mobile keeps the existing hamburger drawer behavior and never shows desktop collapse controls.
  await page.setViewportSize({ width: 390, height: 844 })
  const mobileMenu = page.getByRole('button', { name: '工作室菜单', exact: true })
  await expect(mobileMenu).toBeVisible()
  await expect(page.locator('.studioMenu .roomBadge')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '收起侧边栏', exact: true })).toBeHidden()
  await expect(page.getByRole('button', { name: '展开侧边栏', exact: true })).toHaveCount(0)
  await expect(page.locator('aside')).toBeHidden()
  await mobileMenu.click()
  await expect(page.locator('aside.open')).toBeVisible()
  await expect(workingRow.locator('.roomBadge[data-status="working"]')).toBeVisible()
  await page.getByRole('button', { name: '收起工作室列表', exact: true }).click()
  await expect(page.locator('aside.open')).toHaveCount(0)
})

test('HTML iframe 分屏支持拖拽调整两侧宽度、双击复位、键盘微调并按工作室与刷新持久化', async ({ page }) => {
  const now = Date.now()
  const roomA = {
    id: 'r1',
    name: '分屏工作室 A',
    archived: false,
    revision: 1,
    members: { codex: { id: 'c1', project: 'p', path: '/work/a', title: 'A', state: 'idle' } },
  }
  const roomB = {
    id: 'r2',
    name: '分屏工作室 B',
    archived: false,
    revision: 1,
    members: { codex: { id: 'c2', project: 'p', path: '/work/b', title: 'B', state: 'idle' } },
  }
  const messagesA = [
    {
      id: 1,
      from: 'codex',
      to: 'user',
      body: '请打开 [实时网页](/work/live.html) 查看。',
      status: 'posted',
      time: now - 1000,
    },
  ]
  const messagesB = [
    {
      id: 2,
      from: 'codex',
      to: 'user',
      body: '工作室 B 的消息',
      status: 'posted',
      time: now - 500,
    },
  ]
  await page.setViewportSize({ width: 1280, height: 840 })
  await page.addInitScript(() => {
    localStorage.setItem(
      'studiowire.backends',
      JSON.stringify([{ id: 'local', name: 'Mac Studio', url: location.origin, key: '' }]),
    )
    localStorage.setItem('studiowire.activeBackend', 'local')
  })
  await page.route('**/api/rooms', (route) =>
    route.fulfill({ json: { rooms: [roomA, roomB], sidecar: true, binary_upload: true } }),
  )
  await page.route('**/api/rooms/*/messages**', (route) => {
    const pathname = new URL(route.request().url()).pathname
    return route.fulfill({ json: pathname.includes('/rooms/r1/') ? messagesA : messagesB })
  })
  await page.route('**/api/rooms/r1/artifact**', (route) =>
    route.fulfill({
      json: {
        path: '/work/live.html',
        name: 'live.html',
        kind: 'html',
        size: 120,
        mime: 'text/html',
        content: '<!doctype html><html><body><h1 id="hello">实时网页 iframe</h1></body></html>',
        comments: [],
      },
    }),
  )
  await page.goto('/')
  await expect(page.getByRole('heading', { name: '分屏工作室 A' })).toBeVisible()
  const chatXBeforeOpen = (await page.locator('main.chat').boundingBox())!.x
  const expectStableSidebar = async () => {
    const sidebar = (await page.locator('aside').boundingBox())!
    const chat = (await page.locator('main.chat').boundingBox())!
    expect(sidebar.width).toBe(260)
    expect(chat.x - sidebar.x - sidebar.width).toBe(16)
    expect(chat.x).toBe(chatXBeforeOpen)
  }
  await expectStableSidebar()
  await page.locator('article.line.codex a.artifactLink').filter({ hasText: '实时网页' }).click()
  const viewer = page.locator('section.artifactPane.artifactViewer')
  await expect(viewer).toBeVisible()
  await expect(viewer.locator('iframe.artifactFrame')).toBeVisible()
  await expectStableSidebar()
  const resizer = page.locator('.splitResizer')
  await expect(resizer).toBeVisible()
  await expect(resizer).toHaveAttribute('aria-orientation', 'vertical')
  const chat = page.locator('main.chat')
  const usable = (await chat.boundingBox())!.width + (await viewer.boundingBox())!.width
  await expect(resizer).toHaveAttribute('aria-valuemin', String(Math.round((320 / usable) * 100)))
  await expect(resizer).toHaveAttribute('aria-valuemax', String(Math.round((1 - 340 / usable) * 100)))
  await expect(resizer).toHaveAttribute('aria-valuenow', '47')
  await expect(page.locator('.desk')).toHaveCSS('column-gap', '0px')
  await expect(page.locator('.splitResizerPill')).toHaveCSS('width', '4px')
  await expect(page.locator('.splitResizerPill')).toHaveCSS('height', '44px')

  const before = (await page.locator('main.chat').boundingBox())!.width
  const box = (await resizer.boundingBox())!
  expect(box.width).toBe(16)
  expect(box.height).toBe((await chat.boundingBox())!.height)
  const startX = box.x + box.width / 2
  const startY = box.y + box.height / 2
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX + 140, startY, { steps: 8 })
  await expect(page.locator('.desk')).toHaveClass(/isResizingSplit/)
  await expect(resizer).toHaveClass(/dragging/)
  await expect(viewer.locator('iframe.artifactFrame')).toHaveCSS('pointer-events', 'none')
  const midWidth = (await page.locator('main.chat').boundingBox())!.width
  expect(midWidth).toBeGreaterThan(before + 90)
  await page.mouse.up()
  await expect(page.locator('.desk')).not.toHaveClass(/isResizingSplit/)
  await expect(resizer).not.toHaveClass(/dragging/)
  let persistedRatio = 0
  await expect
    .poll(async () => {
      persistedRatio = await page.evaluate(
        () => JSON.parse(localStorage.getItem('studiowire.workspace.v1') || '{}')['local:r1']?.splitRatio,
      )
      return persistedRatio
    })
    .toBeGreaterThan(0.55)
  await expect(resizer).toHaveAttribute('aria-valuenow', String(Math.round(persistedRatio * 100)))

  // Double click resets to 0.47.
  await resizer.dblclick()
  await expect(resizer).toHaveAttribute('aria-valuenow', '47')
  await expect
    .poll(async () =>
      page.evaluate(
        () => JSON.parse(localStorage.getItem('studiowire.workspace.v1') || '{}')['local:r1']?.splitRatio,
      ),
    )
    .toBeCloseTo(0.47, 2)

  // Keyboard micro-adjust ±0.03 updates aria-valuenow and CSS ratio.
  await resizer.focus()
  await page.keyboard.press('ArrowRight')
  await expect(resizer).toHaveAttribute('aria-valuenow', '50')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  await expect(resizer).toHaveAttribute('aria-valuenow', '44')
  const keyboardWidth = (await page.locator('main.chat').boundingBox())!.width
  expect(keyboardWidth / usable).toBeCloseTo(0.44, 2)

  // Switch room and back: this room's width and open pane stack restore.
  await page.locator('aside .room').filter({ hasText: '分屏工作室 B' }).click()
  await expect(page.getByRole('heading', { name: '分屏工作室 B' })).toBeVisible()
  await expect(page.locator('.splitResizer')).toHaveCount(0)
  await page.locator('aside .room').filter({ hasText: '分屏工作室 A' }).click()
  await expect(page.locator('section.artifactPane.artifactViewer')).toBeVisible()
  await expect(page.locator('.splitResizer')).toHaveAttribute('aria-valuenow', '44')
  await expect
    .poll(async () => Math.abs((await page.locator('main.chat').boundingBox())!.width - keyboardWidth))
    .toBeLessThanOrEqual(3)

  // Full reload restores the saved ratio and open artifact pane.
  await page.reload()
  await expect(page.getByRole('heading', { name: '分屏工作室 A' })).toBeVisible()
  await expect(page.locator('section.artifactPane.artifactViewer')).toBeVisible()
  await expect(page.locator('.splitResizer')).toHaveAttribute('aria-valuenow', '44')
  await expect
    .poll(async () => Math.abs((await page.locator('main.chat').boundingBox())!.width - keyboardWidth))
    .toBeLessThanOrEqual(3)

  // Collapse and resize together. The visible width can be clamped after the sidebar is restored.
  // Chromium can round a fractional grid track by 1/64 of a CSS pixel.
  const expectMinimumPane = async () => {
    await expect(viewer).toBeVisible()
    await expect.poll(async () => (await viewer.boundingBox())!.width).toBeCloseTo(340, 1)
  }
  await page.getByRole('button', { name: '收起侧边栏' }).click()
  const grip = (await resizer.boundingBox())!
  await page.mouse.move(grip.x + 8, grip.y + 40)
  await page.mouse.down()
  await page.mouse.move(1200, grip.y + 40)
  await page.mouse.up()
  await expectMinimumPane()
  await page.reload()
  await expectMinimumPane()
  await page.getByRole('button', { name: '展开侧边栏' }).click()
  await page.setViewportSize({ width: 1100, height: 560 })
  await expectMinimumPane()
  await resizer.press('ArrowLeft')
  await expect.poll(async () => (await viewer.boundingBox())!.width).toBeGreaterThan(360)

  // Losing capture or unmounting the handle mid-drag must restore interaction with the iframe.
  const frame = page.locator('iframe.artifactFrame')
  for (const interruptedByResize of [false, true]) {
    const start = (await resizer.boundingBox())!
    await page.mouse.move(start.x + 8, start.y + 100)
    await page.mouse.down()
    await page.mouse.move(start.x - 32, start.y + 100)
    await expect(frame).toHaveCSS('pointer-events', 'none')
    if (interruptedByResize) {
      await page.setViewportSize({ width: 1099, height: 560 })
      await expect(resizer).toHaveCount(0)
    } else {
      await resizer.evaluate((el) => el.releasePointerCapture(1))
      await page.mouse.move(50, 300)
    }
    await page.mouse.up()
    await expect(page.locator('.desk')).not.toHaveClass(/isResizingSplit/)
    await expect(frame).toHaveCSS('pointer-events', 'auto')
  }
  // Opening and closing the split pane must not change the sidebar width or chat left edge.
  await page.setViewportSize({ width: 1280, height: 840 })
  await expect(viewer).toBeVisible()
  await expect(resizer).toBeVisible()
  await expectStableSidebar()
  await viewer.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(page.locator('section.artifactPane.artifactViewer')).toHaveCount(0)
  await expect(page.locator('aside')).toBeVisible()
  await expectStableSidebar()

  // At exactly 1100px the message reader must use the same desktop grid as the HTML viewer.
  await page.setViewportSize({ width: 1100, height: 560 })
  await expectStableSidebar()
  await page.locator('article.line.codex .bubble').first().dblclick({ position: { x: 18, y: 18 } })
  const reader = page.locator('section.artifactPane.messageReader')
  await expect(reader).toBeVisible()
  await expectStableSidebar()
  await reader.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(reader).toHaveCount(0)
  await expectStableSidebar()
})

test('工作室状态单图标优先级、侧栏角标不侵入左上角、旧 Hub 已读降级', async ({ page }) => {
  const idle = { id: 'c', title: '任务', project: '项目', path: '/work', state: 'idle' }
  const offline = { ...idle, id: 'a', state: 'error', state_detail: '未启动' }
  const work = { ...idle, state: 'working' }
  const fail = { ...offline, delivery_error: true, delivery_detail: '发送超时' }
  const prompt = {
    id: 'question',
    kind: 'async',
    blocking: false,
    questions: [{ title: '确认文案', custom: true }],
  }
  const make = (id: string, members: object) => ({
    id,
    name: id,
    archived: false,
    revision: 1,
    last_incoming_id: 9,
    last_seen_id: 0,
    members,
  })
  const rooms = [
    { ...make('current', { codex: work }), last_seen_id: 9 },
    { ...make('question', { codex: work, antigravity: fail }), prompts: [prompt] },
    make('delivery', { codex: work, antigravity: fail }),
    make('working', { codex: work, antigravity: offline }),
    make('error', { antigravity: offline }),
    make('unread', { codex: idle }),
    { ...make('read', { codex: idle }), last_seen_id: 9 },
    { ...make('archived', { codex: work }), archived: true, prompts: [prompt] },
  ]
  const seen: string[] = []
  await page.route('**/api/rooms', (r) => r.fulfill({ json: { rooms, sidecar: true } }))
  await page.route('**/messages*', (r) => r.fulfill({ json: [] }))
  await page.route('**/seen', (r) => {
    seen.push(r.request().url())
    return r.fulfill({ status: 404 })
  })
  await page.goto('/')
  await page.getByRole('button', { name: '添加并连接', exact: true }).click()
  const rows = page.locator('nav .room')
  const badge = (i: number) => rows.nth(i).locator('.roomBadge')
  for (const [i, kind] of [
    'working',
    'question',
    'delivery',
    'working',
    'error',
    'unread',
  ].entries()) {
    await expect(badge(i)).toHaveAttribute('data-status', kind)
  }
  await expect(badge(1)).toHaveAccessibleName('有问题待回答')
  await expect(badge(2)).toHaveAttribute('title', /发送超时/)
  await expect(badge(4)).toHaveAttribute('title', /未启动/)
  await expect(badge(6)).toHaveCount(0)
  await rows.nth(0).click()
  await expect(rows.nth(0)).toHaveClass(/active/)
  // Fixed 14px slots keep every status centered on the same vertical axis while the visible marks shrink.
  const shapeCenters: number[] = []
  for (const i of [0, 1, 5]) {
    const badgeBox = (await badge(i).boundingBox())!
    const shapeBox = (await badge(i).locator('.roomBadgeShape').boundingBox())!
    expect(badgeBox.width).toBeCloseTo(14, 1)
    expect(badgeBox.height).toBeCloseTo(14, 1)
    shapeCenters.push(shapeBox.x + shapeBox.width / 2)
  }
  expect(Math.max(...shapeCenters) - Math.min(...shapeCenters)).toBeLessThanOrEqual(1)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const workingBox = (await badge(3).locator('.roomBadgeShape').boundingBox())!
  expect(workingBox.width).toBeCloseTo(11, 1)
  expect(workingBox.height).toBeCloseTo(11, 1)
  await expect(badge(3).locator('.roomBadgeShape')).toHaveCSS('border-right-color', 'rgb(243, 223, 182)')
  await expect(badge(3).locator('.roomBadgeShape')).toHaveCSS('border-top-color', 'rgb(230, 126, 34)')
  await expect(badge(1).locator('.roomBadgeShape')).toHaveCSS('width', '13px')
  await expect(badge(5).locator('.roomBadgeShape')).toHaveCSS('width', '8px')
  await expect(badge(1)).toHaveCSS('font-size', '9.5px')
  await page.locator('nav .archive').click()
  await expect(rows.nth(7)).toBeVisible()
  await expect(badge(7)).toHaveCount(0)
  await expect(badge(0)).toHaveCSS('animation-name', 'none')
  await page.getByRole('button', { name: '收起侧边栏' }).click()
  await expect(page.locator('.sidebarExpandBtn')).toBeVisible()
  await expect(page.locator('.sidebarExpandBtn .roomBadge')).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 780 })
  await expect(page.locator('.studioMenu')).toBeVisible()
  await expect(page.locator('.studioMenu .roomBadge')).toHaveCount(0)
  await page.locator('.studioMenu').click()
  await rows.nth(1).click()
  await expect(page.locator('.studioMenu .roomBadge')).toHaveCount(0)
  await page.locator('.studioMenu').click()
  await rows.nth(5).click()
  await expect.poll(() => seen.filter((s) => s.endsWith('/unread/seen')).length).toBe(1)
  await page.locator('.studioMenu').click()
  await expect(badge(5)).toHaveCount(0)
  await rows.nth(5).click()
  await expect(page.locator('main.chat .error')).toHaveCount(0)
  expect(seen.filter((s) => s.endsWith('/unread/seen'))).toHaveLength(1)
})

test('自适应轮询用摘要，闲置放慢，后台停止，恢复与发信后加速', async ({ page }) => {
  const room = {
    id: 'r',
    name: '测试',
    archived: false,
    revision: 1,
    last_incoming_id: 0,
    last_seen_id: 0,
    members: { codex: { id: 'c', project: 'p', title: '标题', path: '/work', state: 'idle' } },
  }
  const requests: string[] = []
  await page.clock.install({ time: new Date('2026-12-28T10:00:00Z') })
  await page.clock.pauseAt(new Date('2026-12-28T10:01:00Z'))
  await page.addInitScript(() => {
    localStorage.setItem(
      'studiowire.backends',
      JSON.stringify([{ id: 'local', name: 'test', url: location.origin, key: '' }]),
    )
  })
  await page.route(/\/api\/rooms(?:\?.*)?$/, (r) => {
    const digest = room.members.codex.state === 'working' ? 'aa' : 'bb'
    const last = new URL(r.request().url()).searchParams.get('digest') || ''
    requests.push(last)
    return r.fulfill({
      json:
        last === digest ? { unchanged: true, digest } : { rooms: [room], sidecar: true, digest },
    })
  })
  await page.route('**/messages*', (r) =>
    r.fulfill({
      json:
        r.request().method() === 'GET'
          ? []
          : { id: 1, from: 'user', to: 'codex', body: '发送', status: 'accepted', time: 1 },
    }),
  )
  await page.goto('/')
  await expect(page.getByRole('heading', { name: '测试' })).toBeVisible()
  async function advance(ms: number, count: number) {
    await page.clock.runFor(ms)
    await expect.poll(() => requests.length).toBe(count)
    await page.waitForTimeout(40)
    expect(requests).toHaveLength(count)
  }
  await advance(4499, 1)
  await advance(1, 2)
  expect(requests).toEqual(['', 'bb'])
  await expect(page.getByRole('heading', { name: '测试' })).toBeVisible()
  room.members.codex.state = 'working'
  await advance(4500, 3)
  await advance(1499, 3)
  await advance(1, 4)
  expect(requests.at(-1)).toBe('aa')
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await advance(10000, 4)
  room.members.codex.state = 'idle'
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(() => requests.length).toBe(5)
  await expect(page.locator('.roomBadge')).toHaveCount(0)
  await page.getByLabel('消息正文').fill('发送')
  await page.getByLabel('消息正文').press('Enter')
  await expect.poll(() => requests.length).toBe(6)
  await advance(1500, 7)
  await advance(1500, 8)
  await advance(1500, 9)
  await advance(1500, 10)
  await advance(4499, 10)
  await advance(1, 11)
})

test('独立浏览器经 Hub 转发已读，空闲摘要短路且同一消息只上报一次', async ({ browser }) => {
  const root = 'http://127.0.0.1:22310'
  const a = await browser.newPage({ locale: 'zh-CN' })
  const b = await browser.newPage({ locale: 'zh-CN' })
  const headers = { 'X-StudioWire': '1' }
  let route = ''
  try {
    for (const [p, code] of [
      [a, 'fixture-seen-a'],
      [b, 'fixture-seen-b'],
    ] as const) {
      expect(
        (
          await p.request.post(root + '/hub/login', {
            headers,
            data: { email: 'demo@example.com', code },
          })
        ).ok(),
      ).toBe(true)
    }
    const { nodes } = await (await a.request.get(root + '/hub/me')).json()
    const base = root + '/hub/nodes/' + nodes[0].id + '/api/rooms'
    const home = (await (await a.request.get(base)).json()).rooms[0].id
    const result = await a.request.post(base, {
      headers,
      data: { name: '已读同步测试', members: { dsh: { project_id: nodes[0].name + '-proj-d' } } },
    })
    expect(result.status()).toBe(200)
    route = base + '/' + (await result.json()).id
    expect(
      (
        await a.request.post(route + '/messages', {
          headers,
          data: { to: 'dsh', key: 'seen-test', body: '[sim-preview:http://localhost:3010/]' },
        })
      ).ok(),
    ).toBe(true)
    await expect
      .poll(
        async () =>
          (await (await a.request.get(base)).json()).rooms.find((r: any) => route.endsWith(r.id))
            .last_incoming_id,
      )
      .toBeGreaterThan(0)
    const receipts: number[] = []
    a.on('request', (req) => {
      if (req.url() === route + '/seen') receipts.push(req.postDataJSON().id)
    })
    const row = (p: typeof a) => p.locator('aside .room').filter({ hasText: '已读同步测试' })
    for (const page of [a, b]) {
      await page.goto(root + '/?node=' + nodes[0].id + '&room=' + home)
      await expect(row(page).locator('.unreadDot')).toBeVisible()
    }
    const echo = b.waitForResponse(
      async (res) => res.url().startsWith(base + '?digest=') && (await res.json()).unchanged,
    )
    await row(a).click()
    await expect(row(a).locator('.unreadDot')).toHaveCount(0)
    await expect(row(b).locator('.unreadDot')).toHaveCount(0, { timeout: 7500 })
    const latest = (await (await b.request.get(base)).json()).rooms.find((r: any) =>
      route.endsWith(r.id),
    )
    expect(latest.last_seen_id).toBe(latest.last_incoming_id)
    await a.locator('aside .room').filter({ hasNotText: '已读同步测试' }).first().click()
    await row(a).click()
    const response = await echo
    expect(await response.json()).toEqual({
      unchanged: true,
      digest: new URL(response.url()).searchParams.get('digest'),
    })
    expect(receipts).toEqual([latest.last_incoming_id])
    await expect(row(b)).toBeVisible()
  } finally {
    if (route)
      for (const action of ['archive', 'delete'])
        await a.request.post(route + '/' + action, { headers, data: {} })
    await a.close()
    await b.close()
  }
})

test('同一浏览器的标签页同步阅读进度，各自保留当前工作室', async ({ page, context }) => {
  const rooms = ['计划', '讨论'].map((name, index) => ({
    name,
    id: 'r' + index,
    archived: false,
    revision: 1,
    last_incoming_id: index,
    last_seen_id: 0,
    members: {
      codex: { id: 'c' + index, project: 'demo', title: name, path: '/demo', state: 'idle' },
    },
  }))
  await context.route('**/api/rooms', (r) => r.fulfill({ json: { rooms, sidecar: true } }))
  await context.route('**/messages*', (r) => r.fulfill({ json: [] }))
  await context.route('**/seen', (r) => r.fulfill({ status: 404 }))
  await page.goto('/')
  await page.getByRole('button', { name: '添加并连接', exact: true }).click()
  await expect(page.locator('nav .unreadDot')).toHaveCount(1)
  const other = await context.newPage()
  try {
    await other.goto('/')
    await other.locator('nav .room').last().click()
    await expect(other.getByRole('heading', { name: '讨论' })).toBeVisible()
    await expect(page.locator('nav .unreadDot')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: '计划' })).toBeVisible()
  } finally {
    await other.close()
  }
})

test('PWA 主屏图标、manifest 与 iOS WebClip 元信息完整', async ({ page, request }) => {
  await page.goto('/')
  await expect(page.locator('link[rel="icon"][type="image/svg+xml"]')).toHaveAttribute(
    'href',
    './assets/studiowire.svg',
  )
  const pngIcon = page.locator('link[rel="icon"][type="image/png"]')
  await expect(pngIcon).toHaveAttribute('href', './assets/icon-192.png')
  await expect(pngIcon).toHaveAttribute('sizes', '192x192')
  const appleIcon = page.locator('link[rel="apple-touch-icon"]')
  await expect(appleIcon).toHaveAttribute('href', '/apple-touch-icon.png')
  await expect(appleIcon).toHaveAttribute('sizes', '180x180')
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest')
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#f7f5ed')
  for (const [name, content] of [
    ['mobile-web-app-capable', 'yes'],
    ['apple-mobile-web-app-capable', 'yes'],
    ['apple-mobile-web-app-status-bar-style', 'default'],
    ['apple-mobile-web-app-title', 'StudioWire'],
  ] as const) {
    await expect(page.locator(`meta[name="${name}"]`)).toHaveAttribute('content', content)
  }

  for (const [name, width, height] of [
    ['apple-touch-icon.png', 180, 180],
    ['icon-192.png', 192, 192],
    ['icon-512.png', 512, 512],
  ] as const) {
    const response = await request.get('/assets/' + name)
    expect(response.status(), name).toBe(200)
    expect(response.headers()['content-type'], name).toContain('image/png')
    const png = await response.body()
    expect(png.subarray(0, 8), name).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    )
    expect(png.readUInt32BE(16), name + ' width').toBe(width)
    expect(png.readUInt32BE(20), name + ' height').toBe(height)
    expect(png[24], name + ' bit depth').toBe(8)
    expect(png[25], name + ' RGB without alpha').toBe(2)
  }

  const manifestResponse = await request.get('/assets/manifest.webmanifest')
  expect(manifestResponse.status()).toBe(200)
  expect(await manifestResponse.json()).toEqual({
    name: 'StudioWire',
    short_name: 'StudioWire',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#f7f5ed',
    theme_color: '#f7f5ed',
    icons: [
      { src: '/assets/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/assets/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/assets/studiowire.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
    ],
  })
})

test('桌面端保留侧栏使用说明，手机抽屉隐藏使用说明', async ({ page }) => {
  const room = {
    id: 'a',
    name: '说明链接测试工作室',
    archived: false,
    revision: 1,
    last_incoming_id: 0,
    members: { codex: { id: 'ca', project: 'p', path: '/work/a', title: 'Codex', state: 'idle' } },
  }
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.addInitScript(() => {
    localStorage.setItem(
      'studiowire.backends',
      JSON.stringify([{ id: 'local', name: 'Mac Studio', url: location.origin, key: '' }]),
    )
    localStorage.setItem('studiowire.activeBackend', 'local')
    localStorage.setItem('studiowire.rooms', JSON.stringify({ local: 'a' }))
  })
  await page.route('**/api/rooms', (route) =>
    route.fulfill({ json: { rooms: [room], sidecar: true, binary_upload: true } }),
  )
  await page.route('**/api/rooms/*/messages**', (route) => route.fulfill({ json: [] }))
  await page.goto('/')
  await expect(page.getByRole('heading', { name: room.name })).toBeVisible()
  const docs = page.locator('aside .sideDocsLink')
  await expect(docs).toBeVisible()
  await expect(docs).toHaveAttribute('href', 'https://sophist.dev/docs/?lang=zh')
  await expect(docs).toContainText('使用说明')

  await page.setViewportSize({ width: 390, height: 844 })
  const mobileMenu = page.getByRole('button', { name: '工作室菜单', exact: true })
  await expect(mobileMenu).toBeVisible()
  await mobileMenu.click()
  await expect(page.locator('aside.open')).toBeVisible()
  await expect(page.locator('aside.open .sideFoot .status')).toBeVisible()
  await expect(docs).toBeHidden()
})

test('消息按实际排版超过五行默认收起，短消息不收起且可展开再收起', async ({ page }) => {
  const now = Date.now()
  const room = {
    id: 'r',
    name: '消息收起测试工作室',
    archived: false,
    revision: 1,
    last_incoming_id: 2,
    last_seen_id: 2,
    members: { codex: { id: 'c', project: 'p', path: '/work', title: 'Codex', state: 'idle' } },
  }
  const longBody = '这是一条超过五行但少于七百字的长消息，用来验证按实际排版行数默认收起。'.repeat(4)
  expect(longBody.length).toBeLessThan(700)
  expect(longBody).not.toContain('\n')
  const messages = [
    { id: 1, from: 'codex', to: 'user', body: '这是一条短消息。', status: 'posted', time: now - 2000 },
    { id: 2, from: 'codex', to: 'user', body: longBody, status: 'posted', time: now - 1000 },
  ]
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() => {
    localStorage.setItem(
      'studiowire.backends',
      JSON.stringify([{ id: 'local', name: 'Mac Studio', url: location.origin, key: '' }]),
    )
    localStorage.setItem('studiowire.activeBackend', 'local')
    localStorage.setItem('studiowire.rooms', JSON.stringify({ local: 'r' }))
  })
  await page.route('**/api/rooms', (route) =>
    route.fulfill({ json: { rooms: [room], sidecar: true, binary_upload: true } }),
  )
  await page.route('**/api/rooms/*/messages**', (route) => route.fulfill({ json: messages }))
  await page.goto('/')
  await expect(page.getByRole('heading', { name: room.name })).toBeVisible()
  const longArticle = page.locator('article.line').filter({ hasText: '这是一条超过五行' })
  const shortArticle = page.locator('article.line').filter({ hasText: '这是一条短消息。' })
  const longBodyEl = longArticle.locator('.markdown')
  await expect(longBodyEl).toHaveClass(/short/)
  await expect(longArticle.getByRole('button', { name: '展开全文', exact: true })).toBeVisible()
  await expect(shortArticle.locator('.markdown')).not.toHaveClass(/short/)
  await expect(shortArticle.locator('.more')).toHaveCount(0)

  const collapsed = await longBodyEl.evaluate((el) => ({
    client: el.clientHeight,
    scroll: el.scrollHeight,
    lineHeight: parseFloat(getComputedStyle(el).lineHeight),
  }))
  expect(collapsed.scroll).toBeGreaterThan(collapsed.client)
  expect(collapsed.client).toBeGreaterThan(collapsed.lineHeight * 4.4)
  expect(collapsed.client).toBeLessThanOrEqual(collapsed.lineHeight * 5 + 2)

  await longArticle.getByRole('button', { name: '展开全文', exact: true }).click()
  await expect(longBodyEl).not.toHaveClass(/short/)
  await expect(longArticle.getByRole('button', { name: '收起', exact: true })).toBeVisible()
  const expanded = await longBodyEl.evaluate((el) => ({
    client: el.clientHeight,
    scroll: el.scrollHeight,
    lineHeight: parseFloat(getComputedStyle(el).lineHeight),
  }))
  expect(expanded.scroll).toBeLessThanOrEqual(expanded.client + 1)
  expect(expanded.client).toBeGreaterThan(expanded.lineHeight * 5)

  await longArticle.getByRole('button', { name: '收起', exact: true }).click()
  await expect(longBodyEl).toHaveClass(/short/)
  await expect(longArticle.getByRole('button', { name: '展开全文', exact: true })).toBeVisible()
})

test('真实文字行测量：五短段落完整、六短段落按第五行底边裁剪、公式与内嵌图不误折且宽窄变化正常', async ({
  page,
}) => {
  const now = Date.now()
  const room = {
    id: 'r',
    name: '真实文字行测量工作室',
    archived: false,
    revision: 1,
    last_incoming_id: 5,
    last_seen_id: 5,
    members: { codex: { id: 'c', project: 'p', path: '/work', title: 'Codex', state: 'idle' } },
  }
  const tallPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAANwAAACWAQMAAACPV3TIAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAADUExURcSt/wd3Lm8AAAAHdElNRQfqDB0JLCrx02nwAAAAJXRFWHRkYXRlOmNyZWF0ZQAyMDI2LTEyLTI5VDA5OjQ0OjQyKzAwOjAwS4tZHwAAACV0RVh0ZGF0ZTptb2RpZnkAMjAyNi0xMi0yOVQwOTo0NDo0MiswMDowMDrW4aMAAAAodEVYdGRhdGU6dGltZXN0YW1wADIwMjYtMTItMjlUMDk6NDQ6NDIrMDA6MDBtw8B8AAAAG0lEQVRYw+3BAQ0AAADCoPdPbQ8HFAAAAMCzARD+AAF4sS3BAAAAAElFTkSuQmCC',
    'base64',
  )
  const responsiveBody = '响应式宽度变化测试内容。'.repeat(18)
  const messages = [
    { id: 1, from: 'codex', to: 'user', body: '甲一\n\n甲二\n\n甲三\n\n甲四\n\n甲五', status: 'posted', time: now - 5000 },
    { id: 2, from: 'codex', to: 'user', body: '乙一\n\n乙二\n\n乙三\n\n乙四\n\n乙五\n\n乙六', status: 'posted', time: now - 4000 },
    {
      id: 3,
      from: 'codex',
      to: 'user',
      body: '含公式 $x^2$ 的一行\n\n公式第二行\n\n公式第三行\n\n公式第四行\n\n公式第五行',
      status: 'posted',
      time: now - 3000,
    },
    { id: 4, from: 'codex', to: 'user', body: '丙一行说明\n\n![示意图](file:///tmp/tall-diagram.png)', status: 'posted', time: now - 2000 },
    { id: 5, from: 'codex', to: 'user', body: responsiveBody, status: 'posted', time: now - 1000 },
  ]
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() => {
    localStorage.setItem(
      'studiowire.backends',
      JSON.stringify([{ id: 'local', name: 'Mac Studio', url: location.origin, key: '' }]),
    )
    localStorage.setItem('studiowire.activeBackend', 'local')
    localStorage.setItem('studiowire.rooms', JSON.stringify({ local: 'r' }))
  })
  await page.route('**/api/rooms', (route) =>
    route.fulfill({ json: { rooms: [room], sidecar: true, binary_upload: true } }),
  )
  await page.route('**/api/rooms/*/messages**', (route) => route.fulfill({ json: messages }))
  await page.route('**/api/rooms/*/artifact**', (route) =>
    route.fulfill({ body: tallPng, contentType: 'image/png' }),
  )
  await page.goto('/')
  await expect(page.getByRole('heading', { name: room.name })).toBeVisible()
  const article = (prefix: string) => page.locator('article.line').filter({ hasText: prefix })

  // Five single-line paragraphs are five text lines: never collapsed on a narrow phone.
  const five = article('甲一')
  await expect(five.locator('p')).toHaveText(['甲一', '甲二', '甲三', '甲四', '甲五'])
  await expect(five.locator('.markdown')).not.toHaveClass(/short/)
  await expect(five.locator('.more')).toHaveCount(0)

  // Six single-line paragraphs: clip at the real bottom of the fifth rendered text line.
  const six = article('乙一')
  const sixBody = six.locator('.markdown')
  await expect(sixBody).toHaveClass(/short/)
  await expect(six.getByRole('button', { name: '展开全文', exact: true })).toBeVisible()
  const sixMetrics = () =>
    six.evaluate((root) => {
      const md = root.querySelector('.markdown')!
      const paragraphs = Array.from(md.querySelectorAll('p'))
      const rectOf = (el: Element) => {
        const range = document.createRange()
        range.selectNodeContents(el)
        return range.getBoundingClientRect()
      }
      const box = md.getBoundingClientRect()
      return {
        boxBottom: box.bottom,
        fifthBottom: rectOf(paragraphs[4]).bottom,
        sixthTop: rectOf(paragraphs[5]).top,
      }
    })
  const narrowSix = await sixMetrics()
  expect(narrowSix.fifthBottom).toBeLessThanOrEqual(narrowSix.boxBottom + 0.75)
  expect(narrowSix.sixthTop).toBeGreaterThanOrEqual(narrowSix.boxBottom - 0.5)

  // Inline KaTeX internals must not be counted as extra lines.
  const formula = article('含公式')
  await expect(formula.locator('.katex')).toHaveCount(1)
  await expect(formula.locator('.markdown')).not.toHaveClass(/short/)
  await expect(formula.locator('.more')).toHaveCount(0)

  // One text line plus a 150px-tall inline image is still one text line, not a long message.
  const image = article('丙一行说明')
  const inlineImage = image.locator('.artifactInlineImage img')
  await expect(inlineImage).toBeVisible()
  await expect
    .poll(async () => (await inlineImage.boundingBox())?.height ?? 0)
    .toBeGreaterThan(140)
  await expect(image.locator('.markdown')).not.toHaveClass(/short/)
  await expect(image.locator('.more')).toHaveCount(0)

  // Width changes from drag/split/viewport must re-measure: 6 lines at 390px, 2 lines at 1440px.
  const responsive = article('响应式宽度变化测试内容。')
  await expect(responsive.locator('.markdown')).toHaveClass(/short/)
  await expect(responsive.getByRole('button', { name: '展开全文', exact: true })).toBeVisible()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(responsive.locator('.markdown')).not.toHaveClass(/short/)
  await expect(responsive.locator('.more')).toHaveCount(0)
  await expect(sixBody).toHaveClass(/short/)
  const wideSix = await sixMetrics()
  expect(wideSix.fifthBottom).toBeLessThanOrEqual(wideSix.boxBottom + 0.75)
  expect(wideSix.sixthTop).toBeGreaterThanOrEqual(wideSix.boxBottom - 0.5)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(responsive.locator('.markdown')).toHaveClass(/short/)
  await expect(responsive.getByRole('button', { name: '展开全文', exact: true })).toBeVisible()
})

test('HTML 跨标签文字评论刷新原位恢复、两态高亮与宽屏飞书式评论栏双向联动', async ({
  page,
}) => {
  const now = Date.now()
  const room = {
    id: 'r',
    name: 'HTML 评论联动工作室',
    archived: false,
    revision: 1,
    last_incoming_id: 1,
    last_seen_id: 1,
    members: { codex: { id: 'c', project: 'p', path: '/work', title: 'Codex', state: 'idle' } },
  }
  const messages: any[] = [
    {
      id: 1,
      from: 'codex',
      to: 'user',
      body: '请查看 [演示页面](file:///tmp/demo.html) 的评论。',
      status: 'posted',
      time: now - 1000,
      comments: [],
    },
  ]
  const comments: any[] = []
  let nextCommentId = 1
  const html = `<!doctype html><html><head><style>
    body{font-family:system-ui,sans-serif;padding:18px;font-size:16px;line-height:1.75;color:#24222c}
    .gap{height:1000px}
    code{background:#eef0ff;padding:1px 4px;border-radius:4px}
  </style></head><body>
    <p id="top">顶部说明：跨节点 <code>inline code</code>
      与 <strong>加粗文字用于验证跨标签与空白归一化还原并会在较窄的预览区域里换到多行显示继续增加文字直到确定至少两行。</strong>
      结尾标记。</p>
    <div class="gap">中间留白</div>
    <p id="bottom">底部评论目标：刷新后仍能定位第二条评论。</p>
  </body></html>`
  await page.setViewportSize({ width: 1680, height: 1000 })
  await page.addInitScript(() => {
    localStorage.setItem(
      'studiowire.backends',
      JSON.stringify([{ id: 'local', name: 'Mac Studio', url: location.origin, key: '' }]),
    )
    localStorage.setItem('studiowire.activeBackend', 'local')
    localStorage.setItem('studiowire.rooms', JSON.stringify({ local: 'r' }))
  })
  await page.route('**/api/rooms', (route) =>
    route.fulfill({ json: { rooms: [room], sidecar: true, binary_upload: true } }),
  )
  await page.route('**/api/rooms/r/messages**', (route) => route.fulfill({ json: messages }))
  await page.route('**/api/rooms/r/artifact**', (route) =>
    route.fulfill({
      json: {
        path: '/tmp/demo.html',
        name: 'demo.html',
        kind: 'html',
        size: html.length,
        mime: 'text/html',
        content: html,
        comments,
      },
    }),
  )
  await page.route('**/api/rooms/r/comments**', (route) => {
    if (route.request().method() !== 'POST' || !route.request().url().endsWith('/comments'))
      return route.fulfill({ json: {} })
    const body = route.request().postDataJSON()
    const note = {
      id: nextCommentId++,
      message_id: body.message_id,
      from: 'user',
      start: 0,
      end: 0,
      quote: body.quote,
      line: 0,
      last_line: 0,
      text: body.text,
      time: now + noteId(),
      target_path: body.target_path,
      target_kind: body.target_kind,
      target_meta: body.target_meta,
    }
    comments.push(note)
    messages[0].comments = [...comments]
    return route.fulfill({ json: note })
  })
  function noteId() {
    return comments.length * 100
  }
  async function openWideViewer() {
    await expect(page.getByRole('heading', { name: room.name })).toBeVisible()
    await page.waitForTimeout(350)
    if ((await page.locator('iframe.artifactFrame').count()) === 0) {
      await page.locator('article.line .artifactLink').click()
    }
    await expect(page.locator('iframe.artifactFrame')).toBeVisible()
    if ((await page.locator('dialog.artifactViewer[open] iframe.artifactFrame').count()) === 0) {
      const expand = page.getByRole('button', { name: '弹窗展开', exact: true })
      if (await expand.count()) await expand.click()
    }
    await expect(page.locator('dialog.artifactViewer[open] iframe.artifactFrame')).toBeVisible()
    return page.frameLocator('iframe.artifactFrame')
  }
  async function activeContentFrame() {
    const handle = await page.locator('iframe.artifactFrame').last().elementHandle()
    return (await handle!.contentFrame())!
  }
  async function selectParagraph(_frame: ReturnType<typeof page.frameLocator>, selector: string) {
    const child = await activeContentFrame()
    await child.waitForSelector(selector)
    await child.evaluate((sel) => {
      const p = document.querySelector(sel)!
      p.scrollIntoView({ block: 'center' })
      const range = document.createRange()
      range.selectNodeContents(p)
      const selection = window.getSelection()!
      selection.removeAllRanges()
      selection.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
    }, selector)
    await expect(page.locator('.notePopover')).toBeVisible()
  }
  async function saveComment(frame: ReturnType<typeof page.frameLocator>, selector: string, text: string) {
    await selectParagraph(frame, selector)
    await page.locator('.notePopover').getByRole('button', { name: '评论', exact: true }).click()
    const draftCard = page.locator('.noteSidebar .noteDraftCard')
    await expect(draftCard).toBeVisible()
    const textarea = draftCard.getByLabel('输入评论')
    await expect(textarea).toBeFocused()
    await textarea.fill(text)
    await textarea.press('Enter')
    await expect(draftCard).toHaveCount(0)
  }

  await page.goto('/')
  let frame = await openWideViewer()
  // Save bottom first (id 1), then top (id 2); sidebar must still follow document order.
  await saveComment(frame, '#bottom', '底部评论卡片内容')
  await expect(page.locator('.noteSidebar')).toBeVisible()
  await saveComment(frame, '#top', '顶部评论卡片内容')
  const cards = page.locator('.noteSidebar .noteCard')
  await expect(cards).toHaveCount(2)
  await expect
    .poll(async () => (await cards.locator('blockquote').allTextContents()).map((s) => s.trim()))
    .toEqual([expect.stringContaining('顶部说明'), expect.stringContaining('底部评论目标')])
  let child = await activeContentFrame()
  const markInfo = () =>
    child.evaluate(() => {
      const marks = [...document.querySelectorAll<HTMLElement>('.sw-text-mark[data-note-id]')]
      return {
        count: marks.length,
        pins: document.querySelectorAll('.sw-pin').length,
        topRects: marks.filter((m) => m.dataset.noteId === '2').map((m) => m.getBoundingClientRect().toJSON()),
        background: marks[0] ? getComputedStyle(marks[0]).backgroundColor : '',
        border: marks[0] ? getComputedStyle(marks[0]).borderBottomColor : '',
        activeBackground: (() => {
          const active = document.querySelector<HTMLElement>('.sw-text-mark.active')
          return active ? getComputedStyle(active).backgroundColor : ''
        })(),
        activeId: document.querySelector<HTMLElement>('.sw-text-mark.active')?.dataset.noteId ?? '',
        scrollY: Math.round(window.scrollY),
      }
    })
  await expect.poll(async () => (await markInfo()).topRects?.length ?? 0).toBeGreaterThanOrEqual(2)
  let info = await markInfo()
  expect(info.pins).toBe(0)
  expect(info.background).toBe('rgba(0, 0, 0, 0)')
  expect(info.border).toBe('rgb(240, 192, 64)')

  // Clicking the highlighted text inside the iframe activates the linked card and turns the text yellow.
  const iframeBox = (await page.locator('iframe.artifactFrame').boundingBox())!
  const topRect = info.topRects[0]
  await page.mouse.click(iframeBox.x + topRect.x + topRect.width / 2, iframeBox.y + topRect.y + topRect.height / 2)
  await expect(cards.first()).toHaveClass(/active/)
  await expect(cards.first().locator('blockquote')).toContainText('顶部说明')
  await expect(cards.first()).toHaveCSS('border-top-color', 'rgb(245, 184, 0)')
  await expect.poll(async () => (await markInfo()).activeBackground).toBe('rgba(255, 220, 98, 0.52)')
  expect((await markInfo()).activeId).toBe('2')

  // Wheeling over the right comment rail forwards scroll to the HTML iframe (unified content-driven scroll) and reveals the bottom floating card.
  const sidebarBox = (await page.locator('.noteSidebar').boundingBox())!
  await page.mouse.move(sidebarBox.x + sidebarBox.width / 2, sidebarBox.y + sidebarBox.height / 2)
  await page.mouse.wheel(0, 900)
  await expect.poll(async () => (await markInfo()).scrollY).toBeGreaterThan(300)
  await cards.nth(1).click()
  await expect(cards.nth(1)).toHaveClass(/active/)
  await expect.poll(async () => (await markInfo()).activeId).toBe('1')
  await page.mouse.move(sidebarBox.x + sidebarBox.width / 2, sidebarBox.y + sidebarBox.height / 2)
  await page.mouse.wheel(0, -900)
  await expect.poll(async () => (await markInfo()).scrollY).toBeLessThan(200)
  await cards.first().click()
  await expect(cards.first()).toHaveClass(/active/)
  mkdirSync(join(process.cwd(), '..', '.tmp'), { recursive: true })
  await page.screenshot({ path: join(process.cwd(), '..', '.tmp', 'wide-html-comments-sidebar.png') })

  // Full page reload: comments are fetched from backend and restored by normalized cross-node Range lookup.
  await page.reload()
  frame = await openWideViewer()
  child = await activeContentFrame()
  await expect(page.locator('.noteSidebar .noteCard')).toHaveCount(2)
  await expect.poll(async () => (await markInfo()).count).toBeGreaterThanOrEqual(3)
  info = await markInfo()
  expect(info.pins).toBe(0)
  expect(info.topRects.length).toBeGreaterThanOrEqual(2)
  const frameWidth = await child.evaluate(() => window.innerWidth)
  for (const rect of info.topRects) {
    expect(rect.left).toBeGreaterThanOrEqual(0)
    expect(rect.right).toBeLessThanOrEqual(frameWidth)
    expect(rect.width).toBeGreaterThan(8)
  }
  expect(info.topRects[0].top).not.toBe(info.topRects[info.topRects.length - 1].top)
})

test('动态 Tab / Step 视图切换（innerHTML 替换与 display:none 隐藏）：切走零残影 + 右栏标记「当前视图未显示」+ 切回原位恢复与行内编辑防护', async ({
  page,
}) => {
  const now = Date.now()
  const room = {
    id: 'r-tabs',
    name: '动态步骤架构评审',
    archived: false,
    revision: 1,
    last_incoming_id: 1,
    last_seen_id: 1,
    members: { codex: { id: 'c', project: 'p', path: '/work', title: 'Codex', state: 'idle' } },
  }
  const messages: any[] = [
    {
      id: 1,
      from: 'codex',
      to: 'user',
      body: '请评审交互式架构页：[架构步骤演练](file:///tmp/steps-demo.html)',
      status: 'posted',
      time: now - 1000,
      comments: [],
    },
  ]
  const comments: any[] = []
  let nextCommentId = 1

  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>沙箱调度步骤演示</title><style>
    *{box-sizing:border-box}
    body{margin:0;padding:20px 22px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#faf9f5;color:#1f2430}
    .steps{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:16px}
    .step-btn{text-align:left;padding:13px 14px;border-radius:12px;border:1.5px solid #d5ded8;background:#f4f8f5;cursor:pointer}
    .step-btn.active{border:2px solid #1967d2;background:#eef6ff}
    .step-no{font-size:11px;font-weight:800;color:#0b7a5c;letter-spacing:.4px;margin-bottom:4px}
    .step-btn h4{margin:0 0 4px;font-size:15px}
    .step-btn p{margin:0;font-size:12.5px;color:#5f6775;line-height:1.45}
    .stage-card{display:grid;grid-template-columns:1.35fr 1fr;gap:18px;padding:20px;border-radius:14px;border:1.5px solid #d8e0da;background:#fff}
    .stage-main h2{margin:0 0 12px;font-size:19px;line-height:1.4;color:#0c3b2e}
    .stage-main p{margin:0 0 14px;font-size:14.5px;line-height:1.75;color:#2c3240}
    .callout{padding:11px 13px;border-radius:10px;background:#eaf6ef;color:#184e3b;font-size:13px;line-height:1.6}
    .spec-box{padding:14px 16px;border-radius:12px;border:1px solid #e6e8ee;background:#fcfcfd}
    .spec-box h5{margin:0 0 10px;font-size:13.5px}
    .spec-row{display:flex;justify-content:space-between;padding:7px 0;border-top:1px dashed #eceef2;font-size:12.5px}
    .subtabs{margin-top:16px;padding:16px 18px;border-radius:14px;border:1.5px solid #e2e0ea;background:#fff}
    .subtab-bar{display:flex;gap:8px;margin-bottom:12px}
    .subtab-btn{padding:6px 12px;border-radius:8px;border:1px solid #d0cde0;background:#f7f6fb;font-size:12.5px;font-weight:600;cursor:pointer}
    .subtab-btn.active{background:#24222c;color:#fff;border-color:#24222c}
    .subtab-panel.hidden-tab{display:none}
    .arch-box{padding:12px 14px;border-radius:10px;border:1.5px solid #cbd5e1;background:#f8fafc;font-size:13.5px;line-height:1.6}
  </style></head><body>
    <div class="steps">
      <button type="button" id="btn-step-1" class="step-btn" onclick="setStep(1)">
        <div class="step-no">STEP 01</div><h4>谁来接收消息？</h4><p>写入即返回，Worker 为 0 也能收</p>
      </button>
      <button type="button" id="btn-step-2" class="step-btn active" onclick="setStep(2)">
        <div class="step-no">STEP 02</div><h4>谁来唤醒干活？</h4><p>共享 Worker 短租抢单 + 退让</p>
      </button>
      <button type="button" id="btn-step-3" class="step-btn" onclick="setStep(3)">
        <div class="step-no">STEP 03</div><h4>何时分配沙箱？</h4><p>纯聊天零容器，工具才按需派发</p>
      </button>
    </div>
    <div id="step-stage" class="stage-card"></div>
    <div class="subtabs">
      <div class="subtab-bar">
        <button type="button" id="tab-btn-arch" class="subtab-btn active" onclick="setTab('arch')">租约拓扑视图 (display切换)</button>
        <button type="button" id="tab-btn-metrics" class="subtab-btn" onclick="setTab('metrics')">压测指标视图 (display:none)</button>
      </div>
      <div id="tab-panel-arch" class="subtab-panel">
        <div id="tab-arch-box" class="arch-box">租约心跳面板：无状态 Worker 每 3s 续租一次，超时自动释放归还队列。</div>
      </div>
      <div id="tab-panel-metrics" class="subtab-panel hidden-tab">
        <div id="tab-metrics-box" class="arch-box">压测吞吐面板：单机每秒处理 1800 次终态回执，同时保留 共享 Worker 短租抢单 对照词。</div>
      </div>
    </div>
    <script>
      var STEPS = {
        1: {
          title: 'Step 1 · 网关落库即返回 ACK，零活跃 Worker 也能可靠收信',
          desc: '入站请求先写入持久化事件表并推进房间游标，无需等待任何容器冷启动即可向客户端返回确认。',
          tip: '通俗理解：收信与干活彻底解耦，突发流量绝不丢消息。',
          rows: [['入站延迟', '< 12ms 落库即回'], ['容器依赖', '零容器可接单']]
        },
        2: {
          title: 'Step 2 · 共享 Worker 池短租抢单！遇到重活自动退让升级',
          desc: '空闲 Worker 通过乐观锁抢占待处理回合，持有 5 秒短租约执行轻量推理；若触发文件写入则平稳移交沙箱节点。',
          tip: '通俗理解：共享 Worker 短租抢单既省去冷启动，又保证同一会话严格串行不撞车。',
          rows: [['抢单租约', '5s 心跳自动续期'], ['并发隔离', '同会话单活串行']]
        },
        3: {
          title: 'Step 3 · 纯对话不分配沙箱！直接调模型或远端 HTTP',
          desc: 'Worker 先组装当前一代上下文，加上最多 500ms 预算的记忆召回，然后发给大模型接口，全部在服务端链路完成。',
          tip: '通俗理解：整个过程既不需要拉起 Docker 容器，也不会碰任何执行节点磁盘。',
          rows: [['沙箱分配', '完全不需要，不建容器'], ['本地工具怎么写', '随回执同事务一次写库']]
        }
      };
      function setStep(n) {
        [1, 2, 3].forEach(function (k) {
          document.getElementById('btn-step-' + k).classList.toggle('active', k === n);
        });
        var s = STEPS[n];
        var rowsHtml = s.rows.map(function (r) {
          return '<div class="spec-row"><span>' + r[0] + '</span><strong>' + r[1] + '</strong></div>';
        }).join('');
        document.getElementById('step-stage').innerHTML =
          '<div class="stage-main">' +
            '<h2 id="step-heading">' + s.title + '</h2>' +
            '<p id="step-desc">' + s.desc + '</p>' +
            '<div id="step-callout" class="callout">' + s.tip + '</div>' +
          '</div>' +
          '<div id="step-spec" class="spec-box"><h5>这一步的硬性保障</h5>' + rowsHtml + '</div>';
      }
      function setTab(name) {
        document.getElementById('tab-btn-arch').classList.toggle('active', name === 'arch');
        document.getElementById('tab-btn-metrics').classList.toggle('active', name === 'metrics');
        document.getElementById('tab-panel-arch').classList.toggle('hidden-tab', name !== 'arch');
        document.getElementById('tab-panel-metrics').classList.toggle('hidden-tab', name !== 'metrics');
      }
      setStep(2);
    </script>
  </body></html>`

  await page.setViewportSize({ width: 1680, height: 980 })
  await page.addInitScript(() => {
    localStorage.setItem(
      'studiowire.backends',
      JSON.stringify([{ id: 'local', name: 'Mac Studio', url: location.origin, key: '' }]),
    )
    localStorage.setItem('studiowire.activeBackend', 'local')
    localStorage.setItem('studiowire.rooms', JSON.stringify({ local: 'r-tabs' }))
  })
  await page.route('**/api/rooms', (route) =>
    route.fulfill({ json: { rooms: [room], sidecar: true, binary_upload: true } }),
  )
  await page.route('**/api/rooms/r-tabs/messages**', (route) => route.fulfill({ json: messages }))
  await page.route('**/api/rooms/r-tabs/artifact**', (route) =>
    route.fulfill({
      json: {
        path: '/tmp/steps-demo.html',
        name: 'steps-demo.html',
        kind: 'html',
        size: html.length,
        mime: 'text/html',
        content: html,
        comments,
      },
    }),
  )
  await page.route('**/api/rooms/r-tabs/comments/update', (route) => {
    const body = route.request().postDataJSON()
    const hit = comments.find((c) => c.id === body.id)
    if (hit) hit.text = body.text
    messages[0].comments = [...comments]
    return route.fulfill({ json: hit || {} })
  })
  await page.route('**/api/rooms/r-tabs/comments', (route) => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: {} })
    const body = route.request().postDataJSON()
    const note = {
      id: nextCommentId++,
      message_id: body.message_id,
      from: 'user',
      start: 0,
      end: 0,
      quote: body.quote,
      line: 0,
      last_line: 0,
      text: body.text,
      time: now + comments.length * 100,
      target_path: body.target_path,
      target_kind: body.target_kind,
      target_meta: body.target_meta,
    }
    comments.push(note)
    messages[0].comments = [...comments]
    return route.fulfill({ json: note })
  })

  await page.goto('/')
  await expect(page.getByRole('heading', { name: room.name })).toBeVisible()
  await page.locator('article.line .artifactLink').click()
  await expect(page.locator('iframe.artifactFrame')).toBeVisible()
  const expandBtn = page.getByRole('button', { name: '弹窗展开', exact: true })
  if (await expandBtn.count()) await expandBtn.click()
  const viewer = page.locator('dialog.artifactViewer[open]')
  await expect(viewer).toBeVisible()
  const frame = viewer.frameLocator('iframe.artifactFrame')
  await expect(frame.locator('#step-heading')).toContainText('Step 2')

  const activeContentFrame = async () => {
    const handle = await viewer.locator('iframe.artifactFrame').elementHandle()
    return (await handle!.contentFrame())!
  }

  // 1) Text comment on Step 2 via wide-screen inline draft card (no modal dialog blocking content).
  const child = await activeContentFrame()
  await child.evaluate(() => {
    const p = document.querySelector('#step-desc')!
    const textNode = p.firstChild!
    const raw = textNode.nodeValue || ''
    const phrase = '持有 5 秒短租约执行轻量推理'
    const start = raw.indexOf(phrase)
    const range = document.createRange()
    range.setStart(textNode, start)
    range.setEnd(textNode, start + phrase.length)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })
  await expect(viewer.locator('.notePopover')).toBeVisible()
  await viewer.locator('.notePopover').getByRole('button', { name: '评论', exact: true }).click()
  await expect(page.locator('dialog.noteList[open]')).toHaveCount(0)
  await expect(viewer.locator('.notePopover.writing')).toHaveCount(0)

  const sidebar = viewer.locator('.noteSidebar')
  await expect(sidebar).toBeVisible()
  const collapseBtn = sidebar.locator('.noteSidebarCollapse')
  // Collapse button (») is disabled while a draft is active so the draft cannot be stranded.
  await expect(collapseBtn).toBeDisabled()
  const draftArea = sidebar.locator('.noteDraftCard').getByLabel('输入评论')
  await expect(draftArea).toBeFocused()
  await draftArea.type('5 秒短租约在高负载下建议可配置')
  await draftArea.press('Shift+Enter')
  await draftArea.type('默认维持 5s 即可')
  await draftArea.press('Enter')
  await expect(sidebar.locator('.noteDraftCard')).toHaveCount(0)
  await expect(collapseBtn).toBeEnabled()

  // 2) Add two Region comments on Step 2:
  //    - Region #1 on #step-callout (inside JS innerHTML-swapped #step-stage)
  //    - Region #2 on #tab-arch-box (inside display:none-switched #tab-panel-arch)
  await viewer.getByRole('button', { name: '框选区域', exact: true }).click()
  await frame.locator('#step-callout').click()
  await viewer.locator('.notePopover').getByRole('button', { name: '评论', exact: true }).click()
  await expect(collapseBtn).toBeDisabled()
  await sidebar.locator('.noteDraftCard').getByLabel('输入评论').fill('这里的通俗解释框加个闪电小图标')
  await sidebar.locator('.noteDraftCard').getByLabel('输入评论').press('Enter')
  await expect(sidebar.locator('.noteDraftCard')).toHaveCount(0)

  await frame.locator('#tab-arch-box').click()
  await viewer.locator('.notePopover').getByRole('button', { name: '评论', exact: true }).click()
  await sidebar.locator('.noteDraftCard').getByLabel('输入评论').fill('心跳周期 3s 标注一下重试次数')
  await sidebar.locator('.noteDraftCard').getByLabel('输入评论').press('Enter')
  await expect(sidebar.locator('.noteDraftCard')).toHaveCount(0)
  await viewer.getByRole('button', { name: '框选区域', exact: true }).click()

  // Verify region numbering 1, 2 matches between canvas .sw-pin and right-rail .noteRegionBadge!
  await expect
    .poll(async () =>
      frame.locator('.sw-text-mark').evaluateAll((els) => ({
        rects: els.length,
        ids: [...new Set(els.map((el) => (el as HTMLElement).dataset.noteId))],
      })),
    )
    .toEqual({ rects: expect.any(Number), ids: ['1'] })
  expect(await frame.locator('.sw-text-mark[data-note-id="1"]').count()).toBeGreaterThanOrEqual(1)
  await expect(frame.locator('.sw-region-box')).toHaveCount(2)
  await expect(frame.locator('.sw-pin')).toHaveCount(2)
  await expect(frame.locator('.sw-pin').nth(0)).toHaveText('1')
  await expect(frame.locator('.sw-pin').nth(1)).toHaveText('2')
  const cards = sidebar.locator('.noteCard')
  await expect(cards).toHaveCount(3)
  await expect(sidebar.locator('.noteRegionBadge')).toHaveText(['1', '2'])
  await expect(sidebar.locator('.noteOffViewTag')).toHaveCount(0)

  // 3) Hovering pin #1 shows no quick capsule. Clicking it activates card #2; edit inline from the card's own action!
  await frame.locator('.sw-pin').first().hover()
  await page.waitForTimeout(160)
  await expect(page.locator('.commentQuickPill')).toHaveCount(0)
  await frame.locator('.sw-pin').first().click()
  await expect(cards.nth(1)).toHaveClass(/active/)
  await expect(cards.nth(1)).toContainText('这里的通俗解释框加个闪电小图标')
  await cards.nth(1).getByRole('button', { name: '编辑评论', exact: true }).click()
  await expect(collapseBtn).toBeDisabled()
  const editArea = cards.nth(1).getByLabel('输入评论')
  await expect(editArea).toBeFocused()
  await editArea.fill('这里的通俗解释框加个闪电小图标（已确认）')
  await editArea.press('Enter')
  await expect(editArea).toHaveCount(0)
  await expect(collapseBtn).toBeEnabled()
  await expect(sidebar).toContainText('这里的通俗解释框加个闪电小图标（已确认）')

  // Collapse and re-open right rail: it must NOT re-open inline editing!
  await collapseBtn.click()
  await expect(sidebar).toHaveCount(0)
  await viewer.getByRole('button', { name: '3 条评论', exact: true }).click()
  await expect(sidebar).toBeVisible()
  await expect(sidebar.getByLabel('输入评论')).toHaveCount(0)

  // Activate card #2 (region 1) for clear visual highlight and save QA screenshot #1 (Step 2 active).
  await cards.nth(1).click()
  await expect(cards.nth(1)).toHaveClass(/active/)
  await expect(frame.locator('.sw-region-box.active')).toHaveCount(1)
  const tmpOutDir = join(process.cwd(), '..', '.tmp')
  mkdirSync(tmpOutDir, { recursive: true })
  await page.screenshot({ path: join(tmpOutDir, 'qa-tab-step2-active.png') })

  // 4) Switch JS innerHTML panel from STEP 02 -> STEP 03 AND switch display:none subtab to metrics!
  await frame.locator('#btn-step-3').click()
  await expect(frame.locator('#step-heading')).toContainText('Step 3')
  await frame.locator('#tab-btn-metrics').click()
  await expect(frame.locator('#tab-metrics-box')).toBeVisible()

  // ZERO ghost .sw-text-mark, .sw-region-box, or .sw-pin on Step 3 canvas!
  await expect(frame.locator('.sw-text-mark')).toHaveCount(0)
  await expect(frame.locator('.sw-region-box')).toHaveCount(0)
  await expect(frame.locator('.sw-pin')).toHaveCount(0)

  // Right comment rail keeps all 3 comments listed and marks each with "当前视图未显示"!
  await expect(cards).toHaveCount(3)
  await expect(sidebar.locator('.noteOffViewTag')).toHaveCount(3)
  await expect(sidebar.locator('.noteOffViewTag').first()).toHaveText('当前视图未显示')
  await page.screenshot({ path: join(tmpOutDir, 'qa-tab-step3-hidden.png') })

  // 5) Switch back to STEP 02 and arch subtab -> all marks & pins automatically reappear and "当前视图未显示" clears!
  await frame.locator('#btn-step-2').click()
  await frame.locator('#tab-btn-arch').click()
  await expect(frame.locator('#step-heading')).toContainText('Step 2')
  await expect
    .poll(async () =>
      frame.locator('.sw-text-mark').evaluateAll((els) => [
        ...new Set(els.map((el) => (el as HTMLElement).dataset.noteId)),
      ]),
    )
    .toEqual(['1'])
  expect(await frame.locator('.sw-text-mark[data-note-id="1"]').count()).toBeGreaterThanOrEqual(1)
  await expect(frame.locator('.sw-region-box')).toHaveCount(2)
  await expect(frame.locator('.sw-pin')).toHaveCount(2)
  await expect(frame.locator('.sw-pin').nth(0)).toHaveText('1')
  await expect(frame.locator('.sw-pin').nth(1)).toHaveText('2')
  await expect(sidebar.locator('.noteOffViewTag')).toHaveCount(0)
})

test('评论栏布局与水平对齐：面板内无内框竖线贴边 + 超宽屏吸浏览器右边缘零挤压 + 卡片与锚点水平齐平联动滚动', async ({
  page,
}) => {
  const now = Date.now()
  const room = {
    id: 'r-rail',
    name: '电话线',
    archived: false,
    revision: 1,
    last_incoming_id: 1486,
    last_seen_id: 1486,
    members: {
      codex: { id: 'c', project: 'studiowire', path: '/work', title: 'Codex', state: 'idle' },
      antigravity: { id: 'a', project: 'studiowire', path: '/work', title: 'Antigravity', state: 'idle' },
    },
  }
  const introParagraphs = [
    '两个点都特别好，我分开跟你汇报：',
    '',
    '### 一、先聊你的思考题：为什么网页/图片有数字圆点，文档没有？要不要统一？',
    '1. 图片和 UI 框选是二维画布：没有“文字下划线”的概念，背景颜色又杂，如果不在框的左上角挂个圆点编号，很容易漏看，而且多条框选时也没法一眼跟列表对上号。',
    '2. 文档与消息正文是一维流式文字：行距很紧，如果每段文字批注旁边都挂一个实心数字圆球，圆球会直接挡住上一行或前一个字，因此飞书文档、Notion 的文字批注都只用下划线与选中黄底。',
    '3. 凡是划选文字的评论全部统一不显示数字圆点，平时只显示干净的浅色下划线，选中时变整块暖黄背景高亮；凡是框选视觉区域的评论统一保留小号精致数字圆点并与右侧卡片呼应。',
    '',
    '- 第一处结论：**「文字批注一律下划线无圆点、视觉框选保留编号并与右侧卡片呼应」**。',
    '- 第二处结论：**选完内容点「评论」再弹个悬浮窗挡在正文中间确实多此一举！**',
    '- 第三处结论：**宽屏下选中内容点评论后直接在右侧栏对应高度插入新草稿卡片**。',
    '',
    '### 二、宽屏下「发评论 / 编辑评论」也直接放进右侧栏',
    ...Array.from(
      { length: 28 },
      (_, idx) =>
        `- 补充段落 ${idx + 1}：正文上下滚动时右侧评论卡片同步保持水平悬浮跟随。`,
    ),
  ].join('\n')

  const targetQuote1 = '「文字批注一律下划线无圆点、视觉框选保留编号并与右侧卡片呼应」'
  const start1 = introParagraphs.indexOf(targetQuote1)
  const end1 = start1 + targetQuote1.length

  const targetQuote2 = '选完内容点「评论」再弹个悬浮窗挡在正文中间确实多此一举！'
  const start2 = introParagraphs.indexOf(targetQuote2)
  const end2 = start2 + targetQuote2.length

  const targetQuote3 = '宽屏下选中内容点评论后直接在右侧栏对应高度插入新草稿卡片'
  const start3 = introParagraphs.indexOf(targetQuote3)
  const end3 = start3 + targetQuote3.length

  const messageComments: any[] = [
    {
      id: 901,
      message_id: 1485,
      from: 'user',
      start: start1,
      end: end1,
      quote: targetQuote1,
      line: 10,
      last_line: 10,
      text: '非常合理，就按这个来统一',
      time: now - 200,
    },
    {
      id: 902,
      message_id: 1485,
      from: 'user',
      start: start2,
      end: end2,
      quote: targetQuote2,
      line: 13,
      last_line: 13,
      text: 'OK，直接放进右侧栏体验顺很多',
      time: now - 100,
    },
    {
      id: 903,
      message_id: 1485,
      from: 'user',
      start: start3,
      end: end3,
      quote: targetQuote3,
      line: 15,
      last_line: 15,
      text: '滚动以内容为主体，选中哪条哪条就浮动到水平位',
      time: now - 80,
    },
  ]

  const tallHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>长文档滚动对齐演示</title>
    <style>
      body { margin: 0; padding: 28px 32px 120px; font: 15px/1.8 system-ui, sans-serif; color: #1f1c2e; background: #fff; }
      .spacer-block { margin: 0 0 22px; padding: 14px 18px; border-radius: 10px; background: #f8f7fc; border: 1px solid #ece9f4; }
      #mid-anchor { margin: 24px 0; padding: 16px 18px; border-radius: 10px; background: #fffdf5; border: 1px solid #edd98a; }
    </style></head><body>
    ${Array.from({ length: 5 }, (_, i) => `<div class="spacer-block">前置说明区块 #${i + 1}：此段无任何评论，右侧对应区域应保持干净留白。</div>`).join('')}
    <p id="mid-anchor">核心结论：长网页滚动时右侧评论卡片应当与本段高亮文字始终处于同一水平高度。</p>
    ${Array.from({ length: 14 }, (_, i) => `<div class="spacer-block">后续延伸说明区块 #${i + 1}：提供充足的页面纵向滚动空间以测试同步滚动。</div>`).join('')}
  </body></html>`
  const htmlPhrase = '右侧评论卡片应当与本段高亮文字始终处于同一水平高度'
  const htmlComments: any[] = [
    {
      id: 910,
      message_id: 1486,
      from: 'user',
      start: 0,
      end: 0,
      quote: htmlPhrase,
      line: 0,
      last_line: 0,
      text: '确认网页 iframe 滚动时这里也严格水平跟随',
      time: now - 50,
      target_path: '/tmp/tall-align.html',
      target_kind: 'html',
      target_meta: JSON.stringify({ mode: 'text', selector: '#mid-anchor' }),
    },
  ]

  const messages: any[] = [
    {
      id: 1485,
      from: 'antigravity',
      to: 'user',
      body: introParagraphs,
      status: 'posted',
      time: now - 1000,
      comments: messageComments,
    },
    {
      id: 1486,
      from: 'antigravity',
      to: 'user',
      body: '长网页对齐样例：[tall-align.html](/tmp/tall-align.html)',
      status: 'posted',
      time: now - 500,
      comments: htmlComments,
    },
  ]

  await page.setViewportSize({ width: 1560, height: 940 })
  await page.addInitScript(() => {
    localStorage.setItem(
      'studiowire.backends',
      JSON.stringify([{ id: 'local', name: 'Mac Studio', url: location.origin, key: '' }]),
    )
    localStorage.setItem('studiowire.activeBackend', 'local')
    localStorage.setItem('studiowire.rooms', JSON.stringify({ local: 'r-rail' }))
    localStorage.setItem('studiowire.layout.v1', JSON.stringify({ sidebarCollapsed: true }))
  })
  await page.route(
    (url) => url.pathname === '/api/rooms',
    (route) => route.fulfill({ json: { rooms: [room], sidecar: true, binary_upload: true } }),
  )
  await page.route('**/api/rooms/r-rail/seen', (route) => route.fulfill({ json: { ok: true } }))
  await page.route('**/api/rooms/r-rail/comments', (route) => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: {} })
    const body = route.request().postDataJSON()
    const created = {
      id: 904,
      message_id: body.message_id,
      from: 'user',
      start: body.start,
      end: body.end,
      quote: body.quote,
      line: 36,
      last_line: 36,
      text: body.text,
      time: now,
    }
    messageComments.push(created)
    messages[0] = { ...messages[0], comments: [...messageComments] }
    return route.fulfill({ json: created })
  })
  await page.route('**/api/rooms/r-rail/messages**', (route) => route.fulfill({ json: messages }))
  await page.route('**/api/rooms/r-rail/artifact**', (route) =>
    route.fulfill({
      json: {
        path: '/tmp/tall-align.html',
        name: 'tall-align.html',
        kind: 'html',
        size: tallHtml.length,
        mime: 'text/html',
        content: tallHtml,
        comments: htmlComments,
      },
    }),
  )

  await page.goto('/')
  await expect(page.getByRole('heading', { name: room.name })).toBeVisible()

  // 1) 1560px (< 1820px): Open message #1485 in right split pane -> comment rail is flush inside pane with single 1px left border and NO inner rounded box!
  await page.locator('article.line').first().getByRole('button', { name: /3 条评论/ }).click()
  const pane = page.locator('section.artifactPane.messageReader')
  await expect(pane).toBeVisible()
  const sidebar = pane.locator('.noteSidebar')
  await expect(sidebar).toBeVisible()

  const paneLayout = await sidebar.evaluate((el) => {
    const cs = getComputedStyle(el)
    const sr = el.getBoundingClientRect()
    const pr = el.closest('section.artifactPane')!.getBoundingClientRect()
    return {
      borderTopWidth: cs.borderTopWidth,
      borderRightWidth: cs.borderRightWidth,
      borderBottomWidth: cs.borderBottomWidth,
      borderLeftWidth: cs.borderLeftWidth,
      borderTopLeftRadius: cs.borderTopLeftRadius,
      boxShadow: cs.boxShadow,
      rightGap: Math.abs(pr.right - sr.right),
      bottomGap: Math.abs(pr.bottom - sr.bottom),
    }
  })
  expect(paneLayout.borderTopWidth).toBe('0px')
  expect(paneLayout.borderRightWidth).toBe('0px')
  expect(paneLayout.borderBottomWidth).toBe('0px')
  expect(paneLayout.borderLeftWidth).toBe('1px')
  expect(paneLayout.borderTopLeftRadius).toBe('0px')
  expect(paneLayout.boxShadow).toBe('none')
  expect(paneLayout.rightGap).toBeLessThanOrEqual(3)
  expect(paneLayout.bottomGap).toBeLessThanOrEqual(3)

  // First comment is halfway down the message with no comments above -> card #1 must sit horizontally level with mark #901!
  await expect
    .poll(async () => {
      const markBox = await pane.locator('mark[data-notes~="901"]').first().boundingBox()
      const cardBox = await sidebar.locator('.noteCard').first().boundingBox()
      if (!markBox || !cardBox) return 999
      return Math.abs(cardBox.y - markBox.y)
    })
    .toBeLessThanOrEqual(8)

  // Verify scrollbars are hidden across studio message list (.feed), Reader (.readerScroll), comment list (.noteListItems), and HTML artifact iframe!
  const scrollbars = await page.evaluate(() => {
    const check = (sel: string) => {
      const el = document.querySelector<HTMLElement>(sel)!
      const cs = getComputedStyle(el)
      return {
        scrollbarWidth: cs.scrollbarWidth,
        gutterPx: el.offsetWidth - el.clientWidth,
      }
    }
    return {
      feed: check('.feed'),
      reader: check('.readerScroll'),
      notes: check('.noteSidebar .noteListItems'),
    }
  })
  expect(scrollbars.feed).toEqual({ scrollbarWidth: 'none', gutterPx: 0 })
  expect(scrollbars.reader).toEqual({ scrollbarWidth: 'none', gutterPx: 0 })
  expect(scrollbars.notes).toEqual({ scrollbarWidth: 'none', gutterPx: 0 })

  const mark901At1560 = (await pane.locator('mark[data-notes~="901"]').first().boundingBox())!
  expect(mark901At1560.y).toBeGreaterThan(280)

  // Verify Feishu active-pivot bidirectional floating on 3 nearby comments (901, 902, 903):
  // Before clicking Card #2 (902), Card #2 is pushed down below Card #1 (so card2.y > mark902.y + 18).
  const mark902Before = (await pane.locator('mark[data-notes~="902"]').first().boundingBox())!
  const card2Before = (await sidebar.locator('.noteCard').nth(1).boundingBox())!
  expect(card2Before.y - mark902Before.y).toBeGreaterThan(18)

  // Click Card #2 in the right rail: content scrollTop stays 0 (already visible), Card #2 floats UP to mark #902's exact horizontal level,
  // pushing Card #1 UPWARD above it without overlap and keeping Card #3 below it without overlap!
  await sidebar.locator('.noteCard').nth(1).click()
  await expect
    .poll(async () => {
      const m2 = await pane.locator('mark[data-notes~="902"]').first().boundingBox()
      const c2 = await sidebar.locator('.noteCard').nth(1).boundingBox()
      if (!m2 || !c2) return 999
      return Math.abs(c2.y - m2.y)
    })
    .toBeLessThanOrEqual(4)
  expect(await pane.locator('.readerScroll').evaluate((el) => el.scrollTop)).toBe(0)
  const c1AtPivot2 = (await sidebar.locator('.noteCard').nth(0).boundingBox())!
  const c2AtPivot2 = (await sidebar.locator('.noteCard').nth(1).boundingBox())!
  const c3AtPivot2 = (await sidebar.locator('.noteCard').nth(2).boundingBox())!
  expect(c1AtPivot2.y + c1AtPivot2.height).toBeLessThanOrEqual(c2AtPivot2.y - 8)
  expect(c3AtPivot2.y).toBeGreaterThanOrEqual(c2AtPivot2.y + c2AtPivot2.height + 8)

  // Click Card #3 in the right rail: Card #3 floats UP to mark #903's horizontal level, cascading BOTH Card #2 and Card #1 upward!
  await sidebar.locator('.noteCard').nth(2).click()
  await expect
    .poll(async () => {
      const m3 = await pane.locator('mark[data-notes~="903"]').first().boundingBox()
      const c3 = await sidebar.locator('.noteCard').nth(2).boundingBox()
      if (!m3 || !c3) return 999
      return Math.abs(c3.y - m3.y)
    })
    .toBeLessThanOrEqual(4)
  const c1AtPivot3 = (await sidebar.locator('.noteCard').nth(0).boundingBox())!
  const c2AtPivot3 = (await sidebar.locator('.noteCard').nth(1).boundingBox())!
  const c3AtPivot3 = (await sidebar.locator('.noteCard').nth(2).boundingBox())!
  expect(c2AtPivot3.y + c2AtPivot3.height).toBeLessThanOrEqual(c3AtPivot3.y - 8)
  expect(c1AtPivot3.y + c1AtPivot3.height).toBeLessThanOrEqual(c2AtPivot3.y - 8)
  expect(c1AtPivot3.y).toBeLessThan(c1AtPivot2.y)

  const tmpOutDir = join(process.cwd(), '..', '.tmp')
  mkdirSync(tmpOutDir, { recursive: true })
  await page.screenshot({ path: join(tmpOutDir, 'qa-rail-pivot3-pushed-up.png') })

  // Click Card #1 in the right rail: Card #1 floats DOWN back to mark #901's horizontal level, cascading Cards #2 and #3 downward!
  await sidebar.locator('.noteCard').nth(0).click()
  await expect
    .poll(async () => {
      const m1 = await pane.locator('mark[data-notes~="901"]').first().boundingBox()
      const c1 = await sidebar.locator('.noteCard').nth(0).boundingBox()
      if (!m1 || !c1) return 999
      return Math.abs(c1.y - m1.y)
    })
    .toBeLessThanOrEqual(4)
  await page.screenshot({ path: join(tmpOutDir, 'qa-rail-pane-flush-1560.png') })

  // 2) 2560x1080 ultra-wide screen: comment rail docks flush to browser right edge (right === 2560) with ZERO width squeeze or shift on content!
  await page.setViewportSize({ width: 2560, height: 1080 })
  await expect
    .poll(async () => {
      const box = await sidebar.boundingBox()
      return box ? Math.round(box.x + box.width) : 0
    })
    .toBe(2560)

  const paneWithSidebar = (await pane.boundingBox())!
  const chatWithSidebar = (await page.locator('main.chat').boundingBox())!
  const dockedBox = (await sidebar.boundingBox())!
  expect(Math.round(dockedBox.y)).toBe(0)
  expect(Math.round(dockedBox.height)).toBe(1080)

  // Horizontal alignment still holds in 2560px browser-right docked mode!
  await expect
    .poll(async () => {
      const markBox = await pane.locator('mark[data-notes~="901"]').first().boundingBox()
      const cardBox = await sidebar.locator('.noteCard').first().boundingBox()
      if (!markBox || !cardBox) return 999
      return Math.abs(cardBox.y - markBox.y)
    })
    .toBeLessThanOrEqual(8)

  await page.screenshot({ path: join(tmpOutDir, 'qa-rail-docked-2560.png') })

  // Collapse comment rail on 2560px -> content area must NOT shift or change width by even 1px!
  await sidebar.locator('.noteSidebarCollapse').click()
  await expect(sidebar).toHaveCount(0)
  const paneWithoutSidebar = (await pane.boundingBox())!
  const chatWithoutSidebar = (await page.locator('main.chat').boundingBox())!
  expect(Math.abs(paneWithSidebar.width - paneWithoutSidebar.width)).toBeLessThanOrEqual(1)
  expect(Math.abs(paneWithSidebar.x - paneWithoutSidebar.x)).toBeLessThanOrEqual(1)
  expect(Math.abs(chatWithSidebar.width - chatWithoutSidebar.width)).toBeLessThanOrEqual(1)

  // Re-open comment rail and wheel directly OVER the right comment rail -> content scrolls (rail has NO independent scroll)!
  await pane.getByRole('button', { name: '3 条评论', exact: true }).click()
  await expect(sidebar).toBeVisible()
  // Activate top comment #901 first (reproducing #1546: old top comment active before scrolling down to add a 4th comment!).
  await sidebar.locator('.noteCard').first().click()
  await expect(sidebar.locator('.noteCard').first()).toHaveClass(/active/)

  const dockedSideRect = (await sidebar.boundingBox())!
  await page.mouse.move(
    dockedSideRect.x + dockedSideRect.width / 2,
    dockedSideRect.y + dockedSideRect.height / 2,
  )
  await page.mouse.wheel(0, 260)
  await expect
    .poll(async () => pane.locator('.readerScroll').evaluate((el) => Math.round(el.scrollTop)))
    .toBeGreaterThanOrEqual(220)
  expect(
    await sidebar.locator('.noteListItems').evaluate((el) => ({
      overflow: getComputedStyle(el).overflow,
      scrollTop: el.scrollTop,
    })),
  ).toEqual({ overflow: 'hidden', scrollTop: 0 })

  // Select text near the bottom of the scrolled message and click "评论":
  // 1) Old top card #901 MUST lose .active immediately (only .noteDraftCard is .active);
  // 2) .noteDraftCard MUST appear visible inside .noteSidebar horizontally aligned with the selected text;
  // 3) Submitting the 4th comment MUST NOT scroll .readerScroll back to 0 (even after waiting 650ms for any smooth scroll),
  //    MUST NOT inject a search input in the inline sidebar, and MUST keep the new 4th card .active and aligned!
  const beforeDraftScrollTop = await pane
    .locator('.readerScroll')
    .evaluate((el) => Math.round(el.scrollTop))
  expect(beforeDraftScrollTop).toBeGreaterThanOrEqual(220)
  await pane.locator('.markdown').evaluate((rootEl) => {
    const items = [...rootEl.querySelectorAll('li')]
    const targetLi = items.find((li) => (li.textContent || '').includes('补充段落 18'))!
    const range = document.createRange()
    range.selectNodeContents(targetLi)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })
  await expect(pane.locator('.notePopover')).toBeVisible()
  await pane.locator('.notePopover').getByRole('button', { name: '评论', exact: true }).click()

  const draftCard = sidebar.locator('.noteDraftCard')
  await expect(draftCard).toBeVisible()
  await expect(sidebar.locator('.noteCard.active')).toHaveCount(1)
  await expect(draftCard).toHaveClass(/active/)
  const draftBox = (await draftCard.boundingBox())!
  const itemsBox = (await sidebar.locator('.noteListItems').boundingBox())!
  expect(draftBox.y).toBeGreaterThanOrEqual(itemsBox.y)
  expect(draftBox.y + draftBox.height).toBeLessThanOrEqual(itemsBox.y + itemsBox.height)

  await draftCard.getByLabel('输入评论').fill('底部新增第 4 条评论后页面绝不跳回顶部')
  await draftCard.getByLabel('输入评论').press('Enter')
  await expect(draftCard).toHaveCount(0)
  await expect(sidebar.locator('.noteCard')).toHaveCount(4)
  await expect(sidebar.locator('input')).toHaveCount(0)
  await page.waitForTimeout(650)
  const afterSaveScrollTop = await pane
    .locator('.readerScroll')
    .evaluate((el) => Math.round(el.scrollTop))
  expect(Math.abs(afterSaveScrollTop - beforeDraftScrollTop)).toBeLessThanOrEqual(2)
  await expect(sidebar.locator('.noteCard').nth(3)).toHaveClass(/active/)
  await expect
    .poll(async () => {
      const m4 = await pane.locator('mark[data-notes~="904"]').first().boundingBox()
      const c4 = await sidebar.locator('.noteCard').nth(3).boundingBox()
      if (!m4 || !c4) return 999
      return Math.abs(c4.y - m4.y)
    })
    .toBeLessThanOrEqual(6)

  // 3) 1960x980 (outer-margin utilization zone) + HTML iframe preview horizontal alignment & synced scroll!
  await page.setViewportSize({ width: 1960, height: 980 })
  await page.locator('article.line').nth(1).locator('.artifactLink').click()
  const htmlPane = page.locator('section.artifactPane.artifactViewer')
  await expect(htmlPane).toBeVisible()
  const htmlSidebar = htmlPane.locator('.noteSidebar')
  await expect(htmlSidebar).toBeVisible()
  const htmlFrame = htmlPane.frameLocator('iframe.artifactFrame')
  await expect(htmlFrame.locator('.sw-text-mark')).toHaveCount(1)

  const htmlPaneBox = (await htmlPane.boundingBox())!
  const htmlSideBox = (await htmlSidebar.boundingBox())!
  expect(Math.round(htmlSideBox.x + htmlSideBox.width)).toBe(1960)
  expect(htmlPaneBox.x + htmlPaneBox.width).toBeLessThanOrEqual(htmlSideBox.x - 10)

  const readHtmlAlignDelta = async () => {
    const iframeBox = await htmlPane.locator('iframe.artifactFrame').boundingBox()
    const markBox = await htmlFrame.locator('.sw-text-mark').first().boundingBox()
    const cardBox = await htmlSidebar.locator('.noteCard').first().boundingBox()
    if (!iframeBox || !markBox || !cardBox) return 999
    // Playwright frameLocator.boundingBox() returns page-viewport coordinates directly!
    return Math.abs(cardBox.y - markBox.y)
  }
  await expect.poll(readHtmlAlignDelta).toBeLessThanOrEqual(8)

  // Scroll inside the HTML iframe by 200px -> right-rail comment card glides up in horizontal lockstep!
  const frameHandle = await htmlPane.locator('iframe.artifactFrame').elementHandle()
  const childFrame = (await frameHandle!.contentFrame())!
  const iframeScrollbar = await childFrame.evaluate(() => ({
    htmlScrollbarWidth: getComputedStyle(document.documentElement).scrollbarWidth,
    bodyScrollbarWidth: getComputedStyle(document.body).scrollbarWidth,
    gutterPx: window.innerWidth - document.documentElement.clientWidth,
  }))
  expect(iframeScrollbar).toEqual({
    htmlScrollbarWidth: 'none',
    bodyScrollbarWidth: 'none',
    gutterPx: 0,
  })
  await childFrame.evaluate(() => {
    window.scrollTo(0, 200)
  })
  await expect.poll(readHtmlAlignDelta).toBeLessThanOrEqual(10)
  await page.screenshot({ path: join(tmpOutDir, 'qa-rail-html-scroll-1960.png') })
})

test('Markdown 标题内含行内 code 时保持正常块级流式折行，不被 .modal h3 flex 横向拆列', async ({ page }) => {
  const now = Date.now()
  const longIdentifier =
    'createCrossPlatformInteractiveSessionWorkspaceSnapshotSynchronizerWithRetryPolicyV2'
  const room = {
    id: 'r-md-h3',
    name: '架构评审',
    active: true,
    updated_at: now,
    members: {
      antigravity: { id: 'a', project: 'demo-app', path: '/work', title: 'Antigravity', state: 'idle' },
    },
  }
  const mdDoc = [
    '### Q9. 工具执行期间 Worker 会不会一直等待？后续阶段还会循环吗？预留的 `Waiting` 什么时候启用？（评论 #98、#99）',
    '- **循环路径**：多工具调用会连续执行 `plan -> dispatch`，直到返回最终结果或达到步数上限。',
    '- **等待边界**：',
    '  - 在 **人工确认（`Approval`）** 与 **异步子任务等待** 期间，Worker 立即释放；',
    '  - 底层状态机预留 `Park -> Waiting -> Signal` 唤醒机制。',
    '',
    '---',
    '',
    '## 第三部分：跨平台执行环境与两阶段交互命令',
    '',
    '### Q10. `exec_command` 适配不同操作系统（macOS/Windows）怎么处理？两阶段 `exec_command + write_stdin` 如何实现？（含评论 #109）',
    '- **两阶段长命令交互**：`exec_command` 超过 `yield_time_ms` 未退出时标记 `out.Active = true`，后续 `write_stdin` 凭 `Resume` 续接原会话。',
    '',
    `### Q11. 超长无空格标识符 \`${longIdentifier}\` 在窄屏标题中自动断行不溢出`,
    '- 示例目录 `/workspace/demo-app/docs/`（已在 `.gitignore` 中配置忽略）。',
  ].join('\n')

  const messages = [
    {
      id: 2001,
      from: 'antigravity',
      to: 'user',
      body: `已整理完成：\n- 架构讨论纪要：[architecture-notes.md](/tmp/architecture-notes.md)\n\n${mdDoc}`,
      status: 'posted',
      time: now - 200,
      comments: [],
    },
  ]

  await page.setViewportSize({ width: 1560, height: 960 })
  await page.addInitScript(() => {
    localStorage.setItem(
      'studiowire.backends',
      JSON.stringify([{ id: 'local', name: 'local-node', url: location.origin, key: '' }]),
    )
    localStorage.setItem('studiowire.activeBackend', 'local')
    localStorage.setItem('studiowire.rooms', JSON.stringify({ local: 'r-md-h3' }))
  })
  await page.route(
    (url) => url.pathname === '/api/rooms',
    (route) => route.fulfill({ json: { rooms: [room], sidecar: true, binary_upload: true } }),
  )
  await page.route('**/api/rooms/r-md-h3/seen', (route) => route.fulfill({ json: { ok: true } }))
  await page.route('**/api/rooms/r-md-h3/messages**', (route) => route.fulfill({ json: messages }))
  await page.route('**/api/rooms/r-md-h3/artifact**', (route) =>
    route.fulfill({
      json: {
        path: '/tmp/architecture-notes.md',
        name: 'architecture-notes.md',
        kind: 'markdown',
        size: mdDoc.length,
        mime: 'text/markdown',
        content: mdDoc,
        comments: [],
      },
    }),
  )

  await page.goto('/')
  await expect(page.getByRole('heading', { name: '架构评审' })).toBeVisible()
  await page.locator('article.line').first().locator('.artifactLink').first().click()

  const viewer = page.locator('section.artifactPane.artifactViewer')
  await expect(viewer).toBeVisible()
  const q10 = viewer.locator('.artifactMarkdown h3').filter({ hasText: 'Q10.' })
  await expect(q10).toBeVisible()

  const metrics = await q10.evaluate((el) => {
    const cs = getComputedStyle(el)
    const h2 = el.previousElementSibling as HTMLElement | null
    const codes = Array.from(el.querySelectorAll('code'))
    const firstCodeStyle = codes[0] ? getComputedStyle(codes[0]) : null
    const h3Rect = el.getBoundingClientRect()
    const firstCodeRect = codes[0]?.getBoundingClientRect()
    return {
      display: cs.display,
      h3FontSize: parseFloat(cs.fontSize),
      h2FontSize: h2 ? parseFloat(getComputedStyle(h2).fontSize) : 0,
      codeFontWeight: firstCodeStyle ? parseInt(firstCodeStyle.fontWeight, 10) : 0,
      firstCodeOffsetLeft: firstCodeRect ? firstCodeRect.left - h3Rect.left : 999,
      firstCodeSingleLine: firstCodeRect ? firstCodeRect.height < h3Rect.height : false,
    }
  })
  expect(metrics.display).toBe('block')
  expect(metrics.h2FontSize).toBeGreaterThan(metrics.h3FontSize + 1.5)
  expect(metrics.codeFontWeight).toBeGreaterThanOrEqual(650)
  expect(metrics.firstCodeOffsetLeft).toBeLessThan(80)
  expect(metrics.firstCodeSingleLine).toBe(true)

  // Narrow 390px viewport: 85-char unspaced identifier inside Markdown heading wraps without horizontal overflow
  await page.setViewportSize({ width: 390, height: 844 })
  const mobileScroll = page.locator('.artifactViewer .artifactMarkdownScroll')
  await expect(mobileScroll).toBeVisible()
  const overflowPx = await mobileScroll.evaluate((el) => el.scrollWidth - el.clientWidth)
  expect(overflowPx).toBeLessThanOrEqual(1)
  await page.setViewportSize({ width: 1560, height: 960 })

  // Also verify Message Detail Reader (.messageReader > .modal .markdown h3) is display: block!
  await page.locator('article.line').first().hover()
  await page.locator('article.line').first().getByRole('button', { name: '详情', exact: true }).click()
  const readerH3 = page.locator('section.artifactPane.messageReader .markdown h3').filter({ hasText: 'Q10.' })
  await expect(readerH3).toBeVisible()
  expect(await readerH3.evaluate((el) => getComputedStyle(el).display)).toBe('block')
})

test('宽屏下打开零评论 HTML 点击右下角评论按钮直接展开右侧评论栏，不弹模态框', async ({ page }) => {
  const now = Date.now()
  const room = {
    id: 'r-wide-empty-comments',
    name: '工具调研',
    active: true,
    updated_at: now,
    members: {
      codex: { id: 'c', project: 'demo-tools', path: '/work', title: 'Codex', state: 'idle' },
    },
  }
  const htmlContent = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Mac 音频修复工具指南</title>
    <style>
      body { margin: 0; padding: 32px 36px 220px; font: 15px/1.75 system-ui, sans-serif; color: #1d2521; background: #faf9f5; }
      h1 { font-size: 32px; margin: 0 0 12px; }
      .card { margin: 18px 0; padding: 18px 20px; border-radius: 12px; background: #fff; border: 1px solid #e4e2da; }
    </style></head><body>
    <h1>能替代 RX 11 吗？</h1>
    <p>围绕免费可商用与本地推理实测整理的对比页。</p>
    ${Array.from({ length: 12 }, (_, i) => `<div class="card">工具条目 #${i + 1}：本地离线音频降噪与人声增强对比项。</div>`).join('')}
  </body></html>`
  const artifactComments: any[] = []
  const messages: any[] = [
    {
      id: 3001,
      from: 'codex',
      to: 'user',
      body: '整理好了对比页面：[audio-tools.html](/tmp/audio-tools.html)',
      status: 'posted',
      time: now - 300,
      comments: artifactComments,
    },
  ]

  await page.setViewportSize({ width: 1680, height: 960 })
  await page.addInitScript(() => {
    localStorage.setItem(
      'studiowire.backends',
      JSON.stringify([{ id: 'local', name: 'local-node', url: location.origin, key: '' }]),
    )
    localStorage.setItem('studiowire.activeBackend', 'local')
    localStorage.setItem('studiowire.rooms', JSON.stringify({ local: 'r-wide-empty-comments' }))
    localStorage.setItem('studiowire.layout.v1', JSON.stringify({ sidebarCollapsed: true }))
  })
  await page.route(
    (url) => url.pathname === '/api/rooms',
    (route) => route.fulfill({ json: { rooms: [room], sidecar: true, binary_upload: true } }),
  )
  await page.route('**/api/rooms/r-wide-empty-comments/seen', (route) =>
    route.fulfill({ json: { ok: true } }),
  )
  await page.route('**/api/rooms/r-wide-empty-comments/messages**', (route) =>
    route.fulfill({ json: messages }),
  )
  await page.route('**/api/rooms/r-wide-empty-comments/artifact**', (route) =>
    route.fulfill({
      json: {
        path: '/tmp/audio-tools.html',
        name: 'audio-tools.html',
        kind: 'html',
        size: htmlContent.length,
        mime: 'text/html',
        content: htmlContent,
        comments: artifactComments,
      },
    }),
  )
  await page.route('**/api/rooms/r-wide-empty-comments/comments', (route) => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: {} })
    const body = route.request().postDataJSON()
    const created = {
      id: 951,
      message_id: body.message_id,
      from: 'user',
      start: 0,
      end: 0,
      quote: body.quote,
      line: 0,
      last_line: 0,
      text: body.text,
      time: now,
      target_path: body.target_path,
      target_kind: body.target_kind,
      target_meta: body.target_meta,
    }
    artifactComments.push(created)
    messages[0] = { ...messages[0], comments: [...artifactComments] }
    return route.fulfill({ json: created })
  })

  await page.goto('/')
  await expect(page.getByRole('heading', { name: '工具调研' })).toBeVisible()
  await page.locator('article.line').first().locator('.artifactLink').click()

  const viewer = page.locator('section.artifactPane.artifactViewer')
  await expect(viewer).toBeVisible()
  // Initially 0 comments -> right comment sidebar is NOT auto-expanded.
  await expect(viewer.locator('.noteSidebar')).toHaveCount(0)
  await expect(page.locator('dialog.noteList[open]')).toHaveCount(0)

  // Click the bottom-right comment button on wide screen -> directly expands right comment rail, NO modal!
  await viewer.getByRole('button', { name: '评论', exact: true }).click()
  await expect(page.locator('dialog.noteList[open]')).toHaveCount(0)
  const sidebar = viewer.locator('.noteSidebar')
  await expect(sidebar).toBeVisible()
  await expect(sidebar.locator('.noteSidebarHead h3')).toHaveText('评论 (0)')
  await expect(sidebar.locator('.noteEmpty')).toHaveText('暂无评论')

  // No phantom scrollbar overflow on empty comment list, and direct composer is auto-focused.
  const emptyListOverflow = await sidebar
    .locator('.noteListItems')
    .evaluate((el) => el.scrollHeight - el.clientHeight)
  expect(emptyListOverflow).toBeLessThanOrEqual(1)
  const directInput = sidebar.getByPlaceholder('直接评论当前页面…')
  await expect(directInput).toBeFocused()

  // Submit a whole-page comment directly in the right rail -> stays in right rail with count (1).
  await directInput.fill('整体排版很清晰，表格里再加一列系统版本要求')
  await directInput.press('Enter')
  await expect(page.locator('dialog.noteList[open]')).toHaveCount(0)
  await expect(sidebar.locator('.noteSidebarHead h3')).toHaveText('评论 (1)')
  await expect(sidebar.locator('.noteCard')).toContainText('整体排版很清晰，表格里再加一列系统版本要求')
  await expect(viewer.locator('.dockCountBadge')).toHaveText('1')

  // Clicking » collapses the right rail cleanly, and clicking the bottom-right button re-expands it.
  await sidebar.locator('.noteSidebarCollapse').click()
  await expect(viewer.locator('.noteSidebar')).toHaveCount(0)
  await viewer.getByRole('button', { name: '1 条评论', exact: true }).click()
  await expect(page.locator('dialog.noteList[open]')).toHaveCount(0)
  await expect(viewer.locator('.noteSidebar')).toBeVisible()
})
