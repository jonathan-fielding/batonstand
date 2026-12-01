import { z } from 'zod'
import { ARTIFACT_DIRECTORY } from './artifacts.ts'

/**
 * The artifact tools, on the same MCP server as the session tools. Changing the
 * templates, which every chat's agent reads, needs "Allow agents to edit workspaces".
 */

export const TEMPLATE_WRITE_TOOLS = [
  'CreateArtifactTemplate',
  'UpdateArtifactTemplates',
  'DeleteArtifactTemplates',
] as const

const id = z.string().min(1).max(100)
const ids = (max: number) => z.array(id).min(1).max(max)
const listing = {
  limit: z.int().min(1).max(200).optional(),
  cursor: z.string().max(200).optional(),
}
const description = z.string().trim().min(1).max(1024)
const instructions = z.string().trim().min(1).max(50_000)
const htmlPath = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .describe('The template’s page: a file in this workspace.')

export const artifactToolInputs = {
  ListWorkspaceArtifacts: {
    workspaceId: id.optional().describe('This workspace unless given.'),
    filter: z.object({ updatedAfter: z.number().optional().describe('Epoch ms.') }).optional(),
    sort: z
      .object({ field: z.literal('updatedAt'), direction: z.enum(['asc', 'desc']).optional() })
      .optional(),
    ...listing,
  },
  ListArtifactTemplates: {
    filter: z.object({ sources: z.array(z.enum(['user', 'builtin'])).optional() }).optional(),
    ...listing,
  },
  GetArtifactTemplates: {
    ids: ids(100),
    versions: z
      .record(z.string(), z.int().min(1))
      .optional()
      .describe('An older version of a user template, by id.'),
  },
  CreateArtifactTemplate: {
    name: z.string().trim().min(1).max(64),
    description,
    instructions,
    htmlPath: htmlPath.optional(),
  },
  UpdateArtifactTemplates: {
    ids: ids(20),
    description: description.optional(),
    instructions: instructions.optional(),
    htmlPath: htmlPath.optional(),
  },
  DeleteArtifactTemplates: { ids: ids(20) },
  PublishArtifact: {
    directory: z
      .string()
      .regex(ARTIFACT_DIRECTORY)
      .describe('The folder’s name under .context/artifacts.'),
    template: id.optional().describe('A template’s id: its page is used if the folder has none.'),
    templateVersion: z.int().min(1).optional(),
  },
} satisfies Record<string, z.ZodRawShape>

export type ArtifactToolName = keyof typeof artifactToolInputs
export type ArtifactToolInput<N extends ArtifactToolName> = z.infer<
  z.ZodObject<(typeof artifactToolInputs)[N]>
>
