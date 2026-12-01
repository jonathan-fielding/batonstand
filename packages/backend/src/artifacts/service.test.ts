import { mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { messageParts } from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir } from '../git/test-repos.ts'
import { aspectRatio, compose, pageTitle } from './compose.ts'
import { type ArtifactService, createArtifactService } from './service.ts'
import { artifactServerTools, createArtifactTools } from './tools.ts'

/** Publishing pages, templates, and the tools agents use for them. */

const dir = fixtureDir()
const root = dir.path('work')
const published = dir.path('published')
let db: Database
let workspaceId: string
let artifacts: ArtifactService

const write = (path: string, content: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), content)
}
const pageOf = (id: string, version: number) =>
  readFileSync(join(published, id, `${version}.html`), 'utf8')

beforeAll(async () => {
  mkdirSync(root, { recursive: true })
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../../drizzle'),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  const repo = await db.write('createRepo', { name: 'demo', rootPath: root })
  const workspace = await db.write('createWorkspace', {
    repoId: repo.id,
    name: 'oak',
    branch: 'oak',
    directoryPath: root,
  })
  workspaceId = workspace.id
  await db.write('updateWorkspace', { id: workspaceId, state: 'ready' })
  artifacts = createArtifactService({ db, dir: published })
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

describe('a published page', () => {
  it('gets the colours, styles, data and library at the start of its head', () => {
    const html = compose('<!doctype html><html><head lang="en"><title>T</title></head></html>', {
      data: { note: '</script><script>alert(1)</script>' },
    })
    expect(html).toMatch(/<head lang="en">\n<meta charset="utf-8">\n<style>\n:root/)
    expect(html.indexOf('window.artifact')).toBeLessThan(html.indexOf('<title>'))
    expect(html).toContain('\\u003c/script>')
    expect(html).not.toContain('<script>alert(1)')
    expect(compose('<p>bare</p>', {})).toMatch(/^<!doctype html>\n<meta/)
    expect(compose('<header></header>', {})).toMatch(/^<!doctype html>/)
    expect(compose('<p></p>', { themeCss: 'a{}</style><b>' })).toContain('a{}<\\/style><b>')
  })

  it('is named and shaped by what it says', () => {
    expect(pageTitle('<title>\n A &amp; B \n</title>')).toBe('A & B')
    expect(pageTitle('<title> </title>')).toBeUndefined()
    const meta = (content: string) => `<meta name="batonstand:aspect-ratio" content="${content}">`
    expect(aspectRatio(meta('16/9'))).toBeCloseTo(16 / 9)
    expect(aspectRatio(meta('4 : 3'))).toBeCloseTo(4 / 3)
    expect(aspectRatio(meta('100/1'))).toBe(4)
    expect(aspectRatio(meta('wide'))).toBeNull()
    expect(aspectRatio('<meta name="viewport" content="1">')).toBeNull()
  })
})

describe('publishing', () => {
  it('makes a version each time, keeping the earlier ones', async () => {
    write('.context/artifacts/report/index.html', '<title>Report</title><p>one</p>')
    expect((await artifacts.list(workspaceId)).unpublished).toEqual(['report'])
    let told = 0
    const stop = artifacts.watch(workspaceId, () => told++)
    const first = await artifacts.publish(workspaceId, 'report')
    expect(first).toMatchObject({ title: 'Report', version: 1, directory: 'report' })
    write('.context/artifacts/report/index.html', '<title>Report 2</title><p>two</p>')
    write('.context/artifacts/report/data.json', '{"n": 2}')
    const second = await artifacts.publish(workspaceId, 'report')
    stop()
    expect(second).toMatchObject({ id: first.id, title: 'Report 2', version: 2 })
    expect(told).toBe(2)
    expect(pageOf(first.id, 1)).toContain('<p>one</p>')
    expect(pageOf(first.id, 2)).toContain('{"n":2}')
    expect(artifacts.get(first.id).versions.map((v) => v.title)).toEqual(['Report 2', 'Report'])
    const listed = await artifacts.list(workspaceId)
    expect(listed.unpublished).toEqual([])
    expect(listed.files.map((file) => file.path).sort()).toEqual([
      '.context/artifacts/report/data.json',
      '.context/artifacts/report/index.html',
    ])
  })

  it('gives two publishes at once two versions', async () => {
    write('.context/artifacts/twice/index.html', '<p></p>')
    const both = await Promise.all([
      artifacts.publish(workspaceId, 'twice'),
      artifacts.publish(workspaceId, 'twice'),
    ])
    expect(both.map((a) => a.version)).toEqual([1, 2])
    expect(both[0]?.title).toBe('twice')
  })

  it('draws a template’s page when the folder has only data', async () => {
    write('.context/artifacts/flow/data.json', '{"title": "Flow", "nodes": [{"id": "a"}]}')
    const flow = await artifacts.publish(workspaceId, 'flow', { template: 'diagram' })
    expect(flow.title).toBe('Flow')
    expect(artifacts.get(flow.id).versions[0]?.aspectRatio).toBeCloseTo(1.6)
    expect(pageOf(flow.id, 1)).toContain('data.json has no nodes.')
  })

  it('says what’s wrong, and reads nothing outside the workspace', async () => {
    await expect(artifacts.publish(workspaceId, 'nothing')).rejects.toThrow('no .context')
    await expect(artifacts.publish(workspaceId, '../x')).rejects.toThrow('named with')
    write('.context/artifacts/bad/index.html', '<p></p>')
    write('.context/artifacts/bad/data.json', '{')
    await expect(artifacts.publish(workspaceId, 'bad')).rejects.toThrow('isn’t JSON')
    writeFileSync(dir.path('secret.txt'), '{"key": "secret"}')
    rmSync(join(root, '.context/artifacts/bad/data.json'))
    symlinkSync(dir.path('secret.txt'), join(root, '.context/artifacts/bad/data.json'))
    await expect(artifacts.publish(workspaceId, 'bad')).rejects.toThrow('outside the workspace')
    expect(readdirSync(published)).toHaveLength(3)
  })
})

describe('the artifact tools', () => {
  const caller = () => ({ sessionId: 's', workspaceId })
  const call = async (name: string, input: Record<string, unknown>, templateWrites = true) => {
    const tools = artifactServerTools(createArtifactTools({ db, artifacts }), caller(), {
      templateWrites,
    })
    const tool = tools.find((t) => t.name === name)
    if (!tool) throw new Error(`no tool ${name}`)
    return JSON.parse((await tool.run(input)) as string)
  }

  it('leave changing templates out unless agents may edit workspaces', async () => {
    const names = artifactServerTools(createArtifactTools({ db, artifacts }), caller(), {
      templateWrites: false,
    }).map((tool) => tool.name)
    expect(names).toEqual([
      'ListWorkspaceArtifacts',
      'ListArtifactTemplates',
      'GetArtifactTemplates',
      'PublishArtifact',
    ])
  })

  it('publish, answering with an embed the chat reads', async () => {
    write('.context/artifacts/shown/index.html', '<title>Shown</title>')
    const answer = await call('PublishArtifact', { directory: 'shown' })
    expect(messageParts(`Here:\n\n${answer.embed}\n\nDone.`)).toEqual([
      { kind: 'text', text: 'Here:\n' },
      { kind: 'artifact', artifactId: answer.artifactId, version: 1 },
      { kind: 'text', text: '\nDone.' },
    ])
    expect(messageParts(`\`\`\`html\n${answer.embed}\n\`\`\``)).toMatchObject([{ kind: 'text' }])
    expect(messageParts(`Use ${answer.embed} inline.`)).toMatchObject([{ kind: 'text' }])
    const listed = await call('ListWorkspaceArtifacts', { limit: 1 })
    expect(listed.items).toHaveLength(1)
    expect(listed.nextCursor).toEqual(expect.any(String))
    expect(listed.published.map((a: { title: string }) => a.title)).toContain('Shown')
  })

  it('keep the user’s templates as versions, and the built-in ones as they are', async () => {
    write('mine.html', '<title>Mine</title>')
    const made = await call('CreateArtifactTemplate', {
      name: 'Mine',
      description: 'd',
      instructions: 'first',
      htmlPath: 'mine.html',
    })
    expect(made).toMatchObject({ name: 'Mine', source: 'user', version: 1 })
    await expect(
      call('CreateArtifactTemplate', { name: 'diagram', description: 'd', instructions: 'i' }),
    ).rejects.toThrow('already a template')
    const changed = await call('UpdateArtifactTemplates', {
      ids: [made.id, 'diagram', 'gone'],
      instructions: 'second',
    })
    expect(changed.results.map((r: { ok: boolean }) => r.ok)).toEqual([true, false, false])
    const got = await call('GetArtifactTemplates', { ids: [made.id, 'diagram', 'gone'] })
    expect(got.missingIds).toEqual(['gone'])
    expect(got.items[0]).toMatchObject({ instructions: 'second', version: 2 })
    expect(readFileSync(join(root, got.items[0].htmlPath), 'utf8')).toContain('Mine')
    const old = await call('GetArtifactTemplates', { ids: [made.id], versions: { [made.id]: 1 } })
    expect(old.items[0]).toMatchObject({ instructions: 'first', version: 1 })
    const listed = await call('ListArtifactTemplates', { filter: { sources: ['user'] } })
    expect(listed.items.map((t: { name: string }) => t.name)).toEqual(['Mine'])
    await call('DeleteArtifactTemplates', { ids: [made.id] })
    expect((await call('ListArtifactTemplates', {})).items).toHaveLength(4)
  })

  it('write a template’s copy through no link', async () => {
    rmSync(join(root, '.context/templates'), { recursive: true, force: true })
    mkdirSync(dir.path('elsewhere'))
    symlinkSync(dir.path('elsewhere'), join(root, '.context/templates'))
    await expect(call('GetArtifactTemplates', { ids: ['diagram'] })).rejects.toThrow(
      'isn’t a folder',
    )
    expect(readdirSync(dir.path('elsewhere'))).toEqual([])
  })
})

describe('deleting an artifact', () => {
  it('removes its versions and pages, and leaves the workspace’s files', async () => {
    write('.context/artifacts/doomed/index.html', '<title>Doomed</title>')
    const made = await artifacts.publish(workspaceId, 'doomed')
    await artifacts.publish(workspaceId, 'doomed')
    let told = 0
    const stop = artifacts.watch(workspaceId, () => told++)
    await artifacts.remove(made.id)
    // Again does nothing.
    await artifacts.remove(made.id)
    stop()
    expect(told).toBe(1)
    expect(() => artifacts.get(made.id)).toThrow('gone')
    expect(readdirSync(published)).not.toContain(made.id)
    expect(db.reads.listArtifactVersions(made.id)).toEqual([])
    expect((await artifacts.list(workspaceId)).unpublished).toContain('doomed')
    expect(artifacts.listAll().map((a) => a.directory)).not.toContain('doomed')
    // Published again, it's a new one.
    expect(await artifacts.publish(workspaceId, 'doomed')).toMatchObject({ version: 1 })
  })
})

describe('templates, as Settings keeps them', () => {
  const content = { description: 'd', instructions: 'i', html: '<p></p>', sample: '{"a":1}' }
  const names = async () => (await artifacts.listTemplates(false)).map((template) => template.name)

  it('are previewed with their samples, only the latest kept', async () => {
    const made = await artifacts.templates.create('Shown', content)
    const previews = async () => (await artifacts.listTemplates(true)).map((t) => t.preview)
    const first = await previews()
    expect(first.filter(Boolean)).toHaveLength(5)
    const kept = () => readdirSync(join(published, 'previews')).length
    expect(kept()).toBe(5)
    await artifacts.templates.update(made.id, { html: '<b></b>' })
    expect(await previews()).not.toEqual(first)
    expect(kept()).toBe(5)
    await artifacts.templates.update(made.id, { html: null })
    expect((await previews()).filter(Boolean)).toHaveLength(4)
    await artifacts.templates.remove(made.id)
  })

  it('are renamed, duplicated and restored, and their samples checked', async () => {
    const made = await artifacts.templates.create('Plan', content)
    await expect(artifacts.templates.update(made.id, { sample: '{' })).rejects.toThrow('JSON')
    await artifacts.templates.update(made.id, { name: 'Roadmap', instructions: 'newer' })
    await expect(artifacts.templates.update(made.id, { name: 'diagram' })).rejects.toThrow(
      'already',
    )
    const copy = await artifacts.templates.duplicate(made.id)
    const again = await artifacts.templates.duplicate(made.id)
    expect([copy.name, again.name]).toEqual(['Roadmap copy', 'Roadmap copy 2'])
    // A built-in one's copy is the user's to change, sample and all.
    const own = await artifacts.templates.duplicate('diagram')
    expect(own).toMatchObject({ source: 'user', name: 'Diagram copy' })
    expect(JSON.parse(own.sample ?? '')).toHaveProperty('nodes')
    await expect(artifacts.templates.update('diagram', content)).rejects.toThrow('Duplicate')
    await artifacts.templates.restore(made.id, 1)
    expect(artifacts.templates.get(made.id)).toMatchObject({
      name: 'Roadmap',
      instructions: 'i',
      version: 3,
    })
    expect(artifacts.templates.versions(made.id).map((v) => v.version)).toEqual([3, 2, 1])
    for (const id of [made.id, copy.id, again.id, own.id]) await artifacts.templates.remove(id)
    expect(await names()).toHaveLength(4)
  })

  it('go out to a file and come back, never over another', async () => {
    const out = dir.path('exports')
    mkdirSync(out)
    const first = await artifacts.templates.exportTo('slideshow', out)
    const second = await artifacts.templates.exportTo('slideshow', out)
    expect([first, second].map((path) => path.slice(out.length + 1))).toEqual([
      'Slideshow.artifact-template.json',
      'Slideshow 2.artifact-template.json',
    ])
    writeFileSync(join(out, 'junk.json'), '{"name": "x"}')
    const result = await artifacts.templates.importFrom([first, join(out, 'junk.json')])
    expect(result).toEqual({
      imported: ['Slideshow 2'],
      failed: [{ file: 'junk.json', message: 'It isn’t a template file.' }],
    })
    const made = artifacts.templates.list().find((t) => t.name === 'Slideshow 2')
    expect(made?.html).toBe(artifacts.templates.get('slideshow').html)
    await artifacts.templates.remove(made?.id ?? '')
  })

  it('that are turned off aren’t offered to agents', async () => {
    await artifacts.templates.setEnabled('diagram', false)
    const tools = artifactServerTools(
      createArtifactTools({ db, artifacts }),
      { sessionId: 's', workspaceId },
      { templateWrites: false },
    )
    const run = async (name: string, input: Record<string, unknown>) =>
      JSON.parse(((await tools.find((t) => t.name === name)?.run(input)) as string) ?? '{}')
    const listed = await run('ListArtifactTemplates', {})
    expect(listed.items.map((t: { id: string }) => t.id)).not.toContain('diagram')
    expect((await run('GetArtifactTemplates', { ids: ['diagram'] })).missingIds).toEqual([
      'diagram',
    ])
    await expect(
      run('PublishArtifact', { directory: 'flow', template: 'diagram' }),
    ).rejects.toThrow('turned off')
    expect(artifacts.mentioned('diagram')).toBeUndefined()
    expect((await artifacts.listTemplates(false)).find((t) => t.id === 'diagram')?.enabled).toBe(
      false,
    )
    await artifacts.templates.setEnabled('diagram', true)
    expect(artifacts.mentioned('diagram')?.name).toBe('Diagram')
  })

  it('and everything else stops while artifacts are off', async () => {
    await db.write('setSetting', { key: 'artifacts.enabled', value: false })
    await expect(artifacts.publish(workspaceId, 'report')).rejects.toThrow('turned off')
    expect(artifacts.mentioned('diagram')).toBeUndefined()
    const [list] = artifactServerTools(
      createArtifactTools({ db, artifacts }),
      { sessionId: 's', workspaceId },
      { templateWrites: false, enabled: artifacts.enabled },
    )
    await expect(list?.run({})).rejects.toThrow('turned off')
    await db.write('setSetting', { key: 'artifacts.enabled', value: true })
  })
})
