import { z } from 'zod'

/** Files sent along with messages, saved in the workspace. */

/** The most files one message carries. */
export const MAX_ATTACHMENTS = 20
/** The largest file copied from disk… */
export const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024
/** …and the largest sent as data: a pasted picture or text. */
export const MAX_ATTACHMENT_DATA_BYTES = 20 * 1024 * 1024

/** A file the user attached, saved under `.context/attachments/assets/`. */
export const FileAttachment = z.object({
  kind: z.literal('file'),
  /** Relative to the workspace. */
  path: z.string(),
  name: z.string(),
  size: z.int().nonnegative(),
})
export type FileAttachment = z.infer<typeof FileAttachment>

/** The review comments the user attached. */
export const ReviewAttachment = z.object({
  kind: z.literal('review'),
  path: z.string(),
  /** How many comment threads it holds. */
  threads: z.int().positive(),
})
export type ReviewAttachment = z.infer<typeof ReviewAttachment>

export const MessageAttachment = z.discriminatedUnion('kind', [FileAttachment, ReviewAttachment])
export type MessageAttachment = z.infer<typeof MessageAttachment>

/** A file or folder of a workspace, matched against what was typed after `@`. */
export const FoundFile = z.object({
  /** Relative to the workspace; a folder's ends with `/`. */
  path: z.string(),
  /** The characters of `path` that matched. */
  indices: z.array(z.int()),
})
export type FoundFile = z.infer<typeof FoundFile>

/** The largest picture shown as a preview. */
export const MAX_PREVIEW_BYTES = 10 * 1024 * 1024

/**
 * Where a file is saved: a workspace, or (null) the drafts for a workspace that the New
 * workspace dialog hasn't made yet.
 */
const workspaceId = z.string().nullable()

/** Base64 of at most `MAX_ATTACHMENT_DATA_BYTES`. */
const data = z.base64().max(Math.ceil(MAX_ATTACHMENT_DATA_BYTES / 3) * 4)

export const attachmentCommands = {
  /** Saves a copy of a file on disk (`path`), or what's given (`data`). */
  add: {
    input: z.union([
      z.object({ workspaceId, path: z.string().min(1).max(4096) }),
      z.object({ workspaceId, name: z.string().min(1).max(1000), data }),
    ]),
    output: z.object({ attachment: FileAttachment }),
  },
  /** Deletes a saved file that won't be sent after all. */
  discard: {
    input: z.object({ workspaceId, path: z.string().max(4096) }),
    output: z.object({}),
  },
  /** A saved picture, to show; null if it isn't one, is too large or has gone. */
  preview: {
    input: z.object({ workspaceId, path: z.string().max(4096) }),
    output: z.object({
      image: z
        .object({
          type: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']),
          data: z.base64(),
        })
        .nullable(),
    }),
  },
  /**
   * Deletes saved files that are a week old and will never be sent: no message holds them, and
   * they aren't in `keep` (what the message boxes are still holding).
   */
  prune: {
    input: z.object({ keep: z.array(z.string().max(4096)).max(10_000) }),
    output: z.object({ removed: z.int().nonnegative() }),
  },
  /** A workspace's files and folders that best match `query`, best first. */
  search: {
    input: z.object({
      workspaceId: z.string(),
      query: z.string().max(500),
      /** Quick open: no folders. */
      filesOnly: z.boolean().optional(),
    }),
    output: z.object({ files: z.array(FoundFile) }),
  },
}
