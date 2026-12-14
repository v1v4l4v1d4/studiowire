import { test, expect, chromium } from '@playwright/test'

test('远程登录能跨标签页和浏览器重启，忘记设备后凭证立即失效', async ({}, info) => {
  // Use a non-loopback host name so requests must pass remote authentication.
  const url = 'http://studio.localhost:22307/'
  const profile = info.outputPath('profile')
  const launch = () => chromium.launchPersistentContext(profile)
  let context = await launch()
  try {
    const login = context.pages()[0]
    await login.goto(url)
    const remember = login.getByLabel('记住此设备')
    await expect(remember).toBeChecked()
    await login.getByLabel('访问密钥').fill('incorrect')
    await login.getByText('进入工作室').click()
    await expect(login.getByRole('alert')).toContainText('访问密钥不正确')
    expect(await context.cookies()).toHaveLength(0)
    await login.getByLabel('访问密钥').fill(' fixture-only ')
    await login.getByText('进入工作室').click()
    await expect(login.getByText('忘记此设备')).toBeVisible()
    const [cookie] = await context.cookies()
    expect(cookie.httpOnly).toBe(true)
    expect(cookie.value).not.toContain('fixture-only')
    expect(cookie.expires).toBeGreaterThan(Date.now() / 1000 + 360 * 86400)
    expect(
      await login.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
    ).not.toContain('fixture-only')

    const next = await context.newPage()
    await login.close()
    await next.goto(url)
    await expect(next.getByText('忘记此设备')).toBeVisible()
    await context.close()
    context = await launch()
    const reopened = context.pages()[0]
    await reopened.goto(url)
    await reopened.getByText('忘记此设备').click()
    await expect(reopened.getByLabel('访问密钥')).toBeVisible()
    expect(await context.cookies()).toHaveLength(0)
    await reopened.reload()
    await expect(reopened.getByLabel('访问密钥')).toBeVisible()
    await reopened.getByLabel('记住此设备').uncheck()
    await reopened.getByLabel('访问密钥').fill('fixture-only')
    await reopened.getByText('进入工作室').click()
    await expect(reopened.getByText('退出登录')).toBeVisible()
    expect((await context.cookies())[0].expires).toBe(-1)
    await reopened.getByText('退出登录').click()
    await expect(reopened.getByLabel('访问密钥')).toBeVisible()
  } finally {
    await context.close()
  }
})

test('配对、发信、翻页、回看、新消息、归档与窄屏', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/')
  await expect(page.getByText('忘记此设备')).toHaveCount(0)
  const mark = page.locator('.brand img')
  await expect(mark).toHaveAttribute('src', '/assets/studiowire.svg')
  await expect(mark).toHaveJSProperty('complete', true)
  expect(await mark.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', '/assets/studiowire.svg')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('创建工作室').click()
  await page.getByLabel('工作室名称').fill('双端联调')
  await button('会话 c1 same c1').click()
  await expect(button('完成创建')).toBeDisabled()
  await button('会话 c2 same c2').click()
  await button('会话 a1 same a1').click()
  await button('完成创建').click()
  await expect(page.getByRole('heading', { name: '双端联调' })).toBeVisible()
  await button('创建工作室').click()
  await expect(page.getByRole('button', { name: /会话 c2 same · 已加入/ })).toBeDisabled()
  await expect(page.getByRole('button', { name: /会话 a1 same · 已加入/ })).toBeDisabled()
  await expect(button('会话 c1 same c1')).toBeEnabled()
  await button('关闭').click()
  const input = page.getByLabel('消息正文')
  await input.fill('Codex 草稿')
  await button('发给 Antigravity').click()
  await expect(input).toHaveValue('')
  await input.fill('hello agy')
  await button('发送消息').click()
  await expect(page.getByText('已提交')).toBeVisible()
  await button('发给 Codex').click()
  await expect(input).toHaveValue('Codex 草稿')
  await input.press('Enter')
  await expect(page.getByText('已入队')).toBeVisible()
  const headers = { 'X-StudioWire': '1' }
  const data = await (await request.get('/api/rooms', { headers })).json()
  const id = data.rooms[0].id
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
  const pos = await pane.evaluate((el) => el.scrollTop)
  await send(62)
  await expect(page.getByText('历史消息 62')).toHaveCount(1)
  expect(await pane.evaluate((el) => el.scrollTop)).toBe(pos)
  await button('回到最新').click()
  await send(63)
  await expect(page.getByText('历史消息 63')).toBeInViewport()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByText('历史消息 63')).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await expect(page.locator('.duo')).toBeHidden()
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
  await input.fill('Codex 草稿')
  await page.getByLabel('收件人').selectOption('antigravity')
  await expect(input).toHaveValue('')
  await page.getByLabel('收件人').selectOption('codex')
  await expect(input).toHaveValue('Codex 草稿')
  await button('工作室菜单').click()
  await button('创建工作室').click()
  await expect(page.getByRole('heading', { name: /Antigravity 选择一个会话/ })).toBeVisible()
  await button('关闭').click()
  await button('工作室详情').click()
  await button('归档工作室').click()
  await button('确认归档').click()
  await expect(input).toHaveCount(0)
  await expect(page.getByText('历史消息 63')).toBeVisible()
  await button('工作室菜单').click()
  await button('创建工作室').click()
  await expect(button('会话 c2 same c2')).toBeEnabled()
  await expect(button('会话 a1 same a1')).toBeEnabled()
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
  await expect(page.locator('.duo')).toBeVisible()
  await expect(md.locator('.katex-display')).toHaveCount(5)
  expect(errors).toEqual([])
})
