import { z } from 'zod'

/**
 * Artifacts: pages agents write under `.context/artifacts/<folder>/`, published as
 * numbered versions and shown, shut off from the app and the network, from the `artifact:`
 * scheme.
 */

export const ARTIFACT_SCHEME = 'artifact'

/** Where a workspace's artifacts are written, relative to its folder. */
export const ARTIFACTS_FOLDER = '.context/artifacts'

/** An artifact's folder under `ARTIFACTS_FOLDER`. */
export const ARTIFACT_DIRECTORY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/** The `<meta name>` a page sets its shape with, as `16/9`. */
export const ASPECT_RATIO_META = 'batonstand:aspect-ratio'

export const artifactUrl = (artifactId: string, version: number) =>
  `${ARTIFACT_SCHEME}://${artifactId}/${version}`

/** A template drawn with its sample data, by the preview's name. */
export const previewUrl = (preview: string) => `${ARTIFACT_SCHEME}://preview/${preview}`

/** Whether artifacts are on at all: on unless turned off. */
export const ARTIFACTS_ENABLED_SETTING = 'artifacts.enabled'
/** Whether the right panel has the Artifacts tab: on unless turned off. */
export const ARTIFACTS_TAB_SETTING = 'artifacts.showTab'
/** The ids of the templates agents aren't offered. */
export const DISABLED_TEMPLATES_SETTING = 'artifacts.disabledTemplates'

/** A mention of a template in a message: `@⟦name⟧(artifact:<id>)`. */
export const TEMPLATE_MENTION = 'artifact:'

/** The most a template's page, or an artifact's, may weigh. */
export const MAX_PAGE_BYTES = 2 * 1024 * 1024

const templateFields = {
  name: z.string().trim().min(1).max(64),
  description: z.string().trim().min(1).max(1024),
  instructions: z.string().trim().min(1).max(50_000),
  /** The page that draws the data, when the template has one. */
  html: z.string().max(MAX_PAGE_BYTES).nullable(),
  /** Data (JSON) to draw its preview with. */
  sample: z.string().max(100_000).nullable(),
}

/** A template as a file, for passing one on. */
export const TEMPLATE_FILE_FORMAT = 'batonstand-artifact-template'
export const TemplateFile = z.object({
  format: z.literal(TEMPLATE_FILE_FORMAT),
  ...templateFields,
})
export type TemplateFile = z.infer<typeof TemplateFile>

export const ArtifactTemplate = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  source: z.enum(['user', 'builtin']),
  /** Null for a built-in one. */
  version: z.number().nullable(),
  /** Offered to agents. */
  enabled: z.boolean(),
  /** What `previewUrl` shows it by, when it was asked for and the template has a page. */
  preview: z.string().nullable(),
})
export type ArtifactTemplate = z.infer<typeof ArtifactTemplate>

/** What an agent puts in a message to show a version there. */
export const artifactEmbed = (artifactId: string, version: number) =>
  `<artifact id="${artifactId}" version="${version}"></artifact>`

export type MessagePart =
  | { kind: 'text'; text: string }
  | { kind: 'artifact'; artifactId: string; version: number }

const EMBED_LINE =
  /^ {0,3}<artifact\s+id="([0-9a-f-]{36})"\s+version="([1-9]\d{0,5})"\s*(?:\/>|>\s*<\/artifact>)\s*$/

/**
 * A message's Markdown and the artifacts embedded in it. An embed is a line of its own, outside
 * code blocks.
 */
export function messageParts(text: string): MessagePart[] {
  const parts: MessagePart[] = []
  let lines: string[] = []
  /** The fence of the code block the line is in. */
  let fence: string | undefined
  const flush = () => {
    const markdown = lines.join('\n')
    if (markdown.trim()) parts.push({ kind: 'text', text: markdown })
    lines = []
  }
  for (const line of text.split('\n')) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = undefined
    } else if (marker) fence = marker
    else {
      const [, artifactId, version] = EMBED_LINE.exec(line) ?? []
      if (artifactId) {
        flush()
        parts.push({ kind: 'artifact', artifactId, version: Number(version) })
        continue
      }
    }
    lines.push(line)
  }
  flush()
  return parts
}

