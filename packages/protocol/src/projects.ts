import { z } from 'zod'

/**
 * Projects: several repositories worked on together. A workspace of a project is a
 * folder holding one checkout of each, all on the same branch name. A project appears wherever
 * a repository does, with settings of its own.
 */

/** One repository's checkout in a workspace. */
export const Checkout = z.object({
  repoId: z.string(),
  /** Its folder inside the workspace; '' when the workspace's folder is the checkout. */
  folder: z.string(),
  branch: z.string(),
  targetBranch: z.string(),
})
export type Checkout = z.infer<typeof Checkout>
