import type { Workspace } from '@batonstand/protocol'
import { defaultFilter } from 'cmdk'
import type { Range } from './Highlight.tsx'

/** What the command palette lists and in what order. */

export interface PaletteItem {
  /** Unique across the palette. */
  id: string
  label: string
  /** Also matched, beside the label. */
  keywords?: string
  /** Shown after the label. */
  detail?: string
  /** The menu's shortcut for the same action. */
  shortcut?: string
  /** Opens a page inside the palette instead of closing it. */
  page?: 'move-to-section'
  run?: () => void
}

export interface PaletteSection {
  id: string
  title: string
  /** Query words that hit these lift the section. */
  keywords: string
  items: PaletteItem[]
}

/** Items that score this or less are left out. */
const CUT_OFF = 0.2

const words = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean)

/**
 * The sections to show for a query: items that don't match are dropped and the rest sorted by
 * score; sections with more query words among their keywords come first, in the order given
 * otherwise.
 */
export function rankSections(sections: readonly PaletteSection[], query: string): PaletteSection[] {
  const asked = words(query)
  if (asked.length === 0) return sections.filter((section) => section.items.length > 0)
  const trimmed = query.trim()
  return sections
    .map((section) => {
      const items = section.items
        .map((item) => ({
          item,
          score: defaultFilter(item.label, trimmed, item.keywords ? [item.keywords] : []),
        }))
        .filter(({ score }) => score > CUT_OFF)
        .sort((a, b) => b.score - a.score)
        .map(({ item }) => item)
      const keywords = words(section.keywords)
      const hits = asked.filter((word) => keywords.some((key) => key.startsWith(word))).length
      return { section: { ...section, items }, hits }
    })
    .filter(({ section }) => section.items.length > 0)
    .sort((a, b) => b.hits - a.hits)
    .map(({ section }) => section)
}

/** Every place any of the words occurs in a text, joined where they overlap. */
function occurrences(text: string, asked: readonly string[]): Range[] {
  const lower = text.toLowerCase()
  const found: [number, number][] = []
  for (const word of asked) {
    for (let at = lower.indexOf(word); at >= 0; at = lower.indexOf(word, at + 1)) {
      found.push([at, at + word.length])
    }
  }
  found.sort((a, b) => a[0] - b[0])
  const joined: [number, number][] = []
  for (const [from, to] of found) {
    const last = joined.at(-1)
    if (last && from <= last[1]) last[1] = Math.max(last[1], to)
    else joined.push([from, to])
  }
  return joined
}

export interface WorkspaceFields {
  name: string
  branch: string
  directory: string
  repository: string
  /** `#12 #15`. */
  pullRequests: string
}

export const workspaceFields = (workspace: Workspace, repository: string): WorkspaceFields => ({
  name: workspace.name,
  branch: workspace.branch,
  directory: workspace.directoryPath.slice(workspace.directoryPath.lastIndexOf('/') + 1),
  repository,
  pullRequests: workspace.pullRequestNumbers.map((n) => `#${n}`).join(' '),
})

/**
 * Plain word matching: every word of the query must be in one of the fields.
 * Gives where in each field the words are, or undefined for no match.
 */
export function matchWorkspace(
  fields: WorkspaceFields,
  query: string,
): Record<keyof WorkspaceFields, Range[]> | undefined {
  const asked = words(query)
  const all = Object.values(fields).join(' ').toLowerCase()
  if (!asked.every((word) => all.includes(word))) return undefined
  return {
    name: occurrences(fields.name, asked),
    branch: occurrences(fields.branch, asked),
    directory: occurrences(fields.directory, asked),
    repository: occurrences(fields.repository, asked),
    pullRequests: occurrences(fields.pullRequests, asked),
  }
}

/** The latest worked in first. */
export const byLastActive = (a: Workspace, b: Workspace) =>
  (b.lastActivityAt ?? b.createdAt) - (a.lastActivityAt ?? a.createdAt)

/** The next tab, round the ends. */
export function cycle<T>(tabs: readonly T[], current: T, direction: 1 | -1): T {
  return tabs[(tabs.indexOf(current) + direction + tabs.length) % tabs.length] as T
}
