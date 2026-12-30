import type { Change, Workspace } from '@batonstand/protocol'
import { ChangeCardView, WorkspaceCardBody } from './DashboardView.tsx'

/** Made-up data for showing a change in the introduction, where there is none yet. */

const REPOS: Record<string, string> = { api: 'api', web: 'web' }

const NOW = Date.now()

function workspace(overrides: Partial<Workspace> & Pick<Workspace, 'id' | 'repoId'>): Workspace {
  return {
    changeId: 'demo',
    changePosition: 0,
    dependsOn: null,
    name: '',
    renamed: false,
    branch: 'invoice-export',
    targetBranch: 'main',
    directoryPath: '',
    state: 'ready',
    setupWaiting: false,
    port: null,
    error: null,
    warnings: [],
    createdAt: NOW,
    archivedAt: null,
    lastActivityAt: NOW,
    activity: 'idle',
    unread: false,
    sessionIds: [],
    pullRequestNumbers: [],
    status: 'in-progress',
    ...overrides,
  }
}

const API = workspace({
  id: 'demo-api',
  repoId: 'api',
  name: 'CSV export endpoint',
  pullRequestNumbers: [212],
})
const WEB = workspace({
  id: 'demo-web',
  repoId: 'web',
  changePosition: 1,
  dependsOn: 'demo-api',
  name: 'CSV export button',
  activity: 'working',
})

const CHANGE: Change = {
  id: 'demo',
  title: 'Export invoices as CSV',
  named: true,
  goal: null,
  branch: 'invoice-export',
  workspaceIds: [API.id, WEB.id],
  refs: [],
  references: [],
  breaking: [],
  coordinatorSessionId: null,
  status: 'in-progress',
  createdAt: NOW,
  archivedAt: null,
}

/**
 * The card a change has on the Dashboard, with made-up work in two repositories: one is done
 * and has a pull request, the other is still being built.
 */
export function ChangeExample() {
  return (
    <div className="max-w-sm">
      <ChangeCardView
        change={CHANGE}
        members={[API, WEB]}
        repoName={(w) => REPOS[w.repoId] ?? 'repository'}
        added={148}
        removed={12}
        failing={false}
      />
    </div>
  )
}

const CSV_BUTTON = workspace({
  id: 'demo-csv',
  repoId: 'web',
  name: 'CSV export button',
  branch: 'csv-export',
  activity: 'working',
})

/** The card a workspace has on the Dashboard, with a made-up one being worked on. */
export function WorkspaceExample() {
  return (
    <div className="flex w-full max-w-xs flex-col gap-1 rounded-md border border-border bg-bg-elevated p-2 text-sm">
      <WorkspaceCardBody workspace={CSV_BUTTON} repo={{ name: 'web' }} />
    </div>
  )
}