export const Artifact = z.object({
  id: z.string(),
  workspaceId: z.string(),
  /** Its folder under `.context/artifacts`. */
  directory: z.string(),
  /** The latest version's, and that version. */
  title: z.string(),
  version: z.number(),
  updatedAt: z.number(),
})
export type Artifact = z.infer<typeof Artifact>

export const ArtifactVersion = z.object({
  version: z.number(),
  title: z.string(),
  /** Width over height, when the page says. */
  aspectRatio: z.number().nullable(),
  createdAt: z.number(),
})
export type ArtifactVersion = z.infer<typeof ArtifactVersion>

/** A file under `.context`. */
export const ContextFile = z.object({
  /** Relative to the workspace. */
  path: z.string(),
  size: z.number(),
  updatedAt: z.number(),
})
export type ContextFile = z.infer<typeof ContextFile>

/** The most files of `.context` listed. */
export const MAX_CONTEXT_FILES = 500

export const artifactCommands = {
  /**
   * A workspace's published artifacts, the folders with a page that isn't published yet, and
   * the other files in `.context`, latest first.
   */
  list: {
    input: z.object({ workspaceId: z.string() }),
    output: z.object({
      artifacts: z.array(Artifact),
      unpublished: z.array(z.string()),
      files: z.array(ContextFile),
      /** There are more files than were listed. */
      truncated: z.boolean(),
    }),
  },
  /** Every workspace's artifacts, archived ones' too, the latest published first. */
  listAll: {
    input: z.object({}),
    output: z.object({ artifacts: z.array(Artifact) }),
  },
  /** Deletes an artifact and all its versions. The files it was made from stay. */
  delete: {
    input: z.object({ artifactId: z.uuid() }),
    output: z.object({}),
  },
  templates: {
    input: z.object({ previews: z.boolean().optional() }),
    output: z.object({ templates: z.array(ArtifactTemplate) }),
  },
  /** One template in full, an older version of it if asked, and the versions it has had. */
  template: {
    input: z.object({ id: z.string().max(100), version: z.number().int().min(1).optional() }),
    output: z.object({
      template: ArtifactTemplate.extend({
        instructions: z.string(),
        html: z.string().nullable(),
        sample: z.string().nullable(),
      }),
      versions: z.array(z.object({ version: z.number(), createdAt: z.number() })),
    }),
  },
  /** Makes a template, or the next version of the one with `id`. */
  saveTemplate: {
    input: z.object({ id: z.string().max(100).optional(), ...templateFields }),
    output: z.object({ id: z.string() }),
  },
  duplicateTemplate: {
    input: z.object({ id: z.string().max(100) }),
    output: z.object({ id: z.string() }),
  },
  /** Brings an older version back, as a new one. */
  restoreTemplate: {
    input: z.object({ id: z.string().max(100), version: z.number().int().min(1) }),
    output: z.object({}),
  },
  deleteTemplate: {
    input: z.object({ id: z.string().max(100) }),
    output: z.object({}),
  },
  setTemplateEnabled: {
    input: z.object({ id: z.string().max(100), enabled: z.boolean() }),
    output: z.object({}),
  },
  /** Writes a template to a file in `folder`, never over another file. */
  exportTemplate: {
    input: z.object({ id: z.string().max(100), folder: z.string().min(1).max(4096) }),
    output: z.object({ path: z.string() }),
  },
  /** Makes templates from exported files, renaming any whose name is taken. */
  importTemplates: {
    input: z.object({ paths: z.array(z.string().min(1).max(4096)).min(1).max(50) }),
    output: z.object({
      imported: z.array(z.string()),
      failed: z.array(z.object({ file: z.string(), message: z.string() })),
    }),
  },
  get: {
    input: z.object({ artifactId: z.uuid() }),
    output: z.object({ artifact: Artifact, versions: z.array(ArtifactVersion) }),
  },
  /** Publishes a folder's page as its artifact's next version. */
  publish: {
    input: z.object({
      workspaceId: z.string(),
      directory: z.string().regex(ARTIFACT_DIRECTORY),
    }),
    output: z.object({ artifact: Artifact }),
  },
}
