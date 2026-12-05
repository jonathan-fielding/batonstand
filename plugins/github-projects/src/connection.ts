import type { ExtensionContext } from '@batonstand/extension-api'
import { FILTER_PREFIX } from './filters.ts'
import {
  CLASSIC_SCOPES,
  createGitHub,
  type GitHub,
  GitHubError,
  MOST_PROJECTS,
  type ProjectSummary,
} from './github.ts'

/**
 * The token, the projects added and the one shown, and the questions that set them. The token
 * is kept with the app's secrets.
 */

export type ChosenProject = {
  id: string
  title: string
  owner: string
  number: number
  url?: string
}

const TOKEN = 'token'
/** The choice of project that asks for its address instead. */
const BY_ADDRESS = 'address'

const HELP = `Make a token at github.com → Settings → Developer settings → Personal access tokens.

A classic token needs the scopes ${CLASSIC_SCOPES.join(', ')}. A fine-grained one needs Projects (read and write) for its owner, and Issues (read and write) and Pull requests (read) for the repositories.

The token is kept encrypted on this Mac.`

/** `https://github.com/orgs/acme/projects/5`, or `/users/sam/projects/2`. */
const PROJECT_ADDRESS =
  /^(?:https:\/\/)?github\.com\/(orgs|users)\/([A-Za-z0-9-]{1,39})\/projects\/(\d{1,9})(?:[/?#].*)?$/

export function createConnection(ctx: ExtensionContext) {
  let changed = () => {}

  /** GitHub as the saved token sees it; undefined until one is given. */
  async function github(): Promise<GitHub | undefined> {
    const token = await ctx.secrets.get(TOKEN)
    return token ? createGitHub(token, ctx.http) : undefined
  }

  /** The project shown. */
  const chosen = () => ctx.storage.kv.get<ChosenProject>('project')
  /** Every project added, the one shown among them. */
  async function added(): Promise<ChosenProject[]> {
    const [projects, project] = await Promise.all([
      ctx.storage.kv.get<ChosenProject[]>('projects'),
      chosen(),
    ])
    const list = projects ?? []
    return project && !list.some((one) => one.id === project.id) ? [...list, project] : list
  }
  /** The projects, and how each was grouped and filtered. */
  async function forgetProjects() {
    const keys = await ctx.storage.kv.keys()
    const ofProject = (key: string) => key.startsWith('swimlanes:') || key.startsWith(FILTER_PREFIX)
    for (const key of keys.filter(ofProject)) await ctx.storage.kv.delete(key)
    await ctx.storage.kv.delete('project')
    await ctx.storage.kv.delete('projects')
  }

  /** Asks for a token until GitHub accepts one; false if the user gives up. */
  async function askToken(): Promise<boolean> {
    const before = await ctx.storage.kv.get<string>('login')
    let problem: string | undefined
    for (;;) {
      const answer = await ctx.ui.showDialog({
        title: 'Connect to GitHub Projects',
        message: problem ?? HELP,
        confirmLabel: 'Connect',
        fields: [{ id: 'token', label: 'Personal access token', type: 'password', required: true }],
      })
      if (!answer) return false
      const token = (answer.token ?? '').trim()
      if (!token) {
        problem = 'Enter the token.'
        continue
      }
      let login: string
      try {
        login = (await createGitHub(token, ctx.http).myself()).login
      } catch (error) {
        problem = (error as Error).message.slice(0, 1000)
        continue
      }
      // Another account's projects may mean nothing to this one.
      if (before !== login) await forgetProjects()
      await ctx.secrets.set(TOKEN, token)
      await ctx.storage.kv.set('login', login)
      changed()
      return true
    }
  }

  const describe = (project: ProjectSummary): ChosenProject => ({
    id: project.id,
    title: project.title,
    owner: project.owner?.login ?? '',
    number: project.number,
    ...(project.url ? { url: project.url } : {}),
  })

  /** Asks for a project's address until GitHub finds it. */
  async function askAddress(client: GitHub): Promise<ProjectSummary | undefined> {
    let problem: string | undefined
    let typed = ''
    for (;;) {
      const answer = await ctx.ui.showDialog({
        title: 'Find a GitHub project',
        message: problem ?? 'Give the project’s address, as your browser shows it.',
        confirmLabel: 'Find',
        fields: [
          {
            id: 'address',
            label: 'Such as https://github.com/orgs/acme/projects/5',
            value: typed,
            required: true,
          },
        ],
      })
      if (!answer) return undefined
      typed = (answer.address ?? '').trim()
      const [, kind, owner, number] = PROJECT_ADDRESS.exec(typed) ?? []
      if (!kind || !owner || !number) {
        problem =
          'That isn’t a project’s address. It looks like https://github.com/orgs/acme/projects/5.'
        continue
      }
      try {
        return await client.projectAt(owner, Number(number), kind as 'orgs' | 'users')
      } catch (error) {
        if (!(error instanceof GitHubError)) throw error
        problem = error.message
      }
    }
  }

  async function askProject(): Promise<boolean> {
    const client = await github()
    if (!client) return false
    const found = await client.projects()
    const current = await chosen()
    const answer = await ctx.ui.showDialog({
      title: 'Add a GitHub project',
      message: 'Projects you add are listed above the board, to switch between.',
      confirmLabel: 'Show project',
      fields: [
        {
          id: 'project',
          label: 'Project',
          type: 'select',
          value: current?.id ?? found[0]?.id ?? BY_ADDRESS,
          options: [
            ...found
              .slice(0, MOST_PROJECTS - 1)
              .map((project) => ({ value: project.id, label: projectLabel(describe(project)) }))
              .sort((a, b) => a.label.localeCompare(b.label)),
            { value: BY_ADDRESS, label: 'Another, by its address…' },
          ],
        },
      ],
    })
    if (!answer) return false
    const project =
      answer.project === BY_ADDRESS
        ? await askAddress(client)
        : found.find((one) => one.id === answer.project)
    if (!project) return false
    const shown = describe(project)
    const projects = (await added()).filter((one) => one.id !== shown.id)
    await ctx.storage.kv.set('projects', [...projects, shown])
    await ctx.storage.kv.set('project', shown)
    changed()
    return true
  }

  async function askRemove(): Promise<boolean> {
    const projects = await added()
    if (projects.length === 0) return false
    const current = await chosen()
    const answer = await ctx.ui.showDialog({
      title: 'Remove a GitHub project',
      message: 'It’s no longer listed here. Nothing changes on GitHub.',
      confirmLabel: 'Remove',
      fields: [
        {
          id: 'project',
          label: 'Project',
          type: 'select',
          value: current?.id ?? '',
          options: projects.map((one) => ({ value: one.id, label: projectLabel(one) })),
        },
      ],
    })
    const gone = projects.find((one) => one.id === answer?.project)
    if (!gone) return false
    const left = projects.filter((one) => one !== gone)
    await ctx.storage.kv.set('projects', left)
    if (current?.id === gone.id) {
      const next = left[0]
      if (next) await ctx.storage.kv.set('project', next)
      else await ctx.storage.kv.delete('project')
    }
    changed()
    return true
  }

  /** One conversation with the user at a time: a second asking joins the first. */
  let talking: Promise<boolean> | undefined
  const one = (talk: () => Promise<boolean>) => {
    talking ??= talk().finally(() => {
      talking = undefined
    })
    return talking
  }

  const connect = () => one(async () => (await askToken()) && askProject())

  return {
    github,
    onChange(listener: () => void) {
      changed = listener
    },
    /** GitHub and the project to show, if both are set. */
    async current() {
      const [client, project] = await Promise.all([github(), chosen()])
      return client && project ? { github: client, project } : undefined
    },
    /** Who the token belongs to. */
    login: () => ctx.storage.kv.get<string>('login'),
    connect,
    /** The projects added, to switch between. */
    projects: added,
    /** Shows another of the projects added. */
    async show(id: string) {
      const project = (await added()).find((one) => one.id === id)
      if (!project) throw new Error('That project isn’t added any more. Refresh and try again.')
      await ctx.storage.kv.set('project', project)
      changed()
    },
    /** Adds a project, and shows it. */
    async chooseProject() {
      return (await github()) ? one(askProject) : connect()
    },
    removeProject: () => one(askRemove),
    /** Asks for whatever is missing; true once there's a token and a project. */
    async setUp() {
      if (!(await github())) return connect()
      return (await chosen()) ? true : one(askProject)
    },
    async disconnect() {
      await ctx.secrets.delete(TOKEN)
      await ctx.storage.kv.delete('login')
      await forgetProjects()
      changed()
    },
  }
}

export const projectLabel = ({ title, owner }: ChosenProject) =>
  `${title}${owner ? ` (${owner})` : ''}`.slice(0, 200)

export type Connection = ReturnType<typeof createConnection>
