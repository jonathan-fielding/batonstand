import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { backendPid, launchApp, type RunningApp } from './app.ts'

// A crashed backend: restart with backoff, at most 3 times in 60 s, then an error screen.

let app: RunningApp
beforeAll(async () => {
  app = await launchApp()
}, 30_000)
afterAll(async () => {
  await app?.close()
})

const status = () => app.page.evaluate(() => window.api.backend.getStatus())

describe('backend restarts, end to end in the packaged app', () => {
  it('restarts three times, shows the error screen on the fourth crash, and restarts from it', async () => {
    let pid = await backendPid(app.page)
    for (let crash = 1; crash <= 3; crash++) {
      process.kill(pid, 'SIGKILL')
      const next = await backendPid(app.page)
      expect(next, `restart after crash ${crash}`).not.toBe(pid)
      pid = next
    }

    process.kill(pid, 'SIGKILL')
    const alert = app.page.getByRole('alert')
    await alert.waitFor({ timeout: 10_000 })
    expect(await alert.textContent()).toMatch(
      /backend keeps stopping.*crashed 4 times in the last minute/,
    )
    expect(await alert.getByRole('listitem').allTextContents()).toEqual(
      Array.from({ length: 4 }, () => expect.stringMatching(/exited with code 9$/)),
    )
    expect(await status()).toMatchObject({ state: 'failed' })

    await alert.getByRole('button', { name: 'Restart backend' }).click()
    const restarted = await backendPid(app.page)
    expect(restarted).not.toBe(pid)
    await app.page.getByText(`Backend running (pid ${restarted})`).waitFor({ timeout: 5_000 })
  }, 60_000)
})
