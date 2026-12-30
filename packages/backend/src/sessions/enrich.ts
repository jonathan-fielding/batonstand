import { mkdir, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import {
  decodeTarget,
  type ExtensionMention,
  leadingCommand,
  MENTION,
  parseExtensionMention,
  parseRepositoryMention,
  SESSION_TOOLS_SERVER,
  TEMPLATE_MENTION,
} from '@batonstand/protocol'

/**
 * What the agent sees for a message: the user's text with mentions
 * rewritten, attachment lists before it, and on a session's first message a block about the
 * workspace. The transcript keeps the user's own text.
 */

export interface WorkspaceContext {
  /** The worktree the agent works in. */
  directory: string
  /** The user's own checkout, which the agent leaves alone. */
  repoRoot: string
  branch: string
  /** The branch still has the name it was created with. */
  placeholderBranch: boolean
  targetBranch: string
  /** The remote the target branch lives on, if the repository has one. */
  remote?: string
  /** `owner/name` on GitHub, for pull request links. */
  githubRepo?: string
  /** The change it is part of, when other workspaces are in it too. */
  change?: {
    title: string
    /** The shared notes, relative to the workspace. */
    notes: string
    others: readonly { repo: string; directory: string; branch: string }[]
  }
  /** The repositories its change reads for context. */
  references?: readonly ReferenceFolder[]
}

/** A repository a change reads for context: a copy, away from the user's own checkout. */
export interface ReferenceFolder {
  repoId: string
  repo: string
  /** Where the copy is. */
  path: string
  commit: string | null
}

/** What every chat of a change is told of the repositories it only reads. */
function referenceLines(references: readonly ReferenceFolder[] | undefined): string[] {
  if (!references?.length) return []
  return [
    'This change also reads these repositories for context. Their copies are read-only: look at the files, but never edit, delete or commit anything there, and make any change in your own workspace.',
    ...references.map(
      (r) => `- ${r.repo}: ${r.path}${r.commit ? `, at the commit ${r.commit.slice(0, 7)}` : ''}.`,
    ),
  ]
}

/** What a workspace in a change of several is told of the others and the shared notes. */
function changeLines(change: NonNullable<WorkspaceContext['change']>): string[] {
  return [
    `This workspace is part of a change, "${change.title}", carried out with other workspaces, each with an agent of its own:`,
    ...change.others.map((o) => `- ${o.repo}: ${o.directory}, on the branch ${o.branch}.`),
    `Notes shared by all of them are in ${change.notes}: read them before you start, and write there what the others need to know, such as the shape of an API you add.`,
    ...INDEPENDENT,
  ]
}

/** A chat about a whole change: its own folder, and the change's workspaces. */
export interface ChangeChatContext {
  /** The change's own folder, which the chat works in. */
  directory: string
  /** The change's coordinator, or a chat that only reads. */
  role: 'coordinator' | 'context'
  githubRepo?: undefined
  /** The repositories the change reads for context. */
  references?: readonly ReferenceFolder[]
  change: {
    title: string
    goal: string | null
    workspaces: readonly { repo: string; directory: string; branch: string; targetBranch: string }[]
  }
}

/** What a chat's first message is told about where it works. */
export type ChatContext = WorkspaceContext | ChangeChatContext

export interface Attachment {
  /** Where the file was saved, under `.context/attachments/`. */
  path: string
}

export interface EnrichInput {
  message: string
  /** The session's first message: add the workspace block. */
  first: boolean
  workspace: ChatContext
  /** Files attached in the composer. */
  attachments?: readonly Attachment[]
  /** The user's general instructions for agents (settings), added to the first message. */
  preferences?: string
  /** Files whose changes the user undid since the agent's last message. */
  revertedFiles?: readonly string[]
  /** The repositories the change now reads, when that isn't what the agent was last told. */
  referencesNow?: readonly ReferenceFolder[]
  /** An artifact template a message mentions; undefined when it can't be used. */
  template?: (id: string) => { name: string; instructions: string } | undefined
  /** Saves what an extension's mention points at into the workspace; the file's path. */
  extensionMention?: (mention: ExtensionMention, typed?: boolean) => Promise<string>
  /** What a message's own words mention, such as a ticket's key. */
  typedMentions?: (text: string) => Promise<ExtensionMention[]>
  /** Where the change's read-only copy of a repository a message mentions is, if it has one. */
  repositoryCopy?: (repositoryId: string) => string | undefined
}

/** File access, replaceable in tests. */
export interface EnrichIo {
  /** The file's size in bytes, or undefined if it can't be read. */
  size(path: string): Promise<number | undefined>
  /** Creates a file unless it exists; false if it couldn't be written. */
  createIfMissing(path: string, content: string): Promise<boolean>
}

export const fileIo: EnrichIo = {
  async size(path) {
    try {
      return (await stat(path)).size
    } catch {
      return undefined
    }
  },
  async createIfMissing(path, content) {
    try {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, content, { flag: 'wx' })
      return true
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'EEXIST'
    }
  },
}

