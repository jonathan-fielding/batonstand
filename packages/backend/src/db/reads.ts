import { readSetting, type SettingKey, type SettingType } from '@batonstand/protocol'
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm'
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
  sidebarGroups,
  sidebarSections,
  spotlights,
  terminals,
  viewedFiles,
  workspaceCheckouts,
  workspaces,
} from './schema.ts'

type SessionEventType = (typeof SESSION_EVENT_TYPES)[number]

/** Queries for the backend thread's read-only connection. */
export function createReads(db: Db) {
  const getStoredSetting = (key: string): { value: unknown; version: number } | undefined =>
    db
      .select({ value: settings.value, version: settings.version })
      .from(settings)
      .where(eq(settings.key, key))
      .get()

  return {
    /** A setting as it's stored, whatever it is; undefined if it never was. */
    getStoredSetting,

    /** A setting's value, or its default. */
    getSetting<K extends SettingKey>(key: K): SettingType<K> {
      return readSetting(key, getStoredSetting(key)?.value)
    },

    /** Repositories in sidebar order, leaving out hidden ones. */
    listRepos() {
      return db
        .select()
        .from(repos)
        .where(eq(repos.hidden, false))
        .orderBy(asc(repos.displayOrder), asc(repos.createdAt))
        .all()
    },

    /** Every repository, hidden ones too. */
    listAllRepos() {
      return db.select().from(repos).all()
    },

    getRepo(id: string) {
      return db.select().from(repos).where(eq(repos.id, id)).get()
    },

    /** The repositories a project groups, in order. */
    listProjectRepos(projectId: string) {
      return db
        .select({ repo: repos })
        .from(projectRepos)
        .innerJoin(repos, eq(repos.id, projectRepos.repoId))
        .where(eq(projectRepos.projectId, projectId))
        .orderBy(asc(projectRepos.position))
        .all()
        .map((row) => row.repo)
    },

    /** A project workspace's checkouts, in order; none for a repository's workspace. */
    listCheckouts(workspaceId: string) {
      return db
        .select()
        .from(workspaceCheckouts)
        .where(eq(workspaceCheckouts.workspaceId, workspaceId))
        .orderBy(asc(workspaceCheckouts.position))
        .all()
    },

    listAllCheckouts() {
      return db.select().from(workspaceCheckouts).orderBy(asc(workspaceCheckouts.position)).all()
    },

    /** The user's MCP servers, by name. */
    listMcpServers() {
      return db.select().from(mcpServers).orderBy(asc(mcpServers.name)).all()
    },

    getMcpServer(id: string) {
      return db.select().from(mcpServers).where(eq(mcpServers.id, id)).get()
    },

    getSpotlight(repoId: string) {
      return db.select().from(spotlights).where(eq(spotlights.repoId, repoId)).get()
    },

    listSpotlights() {
      return db.select().from(spotlights).all()
    },

    /** Workspaces that aren't archived, oldest first. */
    listWorkspaces() {
      return db
        .select()
        .from(workspaces)
        .where(isNull(workspaces.archivedAt))
        .orderBy(asc(workspaces.createdAt))
        .all()
    },

    /** Archived workspaces, the latest archived first. */
    listArchivedWorkspaces() {
      return db
        .select()
        .from(workspaces)
        .where(isNotNull(workspaces.archivedAt))
        .orderBy(desc(workspaces.archivedAt))
        .all()
    },

    /** Changes that aren't archived, oldest first; or archived ones, the latest first. */
    listChanges({ archived = false } = {}) {
      return db
        .select()
        .from(changes)
        .where(archived ? isNotNull(changes.archivedAt) : isNull(changes.archivedAt))
        .orderBy(archived ? desc(changes.archivedAt) : asc(changes.createdAt))
        .all()
    },

    getChange(id: string) {
      return db.select().from(changes).where(eq(changes.id, id)).get()
    },

    /** Every change's workspaces in order, archived ones included. */
    changeMembers() {
      return db
        .select({
          id: workspaces.id,
          changeId: workspaces.changeId,
          name: workspaces.name,
          title: workspaces.title,
          branch: workspaces.branch,
        })
        .from(workspaces)
        .orderBy(asc(workspaces.changePosition), asc(workspaces.createdAt))
        .all()
    },

    /** A change's workspaces in order, archived ones included. */
    listChangeWorkspaces(changeId: string) {
      return db
        .select()
        .from(workspaces)
        .where(eq(workspaces.changeId, changeId))
        .orderBy(asc(workspaces.changePosition), asc(workspaces.createdAt))
        .all()
    },

    /** A change's own chats (not its workspaces'), oldest first. */
    listChangeSessions(changeId: string) {
      return db
        .select()
        .from(sessions)
        .where(eq(sessions.changeId, changeId))
        .orderBy(asc(sessions.createdAt), sql`rowid`)
        .all()
    },

    /** Every change's tickets, oldest first. */
    listChangeRefs() {
      return db.select().from(changeRefs).orderBy(asc(changeRefs.createdAt)).all()
    },

    /** Sidebar sections in order. */
    listSections() {
      return db
        .select()
        .from(sidebarSections)
        .orderBy(asc(sidebarSections.sortOrder), asc(sidebarSections.createdAt))
        .all()
    },

    /** Sidebar groups (Groups layout) in order. */
    listGroups() {
      return db
        .select()
        .from(sidebarGroups)
        .orderBy(asc(sidebarGroups.sortOrder), asc(sidebarGroups.createdAt))
        .all()
    },

    /** Every session's workspace and status, for the sidebar's status icons. */
    sessionStatuses() {
      return db
        .select({
          id: sessions.id,
          workspaceId: sessions.workspaceId,
          status: sessions.status,
          closedAt: sessions.closedAt,
        })
        .from(sessions)
        .all()
    },

    getWorkspace(id: string) {
      return db.select().from(workspaces).where(eq(workspaces.id, id)).get()
    },

    /** A workspace's sessions, oldest first. */
    /** Every workspace's linked pull requests, by number. */
    linkedPullRequests() {
      return db
        .select({
          workspaceId: pullRequests.workspaceId,
          number: pullRequests.number,
          state: pullRequests.state,
        })
        .from(pullRequests)
        .orderBy(asc(pullRequests.number))
        .all()
    },

    listSessions(workspaceId: string) {
      return (
        db
          .select()
          .from(sessions)
          .where(eq(sessions.workspaceId, workspaceId))
          // Oldest first: the order of the chat tabs. Rows made in the same millisecond keep
          // the order they were made in.
          .orderBy(asc(sessions.createdAt), sql`rowid`)
          .all()
      )
    },

    /** Chats a usage limit is holding. */
    sessionsWithUsageLimit() {
      return db.select().from(sessions).where(isNotNull(sessions.usageLimit)).all()
    },

    /** Sessions a harness was working in, by status. */
    sessionsWithStatus(statuses: (typeof sessions.$inferSelect)['status'][]) {
      return db.select().from(sessions).where(inArray(sessions.status, statuses)).all()
    },

    listViewedFiles(workspaceId: string) {
      return db.select().from(viewedFiles).where(eq(viewedFiles.workspaceId, workspaceId)).all()
    },

    getArtifact(id: string) {
      return db.select().from(artifacts).where(eq(artifacts.id, id)).get()
    },

    /** Every workspace's artifacts, the latest published first. */
    listAllArtifacts() {
      return db
        .select()
        .from(artifacts)
        .orderBy(desc(artifacts.updatedAt), asc(artifacts.directory))
        .all()
    },

    /** A template's versions, the latest first. */
    listArtifactTemplateVersions(templateId: string) {
      return db
        .select({
          version: artifactTemplateVersions.version,
          createdAt: artifactTemplateVersions.createdAt,
        })
        .from(artifactTemplateVersions)
        .where(eq(artifactTemplateVersions.templateId, templateId))
        .orderBy(desc(artifactTemplateVersions.version))
        .all()
    },

    /** A workspace's artifacts, the latest published first. */
    listArtifacts(workspaceId: string) {
      return db
        .select()
        .from(artifacts)
        .where(eq(artifacts.workspaceId, workspaceId))
        .orderBy(desc(artifacts.updatedAt), asc(artifacts.directory))
        .all()
    },

    /** An artifact's versions, the latest first. */
    listArtifactVersions(artifactId: string) {
      return db
        .select()
        .from(artifactVersions)
        .where(eq(artifactVersions.artifactId, artifactId))
        .orderBy(desc(artifactVersions.version))
        .all()
    },

    listArtifactTemplates() {
      return db.select().from(artifactTemplates).orderBy(asc(artifactTemplates.name)).all()
    },

    getArtifactTemplate(id: string) {
      return db.select().from(artifactTemplates).where(eq(artifactTemplates.id, id)).get()
    },

    getArtifactTemplateVersion(templateId: string, version: number) {
      return db
        .select()
        .from(artifactTemplateVersions)
        .where(
          and(
            eq(artifactTemplateVersions.templateId, templateId),
            eq(artifactTemplateVersions.version, version),
          ),
        )
        .get()
    },

    getReviewComment(id: string) {
      return db.select().from(reviewComments).where(eq(reviewComments.id, id)).get()
    },

    /** A workspace's review comments, oldest first. */
    listReviewComments(workspaceId: string) {
      return db
        .select()
        .from(reviewComments)
        .where(eq(reviewComments.workspaceId, workspaceId))
        .orderBy(asc(reviewComments.createdAt), asc(sql`rowid`))
        .all()
    },

    getTerminal(id: string) {
      return db.select().from(terminals).where(eq(terminals.id, id)).get()
    },

    /** A workspace's terminals, in tab order. */
    /** A workspace's linked pull requests, newest link first. */
    listPullRequests(workspaceId: string) {
      return db
        .select()
        .from(pullRequests)
        .where(eq(pullRequests.workspaceId, workspaceId))
        .orderBy(desc(pullRequests.linkedAt))
        .all()
    },

    getPullRequest(id: string) {
      return db.select().from(pullRequests).where(eq(pullRequests.id, id)).get()
    },

    listTerminals(workspaceId: string) {
      return db
        .select()
        .from(terminals)
        .where(eq(terminals.workspaceId, workspaceId))
        .orderBy(asc(terminals.number))
        .all()
    },

    getSession(id: string) {
      return db.select().from(sessions).where(eq(sessions.id, id)).get()
    },

    /**
     * A session's events in index order. Reverted events are left out unless asked for; with
     * `types`, only events of those types (agent payloads are most of a log, and the slowest
     * to parse).
     */
    listSessionEvents(
      sessionId: string,
      {
        fromIndex = 0,
        includeReverted = false,
        types,
      }: {
        fromIndex?: number
        includeReverted?: boolean
        types?: readonly SessionEventType[]
      } = {},
    ) {
      return db
        .select()
        .from(sessionEvents)
        .where(
          and(
            eq(sessionEvents.sessionId, sessionId),
            gte(sessionEvents.sessionIndex, fromIndex),
            includeReverted ? undefined : isNull(sessionEvents.revertedAt),
            types ? inArray(sessionEvents.eventType, [...types]) : undefined,
          ),
        )
        .orderBy(asc(sessionEvents.sessionIndex))
        .all()
    },

    /** The reverted events of a session up to `toIndex`: their indexes only, nothing parsed. */
    revertedSessionEvents(sessionId: string, toIndex: number) {
      return db
        .select({ sessionIndex: sessionEvents.sessionIndex, revertedAt: sessionEvents.revertedAt })
        .from(sessionEvents)
        .where(
          and(
            eq(sessionEvents.sessionId, sessionId),
            lte(sessionEvents.sessionIndex, toIndex),
            isNotNull(sessionEvents.revertedAt),
          ),
        )
        .orderBy(asc(sessionEvents.sessionIndex))
        .all()
        .flatMap(({ sessionIndex, revertedAt }) =>
          revertedAt === null ? [] : [{ sessionIndex, revertedAt }],
        )
    },

    /** When a session's latest event that wasn't reverted came; null for none. */
    lastSessionEventAt(sessionId: string): number | null {
      const row = db
        .select({ receivedAt: sessionEvents.receivedAt })
        .from(sessionEvents)
        .where(and(eq(sessionEvents.sessionId, sessionId), isNull(sessionEvents.revertedAt)))
        .orderBy(desc(sessionEvents.sessionIndex))
        .limit(1)
        .get()
      return row?.receivedAt ?? null
    },
  }
}

export type Reads = ReturnType<typeof createReads>
