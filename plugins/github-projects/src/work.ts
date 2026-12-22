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

  /** The items a change is for. */
  const linksOf = async (changeId: string) =>
    (await ctx.storage.kv.get<Link[]>(`links:${changeId}`)) ?? []

  /** Starts a change from the item in the app's dialog, and remembers what it made. */
  async function startChange(
    github: GitHub,
    project: Project,
    itemId: string,
    what: {
      reference?: string
      file: { name: string; contents: string; title: string; subject?: string }
      matched?: string
      message: string
    },
  ): Promise<void> {
    const { reference, file } = what
    // The first time in a project, where its items move is asked too.
    const workflow = await statuses.movesOf(project)
    if (on('moveItems') && !workflow.chosen && workflow.field) {
      // Giving up on it still starts the work, with the usual moves.
      await statuses.ask(project)
    }
    const last = await ctx.storage.kv.get<string>('repository')
    const known = await ctx.storage.kv.get<string>(`change:${itemId}`)
    const [existing] = known ? await ctx.changes.get([known]) : []
    const repositoryId = what.matched ?? last
    const made = await ctx.changes.start({
      title: (reference ? `${reference}: ${file.title}` : file.title).slice(0, 200),
      goal: file.title,
      ...(reference && {
        refs: [
          {
            kind: 'github',
            key: reference,
            url: `https://github.com/${reference.replace('#', '/issues/')}`,
            title: file.title,
          },
        ],
      }),
      ...(repositoryId && { repositoryIds: [repositoryId] }),
      ...(existing && !existing.archived && { changeId: existing.id }),
      firstMessage: { message: what.message },
      files: [{ path: file.name, contents: file.contents }],
    })
    if (!made) return
    const [first] = made.workspaces
    if (!first) throw new Error(made.failed[0]?.message ?? 'No workspace could be started.')
    const id = made.change.id
    const link: Link = {
      projectId: project.id,
      itemId,
      ...(reference ? { reference } : {}),
      ...(file.subject ? { subject: file.subject } : {}),
    }
    await ctx.storage.kv.set(`item:${itemId}`, first.id)
    await ctx.storage.kv.set(`change:${itemId}`, id)
    const links = await linksOf(id)
    if (!links.some((one) => one.itemId === itemId)) {
      await ctx.storage.kv.set(`links:${id}`, [...links, link])
    }
    await ctx.storage.kv.delete(`stage:${id}`)
    const repository = made.workspaces.at(-1)?.repositoryId
    if (repository) await ctx.storage.kv.set('repository', repository)
    changed()
    await attempt(
      `Started ${reference ?? file.title}, but not all of it reached GitHub.`,
      () => moveTo(github, link, 'start'),
      async () => {
        if (!on('comment') || !link.subject) return
        const names = made.workspaces.map((w) => w.name).join(', ')
        await github.comment(
          link.subject,
          `Work started in Batonstand, in the change ${made.change.title}: ${names}.`,
        )
      },
    )
    if (made.failed.length > 0) await warn(made.failed.map((f) => f.message).join(' '))
    changed()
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

  const api = {
    onChange(listener: () => void) {
      changed = listener
    },
    /** A badge for each of these items that has a change: its name and how many workspaces. */
    async changes(itemIds: string[]): Promise<Map<string, string>> {
      const found = new Map<string, string>()
      if (typeof ctx.changes?.get !== 'function') return found
      const stored = new Set(await ctx.storage.kv.keys())
      const ids = new Map<string, string>()
      for (const itemId of itemIds) {
        if (!stored.has(`change:${itemId}`)) continue
        const id = await ctx.storage.kv.get<string>(`change:${itemId}`)
        if (id) ids.set(itemId, id)
      }
      if (ids.size === 0) return found
      const known = new Map(
        (await ctx.changes.get([...new Set(ids.values())])).map((c) => [c.id, c]),
      )
      for (const [itemId, id] of ids) {
        const change = known.get(id)
        if (!change || change.archived) continue
        const n = change.workspaceIds.length
        found.set(itemId, `${change.title} · ${n} workspace${n === 1 ? '' : 's'}`)
      }
      return found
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
      if (typeof ctx.changes?.start === 'function') {
        // Each repository's pull request settles its own issue: the one that is in the
        // repository the issue is in closes it, and the others only refer to it.
        const links = reference
          ? ` If your repository is ${own}, write “Closes ${reference}” in your pull request’s description; in any other, write “Part of ${reference}”.`
          : ''
        return startChange(github, project, itemId, {
          ...(reference && { reference }),
          file,
          ...(matched && { matched: matched.id }),
          message: `Read ${ctx.workspaceContext.directory}/${file.name}, ${what}, and implement it.${links}`,
        })
      }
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

    /** Moves the items of a change as the change reaches each stage. */
    async changePullRequests(event: { changeId: string; state: 'open' | 'passing' | 'merged' }) {
      if (event.state === 'passing') return
      const links = await linksOf(event.changeId)
      if (links.length === 0) return
      const github = await connection.github()
      if (!github) return
      await ctx.storage.kv.set(`stage:${event.changeId}`, event.state)
      for (const link of links) {
        // Each is passed on once per stage, however often it's heard.
        const done = `told:${event.state}:${event.changeId}:${link.itemId}`
        if (await ctx.storage.kv.get(done)) continue
        const told = await attempt(
          `${link.reference ?? 'The draft'}’s change has ${event.state === 'open' ? 'open' : 'merged'} pull requests, but not all of it reached GitHub.`,
          () => moveTo(github, link, event.state === 'open' ? 'review' : 'done'),
        )
        if (told) await ctx.storage.kv.set(done, true)
      }
      changed()
    },

    /** A workspace joining a change that was in review or done puts its items back to work. */
    async workspaceAdded(event: { changeId: string }) {
      const stage = await ctx.storage.kv.get<string>(`stage:${event.changeId}`)
      if (stage !== 'open' && stage !== 'merged') return
      const links = await linksOf(event.changeId)
      const github = links.length > 0 ? await connection.github() : undefined
      if (!github) return
      await ctx.storage.kv.delete(`stage:${event.changeId}`)
      for (const link of links) {
        await ctx.storage.kv.delete(`told:open:${event.changeId}:${link.itemId}`)
        await ctx.storage.kv.delete(`told:merged:${event.changeId}:${link.itemId}`)
        await attempt(
          `${link.reference ?? 'The draft'} has more work, but not all of it reached GitHub.`,
          () => moveTo(github, link, 'start'),
        )
      }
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
  return api
}

export type Work = ReturnType<typeof createWork>
