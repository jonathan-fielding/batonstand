import {
  DEFAULT_GITHUB_APP_SLUG,
  DEFAULT_GITHUB_CLIENT_ID,
  GITHUB_APP_SLUG_SETTING,
  GITHUB_CLIENT_ID_SETTING,
  GitHubSource,
  type GitHubStatus,
} from '@batonstand/protocol'
import { useState } from 'react'
import { useGitHubAccess, useGitHubActions, useGitHubStatus } from '../github.ts'
import { BUTTON } from '../ui.tsx'

import { Row, TextSetting } from './controls.tsx'

const SOURCE_LABELS: Record<GitHubSource, string> = {
  app: 'Batonstand GitHub App',
  gh: 'My GitHub CLI (gh) login',
  token: 'A personal access token',
}

function accountText(status: GitHubStatus): string {
  switch (status.state) {
    case 'connected':
      return `Signed in as @${status.login}.`
    case 'reconnect_needed':
      return `Reconnect needed. ${status.message ?? ''}`
    case 'offline':
      return `${status.login ? `Signed in as @${status.login}, but o` : 'O'}ffline. ${status.message ?? ''}`
    case 'signed_out':
      return status.message ?? 'Not signed in.'
  }
}

/** Connections → GitHub: sign-in from one of three sources. */
export function GitHubPage() {
  const status = useGitHubStatus()
  const actions = useGitHubActions()
  const [token, setToken] = useState('')
  const connectedApp = status?.source === 'app' && status.state === 'connected'
  if (!status) return <p className="text-sm text-fg-muted">Loading…</p>
  const error = [
    actions.signIn.error,
    actions.signOut.error,
    actions.useSource.error,
    actions.saveToken.error,
    actions.recheck.error,
  ].find(Boolean)
  const canSignOut = status.source !== 'gh' && status.state !== 'signed_out'
  return (
    <>
      <Row
        title="Account"
        description={
          <span data-testid="github-account" data-state={status.state}>
            {accountText(status)}
          </span>
        }
      >
        <button
          type="button"
          className={BUTTON}
          disabled={actions.recheck.isPending}
          onClick={() => actions.recheck.mutate()}
        >
          Check again
        </button>
        {canSignOut && (
          <button
            type="button"
            className={BUTTON}
            disabled={actions.signOut.isPending}
            onClick={() => actions.signOut.mutate()}
          >
            {status.source === 'token' ? 'Remove token' : 'Sign out'}
          </button>
        )}
      </Row>
      <Row
        title="Sign in with"
        description="The Batonstand GitHub App is the default. If your organisation hasn’t approved it, use your GitHub CLI login or an access token instead."
      >
        <select
          aria-label="GitHub sign-in source"
          value={status.source}
          disabled={actions.useSource.isPending}
          onChange={(event) => actions.useSource.mutate(GitHubSource.parse(event.target.value))}
          className="rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm"
        >
          {GitHubSource.options.map((source) => (
            <option key={source} value={source}>
              {SOURCE_LABELS[source]}
            </option>
          ))}
        </select>
      </Row>
      {status.source === 'app' && status.state !== 'connected' && (
        <Row
          title="Sign in to GitHub"
          description={
            status.signIn ? (
              <>
                Enter this code on the GitHub page that opened, then approve Batonstand. This page
                updates by itself.
                <span className="mt-3 flex flex-wrap items-center gap-2">
                  <code
                    data-testid="github-user-code"
                    className="rounded-md border border-border px-2 py-1 font-mono text-base text-fg select-all"
                  >
                    {status.signIn.userCode}
                  </code>
                  <button
                    type="button"
                    className={BUTTON}
                    onClick={() =>
                      void navigator.clipboard.writeText(status.signIn?.userCode ?? '')
                    }
                  >
                    Copy
                  </button>
                  <button
                    type="button"
                    className={BUTTON}
                    onClick={() => window.open(status.signIn?.verificationUri)}
                  >
                    Open GitHub
                  </button>
                  <button type="button" className={BUTTON} onClick={actions.cancelSignIn}>
                    Cancel
                  </button>
                </span>
              </>
            ) : (
              'Opens GitHub in your browser, where you enter a code and approve Batonstand.'
            )
          }
        >
          {status.signIn ? null : (
            <button
              type="button"
              className={BUTTON}
              disabled={actions.signIn.isPending}
              onClick={() => actions.signIn.mutate()}
            >
              Sign in with GitHub
            </button>
          )}
        </Row>
      )}
      {status.source === 'token' && (
        <Row
          title="Access token"
          description="A fine-grained or classic token for your repositories: Contents and Pull requests read & write; Checks, Actions and Issues read. Checked with GitHub, then stored encrypted on this Mac."
        >
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              if (token.trim())
                actions.saveToken.mutate(token.trim(), { onSuccess: () => setToken('') })
            }}
          >
            <input
              type="password"
              aria-label="GitHub access token"
              placeholder="github_pat_… or ghp_…"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              className="w-64 rounded-md border border-border bg-bg-elevated px-2 py-1 font-mono text-sm select-text"
            />
            <button
              type="submit"
              disabled={!token.trim() || actions.saveToken.isPending}
              className={BUTTON}
            >
              {actions.saveToken.isPending ? 'Checking…' : 'Save'}
            </button>
          </form>
        </Row>
      )}
      {(status.signInError ?? error) && (
        <p role="alert" className="text-sm text-danger">
          {status.signInError ?? error?.message}
        </p>
      )}
      {connectedApp && <GitHubAccess />}
      <Row
        title="GitHub App"
        description="Advanced: sign in with your own GitHub App instead (it needs device flow on). Its client ID and the name in its github.com/apps/… address."
      >
        <div className="flex flex-col gap-2">
          <TextSetting
            settingKey={GITHUB_CLIENT_ID_SETTING}
            label="GitHub App client ID"
            placeholder={DEFAULT_GITHUB_CLIENT_ID}
          />
          <TextSetting
            settingKey={GITHUB_APP_SLUG_SETTING}
            label="GitHub App name"
            placeholder={DEFAULT_GITHUB_APP_SLUG}
          />
        </div>
      </Row>
    </>
  )
}

/** Which added repositories the app is installed on, with a way to install it. */
function GitHubAccess() {
  const access = useGitHubAccess(true)
  const { recheckAccess } = useGitHubActions()
  const repos = access.data?.repos ?? []
  return (
    <Row
      title="Repositories"
      description="The app reaches only the repositories it’s installed on. In an organisation, an owner may have to approve it; until then, use your GitHub CLI login."
    >
      <div className="flex flex-col items-end gap-2 text-sm" data-testid="github-access">
        {access.isPending && <span className="text-fg-muted">Checking…</span>}
        {access.error && (
          <span role="alert" className="text-danger">
            {access.error.message}
          </span>
        )}
        {access.data && repos.length === 0 && (
          <span className="text-fg-muted">No added repositories are on GitHub.</span>
        )}
        {repos.map((repo) => (
          <div
            key={repo.repoId}
            data-github-repo={repo.githubRepo}
            className="flex items-center gap-2"
          >
            <span className="font-mono">{repo.githubRepo}</span>
            {repo.covered ? (
              <span className="text-fg-muted">Installed</span>
            ) : (
              <button
                type="button"
                className={BUTTON}
                onClick={() => window.open(access.data?.installUrl)}
              >
                Install on {repo.owner}
              </button>
            )}
          </div>
        ))}
        <button type="button" className={BUTTON} onClick={recheckAccess}>
          Check again
        </button>
      </div>
    </Row>
  )
}
