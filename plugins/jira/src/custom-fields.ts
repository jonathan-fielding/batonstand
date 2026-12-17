import type { ExtensionContext } from '@batonstand/extension-api'
import type { Issue } from './jira.ts'
import { type Doc, markdown } from './markdown.ts'

/**
 * Fields of the site's own that a board shows: on each card, and in a ticket when it's opened.
 * Each board keeps its own, by the names Jira gave them.
 */

export type Field = { id: string; name: string }

export type ChosenFields = { card: Field[]; ticket: Field[] }

/** A field as Jira lists them. */
export interface KnownField extends Field {
  custom?: boolean
}

/** The most fields shown in each place. */
export const MOST_FIELDS = 10

export const FIELDS_PREFIX = 'fields:'
const keyOf = (boardId: number) => `${FIELDS_PREFIX}${boardId}`

export async function fieldsOf(ctx: ExtensionContext, boardId: number): Promise<ChosenFields> {
  const saved = await ctx.storage.kv.get<Partial<ChosenFields>>(keyOf(boardId))
  return { card: saved?.card ?? [], ticket: saved?.ticket ?? [] }
}

export const keepFields = (ctx: ExtensionContext, boardId: number, fields: ChosenFields) =>
  ctx.storage.kv.set(keyOf(boardId), fields)

/** What's typed for a list of fields: their names, apart by commas or lines. */
export const namesOf = (fields: Field[]) => fields.map(({ name }) => name).join(', ')

/**
 * The fields a text names, by name or id; a name already chosen needs no asking of Jira. Gives
 * what's wrong with it if it can't be understood.
 */
export async function resolveFields(
  text: string,
  chosen: Field[],
  all: () => Promise<KnownField[]>,
): Promise<{ fields: Field[] } | { problem: string }> {
  const wanted = text
    .split(/[,\n]/)
    .map((one) => one.trim())
    .filter(Boolean)
  const fields = new Map<string, Field>()
  let known: KnownField[] | undefined
  for (const one of wanted) {
    const lower = one.toLowerCase()
    const already = chosen.find((field) => field.name.toLowerCase() === lower)
    if (already) {
      fields.set(already.id, already)
      continue
    }
    known ??= await all()
    const byId = known.find((field) => field.id.toLowerCase() === lower)
    const byName = known.filter((field) => field.name.toLowerCase() === lower)
    if (!byId && byName.length === 0) return { problem: `Jira has no field called “${one}”.` }
    if (!byId && byName.length > 1) {
      const ids = byName.map((field) => field.id).join(', ')
      return { problem: `More than one field is called “${one}”. Enter its id: ${ids}.` }
    }
    const found = byId ?? byName[0]
    if (found) fields.set(found.id, { id: found.id, name: found.name.slice(0, 100) })
  }
  if (fields.size > MOST_FIELDS) return { problem: `Up to ${MOST_FIELDS} fields can be shown.` }
  return { fields: [...fields.values()] }
}

const MEANING = ['value', 'name', 'displayName', 'key', 'title', 'summary', 'label'] as const

/** A field's value as plain words; empty if it holds nothing. */
export function fieldText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return value.map(fieldText).filter(Boolean).join(', ')
  if (typeof value === 'object') {
    // Rich text, as Cloud keeps it.
    if ((value as Doc).type === 'doc') return markdown(value as Doc).trim()
    const record = value as Record<string, unknown>
    for (const name of MEANING) {
      if (typeof record[name] === 'string' && record[name]) return record[name]
    }
    // A choice with a child, such as a cascading list.
    if (record.child) return fieldText(record.child)
  }
  return ''
}

/** What each of the fields holds in an issue, those with something. */
export function fieldValues(issue: Issue, fields: Field[]) {
  return fields.flatMap(({ id, name }) => {
    const value = fieldText(issue.fields[id])
    return value ? [{ name, value }] : []
  })
}
