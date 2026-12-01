import { z } from 'zod'

/**
 * What a workspace's diff compares the files on disk with: `all`, where its branch left the
 * target branch; `uncommitted`, the last commit.
 */
export const DIFF_SCOPES = ['all', 'uncommitted'] as const
export const DiffScope = z.enum(DIFF_SCOPES)
export type DiffScope = z.infer<typeof DiffScope>

/** The most files one list holds; `total` says how many there are. */
export const MAX_LISTED_DIFF_FILES = 1000

/** One turn of a chat: what it changed is compared instead of a scope. */
export const TurnRef = z.object({ sessionId: z.string(), turnId: z.string() })
export type TurnRef = z.infer<typeof TurnRef>

/** A turn that changed files (or is running), whose changes can be shown on their own. */
export const DiffTurn = TurnRef.extend({
  /** The message that started it, as typed. */
  message: z.string(),
  at: z.number(),
  /** How many files it changed; unknown while it runs, or when there were very many. */
  files: z.int().nonnegative().optional(),
  running: z.boolean(),
})
export type DiffTurn = z.infer<typeof DiffTurn>

/**
 * What a diff compares: a git object id, or for a project's workspace one for each checkout,
 * in their order, with commas between.
 */
export const TreeRef = z
  .string()
  .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})(?:,(?:[0-9a-f]{40}|[0-9a-f]{64})){0,9}$/)
const filePath = z.string().min(1).max(4096)

export const DiffFile = z.object({
  path: filePath,
  /** The old name of a renamed file. */
  oldPath: z.string().optional(),
  /** Git's letter: A added, M modified, D deleted, R renamed, T type changed. */
  status: z.string(),
  linesAdded: z.int().nonnegative(),
  linesRemoved: z.int().nonnegative(),
  isBinary: z.boolean(),
  /** Identifies the file's content now: a "viewed" mark lasts while this stays the same. */
  version: z.string(),
  viewed: z.boolean(),
})
export type DiffFile = z.infer<typeof DiffFile>

export const DiffList = z.object({
  /** What's compared: pass these to `diff.file`. */
  base: TreeRef,
  tree: TreeRef,
  files: z.array(DiffFile),
  total: z.int().nonnegative(),
  linesAdded: z.int().nonnegative(),
  linesRemoved: z.int().nonnegative(),
})
export type DiffList = z.infer<typeof DiffList>

export const DiffHunk = z.object({
  oldStart: z.int().nonnegative(),
  oldLines: z.int().nonnegative(),
  newStart: z.int().nonnegative(),
  newLines: z.int().nonnegative(),
  /** The line git shows after the range, usually the enclosing function. */
  section: z.string(),
  /** Each starts with ' ', '+' or '-', or '\' for "No newline at end of file". */
  lines: z.array(z.string()),
})
export type DiffHunk = z.infer<typeof DiffHunk>

export const FileDiff = z.discriminatedUnion('kind', [
  /** No hunks: only the name or the permissions changed, or it's empty. */
  z.object({ kind: z.literal('text'), hunks: z.array(DiffHunk) }),
  z.object({ kind: z.literal('binary') }),
  z.object({ kind: z.literal('too_large') }),
])
export type FileDiff = z.infer<typeof FileDiff>

export const diffCommands = {
  list: {
    /** With `turn`, what that turn changed, whatever the scope. */
    input: z.object({ workspaceId: z.string(), scope: DiffScope, turn: TurnRef.optional() }),
    output: DiffList,
  },
  turns: {
    input: z.object({ workspaceId: z.string() }),
    /** Latest first. */
    output: z.object({ turns: z.array(DiffTurn) }),
  },
  file: {
    input: z.object({
      workspaceId: z.string(),
      base: TreeRef,
      tree: TreeRef,
      path: filePath,
      oldPath: filePath.optional(),
    }),
    output: z.object({ diff: FileDiff }),
  },
  setViewed: {
    input: z.object({
      workspaceId: z.string(),
      path: filePath,
      /** The version looked at; null takes the mark away. */
      version: z.string().max(200).nullable(),
    }),
    output: z.object({}),
  },
}
