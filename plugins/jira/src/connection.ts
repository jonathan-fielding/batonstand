import type { Dialog, ExtensionContext } from '@batonstand/extension-api'
import { type Account, createJira, type Jira, MOST_BOARDS, SCOPES } from './jira.ts'
import { locate, signIn } from './sign-in.ts'
import { typedAddress } from './site.ts'

/**
 * The Jira site, account and board in use, and the questions that set them. The token is kept
 * with the app's secrets.
 */

export type ChosenBoard = { id: number; name: string }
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

  const chosen = () => ctx.storage.kv.get<ChosenBoard>('board')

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
      // Another site's board means nothing here.
      if (before?.site !== saved.site) await ctx.storage.kv.delete('board')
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
      title: 'Choose a Jira board',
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
              label: `${name}${location?.projectKey ? ` (${location.projectKey})` : ''}`.slice(
                0,
                200,
              ),
            }))
            .sort((a, b) => a.label.localeCompare(b.label)),
        },
      ],
    }
    const answer = await ctx.ui.showDialog(dialog)
    const board = found.boards.find((one) => String(one.id) === answer?.board)
    if (!board) return false
    await ctx.storage.kv.set('board', { id: board.id, name: board.name })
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
    async chooseBoard() {
      return (await jira()) ? one(askBoard) : connect()
    },
    /** Asks for whatever is missing; true once there's an account and a board. */
    async setUp() {
      if (!(await jira())) return connect()
      return (await chosen()) ? true : one(askBoard)
    },
    async disconnect() {
      await ctx.secrets.delete(TOKEN)
      await ctx.storage.kv.delete('account')
      await ctx.storage.kv.delete('board')
      changed()
    },
  }
}

export type Connection = ReturnType<typeof createConnection>
