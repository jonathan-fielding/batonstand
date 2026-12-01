import { lstat, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ServerTool } from '@batonstand/agent-claude'
import {
  ARTIFACTS_FOLDER,
  type ArtifactToolInput,
  type ArtifactToolName,
  artifactEmbed,
  artifactToolInputs,
  ProtocolError,
  TEMPLATE_WRITE_TOOLS,
} from '@batonstand/protocol'
import { z } from 'zod'
import type { Database } from '../db/index.ts'
import { insideWorkspace } from '../files/inside.ts'
import { page } from '../sessions/control-tools.ts'
import type { ToolCaller } from '../sessions/session-tools.ts'
import { type ArtifactService, readWorkspaceText } from './service.ts'
import type { Template } from './templates.ts'

/** What the artifact tools do. Each answers with JSON. */

export type ArtifactToolHandlers = {
  [N in ArtifactToolName]: (input: ArtifactToolInput<N>, caller: ToolCaller) => Promise<unknown>
}

const MAX_TEMPLATE_BYTES = 2 * 1024 * 1024

const summary = ({ id, name, description, source, version }: Template) => ({
  id,
  name,
  description,
  source,
  version,
})

/**
 * Writes a template's page into the workspace, where its agent can read it, and says where.
 * Nothing is written through a link.
 */
async function copyIntoWorkspace(
  db: Database,
  workspaceId: string,
  { id, version, html }: Template,
): Promise<string | null> {
  if (html === null) return null
  const { root } = await insideWorkspace(db, workspaceId, '')
  const folders = ['.context', 'templates', version === null ? id : `${id}-v${version}`]
  let at = root
  for (const folder of folders) {
    at = join(at, folder)
    await mkdir(at).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error
    })
    if (!(await lstat(at)).isDirectory()) {
      throw new ProtocolError('invalid_input', `${folders.join('/')} isn’t a folder.`)
    }
  }
  const file = join(at, 'index.html')
  await rm(file, { force: true })
  await writeFile(file, html, { flag: 'wx' })
  return `${folders.join('/')}/index.html`
}

export function createArtifactTools({
  db,
  artifacts,
}: {
  db: Database
  artifacts: ArtifactService
}): ArtifactToolHandlers {
  const { templates } = artifacts

  /** A template's page from a file of the caller's workspace. */
  async function pageAt(path: string, { workspaceId }: ToolCaller): Promise<string> {
    const html = await readWorkspaceText(db, workspaceId, path, MAX_TEMPLATE_BYTES)
    if (html === undefined) throw new ProtocolError('not_found', `${path} isn’t there.`)
    return html
  }

  /** The same change to several templates, saying which couldn't take it. */
  async function each(ids: string[], change: (id: string) => Promise<void>) {
    const results = []
    for (const id of ids) {
      try {
        await change(id)
        results.push({ id, ok: true })
      } catch (error) {
        const { code, message } = error as ProtocolError
        results.push({ id, ok: false, error: { code, message } })
      }
    }
    return { results }
  }

  return {
    async ListWorkspaceArtifacts({ workspaceId, filter = {}, sort, limit, cursor }, caller) {
      const listed = await artifacts.list(workspaceId ?? caller.workspaceId)
      const after = filter.updatedAfter ?? 0
      const files = listed.files
        .filter((file) => file.updatedAt > after)
        .map((file) => ({
          path: file.path,
          name: file.path.slice(file.path.lastIndexOf('/') + 1),
          size: file.size,
          updatedAt: file.updatedAt,
        }))
      if (sort?.direction === 'asc') files.reverse()
      return {
        ...page(files, { limit, cursor }),
        published: listed.artifacts.map(({ id, directory, title, version, updatedAt }) => ({
          artifactId: id,
          directory: `${ARTIFACTS_FOLDER}/${directory}`,
          title,
          version,
          updatedAt,
          embed: artifactEmbed(id, version),
        })),
      }
    },

    async ListArtifactTemplates({ filter = {}, limit, cursor }) {
      const items = templates
        .list()
        .filter((template) => templates.enabled(template.id))
        .filter((template) => !filter.sources || filter.sources.includes(template.source))
        .map(summary)
      return page(items, { limit, cursor })
    },

    async GetArtifactTemplates({ ids, versions = {} }, { workspaceId }) {
      const items = []
      const missingIds = []
      for (const id of ids) {
        let template: Template
        try {
          if (!templates.enabled(id)) throw new Error('turned off')
          template = templates.get(id, versions[id])
        } catch {
          missingIds.push(id)
          continue
        }
        items.push({
          ...summary(template),
          instructions: template.instructions,
          htmlPath: await copyIntoWorkspace(db, workspaceId, template),
        })
      }
      return { items, missingIds }
    },

    async CreateArtifactTemplate({ name, description, instructions, htmlPath }, caller) {
      const html = htmlPath ? await pageAt(htmlPath, caller) : null
      const content = { description, instructions, html, sample: null }
      return summary(await templates.create(name, content))
    },

    async UpdateArtifactTemplates({ ids, description, instructions, htmlPath }, caller) {
      const changes = {
        ...(description && { description }),
        ...(instructions && { instructions }),
        ...(htmlPath && { html: await pageAt(htmlPath, caller) }),
      }
      if (Object.keys(changes).length === 0) {
        throw new ProtocolError('invalid_input', 'Say what to change.')
      }
      return each(ids, (id) => templates.update(id, changes))
    },

    async DeleteArtifactTemplates({ ids }) {
      return each(ids, (id) => templates.remove(id))
    },

    async PublishArtifact({ directory, template, templateVersion }, { workspaceId }) {
      const { id, title, version } = await artifacts.publish(workspaceId, directory, {
        template,
        templateVersion,
      })
      return {
        artifactId: id,
        version,
        title,
        embed: artifactEmbed(id, version),
        note: 'To show it in your reply, put the embed on a line of its own, outside any code block.',
      }
    },
  }
}

