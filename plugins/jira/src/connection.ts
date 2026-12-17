import type { Dialog, ExtensionContext } from '@batonstand/extension-api'
import { FIELDS_PREFIX } from './custom-fields.ts'
import { FILTER_PREFIX } from './filters.ts'
import { type Account, createJira, type Jira, MOST_BOARDS, SCOPES } from './jira.ts'
import { locate, signIn } from './sign-in.ts'
import { typedAddress } from './site.ts'

/**
 * The Jira site and account, the boards added and the one shown, and the questions that set
 * them. The token is kept with the app's secrets.
 */

export type ChosenBoard = { id: number; name: string; project?: string }
type Saved = Omit<Account, 'token'>

const TOKEN = 'token'

const HELP = `For Jira Cloud, make an API token at id.atlassian.com → Security → API tokens: with these scopes, or without any.
${SCOPES.join(', ')}

For Jira Data Center, give a personal access token and leave the email empty.

The token is kept encrypted on this Mac.`

export function createConnection(ctx: ExtensionContext) {
  let changed = () => {}

  /** Jira as the saved account sees it; undefined until one is connected. */
  async function jira(): Promise<Jira | undefined> {
    const [saved, token] = await Promise.all([
      ctx.storage.kv.get<Saved>('account'),
      ctx.secrets.get(TOKEN),
    ])
    // One saved before the API's address was kept is asked for again.
    return saved?.api && token ? createJira({ ...saved, token }, ctx.http) : undefined
  }

  /** The board shown. */
  const chosen = () => ctx.storage.kv.get<ChosenBoard>('board')
  /** Every board added, the one shown among them. */
  async function added(): Promise<ChosenBoard[]> {
    const [boards, board] = await Promise.all([
      ctx.storage.kv.get<ChosenBoard[]>('boards'),
      chosen(),
    ])
    // Saved before there could be more than one.
    if (!boards) return board ? [board] : []
    return board && !boards.some((one) => one.id === board.id) ? [...boards, board] : boards
  }
  /** The boards, and how each was grouped and filtered. */
  const forgetBoards = async () => {
    const keys = await ctx.storage.kv.keys()
    const ofBoard = (key: string) =>
      key.startsWith('swimlanes:') || key.startsWith(FILTER_PREFIX) || key.startsWith(FIELDS_PREFIX)
    for (const key of keys.filter(ofBoard)) {
      await ctx.storage.kv.delete(key)
    }
    await ctx.storage.kv.delete('board')
    await ctx.storage.kv.delete('boards')
  }

  /** Asks for the account until Jira accepts one; false if the user gives up. */
  async function askAccount(): Promise<boolean> {
    const before = await ctx.storage.kv.get<Saved>('account')
    let { site = '', email = '' } = before ?? {}
    let problem: string | undefined
    for (;;) {
      const answer = await ctx.ui.showDialog({
        title: 'Connect to Jira',
        message: problem ?? HELP,
        confirmLabel: 'Connect',
        fields: [
          {
            id: 'site',
            label: 'Jira’s address, such as acme.atlassian.net',
            value: site,
            required: true,
          },
          { id: 'email', label: 'Your Atlassian email (empty for Data Center)', value: email },
          {
            id: 'token',
            label: 'API token, or personal access token',
            type: 'password',
            required: true,
          },
        ],
      })
      if (!answer) return false
      site = answer.site ?? ''
      email = (answer.email ?? '').trim()
      const address = typedAddress(site)
      if (!address) {
        problem = 'Enter Jira’s address. It starts with https, unless it’s on this Mac.'
        continue
      }
      let account: Account
      try {
        const target = await locate(ctx.http, address)
        account = await signIn(ctx.http, target, email, (answer.token ?? '').trim())
      } catch (error) {
        problem = (error as Error).message.slice(0, 1000)
        continue
      }
      const { token, ...saved } = account
      // Another site's boards mean nothing here.
      if (before?.site !== saved.site) await forgetBoards()
      await ctx.secrets.set(TOKEN, token)
      await ctx.storage.kv.set('account', saved)
      changed()
      return true
    }
  }

  async function askBoard(): Promise<boolean> {
    const client = await jira()
    if (!client) return false
    let found = await client.boards()
    if (found.more) {
      const answer = await ctx.ui.showDialog({
        title: 'Find a Jira board',
        message: `There are more than ${MOST_BOARDS} boards.`,
        confirmLabel: 'Find',
        fields: [{ id: 'name', label: 'Part of the board’s name', required: true }],
      })
      if (!answer) return false
      found = await client.boards(answer.name?.trim())
    }
    if (found.boards.length === 0) throw new Error('Jira shows no such board to your account.')
    const current = await chosen()
    const dialog: Dialog = {
      title: 'Add a Jira board',
      message: 'Boards you add are listed above the board, to switch between.',
      confirmLabel: 'Show board',
      fields: [
        {
          id: 'board',
          label: 'Board',
          type: 'select',
          value: String(current?.id ?? ''),
          options: found.boards
            .slice(0, MOST_BOARDS)
            .map(({ id, name, location }) => ({
              value: String(id),
              label: boardLabel({ id, name, project: location?.projectKey }),
            }))
            .sort((a, b) => a.label.localeCompare(b.label)),
        },
      ],
    }
    const answer = await ctx.ui.showDialog(dialog)
    const board = found.boards.find((one) => String(one.id) === answer?.board)
    if (!board) return false
    const project = board.location?.projectKey
    const shown: ChosenBoard = { id: board.id, name: board.name, ...(project ? { project } : {}) }
    const boards = (await added()).filter((one) => one.id !== board.id)
    await ctx.storage.kv.set('boards', [...boards, shown])
    await ctx.storage.kv.set('board', shown)
    changed()
    return true
  }

  async function askRemove(): Promise<boolean> {
    const boards = await added()
    if (boards.length === 0) return false
    const current = await chosen()
    const answer = await ctx.ui.showDialog({
      title: 'Remove a Jira board',
      message: 'It’s no longer listed here. Nothing changes in Jira.',
      confirmLabel: 'Remove',
      fields: [
        {
          id: 'board',
          label: 'Board',
          type: 'select',
          value: String(current?.id ?? ''),
          options: boards.map((one) => ({ value: String(one.id), label: boardLabel(one) })),
        },
      ],
    })
    const gone = boards.find((one) => String(one.id) === answer?.board)
    if (!gone) return false
    const left = boards.filter((one) => one !== gone)
    await ctx.storage.kv.set('boards', left)
    if (current?.id === gone.id) {
      const next = left[0]
      if (next) await ctx.storage.kv.set('board', next)
      else await ctx.storage.kv.delete('board')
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

  const connect = () => one(async () => (await askAccount()) && askBoard())

  return {
    jira,
    onChange(listener: () => void) {
      changed = listener
    },
    /** Jira and the board to show, if both are set. */
    async current() {
      const [client, board] = await Promise.all([jira(), chosen()])
      return client && board ? { jira: client, board } : undefined
    },
    connect,
    /** The boards added, to switch between. */
    boards: added,
    /** Shows another of the boards added. */
    async show(id: number) {
      const board = (await added()).find((one) => one.id === id)
      if (!board) throw new Error('That board isn’t added any more. Refresh and try again.')
      await ctx.storage.kv.set('board', board)
      changed()
    },
    /** Adds a board, and shows it. */
    async chooseBoard() {
      return (await jira()) ? one(askBoard) : connect()
    },
    removeBoard: () => one(askRemove),
    /** Asks for whatever is missing; true once there's an account and a board. */
    async setUp() {
      if (!(await jira())) return connect()
      return (await chosen()) ? true : one(askBoard)
    },
    async disconnect() {
      await ctx.secrets.delete(TOKEN)
      await ctx.storage.kv.delete('account')
      await forgetBoards()
      changed()
    },
  }
}

export const boardLabel = ({ name, project }: ChosenBoard) =>
  `${name}${project ? ` (${project})` : ''}`.slice(0, 200)

export type Connection = ReturnType<typeof createConnection>
