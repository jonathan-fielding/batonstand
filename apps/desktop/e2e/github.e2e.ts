import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeGitHub, type FakePull } from '@batonstand/backend/fake-github'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

let app: RunningApp
let page: Page
let server: Server
let github: ReturnType<typeof createFakeGitHub>
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-github-')))

/** A repository whose origin is on GitHub, so the installation check covers it. */
function githubClone(name: string, remote: string): string {
  const path = join(fixtures, name)
  mkdirSync(path)
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', path, ...args], {
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.invalid',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.invalid',
      },
    })
  git('init', '--quiet', '--initial-branch', 'main')
  writeFileSync(join(path, 'README.md'), '# fixture\n')
  git('add', '.')
  git('commit', '--quiet', '-m', 'Initial commit')
  git('remote', 'add', 'origin', remote)
  return path
}

beforeAll(async () => {
  // The fake GitHub, over HTTP like the real one.
  server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => {
      body += chunk
    })
    request.on('end', () => {
      const url = new URL(request.url ?? '/', github.base)
      const result = github.handle(
        request.method ?? 'GET',
        url,
        new URLSearchParams(body),
        request.headers.authorization ?? null,
        body,
      )
      response.writeHead(result.status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(result.body))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  github = createFakeGitHub(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)

  // Terminals read startup files of the test's own, not the user's.
  const zdotdir = join(fixtures, 'zsh')
  mkdirSync(zdotdir)
  writeFileSync(join(zdotdir, '.zshrc'), 'PROMPT="ready> "\n')
  app = await launchApp({
    env: {
      BATON_TEST_GITHUB_URL: github.base,
      ZDOTDIR: zdotdir,
      SHELL: '/bin/zsh',
      // An issue's workspace sends a first message: a recorded agent answers it.
      BATON_TEST_AGENT_RECORDING: join(
        import.meta.dirname,
        '../../../packages/agent-claude/src/fixtures/claude-session.json',
      ),
    },
  })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await app.setPickedFolder(githubClone('widgets', 'https://github.com/acme/widgets.git'))
  await page.getByRole('button', { name: /Add repository/ }).click()
  await page.waitForSelector('[data-repo="widgets"]')
  await app.clickMenuItem('open-settings')
  await page
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('button', { name: 'GitHub', exact: true })
    .click()
}, 30_000)

afterAll(async () => {
  await app?.close()
  server?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const account = () => page.getByTestId('github-account').textContent()

describe('GitHub sign-in, end to end in the packaged app', () => {
  it('signs in with the GitHub App by device flow', async () => {
    await expect.poll(account).toBe('Not signed in.')
    await page.getByRole('button', { name: 'Sign in with GitHub' }).click()
    const code = page.getByTestId('github-user-code')
    await expect.poll(() => code.count()).toBe(1)
    // GitHub's code page opens in the browser.
    await expect.poll(() => app.opened()).toContain(`${github.base}/login/device`)

    github.approve((await code.textContent()) ?? '', 'mona')
    await expect.poll(account, { timeout: 10_000 }).toBe('Signed in as @mona.')
    expect(await code.count()).toBe(0)
  })

  it('gives the token to a workspace’s terminal: GH_TOKEN, git’s credential helper, gh', async () => {
    await page.locator('[data-repo="widgets"] > div').hover()
    await page.getByRole('button', { name: 'New workspace in widgets' }).click()
    const ready = page.locator('[data-repo="widgets"] [data-state="ready"] button[data-row]')
    await ready.waitFor({ timeout: 20_000 })
    await ready.click()
    const terminals = page.getByRole('region', { name: 'Terminals' })
    await terminals.waitFor()
    await app.clickMenuItem('toggle-terminal')
    const screen = () =>
      terminals
        .getByTestId('terminal')
        .evaluate(
          (element) =>
            (element as Element & { terminalText?: () => string }).terminalText?.() ?? '',
        )
    await expect.poll(screen, { timeout: 20_000 }).toContain('ready> ')
    await page.keyboard.type(
      [
        'echo "token=$GH_TOKEN"',
        "printf 'protocol=https\\nhost=github.com\\n\\n' | git credential fill | grep pass",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: shell, not a template
        'test -x "${PATH##*:}/gh" && echo "gh at ${PATH##*:}"',
      ].join('; '),
    )
    await page.keyboard.press('Enter')
    await expect.poll(screen, { timeout: 20_000 }).toMatch(/gh at .*\/Resources\/bin/)
    const text = await screen()
    const token = /^token=(ghu_fake\d+)$/m.exec(text)?.[1]
    expect(token).toBeDefined()
    expect(text).toContain(`password=${token}`)
    // Back to the GitHub settings for the tests after this one.
    await app.clickMenuItem('open-settings')
    await page
      .getByRole('navigation', { name: 'Settings' })
      .getByRole('button', { name: 'GitHub', exact: true })
      .click()
  }, 60_000)

  it('links a pull request, and the git header follows it through its states', async () => {
    github.state.pulls = [
      {
        repo: 'acme/widgets',
        number: 12,
        title: 'Add widgets',
        head: 'someone/else',
        checks: 'FAILURE',
      },
    ]
    await page.locator('[data-repo="widgets"] [data-state="ready"] button[data-row]').click()
    const status = page.getByTestId('git-status')
    const button = page.getByTestId('git-status-button')
    // Work to make a pull request of.
    const parent = join(app.userData, 'workspaces', 'widgets')
    const folder = join(parent, readdirSync(parent)[0] ?? '')
    writeFileSync(join(folder, 'notes.txt'), 'notes\n')
    await expect.poll(() => button.textContent(), { timeout: 20_000 }).toBe('Create PR')

    await page.getByRole('button', { name: 'Link a pull request' }).click()
    await page.getByLabel('Pull request URL').fill('https://github.com/acme/widgets/pull/99')
    await page.getByRole('button', { name: 'Link', exact: true }).click()
    await expect
      .poll(() => page.getByRole('alert').textContent())
      .toContain('GitHub has no pull request #99')

    await page.getByLabel('Pull request URL').fill('https://github.com/acme/widgets/pull/12')
    await page.getByRole('button', { name: 'Link', exact: true }).click()
    const badge = page.getByTestId('pull-request')
    await expect.poll(() => badge.textContent()).toContain('#12Add widgets')
    // Linked: Create PR gives way to the pull request.
    expect(await page.getByRole('button', { name: 'Create PR' }).count()).toBe(0)
    await expect.poll(() => status.textContent()).toBe('Uncommitted changes')
    expect(await button.textContent()).toBe('Commit and push')
    await badge.getByRole('button', { name: '#12 Add widgets' }).click()
    await expect.poll(() => app.opened()).toContain('https://github.com/acme/widgets/pull/12')

    // Committed: polling brings the failing check, and Fix errors.
    rmSync(join(folder, 'notes.txt'))
    // The badge follows GitHub's poll and the button the branch's status too: wait for both.
    const checks = page.getByTestId('pull-request-checks')
    await expect.poll(() => button.textContent(), { timeout: 30_000 }).toBe('Fix errors')
    expect(await checks.textContent()).toBe('1 failing')
    // The badge says it; the header doesn't repeat it.
    expect(await status.count()).toBe(0)
    await checks.click()
    expect(
      await page
        .getByRole('menu', { name: 'Checks' })
        .locator('[data-check-state]')
        .evaluateAll((items) => items.map((item) => item.getAttribute('data-check-state'))),
    ).toEqual(['failure'])

    // Review threads from GitHub show in the Changes panel, and follow it.
    const thread = {
      path: 'README.md',
      line: 1,
      comments: [{ author: 'reviewer', body: 'Say what widgets are.' }],
    }
    github.state.pulls = [{ ...github.state.pulls[0], threads: [thread] } as FakePull]
    const review = page.getByRole('region', { name: 'GitHub review comments' })
    await expect
      .poll(() => review.locator('h3').textContent(), { timeout: 30_000 })
      .toBe('#12 on GitHub: 1 unresolved thread')
    await review.getByRole('button', { name: /README\.md:1/ }).click()
    await expect.poll(() => review.textContent()).toContain('Say what widgets are.')
    // Replying and resolving go to GitHub, and come back.
    await review.getByLabel('Reply on GitHub').fill('Small parts that fit together.')
    await review.getByRole('button', { name: 'Reply', exact: true }).click()
    await expect.poll(() => review.textContent()).toContain('Small parts that fit together.')
    expect(github.state.pulls[0]?.threads?.[0]?.comments).toHaveLength(2)
    await review.getByRole('button', { name: 'Resolve', exact: true }).click()
    await expect
      .poll(() => review.locator('h3').textContent())
      .toBe('#12 on GitHub: 0 unresolved threads')
    expect(github.state.pulls[0]?.threads?.[0]?.resolved).toBe(true)
    // Changes on GitHub follow by polling: the lines changed, so it's outdated.
    const [pull] = github.state.pulls as [FakePull]
    github.state.pulls = [
      { ...pull, threads: (pull.threads ?? []).map((t) => ({ ...t, outdated: true })) },
    ]
    await review.getByRole('button', { name: '1 resolved' }).click()
    await expect.poll(() => review.locator('[data-outdated]').count(), { timeout: 30_000 }).toBe(1)
    expect(
      await review
        .locator('[data-github-thread]')
        .evaluateAll((items) =>
          items.map((item) => [
            item.hasAttribute('data-resolved'),
            item.hasAttribute('data-outdated'),
          ]),
        ),
    ).toEqual([[true, true]])

    // Conflicts come before checks.
    github.state.pulls = [{ ...github.state.pulls[0], mergeable: 'CONFLICTING' } as FakePull]
    await expect.poll(() => status.textContent(), { timeout: 30_000 }).toBe('Merge conflicts')
    expect(await button.textContent()).toBe('Resolve conflicts')

    // Conflicts fixed and checks running: auto-merge can be turned on and off.
    const head = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: folder,
      encoding: 'utf8',
    }).trim()
    const fixed = (changes: Partial<FakePull>) => {
      github.state.pulls = [{ ...github.state.pulls[0], ...changes } as FakePull]
    }
    fixed({ mergeable: 'MERGEABLE', checks: 'PENDING', headSha: head })
    await expect.poll(() => checks.textContent(), { timeout: 30_000 }).toBe('Checks 0/1')
    await expect.poll(() => button.textContent()).toBe('Auto-merge')
    await button.click()
    await expect.poll(() => status.textContent()).toBe('Auto-merge on')
    expect(github.state.pulls[0]?.autoMerge).toBe(true)
    await expect.poll(() => button.textContent()).toBe('Cancel auto-merge')
    await button.click()
    await expect.poll(() => button.textContent()).toBe('Auto-merge')
    expect(await checks.textContent()).toBe('Checks 0/1')
    expect(github.state.pulls[0]?.autoMerge).toBe(false)

    // Checks passed: Merge, with the methods the repository allows.
    fixed({ checks: 'SUCCESS' })
    await expect.poll(() => status.textContent(), { timeout: 30_000 }).toBe('Ready to merge')
    expect(await button.textContent()).toBe('Merge')
    const method = page.getByLabel('Merge method')
    expect(
      await method
        .locator('option')
        .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value)),
    ).toEqual(['squash', 'rebase'])
    await method.selectOption('rebase')

    // GitHub's branch moved on: not merged, and told why.
    fixed({ headSha: 'e'.repeat(40) })
    await expect.poll(() => status.textContent(), { timeout: 30_000 }).toBe('Ready to merge')
    await button.click()
    await expect
      .poll(() => page.getByRole('alert').textContent())
      .toContain('isn’t what this workspace has')
    expect(github.state.merges).toEqual([])

    // The same again, by its shortcut: it asks first, and Cancel merges nothing.
    fixed({ headSha: head })
    const confirm = page.getByRole('dialog', { name: 'Merge pull request #12?' })
    await app.clickMenuItem('merge-pull-request')
    await confirm.getByRole('button', { name: 'Cancel' }).click()
    await confirm.waitFor({ state: 'hidden' })
    expect(github.state.merges).toEqual([])

    // Merged, the method remembered, and archiving offered.
    await app.clickMenuItem('merge-pull-request')
    await confirm.getByRole('button', { name: 'Merge', exact: true }).click()
    await expect.poll(() => badge.textContent(), { timeout: 30_000 }).toBe('#12Add widgetsMerged')
    expect(github.state.merges).toEqual([{ number: 12, method: 'rebase' }])
    // The merge's own request may still be settling once the badge has caught up.
    await expect.poll(() => button.textContent()).toBe('Archive')
    expect(await status.count()).toBe(0)

    await page.getByRole('button', { name: 'Unlink #12' }).click()
    await expect.poll(() => badge.count()).toBe(0)

    // Archive on merge: on in Settings → Git, a merge on GitHub archives the workspace,
    // and the toast brings it back.
    await app.clickMenuItem('open-settings')
    await page
      .getByRole('navigation', { name: 'Settings' })
      .getByRole('button', { name: 'Git', exact: true })
      .click()
    const archiveOnMerge = page.getByRole('checkbox', { name: 'Archive on merge' })
    await archiveOnMerge.click()
    await expect.poll(() => archiveOnMerge.isChecked()).toBe(true)
    const row = page.locator('[data-repo="widgets"] [data-state="ready"] button[data-row]')
    await row.click()
    github.state.pulls = [
      { repo: 'acme/widgets', number: 13, title: 'More widgets', head: 'someone/else' },
    ]
    await page.getByRole('button', { name: 'Link a pull request' }).click()
    await page.getByLabel('Pull request URL').fill('https://github.com/acme/widgets/pull/13')
    await page.getByRole('button', { name: 'Link', exact: true }).click()
    await expect.poll(() => badge.textContent()).toContain('#13More widgets')
    fixed({ state: 'closed', merged: true })
    const toast = page.getByTestId('toast')
    await expect
      .poll(() => toast.textContent(), { timeout: 30_000 })
      .toMatch(/^PR #13 merged and .+ archived\.Unarchive/)
    const states = async () =>
      await page.evaluate(() => window.api.invoke('workspaces.list', { archived: true }))
    await expect.poll(async () => JSON.stringify(await states())).toContain('"state":"archived"')
    await toast.getByRole('button', { name: 'Unarchive' }).click()
    await expect.poll(() => row.count(), { timeout: 30_000 }).toBe(1)

    await app.clickMenuItem('open-settings')
    await page
      .getByRole('navigation', { name: 'Settings' })
      .getByRole('button', { name: 'GitHub', exact: true })
      .click()
  }, 120_000)

  it('creates workspaces from a pull request, a fork’s, a merged one, a branch and an issue', async () => {
    // acme/gadgets, served from a local bare repository: GitHub's URL in the config, rewritten
    // by insteadOf, so fetches work offline.
    const base = join(fixtures, 'gadgets-remote')
    const run = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-C', cwd, ...args], {
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.invalid',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.invalid',
        },
      }).trim()
    const seed = join(base, 'seed')
    mkdirSync(seed, { recursive: true })
    run(seed, 'init', '--quiet', '--initial-branch', 'main')
    run(seed, 'commit', '--quiet', '--allow-empty', '-m', 'Initial commit')
    run(seed, 'checkout', '--quiet', '-b', 'feature')
    run(seed, 'commit', '--quiet', '--allow-empty', '-m', 'Feature')
    const feature = run(seed, 'rev-parse', 'HEAD')
    run(seed, 'checkout', '--quiet', '-b', 'fork-work', 'main')
    run(seed, 'commit', '--quiet', '--allow-empty', '-m', 'From a fork')
    const forked = run(seed, 'rev-parse', 'HEAD')
    run(seed, 'checkout', '--quiet', 'main')
    run(seed, 'merge', '--quiet', '--no-ff', '-m', 'Merge old work', 'feature')
    const merge = run(seed, 'rev-parse', 'HEAD')
    const bare = join(base, 'gadgets.git')
    run(base, 'clone', '--quiet', '--bare', seed, bare)
    run(bare, 'update-ref', 'refs/pull/22/head', forked)
    run(bare, 'branch', '-D', 'fork-work')
    const clone = join(fixtures, 'gadgets')
    run(fixtures, 'clone', '--quiet', bare, clone)
    run(clone, 'remote', 'set-url', 'origin', 'https://github.com/acme/gadgets.git')
    run(clone, 'config', `url.${bare}.insteadOf`, 'https://github.com/acme/gadgets.git')

    await app.setPickedFolder(clone)
    await app.clickMenuItem('add-repository')
    await page.waitForSelector('[data-repo="gadgets"]')
    github.state.pulls = [
      { repo: 'acme/gadgets', number: 21, title: 'Feature', head: 'feature' },
      {
        repo: 'acme/gadgets',
        number: 22,
        title: 'From a fork',
        head: 'main',
        headRepo: 'someone/gadgets',
      },
      {
        repo: 'acme/gadgets',
        number: 23,
        title: 'Old work',
        head: 'old-work',
        state: 'closed',
        merged: true,
        mergeCommit: merge,
      },
    ]
    github.state.issues = [
      {
        repo: 'acme/gadgets',
        number: 5,
        title: 'Gadgets rattle',
        body: 'Fix it.',
        labels: ['bug'],
      },
    ]

    const dialog = page.getByRole('dialog', { name: 'New workspace' })
    /** Creates a workspace from what `pick` chooses in the picker; its branch and folder. */
    const createFrom = async (pick: (picker: Locator) => Promise<void>, chip: RegExp) => {
      const before = await listed()
      await app.clickMenuItem('new-workspace')
      await dialog.waitFor()
      await dialog.getByLabel('Repository').selectOption({ label: 'gadgets' })
      await dialog.getByRole('button', { name: 'Create from' }).click()
      await pick(dialog.getByRole('region', { name: 'Create from' }))
      await expect.poll(() => dialog.getByTestId('create-from').textContent()).toMatch(chip)
      await dialog.getByRole('textbox', { name: 'Message' }).click()
      await page.keyboard.press('Enter')
      await dialog.waitFor({ state: 'hidden', timeout: 10_000 })
      let made:
        | { id: string; branch: string; directoryPath: string; state: string; error: string | null }
        | undefined
      await expect
        .poll(
          async () => {
            made = (await listed()).find((w) => !before.some((b) => b.id === w.id))
            return made?.state === 'failed' ? `failed: ${made.error}` : made?.state
          },
          { timeout: 30_000 },
        )
        .toBe('ready')
      if (!made) throw new Error('no workspace')
      return made
    }
    const listed = async () => {
      const result = (await page.evaluate(() => window.api.invoke('workspaces.list', {}))) as {
        ok: boolean
        value?: {
          workspaces: {
            id: string
            branch: string
            directoryPath: string
            state: string
            error: string | null
          }[]
        }
      }
      return result.value?.workspaces ?? []
    }
    const head = (folder: string) => run(folder, 'rev-parse', 'HEAD')

    // A pull request from the repository: its own branch, tracking it, and linked.
    const fromPull = await createFrom(async (picker) => {
      await picker.getByRole('tab', { name: 'PRs' }).click()
      await picker.getByRole('button', { name: /#21\s*Feature/ }).click()
    }, /^From PR #21 Feature/)
    expect(fromPull.branch).toBe('feature')
    expect(head(fromPull.directoryPath)).toBe(feature)
    expect(run(fromPull.directoryPath, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe(
      'origin/feature',
    )
    await expect
      .poll(() => page.getByTestId('pull-request').textContent(), { timeout: 20_000 })
      .toContain('#21')

    // A fork's: a branch of its own from refs/pull/22/head.
    const fromFork = await createFrom(async (picker) => {
      await picker.getByRole('button', { name: /#22\s*From a fork/ }).click()
    }, /^From PR #22/)
    expect(fromFork.branch).toBe('main-2')
    expect(head(fromFork.directoryPath)).toBe(forked)

    // A merged one: at the merge commit.
    const fromMerged = await createFrom(async (picker) => {
      await picker.getByRole('button', { name: /#23\s*Old work/ }).click()
    }, /^From PR #23/)
    expect(fromMerged.branch).toBe('old-work')
    expect(head(fromMerged.directoryPath)).toBe(merge)

    // A branch: checked out as it is (the PR's workspace has `feature`, so another branch).
    run(bare, 'branch', 'spare', feature)
    run(clone, 'fetch', '--quiet', 'origin')
    const fromBranch = await createFrom(async (picker) => {
      await picker.getByRole('tab', { name: 'Branches' }).click()
      await picker.getByRole('button', { name: 'spare', exact: true }).click()
    }, /^From Branch spare/)
    expect(fromBranch.branch).toBe('spare')
    expect(head(fromBranch.directoryPath)).toBe(feature)

    // An issue: a new branch, and the issue attached to the first message.
    const fromIssue = await createFrom(async (picker) => {
      await picker.getByRole('tab', { name: 'Issues' }).click()
      await picker.getByRole('button', { name: /#5\s*Gadgets rattle/ }).click()
    }, /^From Issue #5 Gadgets rattle/)
    expect(fromIssue.branch).toBe('issue-5')
    expect(head(fromIssue.directoryPath)).toBe(merge)
    const context = join(fromIssue.directoryPath, '.context')
    const issueFile = (readdirSync(context, { recursive: true }) as string[]).find((path) =>
      path.endsWith('[GITHUB]-5.md'),
    )
    expect(issueFile).toBeDefined()
    expect(readFileSync(join(context, issueFile ?? ''), 'utf8')).toContain('# #5: Gadgets rattle')

    // Where the next tests start.
    await app.clickMenuItem('open-settings')
    await page
      .getByRole('navigation', { name: 'Settings' })
      .getByRole('button', { name: 'GitHub', exact: true })
      .click()
  }, 180_000)

  it('offers to install the app where it isn’t, and sees it once it is', async () => {
    const access = page.getByTestId('github-access')
    const install = access
      .locator('[data-github-repo="acme/widgets"]')
      .getByRole('button', { name: 'Install on acme' })
    await expect.poll(() => install.count()).toBe(1)
    await install.click()
    await expect
      .poll(() => app.opened())
      .toContain(`${github.base}/apps/batonstand/installations/new`)

    github.state.installations = [{ id: 7, login: 'acme', repos: ['acme/widgets'] }]
    await access.getByRole('button', { name: 'Check again' }).click()
    await expect
      .poll(() => access.locator('[data-github-repo="acme/widgets"]').textContent())
      .toContain('Installed')
  })

  it('says “reconnect needed” once the sign-in is revoked', async () => {
    github.revoke()
    await page.getByRole('button', { name: 'Check again' }).first().click()
    await expect.poll(account).toContain('Reconnect needed.')
    // Signing in again is offered.
    expect(await page.getByRole('button', { name: 'Sign in with GitHub' }).count()).toBe(1)
  })

  it('uses a personal access token instead, checked before it’s saved', async () => {
    await page.getByLabel('GitHub sign-in source').selectOption('token')
    await expect.poll(account).toBe('No access token saved.')
    const field = page.getByLabel('GitHub access token')

    await field.fill('ghp_wrong')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect
      .poll(() => page.getByRole('alert').textContent())
      .toContain('doesn’t accept that token')

    github.addToken('ghp_good', 'pat-user')
    await field.fill('ghp_good')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect.poll(account).toBe('Signed in as @pat-user.')

    github.revoke('ghp_good')
    await page.getByRole('button', { name: 'Check again' }).first().click()
    await expect.poll(account).toContain('Reconnect needed.')
    expect(app.errors()).toEqual([])
  })
})