const DESCRIPTIONS: Record<ArtifactToolName, string> = {
  ListWorkspaceArtifacts:
    'The files under .context in a workspace, latest first, and the artifacts published from it.',
  ListArtifactTemplates:
    'The artifact templates available: ready-made pages such as diagrams, performance comparisons and slideshows.',
  GetArtifactTemplates:
    'A template’s instructions, and a copy of its page (htmlPath) in this workspace to read or adapt.',
  CreateArtifactTemplate:
    'Save a new artifact template for reuse in any workspace. Only when the user asks for one.',
  UpdateArtifactTemplates: 'Change your own templates; each change is a new version.',
  DeleteArtifactTemplates:
    'Delete your own templates. Artifacts made from them keep their content. Only when the user asks.',
  PublishArtifact: `Show the user a page you made: a diagram, chart, report or small interactive view that reads better than text. Write it to ${ARTIFACTS_FOLDER}/<folder>/index.html, then call this; each call on a folder publishes its next version. Or write only data.json there and name a template (see ListArtifactTemplates).

The page is shown sandboxed, with no network: put all CSS and scripts in the file, with images as data: URLs. \`artifact.data()\` returns the folder's data.json. CSS variables --bg, --bg-elevated, --fg, --fg-muted, --border, --accent, --danger, --warning and --success follow the app's light or dark appearance, and base styles use them. Name it with <title>, and set its shape with <meta name="batonstand:aspect-ratio" content="16/9">. Nothing is uploaded: publishing stays on this Mac.`,
}

const READ_ONLY = new Set<ArtifactToolName>(['ListWorkspaceArtifacts', 'ListArtifactTemplates'])

/** The tools for one chat; those that change templates only when `templateWrites`. */
export function artifactServerTools(
  handlers: ArtifactToolHandlers,
  caller: ToolCaller,
  { templateWrites, enabled = () => true }: { templateWrites: boolean; enabled?: () => boolean },
): ServerTool[] {
  const writes: readonly string[] = TEMPLATE_WRITE_TOOLS
  return (Object.keys(artifactToolInputs) as ArtifactToolName[])
    .filter((name) => templateWrites || !writes.includes(name))
    .map((name) => {
      const shape = artifactToolInputs[name]
      const schema = z.object(shape)
      return {
        name,
        description: DESCRIPTIONS[name],
        input: shape,
        readOnly: READ_ONLY.has(name),
        run: async (input) => {
          const parsed = schema.safeParse(input)
          if (!parsed.success) {
            throw new ProtocolError('invalid_input', z.prettifyError(parsed.error))
          }
          if (!enabled()) {
            throw new ProtocolError('invalid_input', 'Artifacts are turned off in Settings.')
          }
          const handler = handlers[name] as (input: unknown, caller: ToolCaller) => Promise<unknown>
          return JSON.stringify(await handler(parsed.data, caller))
        },
      }
    })
}
