import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Doc } from '../markdown.ts'

/**
 * A stand-in for Jira, for tests: the endpoints the extension uses, with invented tickets.
 * Cloud's are shaped as Atlassian's published API describes them; Data Center's differ where
 * the extension does.
 */

export const EMAIL = 'sam@example.invalid'
/** A Cloud token without scopes, one with, and a Data Center personal access token. */
export const TOKEN = 'a-test-token'
export const SCOPED_TOKEN = 'a-scoped-token'
export const ACCESS_TOKEN = 'a-personal-access-token'
export const CLOUD_ID = 'cloud-1'
/** The site's own address, which a custom domain's Jira names. */
export const OWN_SITE = 'https://acme.atlassian.net'

export const STATUSES = [
  { id: '1', name: 'To Do' },
  { id: '2', name: 'In Progress' },
  { id: '3', name: 'In Review' },
  { id: '4', name: 'Done' },
]

/** Two boards, each of its own project. */
export const BOARDS = [
  { id: 7, name: 'Atlas', location: { projectKey: 'AB' } },
  { id: 8, name: 'Beacon', location: { projectKey: 'BE' } },
]

const text = (words: string): Doc => ({
  type: 'doc',
  version: 1,
  content: [{ type: 'paragraph', content: [{ type: 'text', text: words }] }],
})

interface FakeIssue {
  key: string
  summary: string
  status: string
  /** How long it's been in its status, and since it was made; today unless given. */
  days?: number
  type: string
  assignee?: string
  /** Medium unless given. */
  priority?: { id: string; name: string } | null
  /** The key of its parent, such as its epic. */
  parent?: string
  description?: Doc
  criteria?: Doc
  /** Fields of the site's own. */
  points?: number
  team?: string
  comments: { author: string; created: string; body: Doc }[]
}

export interface Asked {
  method: string
  path: string
  query: Record<string, string>
  body: unknown
  authorization: string | null
}

