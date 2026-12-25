import { defineConfig } from '@playwright/test'

export default defineConfig({
  testMatch: 'studio.spec.ts',
  workers: 1,
  use: { locale: 'zh-CN', baseURL: 'http://127.0.0.1:22307' },
  webServer: {
    command: 'cd .. && SW_WEB_FIXTURE=yes go test -count=1 -run ^TestBrowserFixture$ .',
    url: 'http://127.0.0.1:22307/',
    timeout: 60000,
    reuseExistingServer: false,
  },
})
