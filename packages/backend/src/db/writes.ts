import { repoEnvironmentSetting, type SettingKey, type SettingType } from '@batonstand/protocol'
import { and, eq, inArray, isNull, lte, max, ne, or, sql } from 'drizzle-orm'
import type { Db } from './connection.ts'
import {
  artifacts,
  artifactTemplates,
  artifactTemplateVersions,
  artifactVersions,
  changeRefs,
  changes,
  mcpServers,
  projectRepos,
  pullRequests,
  repos,
  reviewComments,
  type SESSION_EVENT_TYPES,
  sessionEvents,
  sessions,
  settings,
  spotlights,
  terminals,
  viewedFiles,
  workspaceCheckouts,
  workspaces,
} from './schema.ts'

/**
 * Where a new workspace goes: into `changeId`, after its other workspaces, or else into a change
 * of its own that has the workspace's id and starts on its branch.
 */
function changeFor(db: Db, workspaceId: string, branch: string, changeId?: string) {
  if (!changeId) {
    db.insert(changes).values({ id: workspaceId, branch }).run()
    return { changeId: workspaceId, changePosition: 0 }
  }
  const found = db.select({ id: changes.id }).from(changes).where(eq(changes.id, changeId)).get()
  if (!found) throw new Error(`No change ${changeId}`)
  const [last] = db
    .select({ position: max(workspaces.changePosition) })
    .from(workspaces)
    .where(eq(workspaces.changeId, changeId))
    .all()
  return { changeId, changePosition: (last?.position ?? -1) + 1 }
}

/**
 * The branch a workspace joining `changeId` starts on: the change's, unless another workspace
 * of the same repository already has it (a branch is checked out in one worktree at a time).
 */
function changeBranch(db: Db, repoId: string, changeId: string | undefined) {
  if (!changeId) return undefined
  const proposed = db
    .select({ branch: changes.branch })
    .from(changes)
    .where(eq(changes.id, changeId))
    .get()?.branch
  if (!proposed) return undefined
  const taken = db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(eq(workspaces.repoId, repoId), eq(workspaces.branch, proposed)))
    .get()
  return taken ? undefined : proposed
}

/** Ports are set aside ten at a time, from here. */
export const FIRST_PORT = 55_000
export const PORTS_EACH = 10
/** Action terminals are numbered from here, out of the shells' way. */
const ACTION_NUMBERS = 1000

/** The first block of ports no workspace that isn't archived has. */
function freePort(db: Db): number {
  const used = new Set(
    db
      .select({ port: workspaces.port })
      .from(workspaces)
      .where(ne(workspaces.state, 'archived'))
      .all()
      .map((row) => row.port),
  )
  let port = FIRST_PORT
  while (used.has(port)) port += PORTS_EACH
  return port
}

type SessionEventType = (typeof SESSION_EVENT_TYPES)[number]

export interface NewSessionEvent {
  eventId: string
  eventType: SessionEventType
  content: unknown
  /** Epoch ms; defaults to now. */
  receivedAt?: number
}

export interface AppendResult {
  /** Index given to each stored event, in input order. */
  appended: { eventId: string; sessionIndex: number }[]
  /** Event ids already stored, or repeated within the batch. */
  duplicates: string[]
  /** The session doesn't exist; nothing was stored. */
  unknownSession: boolean
}

/** The arguments of `setSetting` for one of the app's own settings, checked against its type. */
export const settingWrite = <K extends SettingKey>(key: K, value: SettingType<K>) => ({
  key,
  value,
})

/**
 * Every write the database worker can run. Each runs inside one transaction, synchronously,
 * on the worker's connection. Arguments and results must survive structured cloning.
 */
