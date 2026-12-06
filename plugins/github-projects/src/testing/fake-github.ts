import type { FieldValue } from '../github.ts'

/**
 * A stand-in for GitHub's GraphQL API, for tests: the operations the extension sends, known by
 * their names, with invented projects and issues shaped as GitHub's schema describes them.
 */

export const TOKEN = 'ghp_a-test-token'
/** The token the app signs in with, which the extension never sees. */
export const APP_TOKEN = 'ghu_the-apps-token'
export const LOGIN = 'sam'

const DAY = 24 * 60 * 60 * 1000

export const STATUS = {
  id: 'F_status',
  name: 'Status',
  dataType: 'SINGLE_SELECT',
  options: [
    { id: 'todo', name: 'Todo' },
    { id: 'doing', name: 'In Progress' },
    { id: 'review', name: 'In Review' },
    { id: 'done', name: 'Done' },
  ],
}
export const PRIORITY = {
  id: 'F_priority',
  name: 'Priority',
  dataType: 'SINGLE_SELECT',
  options: [
    { id: 'high', name: 'High' },
    { id: 'low', name: 'Low' },
  ],
}
export const SPRINT = {
  id: 'F_sprint',
  name: 'Sprint',
  dataType: 'ITERATION',
  configuration: {
    iterations: [
      { id: 'it2', title: 'Sprint 2', startDate: '2026-12-08' },
      { id: 'it1', title: 'Sprint 1', startDate: '2026-11-24' },
    ],
    completedIterations: [],
  },
}

const owner = (login: string, kind: 'Organization' | 'User') => ({ __typename: kind, login })

export const PROJECTS = [
  {
    id: 'PVT_roadmap',
    number: 5,
    title: 'Roadmap',
    closed: false,
    url: 'https://github.com/orgs/acme/projects/5',
    owner: owner('acme', 'Organization'),
    fields: [{ id: 'F_title', name: 'Title', dataType: 'TITLE' }, STATUS, PRIORITY, SPRINT],
  },
  {
    id: 'PVT_personal',
    number: 2,
    title: 'Personal',
    closed: false,
    url: 'https://github.com/users/sam/projects/2',
    owner: owner('sam', 'User'),
    fields: [STATUS],
  },
  {
    id: 'PVT_old',
    number: 1,
    title: 'Old',
    closed: true,
    url: 'https://github.com/users/sam/projects/1',
    owner: owner('sam', 'User'),
    fields: [STATUS],
  },
  // Not listed: another organisation's, found by its address.
  {
    id: 'PVT_public',
    number: 9,
    title: 'Open source',
    closed: false,
    url: 'https://github.com/orgs/beacon/projects/9',
    owner: owner('beacon', 'Organization'),
    fields: [STATUS],
  },
]

/** The repositories, with what a new issue in one can have. */
export const REPOSITORIES = [
  {
    id: 'R_atlas',
    nameWithOwner: 'acme/atlas',
    hasIssuesEnabled: true,
    labels: [
      { id: 'L_bug', name: 'bug', description: 'Something is broken' },
      { id: 'L_docs', name: 'documentation', description: null },
    ],
    milestones: [{ id: 'M_v1', title: 'v1' }],
  },
  {
    id: 'R_beacon',
    nameWithOwner: 'acme/beacon',
    hasIssuesEnabled: false,
    labels: [],
    milestones: [],
  },
]
const PEOPLE: Record<string, string> = { sam: 'U_sam', alex: 'U_alex' }

interface FakeIssue {
  kind: 'Issue' | 'PullRequest'
  id: string
  repository: string
  number: number
  title: string
  body: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  /** Days since it was closed. */
  closedDaysAgo?: number
  assignees: string[]
  labels: string[]
  milestone?: string
  comments: { author: string; createdAt: string; body: string }[]
}

interface FakeDraft {
  id: string
  title: string
  body: string
  assignees: string[]
}

interface FakeItem {
  id: string
  project: string
  /** An issue's or draft's id. */
  content: string
  /** By field id: a single select's option id, or an iteration's id. */
  values: Record<string, string>
  archived?: boolean
}

export interface Asked {
  operation: string
  variables: Record<string, unknown>
  authorization: string | null
}

const NAMES: Record<string, string> = { sam: 'Sam Lee', alex: 'Alex Kim' }
const person = (login: string) => ({ login, name: NAMES[login] ?? null })

