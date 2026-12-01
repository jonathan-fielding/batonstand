import { z } from 'zod'
import { TreeRef } from './diff.ts'

/** Review comments on the lines of a workspace's diff. */

/** The model the AI review uses. Unset or empty: Claude Code's own. */
export const REVIEW_MODEL_SETTING = 'review.model'
/** The user's "Code review preferences", added to the reviewer prompt. */
export const REVIEW_PREFERENCES_SETTING = 'review.preferences'

/** Which file of a diff a line is in: before the change, or after it. */
export const DiffSide = z.enum(['old', 'new'])
export type DiffSide = z.infer<typeof DiffSide>

export const LineRange = z.object({ startLine: z.int().min(1), endLine: z.int().min(1) })
export type LineRange = z.infer<typeof LineRange>

export const ReviewComment = z.object({
  id: z.string(),
  body: z.string(),
  createdAt: z.number(),
  /** The agent has been given it, as it reads now. */
  sent: z.boolean(),
  /** Written by the user, or by the agent (DiffComment). */
  author: z.enum(['user', 'agent']),
})
export type ReviewComment = z.infer<typeof ReviewComment>

/** A comment on some lines, with its replies. */
export const ReviewThread = z.object({
  /** The first comment's id. */
  id: z.string(),
  path: z.string(),
  side: DiffSide,
  /** Where it was written. */
  ...LineRange.shape,
  /** The lines as they were then: what a suggestion replaces. */
  code: z.array(z.string()),
  /** Where those lines are now; null once they're gone or changed ("outdated"). */
  location: LineRange.nullable(),
  resolved: z.boolean(),
  /** The first comment, then replies. */
  comments: z.array(ReviewComment).min(1),
})
export type ReviewThread = z.infer<typeof ReviewThread>

/** The most lines one comment covers. */
export const MAX_COMMENT_LINES = 500

const CommentBody = z
  .string()
  .trim()
  .min(1)
  .max(64 * 1024)
/** The two trees a diff compares, from `diff.list`. */
const compared = { workspaceId: z.string(), base: TreeRef, tree: TreeRef }

export const reviewCommands = {
  list: { input: z.object(compared), output: z.object({ threads: z.array(ReviewThread) }) },
  add: {
    input: z
      .object({
        ...compared,
        path: z.string().min(1).max(4096),
        /** The old name of a renamed file. */
        oldPath: z.string().min(1).max(4096).optional(),
        side: DiffSide,
        ...LineRange.shape,
        body: CommentBody,
      })
      .refine((c) => c.endLine >= c.startLine && c.endLine - c.startLine < MAX_COMMENT_LINES, {
        message: `a comment covers 1 to ${MAX_COMMENT_LINES} lines`,
      }),
    output: z.object({ threadId: z.string() }),
  },
  reply: { input: z.object({ threadId: z.string(), body: CommentBody }), output: z.object({}) },
  edit: { input: z.object({ commentId: z.string(), body: CommentBody }), output: z.object({}) },
  /** Removing a thread's first comment removes the thread. */
  delete: { input: z.object({ commentId: z.string() }), output: z.object({}) },
  resolve: {
    input: z.object({ threadId: z.string(), resolved: z.boolean() }),
    output: z.object({}),
  },
  /**
   * Replaces a thread's lines, in the file as it is now, with one of a comment's suggestions
   * (`index` counts them from 0), and resolves the thread.
   */
  applySuggestion: {
    input: z.object({ commentId: z.string(), index: z.int().nonnegative() }),
    output: z.object({}),
  },
  /** The message an AI review of the workspace would send, to edit first. */
  prompt: {
    input: z.object({ workspaceId: z.string() }),
    output: z.object({ message: z.string() }),
  },
}