export function createFakeJira() {
  const issues: FakeIssue[] = [
    {
      key: 'AB-1',
      summary: 'Fix the sign-in form',
      status: '1',
      type: 'Bug',
      assignee: 'Sam',
      description: text('The button does nothing.'),
      criteria: text('Signing in works.'),
      points: 5,
      team: 'Core',
      comments: [
        { author: 'Alex', created: '2026-11-02T10:00:00.000+0000', body: text('First.') },
        { author: 'Sam', created: '2026-11-03T10:00:00.000+0000', body: text('Second.') },
      ],
    },
    { key: 'AB-2', summary: 'Write the guide', status: '1', type: 'Task', comments: [] },
  ]
  const requests: Asked[] = []
  const settings = {
    boardType: 'kanban',
    subQuery: '',
    /** How many issues a page of a board holds, however many are asked for. */
    pageSize: 100,
    deployment: 'cloud' as 'cloud' | 'datacenter',
    /** The path Data Center sits under. */
    under: '',
    /** Whether it says what it is to those who haven't signed in. */
    anonymous: true,
    /** Why a new issue is refused, if it is. */
    refuseNew: '',
    /** Fields each type requires beyond the usual, by its name. */
    required: {} as Record<string, Record<string, unknown>[]>,
    /** The people an issue can be given to. */
    people: [] as { displayName: string; accountId: string; name: string }[],
    /** The sprints running; refused to a token that may not read them. */
    sprints: [] as { id: number; name: string }[],
    noSprintScope: false,
  }
  const cloud = () => settings.deployment === 'cloud'

  const statusOf = (id: string) => STATUSES.find((status) => status.id === id)
  const find = (key: string) => issues.find((issue) => issue.key === key)
  const typeOf = (type: string) => ({
    name: type,
    hierarchyLevel: type === 'Epic' ? 1 : type === 'Subtask' ? -1 : 0,
  })
  const fieldsOf = (issue: FakeIssue) => {
    const parent = issue.parent ? find(issue.parent) : undefined
    return {
      summary: issue.summary,
      description: issue.description ?? null,
      status: statusOf(issue.status),
      issuetype: typeOf(issue.type),
      priority: issue.priority === undefined ? { id: '3', name: 'Medium' } : issue.priority,
      assignee: issue.assignee
        ? { displayName: issue.assignee, accountId: `id-${issue.assignee}` }
        : null,
      ...(parent
        ? {
            parent: {
              key: parent.key,
              fields: { summary: parent.summary, issuetype: typeOf(parent.type) },
            },
          }
        : {}),
      customfield_10050: issue.criteria ?? null,
      customfield_10016: issue.points ?? null,
      customfield_10060: issue.team ? { id: '1', value: issue.team } : null,
    }
  }
  /** A ticket can go anywhere but straight from To Do to Done. */
  const movesFrom = (status: string) =>
    STATUSES.filter(({ id }) => id !== status && !(status === '1' && id === '4')).map((to) => ({
      id: `to-${to.id}`,
      name: to.name,
      to,
    }))

  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
  const refuse = (status: number, message: string) =>
    json({ errorMessages: [message], errors: {} }, status)

  /** Answers one that's signed in; `path` is from where the API starts, without its version. */
  function answer({ method, query, body }: Asked, path: string): Response {
    if (path === '/field') {
      return json([
        { id: 'summary', name: 'Summary', custom: false },
        { id: 'customfield_10016', name: 'Story Points', custom: true },
        { id: 'customfield_10060', name: 'Team', custom: true },
        { id: 'customfield_10070', name: 'Risk', custom: true },
        { id: 'customfield_10071', name: 'Risk', custom: true },
      ])
    }
    if (path === '/myself') return json({ displayName: 'Sam', accountId: 'id-Sam' })
    if (path === '/rest/agile/1.0/board') {
      const boards = BOARDS.map((board) => ({ ...board, type: settings.boardType }))
      const values = boards.filter((board) => board.name.includes(query.name ?? ''))
      return json({ startAt: 0, maxResults: 50, isLast: true, values })
    }
    const [, boardId, under] = /^\/rest\/\w+\/1\.0\/board\/(\d+)\/(\w+)$/.exec(path) ?? []
    const board = BOARDS.find(({ id }) => String(id) === boardId)
    if (board && path === `/rest/agile/1.0/board/${board.id}/configuration`) {
      return json({
        id: board.id,
        name: board.name,
        type: settings.boardType,
        ...(settings.subQuery ? { subQuery: { query: settings.subQuery } } : {}),
        columnConfig: {
          constraintType: 'issueCount',
          columns: STATUSES.map((status) => ({
            name: status.name,
            ...(status.id === '2' ? { max: 1 } : {}),
            statuses: [{ id: status.id }],
          })),
        },
      })
    }
    if (board && under === 'issue' && path.startsWith(`/rest/${cloud() ? 'software' : 'agile'}/`)) {
      // Each board shows its own project's tickets.
      // Of JQL, only the leaving out of old tickets is understood.
      const old = /NOT \(status in \(([\d, ]+)\) AND created < "-(\d+)d"/.exec(query.jql ?? '')
      const left = (issue: FakeIssue) =>
        !!old?.[1]?.split(', ').includes(issue.status) && (issue.days ?? 0) > Number(old[2])
      const shown = issues.filter(
        (issue) => issue.key.startsWith(`${board.location.projectKey}-`) && !left(issue),
      )
      const from = Number((cloud() ? query.nextPageToken : query.startAt) ?? 0)
      const size = Math.min(settings.pageSize, Number(query.maxResults))
      const page = shown
        .slice(from, from + size)
        .map((issue) => ({ key: issue.key, fields: fieldsOf(issue) }))
      if (!cloud()) return json({ startAt: from, total: shown.length, issues: page })
      const isLast = from + size >= shown.length
      return json({
        isLast,
        ...(isLast ? {} : { nextPageToken: String(from + size) }),
        issues: page,
      })
    }
    if (path === '/issue/picker') {
      const wanted = (query.query ?? '').toLowerCase()
      const found = issues
        .filter((issue) => `${issue.key} ${issue.summary}`.toLowerCase().includes(wanted))
        .map(({ key, summary }) => ({ key, summaryText: summary }))
      // Jira may list one ticket in both.
      return json({
        sections: [
          { id: 'hs', issues: found },
          { id: 'cs', issues: found },
        ],
      })
    }
    const [, projectKey] = /^\/project\/(\w+)$/.exec(path) ?? []
    if (projectKey) {
      const types = ['Epic', 'Task', 'Bug', 'Subtask']
      return json({
        key: projectKey,
        issueTypes: types.map((name) => ({
          id: `type-${name}`,
          subtask: name === 'Subtask',
          // Data Center says nothing of levels.
          ...(cloud() ? typeOf(name) : { name }),
        })),
      })
    }
    if (path === '/user/assignable/search') {
      const typed = ((cloud() ? query.query : query.username) ?? '')
        .replace(/^\.$/, '')
        .toLowerCase()
      return json(
        settings.people
          .filter((one) => one.displayName.toLowerCase().includes(typed))
          .map((one) =>
            cloud()
              ? { displayName: one.displayName, accountId: one.accountId }
              : { displayName: one.displayName, name: one.name },
          ),
      )
    }
    const [, metaType] = /^\/issue\/createmeta\/\w+\/issuetypes\/type-(\w+)$/.exec(path) ?? []
    if (metaType) {
      const usual = ['summary', 'issuetype', 'project'].map((fieldId) => ({
        fieldId,
        required: true,
        schema: { type: 'string' },
      }))
      const all = [...usual, ...(settings.required[metaType] ?? [])]
      const page = all.slice(Number(query.startAt), Number(query.startAt) + 2)
      // Cloud and Data Center name the list differently.
      return json({ total: all.length, [cloud() ? 'fields' : 'values']: page })
    }
    if (board && under === 'sprint' && method === 'GET') {
      if (settings.noSprintScope) return refuse(403, 'The token may not read sprints.')
      return json({ values: settings.sprints.map((one) => ({ ...one, state: 'active' })) })
    }
    const [, sprintId] = /^\/rest\/agile\/1\.0\/sprint\/(\d+)\/issue$/.exec(path) ?? []
    if (sprintId && method === 'POST') return new Response(null, { status: 204 })
    if (path === '/issue' && method === 'POST') {
      const { fields } = body as {
        fields: {
          project: { key: string }
          issuetype: { id: string }
          summary: string
          description?: Doc | string
          parent?: { key: string }
        }
      }
      if (settings.refuseNew) return refuse(400, settings.refuseNew)
      // Cloud takes a document, and Data Center text.
      if (fields.description && (typeof fields.description === 'string') === cloud()) {
        return refuse(400, 'Description is wrong.')
      }
      const made = `${fields.project.key}-${issues.length + 100}`
      issues.push({
        key: made,
        summary: fields.summary,
        status: '1',
        type: fields.issuetype.id.replace('type-', ''),
        parent: fields.parent?.key,
        description:
          typeof fields.description === 'string' ? text(fields.description) : fields.description,
        comments: [],
      })
      return json({ id: made, key: made }, 201)
    }
    const [, epicKey] = /^\/rest\/agile\/1\.0\/epic\/([\w-]+)\/issue$/.exec(path) ?? []
    if (epicKey && method === 'POST' && !cloud()) {
      for (const key of (body as { issues: string[] }).issues) {
        const moved = find(key)
        if (moved) moved.parent = epicKey
      }
      return new Response(null, { status: 204 })
    }
    const [, key = '', rest = ''] = /^\/issue\/([^/]+)(\/\w+)?$/.exec(path) ?? []
    const issue = find(key)
    if (!issue) return refuse(404, 'Issue does not exist or you do not have permission to see it.')
    if (!rest) {
      return json({
        key,
        fields: fieldsOf(issue),
        names: { customfield_10050: 'Acceptance Criteria', summary: 'Summary' },
      })
    }
    if (rest === '/comment' && method === 'GET') {
      // Newest first, as asked.
      const comments = issue.comments
        .map(({ author, created, body }) => ({ author: { displayName: author }, created, body }))
        .reverse()
      return json({ startAt: 0, maxResults: 20, total: comments.length, comments })
    }
    if (rest === '/comment') {
      const said = body as { body: Doc }
      // Cloud takes a document, and Data Center text.
      if ((typeof said.body === 'string') === cloud()) return refuse(400, 'Comment body is wrong.')
      issue.comments.push({ author: 'Sam', created: new Date().toISOString(), body: said.body })
      return json({ id: String(issue.comments.length) }, 201)
    }
    if (rest === '/transitions' && method === 'GET') {
      return json({ transitions: movesFrom(issue.status) })
    }
    if (rest === '/transitions') {
      const { transition } = body as { transition: { id: string } }
      const move = movesFrom(issue.status).find(({ id }) => id === transition.id)
      if (!move) return refuse(400, 'That transition isn’t available.')
      issue.status = move.to.id
      issue.days = 0
      return new Response(null, { status: 204 })
    }
    return refuse(404, 'Not found')
  }

  /** What the Authorization header must say, where it's asked. */
  function expected(gateway: boolean): string {
    if (!cloud()) return `Bearer ${ACCESS_TOKEN}`
    return `Basic ${Buffer.from(`${EMAIL}:${gateway ? SCOPED_TOKEN : TOKEN}`).toString('base64')}`
  }

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const sent = await request.text()
    const asked = {
      method: request.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body: sent ? JSON.parse(sent) : undefined,
      authorization: request.headers.get('authorization'),
    }
    requests.push(asked)
    const gateway = url.hostname === 'api.atlassian.com'
    const prefix = gateway ? `/ex/jira/${CLOUD_ID}` : settings.under
    if (!url.pathname.startsWith(`${prefix}/`)) return refuse(404, 'Not found')
    let path = url.pathname.slice(prefix.length)
    if (cloud() && !gateway && path === '/_edge/tenant_info') return json({ cloudId: CLOUD_ID })
    if (path === '/rest/api/2/serverInfo' && !gateway) {
      if (!settings.anonymous) return refuse(401, 'Sign in first.')
      return cloud()
        ? json({ baseUrl: OWN_SITE, deploymentType: 'Cloud' })
        : json({ baseUrl: 'http://jira.invalid', deploymentType: 'Server' })
    }
    if (!path.startsWith('/rest/')) return refuse(404, 'Not found')
    if (asked.authorization !== expected(gateway)) {
      return refuse(401, 'Client must be authenticated to access this resource.')
    }
    // Each kind answers its own version of the API only.
    const version = `/rest/api/${cloud() ? 3 : 2}`
    if (path.startsWith(`${version}/`)) path = path.slice(version.length)
    else if (path.startsWith('/rest/api/')) return refuse(404, 'Not found')
    return answer(asked, path)
  }

  return {
    issues,
    requests,
    settings,
    handle,
    statusName: (key: string) => statusOf(find(key)?.status ?? '')?.name,
    /** Serves it on this Mac. */
    async listen() {
      const server = createServer((incoming, outgoing) => {
        const parts: Buffer[] = []
        incoming.on('data', (part: Buffer) => parts.push(part))
        incoming.on('end', async () => {
          const response = await handle(
            new Request(new URL(incoming.url ?? '/', 'http://127.0.0.1'), {
              method: incoming.method,
              headers: incoming.headers as Record<string, string>,
              body: parts.length > 0 ? Buffer.concat(parts) : undefined,
            }),
          )
          outgoing.writeHead(response.status, Object.fromEntries(response.headers))
          outgoing.end(Buffer.from(await response.arrayBuffer()))
        })
      })
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      return {
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        close: () =>
          new Promise<void>((resolve) => {
            server.closeAllConnections()
            server.close(() => resolve())
          }),
      }
    },
  }
}
