import type { ExtensionContext, PullRequestEvent } from '@batonstand/extension-api'
import type { ChosenProject, Connection } from './connection.ts'
import type { GitHub, Project } from './github.ts'
import { draftFile, issueFile, itemReference, slug } from './issue.ts'
import type { Stage, Statuses } from './statuses.ts'

/** Items handed to Claude, and moved along their project as the work goes. */

export const NOT_CONNECTED =
  'GitHub Projects isn’t connected. Run “GitHub Projects: Connect” from the command palette (⌘K).'

/** What's kept of an item a workspace works on. */
type Link = {
  projectId: string
  itemId: string
  /** `owner/name#123`; none for a draft. */
  reference?: string
  /** The issue's node id, to comment on; none for a draft. */
  subject?: string
}

/** `owner/name` from a remote's address, such as `git@github.com:acme/atlas.git`. */
export function remoteName(url: string | null): string | undefined {
  const [, name] = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/i.exec(url ?? '') ?? []
  return name?.toLowerCase()
}

export function createWork(ctx: ExtensionContext, connection: Connection, statuses: Statuses) {
  let changed = () => {}
  const warn = (text: string) => ctx.ui.toast(text.slice(0, 400), { tone: 'warning' })
  const on = (setting: string) => ctx.settings.get(setting) === true

  /**
   * Moves an item to the status its project moves items to at this stage, of its own choices;
   * nothing if it leaves them where they are, or items aren't to be moved.
   */
  async function moveTo(github: GitHub, link: Link, stage: Stage): Promise<void> {
    if (!on('moveItems')) return
    const project = await github.project(link.projectId)
    const { field, moves } = await statuses.movesOf(project)
    const option = moves[stage]
    if (field && option) await github.setOption(project.id, link.itemId, field.id, option)
  }

  /** Does each, and says which couldn't be done. */
  async function attempt(about: string, ...steps: (() => Promise<unknown>)[]): Promise<boolean> {
    const failed: string[] = []
    for (const step of steps) {
      await step().catch((error: Error) => failed.push(error.message))
    }
    if (failed.length > 0) await warn(`${about} ${failed.join(' ')}`)
    return failed.length === 0
  }

  return {
    onChange(listener: () => void) {
      changed = listener
    },
    /** The workspace last started for each of these items. */
    async workspaces(itemIds: string[]): Promise<Map<string, string>> {
      const linked = new Set(await ctx.storage.kv.keys())
      const found = new Map<string, string>()
      for (const id of itemIds) {
        if (!linked.has(`item:${id}`)) continue
        const workspace = await ctx.storage.kv.get<string>(`item:${id}`)
        if (workspace) found.set(id, workspace)
      }
      return found
    },

    /** Asks how, then starts a workspace whose agent works on the item. */
    async assign(chosen: ChosenProject, project: Project, itemId: string): Promise<void> {
      const github = await connection.github()
      if (!github) throw new Error(NOT_CONNECTED)
      const [repositories, item, started, last] = await Promise.all([
        ctx.repositories.list(),
        github.item(itemId),
        ctx.storage.kv.get<string>(`item:${itemId}`),
        ctx.storage.kv.get<string>('repository'),
      ])
      const { content } = item
      if (!content) throw new Error('Your token can’t read this item’s issue.')
      if (content.__typename === 'PullRequest') {
        throw new Error('That’s a pull request. Assign an issue or a draft to Claude.')
      }
      if (repositories.length === 0) {
        throw new Error(
          'GitHub Projects has no repository to work in: add one to Batonstand, or turn the extension on in one’s settings.',
        )
      }
      const reference = itemReference(item)
      let file: { name: string; contents: string; title: string; subject?: string }
      if (reference && content.repository && content.number !== undefined) {
        const [owner = '', name = ''] = content.repository.nameWithOwner.split('/')
        const issue = await github.issue({ owner, name, number: content.number })
        if (!issue) throw new Error(`GitHub shows no ${reference} to your token.`)
        file = {
          name: `${name}-${issue.number}.md`,
          contents: issueFile(issue),
          title: issue.title,
          subject: issue.id,
        }
      } else {
        const draft = await github.draft(content.id ?? '')
        file = {
          name: `draft-${slug(draft.title) || 'issue'}.md`,
          contents: draftFile(draft, { title: project.title, url: chosen.url }),
          title: draft.title,
        }
      }
      // The repository the issue is in, if Batonstand has it.
      const own = content.repository?.nameWithOwner.toLowerCase()
      const matched = repositories.find((one) => own && remoteName(one.remoteUrl) === own)
      const closes = reference
        ? ` When you open its pull request, write “Closes ${reference}” in the description.`
        : ''
      const what = reference
        ? `the GitHub issue ${reference}`
        : `a draft issue of the project ${project.title}`
      // The first time in a project, where its items move is asked too, from its own statuses.
      const workflow = await statuses.movesOf(project)
      const askMoves = on('moveItems') && !workflow.chosen && !!workflow.field
      const answer = await ctx.ui.showDialog({
        title: `Assign ${reference ?? 'a draft'} to Claude`,
        message: [
          file.title,
          'Claude gets it as a file, in a new workspace.',
          started ? 'A workspace was already started for this item; this makes another.' : '',
          askMoves
            ? `Below, where ${project.title}’s items move as the work goes. It’s kept for the project: change it from the Project menu above the board.`
            : '',
        ]
          .filter(Boolean)
          .join('\n\n')
          .slice(0, 2000),
        confirmLabel: 'Start',
        fields: [
          {
            id: 'repository',
            label: 'Repository',
            type: 'select',
            value: matched?.id ?? last,
            options: repositories.slice(0, 200).map(({ id, name }) => ({ value: id, label: name })),
          },
          { id: 'base', label: 'Base branch (empty for the repository’s default)' },
          {
            id: 'message',
            label: 'First message',
            type: 'multiline',
            value: `Read ${ctx.workspaceContext.directory}/${file.name}, ${what}, and implement it.${closes}`,
            required: true,
          },
          ...(askMoves ? statuses.fields(workflow.field, workflow.moves) : []),
        ],
      })
      if (!answer) return
      if (askMoves) await statuses.keep(project, answer)
      const repository = repositories.find((one) => one.id === answer.repository)
      if (!repository) throw new Error('That repository is gone.')
      const end = slug(file.title)
      const name =
        content.number !== undefined ? `issue-${content.number}` : `draft-${end || 'issue'}`
      const { workspace } = await ctx.workspaces.create({
        repositoryId: repository.id,
        name: name.slice(0, 60),
        // A project has no branches.
        ...(repository.kind === 'repository'
          ? {
              branch:
                content.number !== undefined
                  ? `issue/${content.number}${end ? `-${end}` : ''}`
                  : `draft/${end || 'issue'}`,
              baseBranch: answer.base?.trim() || undefined,
            }
          : {}),
        firstSession: {
          message: answer.message ?? '',
          title: reference ?? file.title.slice(0, 100),
        },
        files: [{ path: file.name, contents: file.contents }],
      })
      const link: Link = {
        projectId: project.id,
        itemId,
        ...(reference ? { reference } : {}),
        ...(file.subject ? { subject: file.subject } : {}),
      }
      await ctx.storage.kv.set(`item:${itemId}`, workspace.id)
      await ctx.storage.kv.set(`workspace:${workspace.id}`, link)
      await ctx.storage.kv.set('repository', repository.id)
      changed()
      const where = workspace.branch ? ` on the branch \`${workspace.branch}\`` : ''
      await attempt(
        `Started ${reference ?? file.title}, but not all of it reached GitHub.`,
        () => moveTo(github, link, 'start'),
        async () => {
          if (!on('comment') || !link.subject) return
          await github.comment(
            link.subject,
            `Work started in Batonstand, in the workspace ${workspace.name}${where}.`,
          )
        },
      )
      changed()
    },

    /** Moves the item of a workspace whose pull request was opened or merged. */
    async pullRequest(what: 'opened' | 'merged', event: PullRequestEvent): Promise<void> {
      const link = await ctx.storage.kv.get<Link>(`workspace:${event.workspaceId}`)
      if (!link) return
      // Each is passed on once, however often it's heard.
      const done = `told:${what}:${event.url}`
      if (await ctx.storage.kv.get(done)) return
      const github = await connection.github()
      if (!github) return
      const told = await attempt(
        `${link.reference ?? 'The draft'}’s pull request was ${what}, but not all of it reached GitHub.`,
        () => moveTo(github, link, what === 'opened' ? 'review' : 'done'),
        async () => {
          // GitHub links a pull request that says it closes the issue; this says so either way.
          if (what !== 'opened' || !on('comment') || !link.subject) return
          await github.comment(link.subject, `Pull request opened: ${event.url}`)
        },
      )
      if (told) await ctx.storage.kv.set(done, true)
      changed()
    },
  }
}

export type Work = ReturnType<typeof createWork>
