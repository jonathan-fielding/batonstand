import type { Http } from '@batonstand/extension-api'
import type { KnownField } from './custom-fields.ts'
import type { Doc } from './markdown.ts'

/**
 * The parts of Jira's REST API this uses: Cloud's, with an email and an API token, and Data
 * Center's, with a personal access token. Requests go through the app, which allows only the
 * addresses the user accepted.
 */

export interface Account {
  kind: 'cloud' | 'datacenter'
  /** Where its pages are, which links go to: `https://acme.atlassian.net`. */
  site: string
  /** Where its API answers; for a token with scopes, Atlassian's own address for the site. */
  api: string
  /** Empty for Data Center. */
  email: string
  token: string
  /** A Cloud token with scopes. */
  scoped: boolean
}

/** What a token with scopes needs for all of this; `write:jira-work` only to move and comment. */
export const SCOPES = [
  'read:jira-user',
  'read:jira-work',
  'write:jira-work',
  'read:board-scope:jira-software',
  'read:board-scope.admin:jira-software',
  'read:project:jira',
  'read:issue-details:jira',
  // To offer the site's fields to show on a board.
  'read:field:jira',
  // To put a new ticket in a sprint.
  'read:sprint:jira-software',
  'write:sprint:jira-software',
]

export class JiraError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

export interface Board {
  id: number
  name: string
  type?: string
  location?: { projectKey?: string }
}

export interface BoardConfiguration {
  /** `scrum`, `kanban` or `simple`. */
  type?: string
  /** A Kanban board's own narrowing of what it shows. */
  subQuery?: { query?: string }
  columnConfig: {
    constraintType?: string
    columns: { name: string; max?: number; statuses: { id: string }[] }[]
  }
}

interface Named {
  name?: string
}

/** Where an issue's type sits: 1 for an epic, 0 for most, -1 for a subtask. */
interface IssueType extends Named {
  hierarchyLevel?: number
}

export interface Person {
  displayName?: string
  /** Cloud's. */
  accountId?: string
  /** Data Center's. */
  name?: string
}

export interface Status extends Named {
  id: string
}

export interface Issue {
  key: string
  /** The names of its fields by their ids, where asked for. */
  names?: Record<string, string>
  fields: {
    summary?: string
    description?: Doc | null
    status?: Status
    issuetype?: IssueType
    priority?: (Named & { id?: string }) | null
    assignee?: Person | null
    reporter?: Person | null
    labels?: string[]
    parent?: { key: string; fields?: { summary?: string; issuetype?: IssueType } }
    /** A company-managed project's epic, as the board's API gives it. */
    epic?: { key?: string; name?: string; summary?: string } | null
    subtasks?: { key: string; fields?: { summary?: string; status?: Named } }[]
    [field: string]: unknown
  }
}

export interface Comment {
  author?: Person
  created?: string
  body?: Doc
}

export interface Project {
  key: string
  issueTypes: (IssueType & { id: string; name: string; subtask?: boolean })[]
}

/** A field of a new issue, as Jira describes it for a project and type. */
export interface CreateField {
  fieldId: string
  name?: string
  required?: boolean
  hasDefaultValue?: boolean
  schema?: { type?: string; items?: string; system?: string; custom?: string }
  allowedValues?: { id?: string; name?: string; value?: string }[]
}

export interface Sprint {
  id: number
  name: string
}

export interface NewIssue {
  project: string
  /** An issue type's id. */
  type: string
  summary: string
  description: string
  /** The epic it goes under. */
  epic?: string
  /** Any other fields, by their ids, as Jira takes them. */
  others?: Record<string, unknown>
}

export interface Transition {
  id: string
  to: Status
}

/** The most cards read from a board. */
export const MOST_ISSUES = 1000
/** The most boards offered to choose from. */
export const MOST_BOARDS = 200
const COMMENTS = 20

/** Where a page of issues starts: Cloud gives a token, Data Center counts. */
type PageStart = { token?: string; at?: number }

const KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/
export const isIssueKey = (text: string) => KEY.test(text)

function parsed(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** Why Jira refused a token, in words to show. */
function unaccepted({ kind, scoped }: Account): string {
  const what = kind === 'cloud' ? 'the email and API token' : 'the personal access token'
  const scopes = scoped ? ` A token with scopes needs: ${SCOPES.join(', ')}.` : ''
  return `Jira didn’t accept ${what}. Tokens expire: run “Jira: Connect” to give it a new one.${scopes}`
}

/** Why Jira refused, in words to show. */
function explain(account: Account, status: number, data: unknown): string {
  if (status === 401) return unaccepted(account)
  if (status === 429) return 'Jira is asking for fewer requests. Try again shortly.'
  const { errorMessages, errors } = (data ?? {}) as {
    errorMessages?: string[]
    errors?: Record<string, string>
  }
  const said = [...(errorMessages ?? []), ...Object.values(errors ?? {})].join(' ')
  return said ? `Jira: ${said.slice(0, 300)}` : `Jira answered ${status}.`
}

/**
 * Plain text in Cloud's document format: a paragraph for each block of lines, the last ending in
 * a link if there is one.
 */
function textDoc(text: string, link?: string): Doc {
  const paragraphs: Doc[][] = text.split(/\n\s*\n/).map((block) =>
    block.split(/\r?\n/).flatMap((line, i) => [
      ...(i > 0 ? [{ type: 'hardBreak' }] : []),
      // The format has no empty text.
      ...(line ? [{ type: 'text', text: line }] : []),
    ]),
  )
  if (link) {
    paragraphs
      .at(-1)
      ?.push({ type: 'text', text: link, marks: [{ type: 'link', attrs: { href: link } }] })
  }
  return {
    type: 'doc',
    version: 1,
    content: paragraphs.map((content) => ({ type: 'paragraph', content })),
  }
}

/** How long what Jira says of a project's fields and people is kept. */
export const CACHE_MS = 30 * 60 * 1000

/** What was read lately, by site, account and what was asked. Outlives each connection. */
const remembered = new Map<string, { at: number; value: Promise<unknown> }>()

/** Reads once in {@link CACHE_MS}; a read that fails is forgotten. */
function lately<T>(key: string, read: () => Promise<T>): Promise<T> {
  const found = remembered.get(key)
  if (found && Date.now() - found.at < CACHE_MS) return found.value as Promise<T>
  const value = read()
  remembered.set(key, { at: Date.now(), value })
  value.catch(() => {
    if (remembered.get(key)?.value === value) remembered.delete(key)
  })
  return value
}

/** Forgets what was kept; for tests. */
export const forgetCached = () => remembered.clear()

export function createJira(account: Account, http: Http) {
  const { kind, site, api, email, token } = account
  const cloud = kind === 'cloud'
  const authorization = cloud
    ? `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`
    : `Bearer ${token}`
  /** Cloud's third version, and Data Center's second. */
  const rest = cloud ? '/rest/api/3' : '/rest/api/2'

  async function request<T>(
    path: string,
    query: Record<string, string | number | undefined> = {},
    body?: unknown,
  ): Promise<T> {
    // Added to the end: the API may sit under a path.
    const url = new URL(`${api}${path}`)
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(key, String(value))
    }
    const response = await http.fetch(url.href, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        accept: 'application/json',
        authorization,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    const data = parsed(text)
    // Some requests with a bad token are answered as if from nobody.
    if (response.headers.get('x-seraph-loginreason')?.includes('AUTHENTICATED_FAILED')) {
      throw new JiraError(unaccepted(account), 401)
    }
    if (!response.ok) {
      throw new JiraError(explain(account, response.status, data), response.status)
    }
    if (text && data === undefined) {
      throw new JiraError(
        'Jira’s answer couldn’t be read. Is the site’s address right?',
        response.status,
      )
    }
    return data as T
  }

  async function readCreateFields(project: string, type: string): Promise<CreateField[]> {
    const path = `${rest}/issue/createmeta/${encodeURIComponent(project)}/issuetypes/${encodeURIComponent(type)}`
    const fields: CreateField[] = []
    for (;;) {
      // Cloud and Data Center name the list differently.
      const page = await request<{
        fields?: CreateField[]
        values?: CreateField[]
        total?: number
      }>(path, { startAt: fields.length, maxResults: 50 })
      const found = page.fields ?? page.values ?? []
      fields.push(...found)
      if (found.length === 0 || fields.length >= (page.total ?? 0)) return fields
    }
  }

  const ISSUE_FIELDS = 'summary,status,assignee,issuetype,priority,parent,epic'

  /** A page of a board's issues, and what asks for the next one; nothing after the last. */
  async function issuesPage(
    boardId: number,
    jql: string | undefined,
    after: PageStart,
    extra: string[],
  ) {
    const query = { fields: [ISSUE_FIELDS, ...extra].join(','), maxResults: 100, jql }
    if (cloud) {
      const page = await request<{ issues: Issue[]; isLast?: boolean; nextPageToken?: string }>(
        `/rest/software/1.0/board/${boardId}/issue`,
        { ...query, nextPageToken: after.token },
      )
      const token = page.isLast ? undefined : page.nextPageToken
      return { issues: page.issues, next: token ? { token } : undefined }
    }
    const page = await request<{ issues: Issue[]; total: number }>(
      `/rest/agile/1.0/board/${boardId}/issue`,
      { ...query, startAt: after.at ?? 0 },
    )
    const at = (after.at ?? 0) + page.issues.length
    const more = page.issues.length > 0 && at < page.total
    return { issues: page.issues, next: more ? { at } : undefined }
  }

  const issuePath = (key: string, under = '') => {
    if (!isIssueKey(key)) throw new Error(`${key} isn’t a ticket’s key.`)
    return `${rest}/issue/${key}${under}`
  }

  return {
    cloud,
    site,
    /** Fails unless the token is accepted. */
    myself: () => request<Person>(`${rest}/myself`),
    /** Boards whose names hold `name`, and whether there are more than were read. */
    async boards(name?: string) {
      const boards: Board[] = []
      for (;;) {
        const page = await request<{ values: Board[]; isLast?: boolean }>('/rest/agile/1.0/board', {
          startAt: boards.length,
          maxResults: 50,
          name,
        })
        boards.push(...page.values)
        if (page.isLast !== false || page.values.length === 0) return { boards, more: false }
        if (boards.length >= MOST_BOARDS) return { boards, more: true }
      }
    },
    configuration: (boardId: number) =>
      request<BoardConfiguration>(`/rest/agile/1.0/board/${boardId}/configuration`),
    /** The fields the site has, its own among them. */
    async fields(): Promise<KnownField[]> {
      const all = await request<{ id: string; name?: string; custom?: boolean }[]>(`${rest}/field`)
      return all.flatMap(({ id, name, custom }) => (name ? [{ id, name, custom }] : []))
    },
    /**
     * A board's issues in its order, and whether there are more than were read; `extra` names
     * fields to read besides the usual.
     */
    async boardIssues(boardId: number, jql?: string, extra: string[] = []) {
      const issues: Issue[] = []
      let after: PageStart | undefined = {}
      while (after && issues.length < MOST_ISSUES) {
        const page: { issues: Issue[]; next: PageStart | undefined } = await issuesPage(
          boardId,
          jql,
          after,
          extra.filter((id) => /^[\w-]+$/.test(id)),
        )
        issues.push(...page.issues)
        after = page.next
      }
      return { issues, more: after !== undefined }
    },
    /** A ticket with all its fields, and their names. */
    issue: async (key: string) =>
      request<Issue>(issuePath(key), { fields: '*all', expand: 'names' }),
    /** Its latest comments, oldest of them first. */
    async comments(key: string): Promise<Comment[]> {
      const page = await request<{ comments: Comment[] }>(issuePath(key, '/comment'), {
        orderBy: '-created',
        maxResults: COMMENTS,
      })
      return page.comments.reverse()
    },
    status: async (key: string) =>
      (await request<Issue>(issuePath(key), { fields: 'status' })).fields.status,
    /** The moves its workflow allows from where it is. */
    transitions: async (key: string) =>
      (await request<{ transitions: Transition[] }>(issuePath(key, '/transitions'))).transitions,
    transition: async (key: string, id: string) =>
      request<void>(issuePath(key, '/transitions'), {}, { transition: { id } }),
    comment: async (key: string, text: string, link?: string) =>
      request<void>(
        issuePath(key, '/comment'),
        {},
        // Data Center takes plain text.
        { body: cloud ? textDoc(text, link) : `${text}${link ?? ''}` },
      ),
    /** A project, with the types of issue it has. */
    project: (key: string) => request<Project>(`${rest}/project/${encodeURIComponent(key)}`),
    /** The fields an issue of a project and type can be made with. */
    createFields: (project: string, type: string): Promise<CreateField[]> =>
      lately(`${api}|${email}|fields|${project}|${type}`, () => readCreateFields(project, type)),
    /** The people an issue of a project can be given to, as a field's choices. */
    assignable: (project: string, query = ''): Promise<NonNullable<CreateField['allowedValues']>> =>
      // What was typed isn't kept long: the first people, asked for most, are.
      lately(`${api}|${email}|people|${project}|${query.toLowerCase()}`, async () => {
        const people = await request<Person[]>(`${rest}/user/assignable/search`, {
          project,
          // Cloud's name for what Data Center calls `username`.
          ...(cloud ? { query: query || undefined } : { username: query || '.' }),
          maxResults: query ? 50 : 200,
        })
        return people.flatMap((one) => {
          const id = cloud ? one.accountId : one.name
          const name = one.displayName ?? id
          return id && name ? [{ id, name }] : []
        })
      }),
    /** A person as a field takes them. */
    person: (id: string) => (cloud ? { accountId: id } : { name: id }),
    /** Long text as a field takes it: a document on Cloud, and Data Center as it is. */
    text: (text: string): Doc | string => (cloud ? textDoc(text) : text),
    /** The sprints a board is running. */
    activeSprints: async (boardId: number) =>
      (
        await request<{ values: Sprint[] }>(`/rest/agile/1.0/board/${boardId}/sprint`, {
          state: 'active',
        })
      ).values,
    addToSprint: (sprint: number, key: string) =>
      request<void>(`/rest/agile/1.0/sprint/${sprint}/issue`, {}, { issues: [key] }),
    /** Makes an issue and gives its key. */
    async create({ project, type, summary, description, epic, others }: NewIssue): Promise<string> {
      const { key } = await request<{ key: string }>(
        `${rest}/issue`,
        {},
        {
          fields: {
            ...others,
            project: { key: project },
            issuetype: { id: type },
            summary,
            // Data Center takes plain text.
            ...(description ? { description: cloud ? textDoc(description) : description } : {}),
            ...(epic && cloud ? { parent: { key: epic } } : {}),
          },
        },
      )
      return key
    },
    /** Data Center keeps an issue's epic in a field of each site's own: this sets it. */
    async addToEpic(epic: string, key: string): Promise<void> {
      if (!isIssueKey(epic)) throw new Error(`${epic} isn’t a ticket’s key.`)
      await request<void>(`/rest/agile/1.0/epic/${epic}/issue`, {}, { issues: [key] })
    },
    /** Tickets that look like what's been typed. */
    async pick(query: string) {
      const found = await request<{
        sections: { issues: { key: string; summaryText?: string }[] }[]
      }>(`${rest}/issue/picker`, { query, currentJQL: 'order by updated DESC' })
      // One may be in both the list of those seen lately and the search.
      const all = found.sections.flatMap((section) => section.issues)
      return [...new Map(all.map((issue) => [issue.key, issue])).values()]
    },
  }
}

export type Jira = ReturnType<typeof createJira>
