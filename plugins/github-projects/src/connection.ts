import type { ExtensionContext } from '@batonstand/extension-api'
import { FILTER_PREFIX } from './filters.ts'
import {
  CLASSIC_SCOPES,
  createGitHub,
  type GitHub,
  GitHubError,
  MOST_PROJECTS,
  type ProjectSummary,
  viaApp,
  viaToken,
} from './github.ts'
import { WORKFLOW_PREFIX } from './statuses.ts'

/**
 * How it signs in to GitHub, the projects added and the one shown, and the questions that set
 * them. It uses Batonstand's own GitHub sign-in, unless given a token of its own, which is kept
 * with the app's secrets.
 */

export type ChosenProject = {
  id: string
  title: string
  owner: string
  number: number
  url?: string
}

const TOKEN = 'token'
/** How it signs in: `app` as Batonstand does, or `token` with one of its own. */
type Auth = 'app' | 'token'
/** The choices of project that ask for its address, or for a token instead. */
const BY_ADDRESS = 'address'
const USE_TOKEN = 'token'

/** A classic token with the scopes it needs already ticked. */
export const NEW_TOKEN_URL = `https://github.com/settings/tokens/new?scopes=${CLASSIC_SCOPES.join(',')}&description=Batonstand%20GitHub%20Projects`

/** Why a token's needed at all: GitHub's limits on GitHub Apps, not Batonstand's. */
export const WHY_A_TOKEN = `Why a token? Batonstand is signed in to GitHub through its GitHub App, and GitHub limits what GitHub Apps can see: never projects owned by a personal account, and an organisation's only where the app is installed and allowed to. That’s GitHub’s limit, not Batonstand’s, so GitHub Projects needs a token of your own to see your projects.`

const TOKEN_HELP = `Make a classic token at ${NEW_TOKEN_URL} — that page has the scopes it needs (${CLASSIC_SCOPES.join(', ')}) ticked already. Paste it below. It's kept encrypted on this Mac and used only by GitHub Projects.

A fine-grained token works for an organisation's projects, given Projects (read and write) for the organisation, and Issues (read and write) and Pull requests (read) for its repositories, but may not reach your own.`

/** Batonstand has no GitHub sign-in to lend: signed out, needing to sign in again, or offline. */
const SIGNED_OUT = `GitHub Projects can use Batonstand’s GitHub sign-in, from Settings → GitHub, to access your organisations’ projects.

To give it access to your personal projects, though, you’ll need to set up a token just for GitHub Projects. ${TOKEN_HELP}`