/** "12 B", "3.4 KB", "1.0 MB"; "unknown size" when it couldn't be read. */
export function formatSize(bytes: number | undefined): string {
  if (bytes === undefined) return 'unknown size'
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value.toFixed(1)} ${units[unit]}`
}

const instruction = (lines: readonly string[]) =>
  `<system_instruction>\n${lines.join('\n')}\n</system_instruction>`

async function fileList(
  heading: string,
  paths: readonly string[],
  directory: string,
  io: EnrichIo,
): Promise<string> {
  const lines = await Promise.all(
    paths.map(async (path) => {
      const size = await io.size(isAbsolute(path) ? path : join(directory, path))
      return `- ${path} (${formatSize(size)})`
    }),
  )
  return instruction([heading, ...lines])
}

/** What a mentioned template asks of the agent. */
const templateBlock = (
  id: string,
  { name, instructions }: { name: string; instructions: string },
) =>
  instruction([
    `The user mentioned the artifact template "${name}" (id ${id}). To make an artifact from it, follow these instructions, and give PublishArtifact the template "${id}".`,
    '',
    // So that nothing in them ends the block.
    instructions.replaceAll('</system_instruction>', '</ system_instruction>'),
  ])

/**
 * Rewrites mentions into what the agent can use, collecting the mentioned paths and the blocks
 * about mentioned templates.
 */
async function rewriteMentions(
  message: string,
  workspace: ChatContext,
  io: EnrichIo,
  {
    template,
    extensionMention,
    typedMentions,
    repositoryCopy,
  }: Pick<EnrichInput, 'template' | 'extensionMention' | 'typedMentions' | 'repositoryCopy'>,
): Promise<{ text: string; paths: string[]; templates: string[] }> {
  const paths: string[] = []
  const templates = new Map<string, string>()
  const replacements = await Promise.all(
    [...message.matchAll(MENTION)].map(async ([match, sigil, label = '', target = '']) => {
      const mention = sigil === '#' ? parseExtensionMention(target) : undefined
      if (mention) {
        if (!extensionMention) return { match, text: label }
        const path = await extensionMention(mention).catch((error) => {
          console.warn(`[sessions] couldn’t attach ${label}:`, error)
          return undefined
        })
        if (!path) return { match, text: `${label} (its details couldn’t be fetched)` }
        if (!paths.includes(path)) paths.push(path)
        return { match, text: `[${label}](${path})` }
      }
      if (sigil === '#') {
        const pr = /^pull-request:(\d+)$/.exec(target)?.[1]
        if (!pr) return { match, text: label }
        const file = `.context/pull-requests/${pr}.md`
        const url = workspace.githubRepo
          ? `\n**GitHub URL:** https://github.com/${workspace.githubRepo}/pull/${pr}\n`
          : ''
        const written = await io.createIfMissing(
          join(workspace.directory, file),
          `# Pull request #${pr}\n${url}`,
        )
        return { match, text: written ? `[${label}](${file})` : label }
      }
      if (target.startsWith(TEMPLATE_MENTION)) {
        const id = target.slice(TEMPLATE_MENTION.length)
        const found = template?.(id)
        if (!found) {
          return { match, text: `the artifact template "${label}" (which no longer exists)` }
        }
        templates.set(id, templateBlock(id, found))
        return { match, text: `the artifact template "${found.name}"` }
      }
      const repository = parseRepositoryMention(target)
      if (repository) {
        const copy = repositoryCopy?.(repository)
        return {
          match,
          text: copy ? `${label} (a repository you may read, at ${copy}; don’t edit it)` : label,
        }
      }
      const kind = /^(user|agent|attachment):/.exec(target)?.[1]
      if (kind === 'user' || kind === 'agent') return { match, text: `@${label}` }
      if (kind) return { match, text: label }
      const path = decodeTarget(target)
      if (!paths.includes(path)) paths.push(path)
      return { match, text: path }
    }),
  )
  let text = message
  for (const { match, text: replacement } of replacements) {
    // As a function, so that a `$` in a name stays one.
    text = text.replace(match, () => replacement)
  }
  // The message stays as typed; what it names is added to the files to read.
  if (extensionMention && typedMentions) {
    paths.push(...(await typedFiles(message, paths, extensionMention, typedMentions)))
  }
  return { text, paths, templates: [...templates.values()] }
}

