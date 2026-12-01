import { z } from 'zod'

/**
 * Projects: several repositories worked on together. A workspace of a project is a
 * folder holding one checkout of each, all on the same branch name. A project appears wherever
 * a repository does, with settings of its own.
 */

export const MIN_PROJECT_REPOS = 2
export const MAX_PROJECT_REPOS = 10

/** It names a folder, so letters, digits, spaces, “.”, “-” and “_”, not starting with a mark. */
export const ProjectName = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u, 'letters, digits, spaces, “.”, “-” and “_”')

const members = z
  .array(z.string())
  .min(MIN_PROJECT_REPOS)
  .max(MAX_PROJECT_REPOS)
  .refine((ids) => new Set(ids).size === ids.length, 'a repository is named twice')

export const projectCommands = {
  create: { input: z.object({ name: ProjectName, repoIds: members }) },
  /** Changes apply to workspaces made afterwards; the others keep their repositories. */
  update: {
    input: z.object({ id: z.string(), name: ProjectName.optional(), repoIds: members.optional() }),
  },
}

/** One repository's checkout in a workspace. */
export const Checkout = z.object({
  repoId: z.string(),
  /** Its folder inside the workspace; '' when the workspace's folder is the checkout. */
  folder: z.string(),
  branch: z.string(),
  targetBranch: z.string(),
})
export type Checkout = z.infer<typeof Checkout>