export const writeOps = {
  setSetting(db: Db, { key, value }: { key: string; value: unknown }) {
    const [row] = db
      .insert(settings)
      .values({ key, value })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value, version: sql`${settings.version} + 1`, updatedAt: Date.now() },
      })
      .returning({ version: settings.version })
      .all()
    return { version: row?.version ?? 1 }
  },

  /**
   * Adds a repository at the end of the list. The name gets `-2`, `-3`… when another repository
   * already uses it. Returns `existing` instead when the folder is already added.
   */
  addRepo(
    db: Db,
    values: {
      name: string
      rootPath: string
      remoteUrl: string | null
      defaultBranch: string
      /** Chosen by the caller (an agent's AddRepository); generated otherwise. */
      id?: string
    },
  ): { repo: typeof repos.$inferSelect; existing: boolean } {
    const existing = db.select().from(repos).where(eq(repos.rootPath, values.rootPath)).get()
    if (existing) return { repo: existing, existing: true }

    const names = new Set(
      db
        .select({ name: repos.name })
        .from(repos)
        .all()
        .map((r) => r.name),
    )
    let name = values.name
    for (let n = 2; names.has(name); n++) name = `${values.name}-${n}`
    const [{ last } = { last: null }] = db
      .select({ last: max(repos.displayOrder) })
      .from(repos)
      .all()
    const [row] = db
      .insert(repos)
      .values({ ...values, name, displayOrder: (last ?? -1) + 1 })
      .returning()
      .all()
    return { repo: row as typeof repos.$inferSelect, existing: false }
  },

  updateRepo(
    db: Db,
    {
      id,
      ...values
    }: { id: string } & Partial<
      Pick<
        typeof repos.$inferInsert,
        | 'fileIncludeGlobs'
        | 'setupScript'
        | 'archiveScript'
        | 'runScript'
        | 'previewUrls'
        | 'runMode'
        | 'actions'
        | 'spotlightTesting'
        | 'excludedMcpServers'
        | 'excludedExtensions'
        | 'deleteBranchOnArchive'
        | 'archiveOnMerge'
        | 'prompts'
      >
    >,
  ) {
    const [row] = db.update(repos).set(values).where(eq(repos.id, id)).returning().all()
    return row as typeof repos.$inferSelect | undefined
  },

  saveMcpServer(db: Db, values: typeof mcpServers.$inferInsert) {
    const [row] = db
      .insert(mcpServers)
      .values(values)
      .onConflictDoUpdate({ target: mcpServers.id, set: { ...values, updatedAt: Date.now() } })
      .returning()
      .all()
    return row as typeof mcpServers.$inferSelect
  },

  deleteMcpServer(db: Db, { id }: { id: string }) {
    db.delete(mcpServers).where(eq(mcpServers.id, id)).run()
  },

  /** Remembers what a repository's Spotlight needs to carry on or to put the root back. */
  setSpotlight(db: Db, values: typeof spotlights.$inferInsert) {
    db.insert(spotlights)
      .values(values)
      .onConflictDoUpdate({
        target: spotlights.repoId,
        set: { ...values, updatedAt: Date.now() },
      })
      .run()
  },

  clearSpotlight(db: Db, { repoId }: { repoId: string }) {
    db.delete(spotlights).where(eq(spotlights.repoId, repoId)).run()
  },

  createRepo(
    db: Db,
    values: { name: string; rootPath: string; remoteUrl?: string; defaultBranch?: string },
  ) {
    const [row] = db.insert(repos).values(values).returning().all()
    return row as typeof repos.$inferSelect
  },

  /** Makes a project, or changes one, with its repositories in order. */
  saveProject(db: Db, { id, name, repoIds }: { id: string; name: string; repoIds?: string[] }) {
    // A new one goes after what's there already.
    const [{ last } = { last: null }] = db
      .select({ last: max(repos.displayOrder) })
      .from(repos)
      .all()
    const [row] = db
      .insert(repos)
      // Its root path names nothing on disk, so no git command can run there.
      .values({
        id,
        name,
        kind: 'project',
        rootPath: `batonstand-project:${id}`,
        displayOrder: (last ?? -1) + 1,
      })
      .onConflictDoUpdate({ target: repos.id, set: { name, updatedAt: Date.now() } })
      .returning()
      .all()
    if (repoIds) {
      db.delete(projectRepos).where(eq(projectRepos.projectId, id)).run()
      db.insert(projectRepos)
        .values(repoIds.map((repoId, position) => ({ projectId: id, repoId, position })))
        .run()
    }
    return row as typeof repos.$inferSelect
  },

  updateCheckout(
    db: Db,
    {
      workspaceId,
      folder,
      ...values
    }: { workspaceId: string; folder: string } & Partial<
      Pick<typeof workspaceCheckouts.$inferInsert, 'branch' | 'targetBranch' | 'archive'>
    >,
  ) {
    db.update(workspaceCheckouts)
      .set(values)
      .where(
        and(eq(workspaceCheckouts.workspaceId, workspaceId), eq(workspaceCheckouts.folder, folder)),
      )
      .run()
  },

  /** Records that a part of a change can't work alone; the same part is told of once. */
  addBreakingNotice(
    db: Db,
    {
      changeId,
      workspaceId,
      reason,
      releaseFirstWorkspaceId,
    }: {
      changeId: string
      workspaceId: string
      reason: string
      releaseFirstWorkspaceId: string | null
    },
  ) {
    const change = db.select().from(changes).where(eq(changes.id, changeId)).get()
    if (!change) return undefined
    const notice = {
      id: crypto.randomUUID(),
      workspaceId,
      reason,
      releaseFirstWorkspaceId,
      at: Date.now(),
    }
    // A newer report of the same part replaces the older one.
    const breaking = [...change.breaking.filter((one) => one.workspaceId !== workspaceId), notice]
    db.update(changes).set({ breaking }).where(eq(changes.id, changeId)).run()
    return notice
  },

  /** The user has dealt with a notice. */
  clearBreakingNotice(db: Db, { changeId, noticeId }: { changeId: string; noticeId: string }) {
    const change = db.select().from(changes).where(eq(changes.id, changeId)).get()
    if (!change) return
    const breaking = change.breaking.filter((one) => one.id !== noticeId)
    db.update(changes).set({ breaking }).where(eq(changes.id, changeId)).run()
  },

  /** A change with no workspaces yet: they join it as they're made. */
  createChange(
    db: Db,
    values: { title?: string | null; goal?: string | null; branch?: string | null },
  ) {
    return db.insert(changes).values(values).returning().get()
  },

  /** Deletes a change none of whose workspaces were made; one with workspaces is kept. */
  deleteEmptyChange(db: Db, { id }: { id: string }) {
    const member = db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.changeId, id))
      .get()
    if (member) return false
    db.delete(changes).where(eq(changes.id, id)).run()
    return true
  },

  /** Puts a change's workspaces in the order given. */
  reorderChange(db: Db, { workspaceIds }: { workspaceIds: string[] }) {
    workspaceIds.forEach((id, position) => {
      db.update(workspaces).set({ changePosition: position }).where(eq(workspaces.id, id)).run()
    })
  },

  /** Moves a workspace out of its change into a change of its own, on its branch. */
  detachWorkspace(db: Db, { workspaceId }: { workspaceId: string }) {
    const workspace = db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get()
    if (!workspace) return undefined
    const own = db
      .insert(changes)
      .values({ branch: workspace.branch, archivedAt: workspace.archivedAt })
      .returning()
      .get()
    // Nothing else in the change waits on it any more.
    db.update(workspaces)
      .set({ dependsOn: null })
      .where(
        and(eq(workspaces.changeId, workspace.changeId), eq(workspaces.dependsOn, workspaceId)),
      )
      .run()
    return db
      .update(workspaces)
      .set({ changeId: own.id, changePosition: 0, dependsOn: null })
      .where(eq(workspaces.id, workspaceId))
      .returning()
      .get()
  },

  /**
   * Puts existing workspaces together into one new change, in the order given. The changes
   * they leave empty go, unless chats of their own are kept there.
   */
  groupWorkspaces(db: Db, { workspaceIds, title }: { workspaceIds: string[]; title?: string }) {
    const rows = workspaceIds
      .map((id) => db.select().from(workspaces).where(eq(workspaces.id, id)).get())
      .filter((row): row is NonNullable<typeof row> => row !== undefined)
    const first = rows[0]
    if (!first) return undefined
    const made = db
      .insert(changes)
      .values({ branch: first.branch, ...(title && { title }) })
      .returning()
      .get()
    const left = new Set(rows.map((row) => row.changeId))
    rows.forEach((row, position) => {
      db.update(workspaces)
        .set({ changeId: made.id, changePosition: position, dependsOn: null })
        .where(eq(workspaces.id, row.id))
        .run()
    })
    for (const id of left) {
      const member = db
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(eq(workspaces.changeId, id))
        .get()
      const chat = db
        .select({ id: sessions.id })
        .from(sessions)
        .where(eq(sessions.changeId, id))
        .get()
      if (!member && !chat) db.delete(changes).where(eq(changes.id, id)).run()
    }
    return made
  },

  /**
   * Moves a workspace into another change, last in its order. The change it leaves goes if it
   * is empty, unless chats of its own are kept there.
   */
  joinChange(db: Db, { workspaceId, changeId }: { workspaceId: string; changeId: string }) {
    const workspace = db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get()
    if (!workspace) return undefined
    const last = db
      .select({ position: workspaces.changePosition })
      .from(workspaces)
      .where(eq(workspaces.changeId, changeId))
      .all()
      .reduce((most, row) => Math.max(most, row.position), -1)
    const moved = db
      .update(workspaces)
      .set({ changeId, changePosition: last + 1, dependsOn: null })
      .where(eq(workspaces.id, workspaceId))
      .returning()
      .get()
    const left = workspace.changeId
    const member = db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.changeId, left))
      .get()
    const chat = db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.changeId, left))
      .get()
    if (!member && !chat) db.delete(changes).where(eq(changes.id, left)).run()
    return moved
  },

  /** Names a change, says what it is for, or archives or restores it (`archivedAt`). */
  updateChange(
    db: Db,
    {
      id,
      ...values
    }: { id: string } & Partial<
      Pick<
        typeof changes.$inferInsert,
        'title' | 'goal' | 'branch' | 'manualStatus' | 'archivedAt' | 'coordinatorSessionId'
      >
    >,
  ) {
    return db.update(changes).set(values).where(eq(changes.id, id)).returning().get()
  },

  /** Adds tickets to a change; one it already has is left as it is. */
  addChangeRefs(
    db: Db,
    {
      changeId,
      refs,
    }: {
      changeId: string
      refs: { kind: string; key: string; url: string; title?: string | null }[]
    },
  ) {
    if (refs.length === 0) return
    db.insert(changeRefs)
      .values(refs.map((ref) => ({ ...ref, changeId })))
      .onConflictDoNothing()
      .run()
  },

  createWorkspace(
    db: Db,
    values: {
      repoId: string
      name: string
      branch: string
      directoryPath: string
      targetBranch?: string
      /** The change to join; a change of its own otherwise. */
      changeId?: string
    },
  ) {
    const { changeId, ...rest } = values
    const id = crypto.randomUUID()
    const [row] = db
      .insert(workspaces)
      .values({ ...rest, id, ...changeFor(db, id, rest.branch, changeId), port: freePort(db) })
      .returning()
      .all()
    return row as typeof workspaces.$inferSelect
  },

  /**
   * Inserts a new workspace in `initializing`, named after the first candidate that no other
   * workspace of the repository uses (checked here, so concurrent creates can't collide).
   */
  insertWorkspace(
    db: Db,
    {
      repoId,
      candidates,
      branchPrefix,
      parentDir,
      targetBranch,
      branch,
      id = crypto.randomUUID(),
      changeId,
      checkouts = [],
    }: {
      repoId: string
      /** For a project's workspace, its repositories; each is on the workspace's branch. */
      checkouts?: { folder: string; repoId: string; targetBranch: string }[]
      candidates: string[]
      branchPrefix: string
      parentDir: string
      targetBranch: string
      /** A branch of its own (created from a pull request, say) instead of a placeholder. */
      branch?: string
      /** Chosen by the caller (an agent's CreateWorkspace); generated otherwise. */
      id?: string
      /** The change to join; a change of its own otherwise. */
      changeId?: string
    },
  ) {
    const used = new Set(
      db
        .select({ name: workspaces.name })
        .from(workspaces)
        .where(eq(workspaces.repoId, repoId))
        .all()
        .map((row) => row.name),
    )
    const name = candidates.find((candidate) => !used.has(candidate))
    if (!name) return undefined
    const branchName = branch ?? changeBranch(db, repoId, changeId) ?? `${branchPrefix}${name}`
    const [row] = db
      .insert(workspaces)
      .values({
        id,
        ...changeFor(db, id, branchName, changeId),
        repoId,
        name,
        branch: branchName,
        directoryPath: `${parentDir}/${name}`,
        targetBranch,
        port: freePort(db),
      })
      .returning()
      .all()
    const made = row as typeof workspaces.$inferSelect
    if (checkouts.length > 0) {
      db.insert(workspaceCheckouts)
        .values(
          checkouts.map((checkout, position) => ({
            ...checkout,
            workspaceId: made.id,
            branch: made.branch,
            position,
          })),
        )
        .run()
    }
    return made
  },

  updateWorkspace(
    db: Db,
    {
      id,
      ...values
    }: { id: string } & Partial<
      Pick<
        typeof workspaces.$inferInsert,
        | 'title'
        | 'branch'
        | 'targetBranch'
        | 'state'
        | 'error'
        | 'warnings'
        | 'initLogPath'
        | 'setupLogPath'
        | 'trackedFileCount'
        | 'manualStatus'
        | 'lastActivityAt'
        | 'lastViewedAt'
        | 'archivedAt'
        | 'archive'
        | 'dependsOn'
      >
    >,
  ) {
    const [row] = db.update(workspaces).set(values).where(eq(workspaces.id, id)).returning().all()
    const updated = row as typeof workspaces.$inferSelect | undefined
    // A change of one proposes its workspace's branch, so the next to join starts on it too.
    if (updated && values.branch) {
      const members = db
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(eq(workspaces.changeId, updated.changeId))
        .all()
      if (members.length === 1) {
        db.update(changes)
          .set({ branch: values.branch })
          .where(eq(changes.id, updated.changeId))
          .run()
      }
    }
    return updated
  },

  /** Brings an archived workspace back to `initializing`, with ports no other now has. */
  unarchiveWorkspace(db: Db, { id }: { id: string }) {
    const workspace = db.select().from(workspaces).where(eq(workspaces.id, id)).get()
    if (!workspace) return undefined
    const taken = db
      .select({ port: workspaces.port })
      .from(workspaces)
      .where(ne(workspaces.state, 'archived'))
      .all()
      .some((other) => other.port === workspace.port)
    const [row] = db
      .update(workspaces)
      .set({
        state: 'initializing',
        archivedAt: null,
        error: null,
        warnings: [],
        port: taken || workspace.port === null ? freePort(db) : workspace.port,
      })
      .where(eq(workspaces.id, id))
      .returning()
      .all()
    return row as typeof workspaces.$inferSelect
  },

  /**
   * Forgets a repository or project, with its workspaces, their chats and everything else the
   * database holds about them. Nothing on disk is touched.
   */
  removeRepo(db: Db, { id }: { id: string }) {
    db.delete(settings)
      .where(eq(settings.key, repoEnvironmentSetting(id)))
      .run()
    // The rest goes with its rows (`onDelete: 'cascade'`).
    db.delete(repos).where(eq(repos.id, id)).run()
    return {}
  },

  /** Removes a session with its events: a chat closed before anything was said. */
  deleteSession(db: Db, { id }: { id: string }) {
    db.delete(sessions).where(eq(sessions.id, id)).run()
    return {}
  },

  createSession(
    db: Db,
    values: (
      | { workspaceId: string; changeId?: never }
      | { changeId: string; workspaceId?: never }
    ) & {
      agentType: string
      model?: string
      title?: string
      /** Chosen by the caller (an agent's CreateSession); generated otherwise. */
      id?: string
    },
  ) {
    const [row] = db.insert(sessions).values(values).returning().all()
    return row as typeof sessions.$inferSelect
  },

  updateSession(
    db: Db,
    {
      id,
      ...values
    }: { id: string } & Partial<
      Pick<
        typeof sessions.$inferInsert,
        | 'status'
        | 'harnessSessionId'
        | 'title'
        | 'model'
        | 'agentType'
        | 'queuePaused'
        | 'usageLimit'
        | 'closedAt'
        | 'unread'
      >
    >,
  ) {
    const [row] = db.update(sessions).set(values).where(eq(sessions.id, id)).returning().all()
    return row as typeof sessions.$inferSelect | undefined
  },

  /**
   * Appends events to a session's log. Indexes continue densely from the
   * current maximum, in input order. Duplicate event ids are skipped, so redelivery is safe.
   */
  appendSessionEvents(
    db: Db,
    { sessionId, events }: { sessionId: string; events: NewSessionEvent[] },
  ): AppendResult {
    const result: AppendResult = { appended: [], duplicates: [], unknownSession: false }
    if (!db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, sessionId)).get()) {
      result.unknownSession = true
      return result
    }
    if (events.length === 0) return result

    const ids = events.map((e) => e.eventId)
    const stored = new Set(
      db
        .select({ eventId: sessionEvents.eventId })
        .from(sessionEvents)
        .where(and(eq(sessionEvents.sessionId, sessionId), inArray(sessionEvents.eventId, ids)))
        .all()
        .map((row) => row.eventId),
    )
    const [{ last } = { last: null }] = db
      .select({ last: max(sessionEvents.sessionIndex) })
      .from(sessionEvents)
      .where(eq(sessionEvents.sessionId, sessionId))
      .all()

    let next = (last ?? -1) + 1
    const now = Date.now()
    const rows: (typeof sessionEvents.$inferInsert)[] = []
    for (const event of events) {
      if (stored.has(event.eventId)) {
        result.duplicates.push(event.eventId)
        continue
      }
      stored.add(event.eventId)
      rows.push({
        sessionId,
        sessionIndex: next,
        eventId: event.eventId,
        eventType: event.eventType,
        content: event.content,
        // Imported events keep their timestamp, capped at now.
        receivedAt: Math.min(event.receivedAt ?? now, now),
      })
      result.appended.push({ eventId: event.eventId, sessionIndex: next })
      next += 1
    }
    if (rows.length > 0) db.insert(sessionEvents).values(rows).run()
    return result
  },

  /**
   * Adds a terminal with the lowest number free in its workspace; nothing once it has
   * `limit` of them.
   */
  createTerminal(db: Db, { workspaceId, limit }: { workspaceId: string; limit: number }) {
    const used = new Set(
      db
        .select({ number: terminals.number })
        .from(terminals)
        .where(and(eq(terminals.workspaceId, workspaceId), isNull(terminals.actionId)))
        .all()
        .map((row) => row.number),
    )
    if (used.size >= limit) return undefined
    let number = 1
    while (used.has(number)) number++
    return db.insert(terminals).values({ workspaceId, number }).returning().get()
  },

  /** The terminal an action's output goes to, made the first time. */
  actionTerminal(db: Db, { workspaceId, actionId }: { workspaceId: string; actionId: string }) {
    const rows = db.select().from(terminals).where(eq(terminals.workspaceId, workspaceId)).all()
    const found = rows.find((row) => row.actionId === actionId)
    if (found) return found
    const number = Math.max(ACTION_NUMBERS - 1, ...rows.map((row) => row.number)) + 1
    return db.insert(terminals).values({ workspaceId, number, actionId }).returning().get()
  },

  deleteTerminal(db: Db, { id }: { id: string }) {
    db.delete(terminals).where(eq(terminals.id, id)).run()
  },

  /**
   * Links a pull request to a workspace, or updates what's known of one already linked. A link
   * the user made stays theirs.
   */
  linkPullRequest(db: Db, values: typeof pullRequests.$inferInsert) {
    const existing = db
      .select()
      .from(pullRequests)
      .where(
        and(
          eq(pullRequests.workspaceId, values.workspaceId),
          eq(pullRequests.githubRepo, values.githubRepo),
          eq(pullRequests.number, values.number),
        ),
      )
      .get()
    if (!existing) return db.insert(pullRequests).values(values).returning().get()
    const { id: _id, linkedBy, linkedAt: _linkedAt, ...info } = values
    return db
      .update(pullRequests)
      .set({ ...info, ...(linkedBy === 'user' && { linkedBy }) })
      .where(eq(pullRequests.id, existing.id))
      .returning()
      .get()
  },

  /** What GitHub said about a linked pull request. */
  updatePullRequest(
    db: Db,
    {
      id,
      ...values
    }: { id: string } & Partial<
      Pick<
        typeof pullRequests.$inferInsert,
        'title' | 'state' | 'draft' | 'headRef' | 'baseRef' | 'status' | 'fetchedAt'
      >
    >,
  ) {
    return db.update(pullRequests).set(values).where(eq(pullRequests.id, id)).returning().get()
  },

  unlinkPullRequest(db: Db, { id }: { id: string }) {
    db.delete(pullRequests).where(eq(pullRequests.id, id)).run()
  },

  /** Marks a file of a workspace's diff as viewed at `version`; null takes the mark away. */
  setViewedFile(
    db: Db,
    { workspaceId, path, version }: { workspaceId: string; path: string; version: string | null },
  ) {
    if (version === null) {
      db.delete(viewedFiles)
        .where(and(eq(viewedFiles.workspaceId, workspaceId), eq(viewedFiles.path, path)))
        .run()
      return
    }
    db.insert(viewedFiles)
      .values({ workspaceId, path, version })
      .onConflictDoUpdate({
        target: [viewedFiles.workspaceId, viewedFiles.path],
        set: { version },
      })
      .run()
  },

  /** Records an artifact's next version, making the artifact on its first. */
  publishArtifact(
    db: Db,
    {
      id,
      workspaceId,
      directory,
      version,
      title,
      aspectRatio,
    }: {
      id: string
      workspaceId: string
      directory: string
      version: number
      title: string
      aspectRatio: number | null
    },
  ) {
    const [row] = db
      .insert(artifacts)
      .values({ id, workspaceId, directory, version, title })
      .onConflictDoUpdate({
        target: [artifacts.workspaceId, artifacts.directory],
        set: { version, title, updatedAt: Date.now() },
      })
      .returning()
      .all()
    db.insert(artifactVersions).values({ artifactId: id, version, title, aspectRatio }).run()
    return row as typeof artifacts.$inferSelect
  },

  createArtifactTemplate(
    db: Db,
    {
      id,
      name,
      ...content
    }: {
      id: string
      name: string
      description: string
      instructions: string
      html: string | null
      sample: string | null
    },
  ) {
    db.insert(artifactTemplates).values({ id, name, version: 1 }).run()
    db.insert(artifactTemplateVersions)
      .values({ templateId: id, version: 1, ...content })
      .run()
  },

  /** A template's next version, under a new name if one is given. */
  addArtifactTemplateVersion(
    db: Db,
    { name, ...values }: typeof artifactTemplateVersions.$inferInsert & { name?: string },
  ) {
    db.insert(artifactTemplateVersions).values(values).run()
    db.update(artifactTemplates)
      .set({ version: values.version, ...(name && { name }) })
      .where(eq(artifactTemplates.id, values.templateId))
      .run()
  },

  /** An artifact and its versions. */
  deleteArtifact(db: Db, { id }: { id: string }) {
    db.delete(artifacts).where(eq(artifacts.id, id)).run()
  },

  deleteArtifactTemplate(db: Db, { id }: { id: string }) {
    db.delete(artifactTemplates).where(eq(artifactTemplates.id, id)).run()
  },

  addReviewComment(db: Db, values: typeof reviewComments.$inferInsert) {
    const [row] = db.insert(reviewComments).values(values).returning().all()
    return row as typeof reviewComments.$inferSelect
  },

  updateReviewComment(
    db: Db,
    {
      id,
      ...values
    }: { id: string; body?: string; resolvedAt?: number | null; sentAt?: number | null },
  ) {
    db.update(reviewComments).set(values).where(eq(reviewComments.id, id)).run()
  },

  /** A comment, with its replies if it began a thread. */
  deleteReviewComment(db: Db, { id }: { id: string }) {
    db.delete(reviewComments)
      .where(or(eq(reviewComments.id, id), eq(reviewComments.parentId, id)))
      .run()
  },

  /** Notes that the agent was given these comments, unless one has changed since `at`. */
  markReviewCommentsSent(db: Db, { ids, at }: { ids: string[]; at: number }) {
    db.update(reviewComments)
      .set({ sentAt: at })
      .where(and(inArray(reviewComments.id, ids), lte(reviewComments.updatedAt, at)))
      .run()
  },

  /** Marks events reverted (a rewind); they're kept. Already reverted ones stay as they were. */
  revertSessionEvents(
    db: Db,
    { sessionId, indexes }: { sessionId: string; indexes: number[] },
  ): { revertedAt: number } {
    const revertedAt = Date.now()
    // In slices: SQLite limits the values in one statement.
    for (let start = 0; start < indexes.length; start += 500) {
      db.update(sessionEvents)
        .set({ revertedAt })
        .where(
          and(
            eq(sessionEvents.sessionId, sessionId),
            inArray(sessionEvents.sessionIndex, indexes.slice(start, start + 500)),
            isNull(sessionEvents.revertedAt),
          ),
        )
        .run()
    }
    return { revertedAt }
  },
} satisfies Record<string, (db: Db, args: never) => unknown>

type WriteOps = typeof writeOps
export type WriteOpName = keyof WriteOps
export type WriteArgs<N extends WriteOpName> = Parameters<WriteOps[N]>[1]
export type WriteResult<N extends WriteOpName> = ReturnType<WriteOps[N]>

/** Runs one write op in a transaction. */
export function runWrite<N extends WriteOpName>(db: Db, op: N, args: WriteArgs<N>): WriteResult<N> {
  const fn = writeOps[op] as (db: Db, args: WriteArgs<N>) => WriteResult<N>
  return db.transaction((tx) => fn(tx as unknown as Db, args), { behavior: 'immediate' })
}
