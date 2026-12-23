import { test, expect, chromium } from '@playwright/test'

test('多后端切换、默认全员广播、绿色扇形与打钩进度弹层及 @ 指定收件人', async ({}, info) => {
  // Open frontend from 22307 on a non-loopback hostname, and manage two cross-origin backends (22308 & 22309).
  const url = 'http://studio.localhost:22307/'
  const profile = info.outputPath('profile')
  const launch = () => chromium.launchPersistentContext(profile)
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
    await expect(page.locator('.sidecarTag')).not.toHaveClass(/off/)

    // Create a room on backend 1 (22308, both Codex & Antigravity online) via Project -> Session tree.
    await page.getByRole('button', { name: '创建工作室' }).click()
    await page.getByLabel('工作室名称').fill('Alpha 工作室')
    await page.getByRole('button', { name: '会话 n1-c1 n1-c1', exact: true }).click()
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

    await page.getByRole('button', { name: '创建工作室' }).click()
    await page.getByLabel('工作室名称').fill('Beta 工作室')
    await page.getByRole('button', { name: '会话 n2-c1 n2-c1', exact: true }).click()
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
    await page.getByLabel('选择图片文件').setInputFiles({
      name: 'demo.png',
      mimeType: 'image/png',
      buffer: png1x1,
    })
    await expect(page.locator('.draftThumb')).toHaveCount(1)
    await page.getByRole('button', { name: '预览图片 demo.png' }).click()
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
    await page.locator('dialog[open]').getByRole('button', { name: '关闭' }).click()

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
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', './assets/studiowire.svg')
  const button = (name: string) => page.getByRole('button', { name, exact: true })

  // 1) Create a single-sided Codex room first (Codex only lists existing sessions; Antigravity supports creating new sessions)!
  await button('创建工作室').click()
  await expect(button('完成创建')).toBeDisabled()
  await expect(page.locator('.picker.codex .option.newSession')).toHaveCount(0)
  await expect(page.locator('.picker.codex .projectNode', { hasText: 'emptyproj' })).toHaveCount(0)
  await expect(page.locator('.picker.antigravity .option.newSession')).toHaveCount(2)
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
  expect(Math.round(soloAvatarBox.width)).toBe(42)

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

  // 2) Click "+ 添加 Antigravity" -> Codex is locked, pick "+ 在此项目新建对话" in emptyproj with initial prompt!
  await button('添加 Antigravity').click()
  const addDialog = page.locator('dialog[open]')
  await expect(addDialog).toContainText('已绑定 · 不可修改')
  await expect(addDialog).toContainText('会话 c2')
  // Pick "+ 在此项目新建对话" under emptyproj (which has 0 existing sessions!)
  await addDialog
    .locator('.picker.antigravity .projectNode', { hasText: 'emptyproj' })
    .getByRole('button', { name: /在此项目新建对话/ })
    .click()
  await expect(addDialog.getByLabel('初始 Prompt')).toBeVisible()
  await addDialog.getByLabel('初始 Prompt').fill('请先阅读架构说明')
  await addDialog.getByRole('button', { name: '确认添加' }).click()

  // Room now has 3 participants (1 user + 2 agents), and the initial prompt appears in timeline delivered to Antigravity!
  await expect(page.locator('.title .memberCount')).toHaveText('（3）')
  await expect(page.getByText('请先阅读架构说明')).toBeVisible()
  const duoTitleBox = (await page.locator('nav .room .roomText').boundingBox())!
  expect(Math.round(duoTitleBox.x)).toBe(Math.round(soloTitleBox.x))

  // Test double-click inline studio title rename AND modal rename in "工作室详情"!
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

  await button('工作室详情').click()
  const detailDialog = page.locator('dialog[open]')
  await detailDialog.getByLabel('工作室名称').fill('双端联调')
  await detailDialog.getByRole('button', { name: '保存名称' }).click()
  await detailDialog.getByRole('button', { name: '关闭' }).click()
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
  await page.getByLabel('工作室名称').fill('临时二号组')
  await button('会话 c1 c1').click()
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

  await button('工作室详情').click()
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
  const sidecarTagBox = (await page.locator('.sidecarTag').boundingBox())!
  expect(Math.round(nodeTriggerBox.x)).toBe(Math.round(newBtnBox.x))
  expect(Math.round(sidecarTagBox.x + sidecarTagBox.width)).toBe(
    Math.round(newBtnBox.x + newBtnBox.width),
  )
  expect(Math.round(nodeTriggerBox.height)).toBe(Math.round(sidecarTagBox.height))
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
  await button('预览图片 paste.png').click()
  const preview = page.locator('.lightbox img')
  await expect(preview).toBeInViewport({ ratio: 1 })
  await expect(preview).toHaveAttribute('alt', 'paste.png')
  expect((await preview.boundingBox())!.width).toBeGreaterThan(200)
  await page.locator('dialog[open]').getByRole('button', { name: '关闭' }).click()
  await expect(input).toContainText('手机端提及测试')
  await expect(input.locator('.mentionToken')).toHaveText('@Antigravity')
  await button('移除图片 paste.png').click()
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
  await expect(page.getByRole('heading', { name: /Antigravity/ })).toBeVisible()
  await button('关闭').click()
  await button('工作室详情').click()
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
