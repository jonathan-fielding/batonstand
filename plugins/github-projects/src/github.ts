import type { GitHub as AppGitHub, Http, Json } from '@batonstand/extension-api'

/**
 * The parts of GitHub's GraphQL API this uses: through the app's own GitHub sign-in, or with a
 * personal access token of the extension's own, which the app sends only to `api.github.com`.
 */

export const API = 'https://api.github.com/graphql'

/** What a classic token needs for all of this. */
export const CLASSIC_SCOPES = ['project', 'repo', 'read:org']

export class GitHubError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** GitHub wouldn't let Batonstand's GitHub App see it. */
    readonly appCant = false,
  ) {
    super(message)
  }
}

export interface Person {
  login: string
  name?: string | null
}

/** A project, as listed to choose from. */
export interface ProjectSummary {
  id: string
  number: number
  title: string
  closed?: boolean
  url?: string
  owner?: { login?: string; __typename?: string }
}

export interface Option {
  id: string
  name: string
}

export interface Iteration {
  id: string
  title: string
  startDate?: string
}

/** One of a project's fields. Only some kinds are of use here. */
export interface Field {
  id: string
  name: string
  dataType?: string
  /** A single select's choices, in their order. */
  options?: Option[]
  /** An iteration field's iterations, current and coming. */
  configuration?: { iterations?: Iteration[]; completedIterations?: Iteration[] }
}

export interface Project extends ProjectSummary {
  fields: Field[]
}

/** The value an item has for one of the project's fields. */
export interface FieldValue {
  __typename?: string
  field?: { id?: string; name?: string }
  /** A single select's. */
  optionId?: string
  name?: string
  /** An iteration's. */
  iterationId?: string
  title?: string
  startDate?: string
}

export interface Content {
  __typename: 'Issue' | 'PullRequest' | 'DraftIssue'
  id?: string
  number?: number
  title?: string
  url?: string
  state?: string
  closedAt?: string | null
  merged?: boolean
  isDraft?: boolean
  repository?: { nameWithOwner: string }
  assignees?: { nodes: Person[] }
  labels?: { nodes: { name: string }[] }
  milestone?: { title: string; number?: number } | null
}

export interface Item {
  id: string
  isArchived?: boolean
  fieldValues?: { nodes: FieldValue[] }
  /** Null for an item whose issue the token may not read. */
  content: Content | null
}

export interface Comment {
  author?: { login?: string } | null
  createdAt?: string
  body?: string
}

/** An issue or a pull request, with what an agent reads of it. */
export interface Issue {
  __typename: 'Issue' | 'PullRequest'
  id: string
  number: number
  title: string
  url: string
  body?: string
  state?: string
  merged?: boolean
  author?: { login?: string } | null
  repository: { nameWithOwner: string }
  assignees?: { nodes: Person[] }
  labels?: { nodes: { name: string }[] }
  milestone?: { title: string } | null
  parent?: { number: number; title: string; repository?: { nameWithOwner: string } } | null
  subIssues?: { nodes: { number: number; title: string; state?: string }[] }
  comments?: { nodes: Comment[] }
}

/** What a new issue in a repository can be given. */
export interface IssueRepository {
  id: string
  nameWithOwner: string
  hasIssuesEnabled?: boolean
  labels?: { nodes: { id: string; name: string; description?: string | null }[] }
  milestones?: { nodes: { id: string; title: string }[] }
}

export interface NewIssue {
  repository: string
  title: string
  body: string
  labels?: string[]
  milestone?: string
  assignees?: string[]
}

export interface Draft {
  id: string
  title: string
  body?: string
  assignees?: { nodes: Person[] }
}

/** The most items read from a project. */
export const MOST_ITEMS = 1000
/** The most projects offered to choose from. */
export const MOST_PROJECTS = 200
const COMMENTS = 20

