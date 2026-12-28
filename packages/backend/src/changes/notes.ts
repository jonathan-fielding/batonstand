import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * A change's shared notes: one Markdown file in the change's own folder, linked into each of
 * its workspaces' `.context` (which git ignores), so whatever one agent writes the others read.
 */

/** Where a change's notes are linked in each of its workspaces. */
export const NOTES_LINK = '.context/change-notes.md'

export const notesFile = (changeFolder: string) => join(changeFolder, 'NOTES.md')

/**
 * The notes, made the first time they're asked for. Their heading doesn't name the change: a
 * change is named after its first workspace until the user names it, and that name moves on.
 */
export function ensureNotes(changeFolder: string, _title: string, goal: string | null): string {
  const file = notesFile(changeFolder)
  if (!existsSync(file)) {
    mkdirSync(changeFolder, { recursive: true })
    const intro = goal ? `${goal}\n\n` : ''
    writeFileSync(file, `# Shared notes\n\n${intro}`, { flag: 'wx' })
  }
  return file
}

export function readNotes(changeFolder: string): string {
  const file = notesFile(changeFolder)
  return existsSync(file) ? readFileSync(file, 'utf8') : ''
}

export function writeNotes(changeFolder: string, text: string): void {
  mkdirSync(changeFolder, { recursive: true })
  writeFileSync(notesFile(changeFolder), text)
}

/**
 * Links the notes into a workspace; the link's path in it. A file of the workspace's own at
 * that place is left alone.
 */
export function linkNotes(workspaceFolder: string, file: string): string {
  const link = join(workspaceFolder, NOTES_LINK)
  mkdirSync(join(workspaceFolder, '.context'), { recursive: true })
  let present = false
  try {
    lstatSync(link)
    present = true
  } catch {}
  if (!present) symlinkSync(file, link)
  return link
}
