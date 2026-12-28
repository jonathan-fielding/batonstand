import { ProtocolError } from '@batonstand/protocol'
import type { CommandHandlers } from '../rpc-server.ts'
import { type Kit, requireArtifacts } from './shared.ts'

export function fileHandlers(kit: Kit) {
  const {
    sessions,
    artifacts,
    diffs,
    reviews,
    attachments,
    attachmentsHeld,
    searchFiles,
    searchContents,
    readFile,
    readImage,
    listFolder,
    otherApps,
  } = kit
  return {
    'attachments.add': async (request) => ({ attachment: await attachments.add(request) }),
    'attachments.discard': async ({ workspaceId, path }) => {
      await attachments.discard(workspaceId, path)
      return {}
    },
    'attachments.preview': async ({ workspaceId, path }) => ({
      image: await attachments.preview(workspaceId, path),
    }),
    'attachments.prune': async ({ keep }) => ({
      // Without the chats, nothing says what's still needed.
      removed: sessions ? await attachments.prune(attachmentsHeld(), keep) : 0,
    }),
    'files.search': async ({ workspaceId, query, filesOnly }) => ({
      files: await searchFiles(workspaceId, query, { filesOnly }),
    }),
    'files.grep': (input) => searchContents(input),
    'artifacts.list': ({ workspaceId }) => requireArtifacts(artifacts).list(workspaceId),
    'artifacts.get': ({ artifactId }) => requireArtifacts(artifacts).get(artifactId),
    'artifacts.publish': async ({ workspaceId, directory }) => ({
      artifact: await requireArtifacts(artifacts).publish(workspaceId, directory),
    }),
    'artifacts.listAll': () => ({ artifacts: requireArtifacts(artifacts).listAll() }),
    'artifacts.delete': async ({ artifactId }) => {
      await requireArtifacts(artifacts).remove(artifactId)
      return {}
    },
    'artifacts.templates': async ({ previews = false }) => ({
      templates: await requireArtifacts(artifacts).listTemplates(previews),
    }),
    'artifacts.template': ({ id, version }) => {
      const { templates } = requireArtifacts(artifacts)
      return {
        template: { ...templates.get(id, version), enabled: templates.enabled(id), preview: null },
        versions: templates.versions(id),
      }
    },
    'artifacts.saveTemplate': async ({ id, name, ...content }) => {
      const { templates } = requireArtifacts(artifacts)
      if (id === undefined) return { id: (await templates.create(name, content)).id }
      await templates.update(id, { name, ...content })
      return { id }
    },
    'artifacts.duplicateTemplate': async ({ id }) => ({
      id: (await requireArtifacts(artifacts).templates.duplicate(id)).id,
    }),
    'artifacts.restoreTemplate': async ({ id, version }) => {
      await requireArtifacts(artifacts).templates.restore(id, version)
      return {}
    },
    'artifacts.deleteTemplate': async ({ id }) => {
      await requireArtifacts(artifacts).templates.remove(id)
      return {}
    },
    'artifacts.setTemplateEnabled': async ({ id, enabled }) => {
      await requireArtifacts(artifacts).templates.setEnabled(id, enabled)
      return {}
    },
    'artifacts.exportTemplate': async ({ id, folder }) => ({
      path: await requireArtifacts(artifacts).templates.exportTo(id, folder),
    }),
    'artifacts.importTemplates': ({ paths }) =>
      requireArtifacts(artifacts).templates.importFrom(paths),
    'apps.list': () => ({ apps: otherApps.apps() }),
    'workspaces.openIn': async ({ workspaceId, appId, path }) => {
      await otherApps.open(workspaceId, appId, path)
      return {}
    },
    'files.list': ({ workspaceId, path }) => listFolder(workspaceId, path),
    'files.read': ({ workspaceId, path }) => readFile(workspaceId, path),
    'files.image': ({ workspaceId, path }) => readImage(workspaceId, path),
    'reviews.list': async ({ workspaceId, ...compared }) => ({
      threads: await reviews.list(workspaceId, compared),
    }),
    'reviews.add': async (comment) => ({ threadId: await reviews.add(comment) }),
    'reviews.reply': async ({ threadId, body }) => {
      await reviews.reply(threadId, body)
      return {}
    },
    'reviews.edit': async ({ commentId, body }) => {
      await reviews.edit(commentId, body)
      return {}
    },
    'reviews.delete': async ({ commentId }) => {
      await reviews.delete(commentId)
      return {}
    },
    'reviews.resolve': async ({ threadId, resolved }) => {
      await reviews.resolve(threadId, resolved)
      return {}
    },
    'reviews.applySuggestion': async ({ commentId, index }) => {
      await reviews.applySuggestion(commentId, index, (workspaceId) => {
        if (sessions?.workspaceBusy(workspaceId)) {
          throw new ProtocolError(
            'invalid_input',
            'A chat in this workspace is working. Stop it before changing files.',
          )
        }
      })
      return {}
    },
    'diff.list': ({ workspaceId, scope, turn }) => diffs.list(workspaceId, scope, turn),
    'diff.turns': ({ workspaceId }) => ({ turns: diffs.turns(workspaceId) }),
    'diff.file': async ({ workspaceId, ...file }) => ({
      diff: await diffs.file(workspaceId, file),
    }),
    'diff.setViewed': async ({ workspaceId, path, version }) => {
      await diffs.setViewed(workspaceId, path, version)
      return {}
    },
  } satisfies Partial<CommandHandlers>
}