/**
 * The files of what a message's words mention, outside its other mentions. What can't be
 * fetched is left as words: it may be nothing the extension knows.
 */
async function typedFiles(
  message: string,
  listed: readonly string[],
  fetch: NonNullable<EnrichInput['extensionMention']>,
  find: NonNullable<EnrichInput['typedMentions']>,
): Promise<string[]> {
  const found = await find(message.replace(MENTION, ' ')).catch((error) => {
    console.warn('[sessions] couldn’t look for mentions:', error)
    return []
  })
  const files = await Promise.all(
    found.map((mention) => fetch(mention, true).catch(() => undefined)),
  )
  return [...new Set(files)].filter(
    (path): path is string => path !== undefined && !listed.includes(path),
  )
}

const branchLine = ({ branch, placeholderBranch }: WorkspaceContext) =>
  placeholderBranch
    ? `The branch ${branch} has a placeholder name, which Batonstand may change while you work: check \`git branch --show-current\` before using the name. Don’t rename it unless the user asks you to.`
    : `You are on the branch ${branch}. Keep it unless the user asks you to rename it.`

const CLOSING = [
  '',
  'The user usually reads only your last message, so make it complete on its own.',
  'Save screenshots under .context and show them with Markdown image syntax.',
  'If the user asks for something unrelated to this task, suggest doing it in a new workspace.',
  'If a message looks like it was meant for a different chat, ask before acting on it.',
]

/** The block before the first message of a chat about a whole change. */
function changeBlock({ directory, role, change, references }: ChangeChatContext): string {
  const workspaces = [
    ...(change.goal ? [`What it is for: ${change.goal}`] : []),
    'Its workspaces:',
    ...change.workspaces.map(
      (w) =>
        `- ${w.repo}: ${w.directory}, on the branch ${w.branch}, to merge into ${w.targetBranch}.`,
    ),
  ]
  if (role === 'context') {
    return instruction([
      'You are working in Batonstand, a Mac app that runs coding agents side by side, each in its own git worktree.',
      `This chat is about a change, "${change.title}", carried out in several workspaces, each with an agent of its own.`,
      ...workspaces,
      ...referenceLines(references),
      'ReadChange and ReadWorkspaceDiff show where things stand. You only read: the workspaces’ agents make the changes, and you don’t message them.',
      toolsLine('ReadChange'),
      `Your own folder is ${directory}: use it for notes and files.`,
      ...CLOSING,
    ])
  }
  return instruction([
    'You are working in Batonstand, a Mac app that runs coding agents side by side, each in its own git worktree.',
    `You coordinate a change, "${change.title}", carried out in several workspaces, each with an agent of its own.`,
    ...workspaces,
    ...referenceLines(references),
    'Plan the work across them, then give each agent its part with MessageWorkspace. You are told when one finishes; ReadChange, ReadWorkspaceDiff and WaitForWorkspaces show where things stand.',
    ...INDEPENDENT,
    'Keep decisions and contracts in the change’s notes with UpdateNotes: every agent reads them.',
    toolsLine('UpdateNotes'),
    `You don't change files in the workspaces, open pull requests or merge: their agents and the user do. Your own folder is ${directory}, for your notes and files.`,
    ...CLOSING,
  ])
}