/** `https://github.com/orgs/acme/projects/5`, or `/users/sam/projects/2`. */
const PROJECT_ADDRESS =
  /^(?:https:\/\/)?github\.com\/(orgs|users)\/([A-Za-z0-9-]{1,39})\/projects\/(\d{1,9})(?:[/?#].*)?$/

export function createConnection(ctx: ExtensionContext) {
  let changed = () => {}

  /** GitHub as the extension signs in to it; undefined until it's connected. */
  async function github(): Promise<GitHub | undefined> {
    const auth = await ctx.storage.kv.get<Auth>('auth')
    if (auth === 'app') return createGitHub(viaApp(ctx.github))
    const token = auth === 'token' ? await ctx.secrets.get(TOKEN) : undefined
    return token ? createGitHub(viaToken(token, ctx.http)) : undefined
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
  /** The projects, and how each was grouped, filtered and moved along. */
  async function forgetProjects() {
    const keys = await ctx.storage.kv.keys()
    const ofProject = (key: string) =>
      ['swimlanes:', FILTER_PREFIX, WORKFLOW_PREFIX].some((prefix) => key.startsWith(prefix))
    for (const key of keys.filter(ofProject)) await ctx.storage.kv.delete(key)
    await ctx.storage.kv.delete('project')
    await ctx.storage.kv.delete('projects')
  }

  /** Signed in as someone: another account's projects may mean nothing to this one. */
  async function signedIn(auth: Auth, login: string) {
    if ((await ctx.storage.kv.get<string>('login')) !== login) await forgetProjects()
    if (auth === 'app') await ctx.secrets.delete(TOKEN)
    await ctx.storage.kv.set('auth', auth)
    await ctx.storage.kv.set('login', login)
    changed()
  }

  /** A token GitHub accepts, kept; the login it's for, or an error to show. */
  async function tryToken(token: string): Promise<string | Error> {
    try {
      const { login } = await createGitHub(viaToken(token, ctx.http)).myself()
      await ctx.secrets.set(TOKEN, token)
      await signedIn('token', login)
      return login
    } catch (error) {
      return error as Error
    }
  }

  /**
   * Signs in. Batonstand's own sign-in is used without asking when it's the GitHub CLI's or a
   * token: those see what the user can. Through Batonstand's GitHub App, which GitHub won't let
   * see personal projects, a token of its own is asked for, and explained. Without any sign-in,
   * the user is asked to sign Batonstand in, or for a token. False if they give up.
   */
  async function askSignIn(): Promise<boolean> {
    const app = await ctx.github.user()
    if (app && app.source !== 'app') {
      await signedIn('app', app.login)
      return true
    }
    let problem = ''
    for (;;) {
      const answer = await ctx.ui.showDialog({
        title: app ? 'GitHub Projects needs a token' : 'Connect to GitHub Projects',
        message: [
          problem,
          app
            ? `${WHY_A_TOKEN}\n\n${TOKEN_HELP}\n\nOr leave it empty to see only the projects of organisations where Batonstand’s GitHub App is installed and allowed to.`
            : SIGNED_OUT,
        ]
          .filter(Boolean)
          .join('\n\n')
          .slice(0, 2000),
        confirmLabel: 'Connect',
        fields: [
          {
            id: 'token',
            label: app ? 'Personal access token (optional)' : 'A token of its own (optional)',
            type: 'password',
          },
        ],
      })
      if (!answer) return false
      const token = (answer.token ?? '').trim()
      if (token) {
        const login = await tryToken(token)
        if (typeof login === 'string') return true
        problem = login.message.slice(0, 1000)
        continue
      }
      const now = await ctx.github.user()
      if (now) {
        await signedIn('app', now.login)
        return true
      }
      problem =
        'Batonstand isn’t signed in to GitHub yet. Sign in under Settings → GitHub, or give a token.'
    }
  }

  /** Asks for a token of its own, to use instead of the app's sign-in; false if refused. */
  async function askToken(why: string): Promise<boolean> {
    let problem = ''
    for (;;) {
      const answer = await ctx.ui.showDialog({
        title: 'GitHub Projects needs a token',
        message: [problem, why, WHY_A_TOKEN, TOKEN_HELP]
          .filter(Boolean)
          .join('\n\n')
          .slice(0, 2000),
        confirmLabel: 'Use token',
        fields: [{ id: 'token', label: 'Personal access token', type: 'password', required: true }],
      })
      if (!answer) return false
      const login = await tryToken((answer.token ?? '').trim())
      if (typeof login === 'string') return true
      problem = login.message.slice(0, 1000)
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
    const auth = await ctx.storage.kv.get<Auth>('auth')
    let found: ProjectSummary[] = []
    let problem: string | undefined
    try {
      found = await client.projects()
    } catch (error) {
      if (!(error instanceof GitHubError)) throw error
      // Batonstand's own sign-in may not reach projects: a token of its own can.
      if (auth === 'app') {
        // Said shortly: the reason follows in the dialog.
        const why = error.appCant
          ? 'GitHub didn’t let Batonstand’s GitHub App see your projects (it said “Resource not accessible by integration”).'
          : error.message
        return (await askToken(why)) && askProject()
      }
      throw error
    }
    if (found.length === 0 && auth === 'app') {
      problem =
        'Batonstand’s GitHub sign-in shows no projects. Add one by its address, or use a token that can see them.'
    }
    const current = await chosen()
    const answer = await ctx.ui.showDialog({
      title: 'Add a GitHub project',
      message: problem ?? 'Projects you add are listed above the board, to switch between.',
      confirmLabel: 'Show project',
      fields: [
        {
          id: 'project',
          label: 'Project',
          type: 'select',
          value: current?.id ?? found[0]?.id ?? BY_ADDRESS,
          options: [
            ...found
              .slice(0, MOST_PROJECTS - 2)
              .map((project) => ({ value: project.id, label: projectLabel(describe(project)) }))
              .sort((a, b) => a.label.localeCompare(b.label)),
            { value: BY_ADDRESS, label: 'Another, by its address…' },
            ...(auth === 'app' ? [{ value: USE_TOKEN, label: 'Use a token of its own…' }] : []),
          ],
        },
      ],
    })
    if (!answer) return false
    if (answer.project === USE_TOKEN) {
      return (await askToken('')) && askProject()
    }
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

  const connect = () => one(async () => (await askSignIn()) && askProject())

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
    /** Who it's signed in to GitHub as. */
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
      await ctx.storage.kv.delete('auth')
      await ctx.storage.kv.delete('login')
      await forgetProjects()
      changed()
    },
  }
}

export const projectLabel = ({ title, owner }: ChosenProject) =>
  `${title}${owner ? ` (${owner})` : ''}`.slice(0, 200)

export type Connection = ReturnType<typeof createConnection>
