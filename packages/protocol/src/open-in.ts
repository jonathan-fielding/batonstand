import { z } from 'zod'

/** Opening a workspace, or one of its files, in another app on this Mac. */

export const OpenApp = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(['editor', 'git', 'terminal', 'finder']),
})
export type OpenApp = z.infer<typeof OpenApp>

/** Where the id of the app last opened in is stored. */
export const OPEN_IN_SETTING = 'openIn.app'

export const openInCommands = {
  /** The apps found on this Mac that a workspace can be opened in, in the order to offer them. */
  apps: {
    input: z.object({}),
    output: z.object({ apps: z.array(OpenApp) }),
  },
  /**
   * Opens the workspace's folder in an app, or the file at `path`: a terminal opens the folder
   * it's in, a Git app the workspace, and Finder shows it.
   */
  open: {
    input: z.object({
      workspaceId: z.string(),
      appId: z.string().max(50),
      path: z.string().min(1).max(4096).optional(),
    }),
    output: z.object({}),
  },
}