/**
 * The change tools are named bare above, and agents have called them so, which fails: they
 * go by their full names.
 */
const toolsLine = (example: string) =>
  `These are tools of the ${SESSION_TOOLS_SERVER} MCP server: call them by their full names, which include the server’s, such as mcp__${SESSION_TOOLS_SERVER}__${example} in Claude Code.`

/**
 * The rule every part of a change of several keeps: it works and ships on its own, whatever
 * order the repositories are released in. A part that can't is said out loud.
 */
const INDEPENDENT = [
  'The repositories may be released in any order, and one may not be released at all, so each workspace’s part must work and ship on its own: add new things alongside the old, accept old and new shapes while both are in use, put new behaviour behind a flag or a default, and never assume another repository has changed.',
  'If a part can’t work without another, say so with ReportBreakingChange: why, and which repository has to be released first. The user is told, with ways to ship it safely.',
]

/** The block before a session's first message. */
export function workspaceBlock(workspace: ChatContext): string {
  if (!('repoRoot' in workspace)) return changeBlock(workspace)
  const target = workspace.remote
    ? `${workspace.remote}/${workspace.targetBranch}`
    : workspace.targetBranch
  const lines = [
    'You are working in Batonstand, a Mac app that runs coding agents side by side, each in its own git worktree.',
    `Your workspace is ${workspace.directory}, a worktree set up for this task. Work only there; don't change the user's own checkout at ${workspace.repoRoot}.`,
    `${workspace.directory}/.context is ignored by git: use it for notes, screenshots and files to share with other agents.`,
    ...(workspace.change ? changeLines(workspace.change) : []),
    ...referenceLines(workspace.references),
    `The work will merge into ${target}. See your changes with \`git diff ${target}...\`.`,
  ]
  if (workspace.remote) {
    lines.push(
      `Open a pull request with \`gh pr create --base ${workspace.targetBranch}\`. Batonstand shows the pull request of the branch that is checked out, so if you open one from another branch, check that branch out afterwards.`,
    )
  }
  lines.push(branchLine(workspace), ...CLOSING)
  return instruction(lines)
}

/** What the agent is handed for a message. */
export interface EnrichedMessage {
  prompt: string
  /** For a message that runs a command: all that isn't the command, to go ahead of it. */
  context?: string
}

export async function enrichMessage(
  input: EnrichInput,
  io: EnrichIo = fileIo,
): Promise<EnrichedMessage> {
  const { directory } = input.workspace
  const { text, paths, templates } = await rewriteMentions(
    input.message,
    input.workspace,
    io,
    input,
  )
  const parts: string[] = []
  // Attached files first, then mentioned files, then the message.
  if (input.attachments?.length) {
    parts.push(
      await fileList(
        'The user attached these files to their message. Read them before you start.',
        input.attachments.map((a) => a.path),
        directory,
        io,
      ),
    )
  }
  if (paths.length) {
    parts.push(
      await fileList(
        'The user mentioned these files in their message. Read them before you start.',
        paths,
        directory,
        io,
      ),
    )
  }
  if (input.first) parts.unshift(workspaceBlock(input.workspace))
  if (input.revertedFiles?.length) {
    parts.push(
      instruction([
        'The user undid changes to these files, putting each back as it was before an earlier turn. Don’t redo those changes unless the user asks.',
        ...input.revertedFiles.map((path) => `- ${path}`),
      ]),
    )
  }
  if (input.referencesNow && !input.first) {
    parts.push(
      instruction(
        input.referencesNow.length > 0
          ? referenceLines(input.referencesNow).map((line, i) =>
              i === 0
                ? `The repositories this change reads for context have changed. ${line}`
                : line,
            )
          : ['This change no longer reads any other repository for context.'],
      ),
    )
  }
  parts.push(...templates)
  const preferences = input.first ? input.preferences?.trim() : undefined
  const after = preferences ? [`<user-preferences>\n${preferences}\n</user-preferences>`] : []
  // A command must be what its text starts with, and what follows it is its arguments.
  if (leadingCommand(input.message)) {
    const context = [...parts, ...after].join('\n\n')
    return { prompt: text, ...(context && { context }) }
  }
  return { prompt: [...parts, text, ...after].join('\n\n') }
}