export function createFakeGitHub() {
  const issues: FakeIssue[] = [
    {
      kind: 'Issue',
      id: 'I_1',
      repository: 'acme/atlas',
      number: 1,
      title: 'Fix the sign-in form',
      body: 'The button does nothing.\n\n- [ ] Signing in works.',
      state: 'OPEN',
      assignees: ['sam'],
      labels: ['bug'],
      milestone: 'v1',
      comments: [
        { author: 'alex', createdAt: '2026-11-02T10:00:00Z', body: 'First.' },
        { author: 'sam', createdAt: '2026-11-03T10:00:00Z', body: 'Second.' },
      ],
    },
    {
      kind: 'Issue',
      id: 'I_2',
      repository: 'acme/atlas',
      number: 2,
      title: 'Write the guide',
      body: '',
      state: 'CLOSED',
      closedDaysAgo: 10,
      assignees: ['alex'],
      labels: [],
      comments: [],
    },
    {
      kind: 'PullRequest',
      id: 'PR_3',
      repository: 'acme/beacon',
      number: 3,
      title: 'Speed up the build',
      body: 'Caches more.',
      state: 'OPEN',
      assignees: [],
      labels: [],
      comments: [],
    },
  ]
  const drafts: FakeDraft[] = [
    { id: 'DI_1', title: 'Plan the launch', body: 'Dates and who.', assignees: [] },
  ]
  const items: FakeItem[] = [
    {
      id: 'PVTI_1',
      project: 'PVT_roadmap',
      content: 'I_1',
      values: { F_status: 'todo', F_priority: 'high', F_sprint: 'it1' },
    },
    { id: 'PVTI_2', project: 'PVT_roadmap', content: 'I_2', values: {} },
    {
      id: 'PVTI_3',
      project: 'PVT_roadmap',
      content: 'PR_3',
      values: { F_status: 'review', F_priority: 'low' },
    },
    { id: 'PVTI_4', project: 'PVT_roadmap', content: 'DI_1', values: { F_status: 'todo' } },
    { id: 'PVTI_5', project: 'PVT_roadmap', content: 'I_2', values: {}, archived: true },
  ]
  /** Comments made, by the id of what they're on. */
  const comments: { subject: string; body: string }[] = []
  const requests: Asked[] = []
  const settings = {
    /** How many items a page holds, however many are asked for. */
    pageSize: 100,
    /** Whether the app's GitHub App may reach projects, as one without that permission can't. */
    appReachesProjects: true,
  }

  const project = (id: unknown) => PROJECTS.find((one) => one.id === id)
  const summary = ({ fields: _, ...rest }: (typeof PROJECTS)[number]) => rest

  function issueNode(issue: FakeIssue) {
    const closedAt =
      issue.closedDaysAgo === undefined
        ? null
        : new Date(Date.now() - issue.closedDaysAgo * DAY).toISOString()
    return {
      __typename: issue.kind,
      id: issue.id,
      number: issue.number,
      title: issue.title,
      url: `https://github.com/${issue.repository}/${issue.kind === 'Issue' ? 'issues' : 'pull'}/${issue.number}`,
      body: issue.body,
      state: issue.state,
      closedAt,
      ...(issue.kind === 'PullRequest' ? { merged: issue.state === 'MERGED', isDraft: false } : {}),
      author: { login: 'alex' },
      repository: { nameWithOwner: issue.repository },
      assignees: { nodes: issue.assignees.map(person) },
      labels: { nodes: issue.labels.map((name) => ({ name })) },
      milestone: issue.milestone ? { title: issue.milestone, number: 1 } : null,
      comments: {
        nodes: issue.comments.map(({ author, createdAt, body }) => ({
          author: { login: author },
          createdAt,
          body,
        })),
      },
      ...(issue.kind === 'Issue' ? { parent: null, subIssues: { nodes: [] } } : {}),
    }
  }

  function itemNode(item: FakeItem) {
    const fields = project(item.project)?.fields ?? []
    const issue = issues.find((one) => one.id === item.content)
    const draft = drafts.find((one) => one.id === item.content)
    const values = Object.entries(item.values).flatMap(([fieldId, value]): FieldValue[] => {
      const field = fields.find((one) => one.id === fieldId)
      if (!field) return []
      const named = { field: { id: field.id, name: field.name } }
      if ('options' in field) {
        const option = field.options?.find((one) => one.id === value)
        return [
          {
            __typename: 'ProjectV2ItemFieldSingleSelectValue',
            optionId: value,
            name: option?.name,
            ...named,
          },
        ]
      }
      const iteration = SPRINT.configuration.iterations.find((one) => one.id === value)
      return [
        {
          __typename: 'ProjectV2ItemFieldIterationValue',
          iterationId: value,
          title: iteration?.title,
          startDate: iteration?.startDate,
          ...named,
        },
      ]
    })
    return {
      id: item.id,
      isArchived: !!item.archived,
      // Every item has a title value, which isn't asked about: an empty object.
      fieldValues: { nodes: [{ __typename: 'ProjectV2ItemFieldTextValue' }, ...values] },
      content: issue
        ? issueNode(issue)
        : draft
          ? {
              __typename: 'DraftIssue',
              id: draft.id,
              title: draft.title,
              assignees: { nodes: draft.assignees.map(person) },
            }
          : null,
    }
  }

  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
  const missing = (message: string) =>
    json({ data: null, errors: [{ type: 'NOT_FOUND', message }] })

  function answer(operation: string, v: Record<string, unknown>): Response {
    switch (operation) {
      case 'Me':
        return json({ data: { viewer: person(LOGIN) } })
      case 'Projects': {
        const of = (login: string) =>
          PROJECTS.filter((one) => one.owner.login === login).map(summary)
        // As a fine-grained token sees an organisation it wasn't given.
        return json({
          data: {
            viewer: {
              projectsV2: { nodes: of('sam') },
              organizations: {
                nodes: [{ projectsV2: { nodes: of('acme') } }, { projectsV2: null }],
              },
            },
          },
          errors: [
            { type: 'FORBIDDEN', message: 'Resource not accessible by personal access token' },
          ],
        })
      }
      case 'ProjectAt': {
        const found = PROJECTS.find((one) => one.owner.login === v.owner && one.number === v.number)
        return json({ data: { owner: found ? { projectV2: summary(found) } : null } })
      }
      case 'Project': {
        const found = project(v.id)
        if (!found) return missing('Could not resolve to a node.')
        // Fields of kinds the query doesn't ask about come as empty objects.
        const fields = found.fields.map((field) => (field.dataType === 'TITLE' ? {} : field))
        return json({ data: { node: { ...summary(found), fields: { nodes: fields } } } })
      }
      case 'Items': {
        const all = items.filter((one) => one.project === v.id)
        const from = Number(v.after ?? 0)
        const page = all.slice(from, from + settings.pageSize)
        const more = from + settings.pageSize < all.length
        return json({
          data: {
            node: {
              items: {
                nodes: page.map(itemNode),
                pageInfo: {
                  hasNextPage: more,
                  endCursor: more ? String(from + settings.pageSize) : null,
                },
              },
            },
          },
        })
      }
      case 'Item': {
        const found = items.find((one) => one.id === v.id)
        if (!found) return missing('Could not resolve to a node.')
        return json({ data: { node: itemNode(found) } })
      }
      case 'SetOption':
      case 'ClearOption': {
        const found = items.find((one) => one.id === v.item && one.project === v.project)
        if (!found) return missing('Could not resolve to a ProjectV2Item.')
        if (operation === 'SetOption') found.values[String(v.field)] = String(v.option)
        else delete found.values[String(v.field)]
        return json({ data: { result: { projectV2Item: { id: found.id } } } })
      }
      case 'Issue': {
        const found = issues.find(
          (one) => one.repository === `${v.owner}/${v.name}` && one.number === v.number,
        )
        if (!found) {
          return missing(`Could not resolve to a Repository with the name '${v.owner}/${v.name}'.`)
        }
        return json({ data: { repository: { issueOrPullRequest: issueNode(found) } } })
      }
      case 'Draft': {
        const found = drafts.find((one) => one.id === v.id)
        if (!found) return missing('Could not resolve to a node.')
        return json({
          data: {
            node: { ...found, assignees: { nodes: found.assignees.map(person) } },
          },
        })
      }
      case 'IssueRepository': {
        const found = REPOSITORIES.find(
          (one) => one.nameWithOwner.toLowerCase() === `${v.owner}/${v.name}`.toLowerCase(),
        )
        if (!found)
          return missing(`Could not resolve to a Repository with the name '${v.owner}/${v.name}'.`)
        const { labels, milestones, ...rest } = found
        return json({
          data: {
            repository: { ...rest, labels: { nodes: labels }, milestones: { nodes: milestones } },
          },
        })
      }
      case 'Person': {
        const id = PEOPLE[String(v.login)]
        return id ? json({ data: { user: { id } } }) : missing('Could not resolve to a User.')
      }
      case 'CreateIssue': {
        const repo = REPOSITORIES.find((one) => one.id === v.repository)
        if (!repo) return missing('Could not resolve to a node.')
        const logins = Object.entries(PEOPLE)
        const issue: FakeIssue = {
          kind: 'Issue',
          id: `I_${issues.length + 1}`,
          repository: repo.nameWithOwner,
          number: Math.max(0, ...issues.map((one) => one.number)) + 1,
          title: String(v.title),
          body: String(v.body ?? ''),
          state: 'OPEN',
          assignees: (v.assignees as string[]).flatMap(
            (id) => logins.find(([, one]) => one === id)?.[0] ?? [],
          ),
          labels: (v.labels as string[]).flatMap(
            (id) => repo.labels.find((one) => one.id === id)?.name ?? [],
          ),
          ...(v.milestone
            ? { milestone: repo.milestones.find((one) => one.id === v.milestone)?.title }
            : {}),
          comments: [],
        }
        issues.push(issue)
        return json({
          data: {
            createIssue: {
              issue: {
                id: issue.id,
                number: issue.number,
                url: `https://github.com/${issue.repository}/issues/${issue.number}`,
              },
            },
          },
        })
      }
      case 'AddToProject': {
        if (!project(v.project)) return missing('Could not resolve to a node.')
        const id = `PVTI_${items.length + 1}`
        items.push({ id, project: String(v.project), content: String(v.content), values: {} })
        return json({ data: { addProjectV2ItemById: { item: { id } } } })
      }
      case 'AddDraft': {
        if (!project(v.project)) return missing('Could not resolve to a node.')
        const draft = {
          id: `DI_${drafts.length + 1}`,
          title: String(v.title),
          body: String(v.body ?? ''),
          assignees: [],
        }
        drafts.push(draft)
        const id = `PVTI_${items.length + 1}`
        items.push({ id, project: String(v.project), content: draft.id, values: {} })
        return json({ data: { addProjectV2DraftIssue: { projectItem: { id } } } })
      }
      case 'SetIteration': {
        const found = items.find((one) => one.id === v.item && one.project === v.project)
        if (!found) return missing('Could not resolve to a ProjectV2Item.')
        found.values[String(v.field)] = String(v.iteration)
        return json({ data: { result: { projectV2Item: { id: found.id } } } })
      }
      case 'Comment': {
        comments.push({ subject: String(v.subject), body: String(v.body) })
        return json({ data: { addComment: { clientMutationId: null } } })
      }
      case 'Search': {
        const query = String(v.query)
        const owners = [...query.matchAll(/user:(\S+)/g)].map((match) => match[1])
        const words = query
          .split(/\s+/)
          .filter((word) => word && !word.includes(':'))
          .map((word) => word.toLowerCase())
        const found = issues.filter(
          (one) =>
            owners.includes(one.repository.split('/')[0]) &&
            words.every((word) => one.title.toLowerCase().includes(word)),
        )
        return json({
          data: {
            search: {
              nodes: found.map((one) => ({
                number: one.number,
                title: one.title,
                repository: { nameWithOwner: one.repository },
              })),
            },
          },
        })
      }
      default:
        return json({ errors: [{ message: `Unknown operation ${operation}` }] })
    }
  }

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (request.method !== 'POST' || url.href !== 'https://api.github.com/graphql') {
      return json({ message: 'Not Found' }, 404)
    }
    const { query, variables = {} } = JSON.parse(await request.text())
    const operation = /^\s*(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? ''
    const authorization = request.headers.get('authorization')
    requests.push({ operation, variables, authorization })
    if (authorization === `bearer ${APP_TOKEN}`) {
      const ofProjects = [
        'Projects',
        'ProjectAt',
        'Project',
        'Items',
        'Item',
        'SetOption',
        'SetIteration',
        'AddToProject',
        'AddDraft',
      ]
      if (!settings.appReachesProjects && ofProjects.includes(operation)) {
        return json({
          data: null,
          errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }],
        })
      }
      return answer(operation, variables)
    }
    if (authorization !== `bearer ${TOKEN}`) {
      return json({ message: 'Bad credentials' }, 401)
    }
    return answer(operation, variables)
  }

  return {
    issues,
    drafts,
    items,
    comments,
    requests,
    settings,
    handle,
    /** The name of an item's status, if it has one. */
    statusOf: (itemId: string) => {
      const option = items.find((one) => one.id === itemId)?.values.F_status
      return STATUS.options.find((one) => one.id === option)?.name
    },
  }
}
