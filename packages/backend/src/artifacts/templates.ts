import { randomUUID } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  DISABLED_TEMPLATES_SETTING,
  MAX_PAGE_BYTES,
  ProtocolError,
  TEMPLATE_FILE_FORMAT,
  TemplateFile,
} from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import { BUILT_IN_TEMPLATES } from './built-in.ts'

export interface TemplateContent {
  description: string
  instructions: string
  html: string | null
  /** Data (JSON) to draw a preview with. */
  sample: string | null
}

export interface Template extends TemplateContent {
  id: string
  name: string
  source: 'user' | 'builtin'
  /** Null for a built-in one. */
  version: number | null
}

/** A page, its sample, and room for the rest of an exported template. */
const MAX_FILE_BYTES = MAX_PAGE_BYTES * 2

const invalid = (message: string) => new ProtocolError('invalid_input', message)

/** Sample data must be JSON, or the preview has nothing to draw. */
function checkSample(sample: string | null | undefined): void {
  if (!sample) return
  try {
    JSON.parse(sample)
  } catch (error) {
    throw invalid(`The sample data isn’t JSON: ${(error as Error).message}`)
  }
}

/** The built-in templates and those made on this Mac, each change of which is a new version. */
export function createTemplates(db: Database) {
  const builtIn: Template[] = BUILT_IN_TEMPLATES.map((template) => ({
    ...template,
    source: 'builtin',
    version: null,
  }))
  const isBuiltIn = (id: string) => builtIn.some((template) => template.id === id)

  /** The ids of the templates turned off. */
  function turnedOff(): string[] {
    const value = db.reads.getSetting(DISABLED_TEMPLATES_SETTING)?.value
    return Array.isArray(value) ? value.filter((id) => typeof id === 'string') : []
  }

  function get(id: string, version?: number): Template {
    const own = builtIn.find((template) => template.id === id)
    if (own) return own
    const row = db.reads.getArtifactTemplate(id)
    const content = row && db.reads.getArtifactTemplateVersion(id, version ?? row.version)
    if (!row || !content) {
      throw new ProtocolError(
        'not_found',
        row ? `${row.name} has no version ${version}.` : `There’s no template ${id}.`,
      )
    }
    const { description, instructions, html, sample } = content
    return {
      id,
      name: row.name,
      source: 'user',
      version: content.version,
      description,
      instructions,
      html,
      sample,
    }
  }

  /** Every template, by name. */
  const list = (): Template[] =>
    [...builtIn, ...db.reads.listArtifactTemplates().map((row) => get(row.id))].sort((a, b) =>
      a.name.localeCompare(b.name),
    )

  const taken = (name: string, except?: string) =>
    list().some((t) => t.id !== except && t.name.toLowerCase() === name.toLowerCase())

  /** The name, or with a number after it when it's another template's. */
  function free(name: string): string {
    for (let n = 1; ; n++) {
      const suffix = n === 1 ? '' : ` ${n}`
      const candidate = `${name.slice(0, 64 - suffix.length)}${suffix}`
      if (!taken(candidate)) return candidate
    }
  }

  /** The user's own template: built-in ones can't be changed. */
  function own(id: string) {
    if (isBuiltIn(id)) {
      throw invalid('Built-in templates can’t be changed. Duplicate one to change it.')
    }
    return get(id)
  }

  async function create(name: string, content: TemplateContent): Promise<Template> {
    if (taken(name)) {
      throw new ProtocolError('already_exists', `There’s already a template named ${name}.`)
    }
    checkSample(content.sample)
    const id = randomUUID()
    await db.write('createArtifactTemplate', { id, name, ...content })
    return get(id)
  }

  async function update(
    id: string,
    changes: Partial<TemplateContent> & { name?: string },
  ): Promise<void> {
    const current = own(id)
    const { name = current.name } = changes
    if (taken(name, id)) {
      throw new ProtocolError('already_exists', `There’s already a template named ${name}.`)
    }
    checkSample(changes.sample)
    const { description, instructions, html, sample } = { ...current, ...changes }
    await db.write('addArtifactTemplateVersion', {
      templateId: id,
      version: (current.version ?? 0) + 1,
      name,
      description,
      instructions,
      html,
      sample,
    })
  }

  async function setEnabled(id: string, enabled: boolean): Promise<void> {
    const others = turnedOff().filter((off) => off !== id)
    await db.write('setSetting', {
      key: DISABLED_TEMPLATES_SETTING,
      value: enabled ? others : [...others, id],
    })
  }

  return {
    get,
    list,
    create,
    update,
    setEnabled,
    enabled: (id: string) => !turnedOff().includes(id),
    versions: (id: string) => (isBuiltIn(id) ? [] : db.reads.listArtifactTemplateVersions(id)),
    async duplicate(id: string): Promise<Template> {
      const { name, description, instructions, html, sample } = get(id)
      return create(free(`${name} copy`), { description, instructions, html, sample })
    },
    async restore(id: string, version: number): Promise<void> {
      const { description, instructions, html, sample } = get(id, version)
      await update(id, { description, instructions, html, sample })
    },
    async remove(id: string): Promise<void> {
      own(id)
      await db.write('deleteArtifactTemplate', { id })
      if (turnedOff().includes(id)) await setEnabled(id, true)
    },
    /** Writes a template to a new file in `folder`, and says which. */
    async exportTo(id: string, folder: string): Promise<string> {
      const { name, description, instructions, html, sample } = get(id)
      const file: TemplateFile = {
        format: TEMPLATE_FILE_FORMAT,
        name,
        description,
        instructions,
        html,
        sample,
      }
      const stem = name.replaceAll(/[^\p{L}\p{N} ._-]+/gu, '-').replace(/^\.+/, '') || 'template'
      for (let n = 1; ; n++) {
        const path = join(folder, `${stem}${n === 1 ? '' : ` ${n}`}.artifact-template.json`)
        try {
          await writeFile(path, `${JSON.stringify(file, null, 2)}\n`, { flag: 'wx' })
          return path
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || n >= 100) {
            throw invalid(`Couldn’t write there: ${(error as Error).message}`)
          }
        }
      }
    },
    /** Makes templates from exported files; says which couldn't be read. */
    async importFrom(paths: string[]) {
      const imported: string[] = []
      const failed: { file: string; message: string }[] = []
      for (const path of paths) {
        try {
          const info = await stat(path)
          if (!info.isFile() || info.size > MAX_FILE_BYTES) {
            throw invalid('It isn’t a template file.')
          }
          let json: unknown
          try {
            json = JSON.parse(await readFile(path, 'utf8'))
          } catch {
            throw invalid('It isn’t a template file.')
          }
          const parsed = TemplateFile.safeParse(json)
          if (!parsed.success) throw invalid('It isn’t a template file.')
          const { format: _, name, ...content } = parsed.data
          imported.push((await create(free(name), content)).name)
        } catch (error) {
          failed.push({ file: basename(path), message: (error as Error).message })
        }
      }
      return { imported, failed }
    },
  }
}

export type Templates = ReturnType<typeof createTemplates>
