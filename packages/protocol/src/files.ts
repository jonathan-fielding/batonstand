import { z } from 'zod'

/** Searching inside a workspace's files, and reading one. */

/** The most matching lines one search returns. */
export const MAX_SEARCH_MATCHES = 500
/** A longer file is shown only up to here. */
export const MAX_FILE_BYTES = 1024 * 1024

/** The most of one folder's entries the file tree lists. */
export const MAX_FOLDER_ENTRIES = 5000

export const FileEntry = z.object({
  name: z.string(),
  /** Relative to the workspace, with `/` between folders. */
  path: z.string(),
  /** A link counts as what it leads to. */
  kind: z.enum(['file', 'folder']),
  /** Git ignores it. */
  ignored: z.boolean(),
})
export type FileEntry = z.infer<typeof FileEntry>

export const SearchMatch = z.object({
  /** Relative to the workspace. */
  path: z.string(),
  /** Counted from 1. */
  line: z.int().positive(),
  /** The line, cut around its first match if long. */
  text: z.string(),
  /** Where in `text` the matches are: from, and up to. */
  ranges: z.array(z.tuple([z.int().nonnegative(), z.int().nonnegative()])),
})
export type SearchMatch = z.infer<typeof SearchMatch>

export const fileCommands = {
  /** Lines of the workspace's files that match, ignored files left out. */
  grep: {
    input: z.object({
      workspaceId: z.string(),
      query: z.string().min(1).max(500),
      /** The query is a regular expression; plain text otherwise. */
      regex: z.boolean().optional(),
      caseSensitive: z.boolean().optional(),
      wholeWord: z.boolean().optional(),
    }),
    output: z.object({
      matches: z.array(SearchMatch),
      /** There are more matches than these. */
      truncated: z.boolean(),
    }),
  },
  /** One folder of the workspace; '' for its top. Folders first, each by name. */
  list: {
    input: z.object({ workspaceId: z.string(), path: z.string().max(4096) }),
    output: z.object({
      entries: z.array(FileEntry),
      /** The folder holds more than these. */
      truncated: z.boolean(),
    }),
  },
  /** One file of the workspace, as text. */
  read: {
    input: z.object({ workspaceId: z.string(), path: z.string().min(1).max(4096) }),
    output: z.object({
      text: z.string(),
      /** Not text: nothing to show. */
      binary: z.boolean(),
      /** `text` is only the file's start. */
      truncated: z.boolean(),
      size: z.int().nonnegative(),
    }),
  },
  /**
   * A picture in the workspace, for one an agent's message shows: absolute, or relative to the
   * workspace. Null when it isn't a picture that can be shown.
   */
  image: {
    input: z.object({ workspaceId: z.string(), path: z.string().min(1).max(4096) }),
    output: z.object({
      image: z
        .object({
          type: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']),
          data: z.base64(),
        })
        .nullable(),
    }),
  },
}
