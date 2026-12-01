import { createHash, randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { lstat, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  ARTIFACT_DIRECTORY,
  ARTIFACTS_ENABLED_SETTING,
  ARTIFACTS_FOLDER,
  type Artifact,
  type ArtifactVersion,
  type ContextFile,
  MAX_CONTEXT_FILES,
  MAX_PAGE_BYTES,
  ProtocolError,
} from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import { insideWorkspace } from '../files/inside.ts'
import { aspectRatio, compose, pageTitle } from './compose.ts'
import { createTemplates, type Template } from './templates.ts'

/** The most a page's data and its style sheets may weigh. */
const MAX_DATA_BYTES = 5 * 1024 * 1024
const MAX_CSS_BYTES = 512 * 1024
/** The most entries of `.context` looked at when listing it. */
const MAX_WALKED = 5000

const invalid = (message: string) => new ProtocolError('invalid_input', message)

/** The text of a workspace's file, if it's there; refused when too big or outside. */
export async function readWorkspaceText(
  db: Database,
  workspaceId: string,
  path: string,
  maxBytes: number,
): Promise<string | undefined> {
  const found = await insideWorkspace(db, workspaceId, path).catch((error: ProtocolError) => {
    if (error.code === 'not_found') return undefined
    throw error
  })
  if (!found) return undefined
  const info = await stat(found.real)
  if (!info.isFile()) throw invalid(`${path} isn’t a file.`)
  if (info.size > maxBytes) {
    throw invalid(`${path} is over the ${Math.round(maxBytes / 1024)} KB allowed.`)
  }
  return readFile(found.real, 'utf8')
}

/** Everything under a folder, links left alone, until there's too much. */
async function walk(root: string, folder: string) {
  const files: ContextFile[] = []
  const folders = [folder]
  let seen = 0
  let truncated = false
  for (let at = folders.pop(); at !== undefined; at = folders.pop()) {
    const entries: Dirent[] = await readdir(join(root, at), { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (++seen > MAX_WALKED) {
        truncated = true
        return { files, truncated }
      }
      const path = `${at}/${entry.name}`
      if (entry.isDirectory()) folders.push(path)
      else if (entry.isFile()) {
        const info = await lstat(join(root, path)).catch(() => undefined)
        if (info) files.push({ path, size: info.size, updatedAt: Math.round(info.mtimeMs) })
      }
    }
  }
  return { files, truncated }
}

export interface ArtifactServiceOptions {
  db: Database
  /** Where published pages are kept, as `<artifact>/<version>.html`. */
  dir: string
}

export function createArtifactService({ db, dir }: ArtifactServiceOptions) {
  const templates = createTemplates(db)
  const previews = join(dir, 'previews')
  const listeners = new Map<string, Set<() => void>>()
  /** Publishing, one at a time, so two can't take the same version. */
  let queue: Promise<unknown> = Promise.resolve()

  /** On unless turned off in Settings. */
  const enabled = () => db.reads.getSetting(ARTIFACTS_ENABLED_SETTING)?.value !== false
  const requireEnabled = () => {
    if (!enabled()) {
      throw new ProtocolError('invalid_input', 'Artifacts are turned off in Settings.')
    }
  }
  const told = (workspaceId: string) => {
    for (const listener of listeners.get(workspaceId) ?? []) listener()
  }

  /** A template's page drawn with its sample, kept under the name of what it holds. */
  async function preview({ html, sample }: Template): Promise<string | null> {
    if (html === null) return null
    let data: unknown
    try {
      data = sample ? JSON.parse(sample) : undefined
    } catch {
      // An agent's sample that isn't JSON: drawn without.
    }
    const page = compose(html, { data })
    const name = createHash('sha256').update(page).digest('hex')
    await writeFile(join(previews, `${name}.html`), page)
    return name
  }

  /** The templates as Settings and the `@` menu show them. */
  async function listTemplates(withPreviews: boolean) {
    if (withPreviews) await mkdir(previews, { recursive: true })
    const shown = await Promise.all(
      templates.list().map(async (template) => {
        const { id, name, description, source, version } = template
        return {
          id,
          name,
          description,
          source,
          version,
          enabled: templates.enabled(id),
          preview: withPreviews ? await preview(template) : null,
        }
      }),
    )
    if (withPreviews) {
      // Those of earlier versions go.
      const kept = new Set(shown.map((template) => `${template.preview}.html`))
      for (const file of await readdir(previews)) {
        if (!kept.has(file)) await rm(join(previews, file), { force: true })
      }
    }
    return shown
  }

  const itemOf = (row: Artifact): Artifact => ({
    id: row.id,
    workspaceId: row.workspaceId,
    directory: row.directory,
    title: row.title,
    version: row.version,
    updatedAt: row.updatedAt,
  })

  function get(artifactId: string): { artifact: Artifact; versions: ArtifactVersion[] } {
    const row = db.reads.getArtifact(artifactId)
    if (!row) throw new ProtocolError('not_found', 'The artifact is gone.')
    const versions = db.reads
      .listArtifactVersions(artifactId)
      .map(({ version, title, aspectRatio, createdAt }) => ({
        version,
        title,
        aspectRatio,
        createdAt,
      }))
    return { artifact: itemOf(row), versions }
  }

  async function list(workspaceId: string) {
    const published = db.reads.listArtifacts(workspaceId).map(itemOf)
    const workspace = db.reads.getWorkspace(workspaceId)
    if (!workspace) throw new ProtocolError('not_found', 'The workspace is gone.')
    // An archived workspace has no files, only what was published.
    const context =
      workspace.state === 'archived'
        ? undefined
        : await insideWorkspace(db, workspaceId, '.context').catch((error: ProtocolError) => {
            if (error.code === 'not_found') return undefined
            throw error
          })
    const walked = context ? await walk(context.root, '.context') : { files: [], truncated: false }
    const done = new Set(published.map((artifact) => artifact.directory))
    const page = new RegExp(`^${ARTIFACTS_FOLDER.replace('.', '\\.')}/([^/]+)/index\\.html$`)
    const unpublished = walked.files
      .flatMap((file) => page.exec(file.path)?.[1] ?? [])
      .filter((name) => ARTIFACT_DIRECTORY.test(name) && !done.has(name))
      .sort()
    const latest = walked.files.sort(
      (a, b) => b.updatedAt - a.updatedAt || a.path.localeCompare(b.path),
    )
    return {
      artifacts: published,
      unpublished,
      files: latest.slice(0, MAX_CONTEXT_FILES),
      truncated: walked.truncated || latest.length > MAX_CONTEXT_FILES,
    }
  }

  async function publishNow(
    workspaceId: string,
    directory: string,
    from: { template?: string; templateVersion?: number },
  ) {
    if (!ARTIFACT_DIRECTORY.test(directory)) {
      throw invalid('An artifact’s folder is named with letters, digits, dots, - and _.')
    }
    requireEnabled()
    // The workspace must have its files.
    await insideWorkspace(db, workspaceId, '')
    const folder = `${ARTIFACTS_FOLDER}/${directory}`
    const read = (name: string, max: number) =>
      readWorkspaceText(db, workspaceId, `${folder}/${name}`, max)
    const template = from.template ? templates.get(from.template, from.templateVersion) : undefined
    if (template && !templates.enabled(template.id)) {
      throw invalid(`The ${template.name} template is turned off in Settings.`)
    }
    const page = (await read('index.html', MAX_PAGE_BYTES)) ?? template?.html
    if (page === undefined || page === null) {
      throw invalid(
        `There’s no ${folder}/index.html to publish${template ? ', and the template has no page' : ''}.`,
      )
    }
    const json = await read('data.json', MAX_DATA_BYTES)
    let data: unknown
    try {
      data = json === undefined ? undefined : JSON.parse(json)
    } catch (error) {
      throw invalid(`${folder}/data.json isn’t JSON: ${(error as Error).message}`)
    }
    const html = compose(page, {
      data,
      themeCss: await read('theme.css', MAX_CSS_BYTES),
      tokensCss: await read('tokens.css', MAX_CSS_BYTES),
    })
    const existing = db.reads
      .listArtifacts(workspaceId)
      .find((artifact) => artifact.directory === directory)
    const id = existing?.id ?? randomUUID()
    const version = (existing?.version ?? 0) + 1
    // A title in the data names a template's page after what it shows.
    const named = (data as { title?: unknown } | null | undefined)?.title
    const title =
      (typeof named === 'string' && named.trim().slice(0, 200)) || pageTitle(page) || directory
    await mkdir(join(dir, id), { recursive: true })
    await writeFile(join(dir, id, `${version}.html`), html)
    const row = await db.write('publishArtifact', {
      id,
      workspaceId,
      directory,
      version,
      title,
      aspectRatio: aspectRatio(page),
    })
    told(workspaceId)
    return itemOf(row)
  }

  /** One after another, with publishing. */
  const inTurn = <T>(run: () => Promise<T>): Promise<T> => {
    const done = queue.then(run)
    queue = done.catch(() => {})
    return done
  }

  return {
    templates,
    enabled,
    get,
    list,
    listAll: () => db.reads.listAllArtifacts().map(itemOf),
    /** Listings are in turn too: one clears away the previews the other is writing. */
    listTemplates: (withPreviews: boolean) => inTurn(() => listTemplates(withPreviews)),
    /** A template an agent may use, as a mention of it is spelt out. */
    mentioned(id: string) {
      if (!enabled() || !templates.enabled(id)) return undefined
      try {
        return templates.get(id)
      } catch {
        return undefined
      }
    },
    /** Deletes an artifact and its published pages; the workspace's files stay. */
    remove(artifactId: string): Promise<void> {
      return inTurn(async () => {
        const row = db.reads.getArtifact(artifactId)
        if (!row) return
        await db.write('deleteArtifact', { id: artifactId })
        await rm(join(dir, artifactId), { recursive: true, force: true })
        told(row.workspaceId)
      })
    },
    publish(
      workspaceId: string,
      directory: string,
      from: { template?: string; templateVersion?: number } = {},
    ): Promise<Artifact> {
      return inTurn(() => publishNow(workspaceId, directory, from))
    },
    /** Calls `listener` after each publish in a workspace. */
    watch(workspaceId: string, listener: () => void): () => void {
      const set = listeners.get(workspaceId) ?? new Set()
      listeners.set(workspaceId, set.add(listener))
      return () => {
        set.delete(listener)
        if (set.size === 0) listeners.delete(workspaceId)
      }
    },
  }
}

export type ArtifactService = ReturnType<typeof createArtifactService>