/** `owner/name#123`, as GitHub writes a reference to an issue. */
const REFERENCE = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})#(\d{1,9})$/
/** Its address: `https://github.com/owner/name/issues/123`, or `/pull/123`. */
const ADDRESS =
  /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})\/(?:issues|pull)\/(\d{1,9})\/?(?:[?#].*)?$/

export interface Reference {
  owner: string
  name: string
  number: number
}

/** An issue's reference from `owner/name#123` or its address; undefined from anything else. */
export function parseReference(text: string): Reference | undefined {
  const typed = text.trim()
  const [, owner, name, number] = REFERENCE.exec(typed) ?? ADDRESS.exec(typed) ?? []
  return owner && name && number ? { owner, name, number: Number(number) } : undefined
}

export const referenceText = ({ owner, name, number }: Reference) => `${owner}/${name}#${number}`

/** Why GitHub refused, in words to show. */
function explain(status: number, said: string): string {
  if (status === 401) {
    return 'GitHub didn’t accept the token. Tokens expire: run “GitHub Projects: Connect” to give it a new one.'
  }
  if (status === 403 || status === 429) {
    return said
      ? `GitHub: ${said.slice(0, 300)}`
      : 'GitHub is asking for fewer requests. Try again shortly.'
  }
  return said ? `GitHub: ${said.slice(0, 300)}` : `GitHub answered ${status}.`
}

const ITEM_FIELDS = `
  id
  isArchived
  fieldValues(first: 30) {
    nodes {
      __typename
      ... on ProjectV2ItemFieldSingleSelectValue {
        optionId
        name
        field { ... on ProjectV2FieldCommon { id name } }
      }
      ... on ProjectV2ItemFieldIterationValue {
        iterationId
        title
        startDate
        field { ... on ProjectV2FieldCommon { id name } }
      }
    }
  }
  content {
    __typename
    ... on DraftIssue { id title assignees(first: 10) { nodes { login name } } }
    ... on Issue {
      id number title url state closedAt
      repository { nameWithOwner }
      assignees(first: 10) { nodes { login name } }
      labels(first: 10) { nodes { name } }
      milestone { title number }
    }
    ... on PullRequest {
      id number title url state closedAt merged isDraft
      repository { nameWithOwner }
      assignees(first: 10) { nodes { login name } }
      labels(first: 10) { nodes { name } }
      milestone { title number }
    }
  }`

const PROJECT_SUMMARY =
  'id number title closed url owner { __typename ... on User { login } ... on Organization { login } }'

const PROJECT = `
  ${PROJECT_SUMMARY}
  fields(first: 50) {
    nodes {
      ... on ProjectV2FieldCommon { id name dataType }
      ... on ProjectV2SingleSelectField { options { id name } }
      ... on ProjectV2IterationField {
        configuration {
          iterations { id title startDate }
          completedIterations { id title startDate }
        }
      }
    }
  }`

const ISSUE_FIELDS = `
  __typename id number title url body state
  author { login }
  repository { nameWithOwner }
  assignees(first: 10) { nodes { login name } }
  labels(first: 20) { nodes { name } }
  milestone { title }
  comments(last: ${COMMENTS}) { nodes { author { login } createdAt body } }`

interface Page<T> {
  nodes: T[]
  pageInfo: { hasNextPage: boolean; endCursor: string | null }
}

/** GraphQL's answer: data, errors, or some of both. */
export interface Answer {
  data?: unknown
  errors?: { message?: string; type?: string }[]
}

/** Sends a query to GitHub, signed in one way or another. */
export type Send = (query: string, variables: Record<string, unknown>) => Promise<Answer>

/** Through the app, signed in as it is under Settings → GitHub. */
export const viaApp =
  (github: AppGitHub): Send =>
  (query, variables) =>
    github.graphql(query, variables as Record<string, Json>).catch((error: Error) => {
      throw new GitHubError(error.message, 401)
    })

/** With a token of the extension's own. */
export const viaToken =
  (token: string, http: Http): Send =>
  async (query, variables) => {
    const response = await http.fetch(API, {
      method: 'POST',
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `bearer ${token}`,
        'content-type': 'application/json',
        'user-agent': 'Batonstand',
      },
      body: JSON.stringify({ query, variables }),
    })
    const text = await response.text()
    let data: Answer & { message?: string }
    try {
      data = JSON.parse(text)
    } catch {
      throw new GitHubError(`GitHub answered ${response.status}.`, response.status)
    }
    if (!response.ok) {
      throw new GitHubError(explain(response.status, data.message ?? ''), response.status)
    }
    return data
  }

/** What's said when Batonstand's own GitHub App may not reach projects. */
export const APP_CANT =
  'GitHub doesn’t let Batonstand’s GitHub App reach this project. Give GitHub Projects a token of its own (GitHub Projects: Connect), or sign Batonstand in with the GitHub CLI or a token under Settings → GitHub.'

export function createGitHub(send: Send) {
  /**
   * GitHub's answer to a query. With `partial`, what it could answer is enough: parts it may
   * not see, such as another organisation's projects, come back null.
   */
  async function request<T>(
    query: string,
    variables: Record<string, unknown> = {},
    partial = false,
  ): Promise<T> {
    const answer = await send(query, variables)
    const errors = answer.errors ?? []
    if (errors.length > 0 && !(partial && answer.data)) {
      const missing = errors.some((error) => error.type === 'NOT_FOUND')
      const said = errors.map((error) => error.message ?? '').join(' ')
      // What GitHub says when a GitHub App may not see something, said plainly.
      if (/not accessible by integration/i.test(said)) {
        throw new GitHubError(`${APP_CANT} GitHub said: “${said.slice(0, 200)}”.`, 403, true)
      }
      // A missing thing is 404, as REST would say.
      throw new GitHubError(explain(missing ? 404 : 400, said), missing ? 404 : 400)
    }
    return answer.data as T
  }

  /** Every page of a connection, up to `most`, and whether there were more. */
  async function all<T>(
    most: number,
    page: (after: string | null) => Promise<Page<T>>,
  ): Promise<{ nodes: T[]; more: boolean }> {
    const nodes: T[] = []
    let after: string | null = null
    for (;;) {
      const found: Page<T> = await page(after)
      nodes.push(...found.nodes)
      if (!found.pageInfo.hasNextPage || !found.pageInfo.endCursor) return { nodes, more: false }
      if (nodes.length >= most) return { nodes: nodes.slice(0, most), more: true }
      after = found.pageInfo.endCursor
    }
  }

  const repositoryOf = (ref: Reference) => ({
    owner: ref.owner,
    name: ref.name,
    number: ref.number,
  })

  return {
    /** Who the token belongs to; fails unless it's accepted. */
    myself: async () =>
      (await request<{ viewer: Person }>('query Me { viewer { login name } }')).viewer,

    /** The open projects of the user and of their organisations. */
    async projects(): Promise<ProjectSummary[]> {
      const found = await request<{
        viewer: {
          projectsV2: { nodes: (ProjectSummary | null)[] } | null
          organizations: {
            nodes: ({ projectsV2: { nodes: (ProjectSummary | null)[] } | null } | null)[]
          } | null
        }
      }>(
        `query Projects {
          viewer {
            projectsV2(first: 100, orderBy: { field: UPDATED_AT, direction: DESC }) {
              nodes { ${PROJECT_SUMMARY} }
            }
            organizations(first: 50) {
              nodes {
                projectsV2(first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) {
                  nodes { ${PROJECT_SUMMARY} }
                }
              }
            }
          }
        }`,
        {},
        true,
      )
      const { viewer } = found
      const listed = [
        ...(viewer.projectsV2?.nodes ?? []),
        ...(viewer.organizations?.nodes ?? []).flatMap((org) => org?.projectsV2?.nodes ?? []),
      ].filter((project): project is ProjectSummary => !!project && !project.closed)
      return [...new Map(listed.map((project) => [project.id, project])).values()].slice(
        0,
        MOST_PROJECTS,
      )
    },

    /** A project by its owner and number, as its address names it. */
    async projectAt(owner: string, number: number, kind: 'orgs' | 'users') {
      const field = kind === 'orgs' ? 'organization' : 'user'
      const found = await request<Record<string, { projectV2: ProjectSummary | null } | null>>(
        `query ProjectAt($owner: String!, $number: Int!) {
          owner: ${field}(login: $owner) { projectV2(number: $number) { ${PROJECT_SUMMARY} } }
        }`,
        { owner, number },
      )
      const project = found.owner?.projectV2
      if (!project) throw new GitHubError('GitHub shows no such project to your token.', 404)
      return project
    },

    /** A project with its fields. */
    async project(id: string): Promise<Project> {
      const found = await request<{
        node: (ProjectSummary & { fields: { nodes: Field[] } }) | null
      }>(`query Project($id: ID!) { node(id: $id) { ... on ProjectV2 { ${PROJECT} } } }`, { id })
      if (!found.node?.fields)
        throw new GitHubError('GitHub shows no such project to your token.', 404)
      const { fields, ...project } = found.node
      // Fields of kinds not asked about come as empty objects.
      return { ...project, fields: fields.nodes.filter((field) => field?.id) }
    },

    /** A project's items that aren't archived, and whether there were more than were read. */
    async items(id: string) {
      const { nodes, more } = await all<Item>(MOST_ITEMS, async (after) => {
        const found = await request<{ node: { items: Page<Item> } | null }>(
          `query Items($id: ID!, $after: String) {
            node(id: $id) {
              ... on ProjectV2 {
                items(first: 100, after: $after) {
                  nodes { ${ITEM_FIELDS} }
                  pageInfo { hasNextPage endCursor }
                }
              }
            }
          }`,
          { id, after },
        )
        if (!found.node?.items)
          throw new GitHubError('GitHub shows no such project to your token.', 404)
        return found.node.items
      })
      return { items: nodes.filter((item) => !item.isArchived), more }
    },

    /** One item of a project. */
    async item(id: string): Promise<Item> {
      const found = await request<{ node: Item | null }>(
        `query Item($id: ID!) { node(id: $id) { ... on ProjectV2Item { ${ITEM_FIELDS} } } }`,
        { id },
      )
      if (!found.node?.id) throw new GitHubError('That item isn’t in the project any more.', 404)
      return found.node
    },

    /** Sets a single select field, or clears it with no option. */
    async setOption(project: string, item: string, field: string, option: string | undefined) {
      if (option) {
        await request(
          `mutation SetOption($project: ID!, $item: ID!, $field: ID!, $option: String!) {
            updateProjectV2ItemFieldValue(input: {
              projectId: $project, itemId: $item, fieldId: $field,
              value: { singleSelectOptionId: $option }
            }) { projectV2Item { id } }
          }`,
          { project, item, field, option },
        )
        return
      }
      await request(
        `mutation ClearOption($project: ID!, $item: ID!, $field: ID!) {
          clearProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field }) {
            projectV2Item { id }
          }
        }`,
        { project, item, field },
      )
    },

    /** An issue or pull request, with its latest comments; undefined if there's no such one. */
    async issue(ref: Reference): Promise<Issue | undefined> {
      const found = await request<{ repository: { issueOrPullRequest: Issue | null } | null }>(
        `query Issue($owner: String!, $name: String!, $number: Int!) {
          repository(owner: $owner, name: $name) {
            issueOrPullRequest(number: $number) {
              ... on Issue {
                ${ISSUE_FIELDS}
                parent { number title repository { nameWithOwner } }
                subIssues(first: 50) { nodes { number title state } }
              }
              ... on PullRequest { ${ISSUE_FIELDS} merged }
            }
          }
        }`,
        repositoryOf(ref),
      ).catch((error) => {
        if (error instanceof GitHubError && error.status === 404) return { repository: null }
        throw error
      })
      const issue = found.repository?.issueOrPullRequest
      return issue?.id ? issue : undefined
    },

    async draft(id: string): Promise<Draft> {
      const found = await request<{ node: Draft | null }>(
        `query Draft($id: ID!) {
          node(id: $id) { ... on DraftIssue { id title body assignees(first: 10) { nodes { login name } } } }
        }`,
        { id },
      )
      if (!found.node?.id) throw new GitHubError('That draft is gone.', 404)
      return found.node
    },

    /** A repository, with the labels and open milestones a new issue can have. */
    async issueRepository(owner: string, name: string): Promise<IssueRepository> {
      const found = await request<{ repository: IssueRepository | null }>(
        `query IssueRepository($owner: String!, $name: String!) {
          repository(owner: $owner, name: $name) {
            id nameWithOwner hasIssuesEnabled
            labels(first: 100) { nodes { id name description } }
            milestones(first: 50, states: OPEN) { nodes { id title } }
          }
        }`,
        { owner, name },
      )
      if (!found.repository) {
        throw new GitHubError(`GitHub shows no ${owner}/${name} to this sign-in.`, 404)
      }
      return found.repository
    },

    /** A person's node id, to assign them. */
    async personId(login: string): Promise<string | undefined> {
      const found = await request<{ user: { id: string } | null }>(
        'query Person($login: String!) { user(login: $login) { id } }',
        { login },
      ).catch(() => ({ user: null }))
      return found.user?.id
    },

    /** Makes an issue, and gives its id, number and address. */
    async createIssue(issue: NewIssue) {
      const found = await request<{
        createIssue: { issue: { id: string; number: number; url: string } }
      }>(
        `mutation CreateIssue(
          $repository: ID!, $title: String!, $body: String, $labels: [ID!], $milestone: ID, $assignees: [ID!]
        ) {
          createIssue(input: {
            repositoryId: $repository, title: $title, body: $body,
            labelIds: $labels, milestoneId: $milestone, assigneeIds: $assignees
          }) { issue { id number url } }
        }`,
        {
          repository: issue.repository,
          title: issue.title,
          body: issue.body,
          labels: issue.labels ?? [],
          milestone: issue.milestone ?? null,
          assignees: issue.assignees ?? [],
        },
      )
      return found.createIssue.issue
    },

    /** Adds an issue to a project, and gives the item's id. */
    async addToProject(project: string, content: string): Promise<string> {
      const found = await request<{ addProjectV2ItemById: { item: { id: string } } }>(
        `mutation AddToProject($project: ID!, $content: ID!) {
          addProjectV2ItemById(input: { projectId: $project, contentId: $content }) { item { id } }
        }`,
        { project, content },
      )
      return found.addProjectV2ItemById.item.id
    },

    /** Makes a draft issue in a project, and gives the item's id. */
    async addDraft(project: string, title: string, body: string, assignees: string[] = []) {
      const found = await request<{ addProjectV2DraftIssue: { projectItem: { id: string } } }>(
        `mutation AddDraft($project: ID!, $title: String!, $body: String, $assignees: [ID!]) {
          addProjectV2DraftIssue(input: {
            projectId: $project, title: $title, body: $body, assigneeIds: $assignees
          }) { projectItem { id } }
        }`,
        { project, title, body, assignees },
      )
      return found.addProjectV2DraftIssue.projectItem.id
    },

    /** Puts an item in one of an iteration field's iterations. */
    async setIteration(project: string, item: string, field: string, iteration: string) {
      await request(
        `mutation SetIteration($project: ID!, $item: ID!, $field: ID!, $iteration: String!) {
          updateProjectV2ItemFieldValue(input: {
            projectId: $project, itemId: $item, fieldId: $field,
            value: { iterationId: $iteration }
          }) { projectV2Item { id } }
        }`,
        { project, item, field, iteration },
      )
    },

    /** Comments on an issue or pull request, by its node id. */
    async comment(subject: string, body: string) {
      await request(
        `mutation Comment($subject: ID!, $body: String!) {
          addComment(input: { subjectId: $subject, body: $body }) { clientMutationId }
        }`,
        { subject, body },
      )
    },

    /** Issues and pull requests that match what's typed, among some owners'. */
    async search(text: string, owners: string[]) {
      const words = text.replace(/[^\p{L}\p{N}\s#._/-]/gu, ' ').trim()
      const within = owners.map((owner) => `user:${owner}`).join(' ')
      const found = await request<{
        search: {
          nodes: { number?: number; title?: string; repository?: { nameWithOwner: string } }[]
        }
      }>(
        `query Search($query: String!) {
          search(query: $query, type: ISSUE, first: 20) {
            nodes {
              ... on Issue { number title repository { nameWithOwner } }
              ... on PullRequest { number title repository { nameWithOwner } }
            }
          }
        }`,
        { query: `${words} ${within} sort:updated-desc`.trim() },
      )
      return found.search.nodes.flatMap((node) =>
        node.number && node.repository
          ? [
              {
                reference: `${node.repository.nameWithOwner}#${node.number}`,
                title: node.title ?? '',
              },
            ]
          : [],
      )
    },
  }
}

export type GitHub = ReturnType<typeof createGitHub>
