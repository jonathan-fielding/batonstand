import type { DialogField } from '@batonstand/extension-api'
import type { CreateField, Jira } from './jira.ts'

/** The fields a new ticket's type requires, as a dialog asks for them and Jira takes them. */

/** The most choices a dialog's list holds. */
const CHOICES = 200

export interface Required {
  id: string
  name: string
  kind: 'choice' | 'text' | 'long' | 'number' | 'date' | 'words'
  /** A choice's, by what Jira knows each by. */
  choices: { value: string; label: string }[]
  /** Whether Jira takes a list of them. */
  many: boolean
  /** Whether the choices are people. */
  people?: boolean
}

/** Filled in without asking. */
const FILLED = new Set(['project', 'issuetype', 'summary', 'description', 'parent', 'reporter'])

/** A field that holds a person, or people. */
export const holdsPeople = ({ schema }: CreateField) =>
  schema?.type === 'user' || (schema?.type === 'array' && schema.items === 'user')

export const isEpicLink = (field: CreateField) =>
  field.schema?.custom === 'com.pyxis.greenhopper.jira:gh-epic-link'

function kindOf({
  fieldId,
  schema = {},
  allowedValues,
}: CreateField): Required['kind'] | undefined {
  if (allowedValues?.length) return 'choice'
  const { type, items, custom = '' } = schema
  if (type === 'string') {
    return custom.endsWith(':textarea') || fieldId === 'environment' ? 'long' : 'text'
  }
  if (type === 'number') return 'number'
  if (type === 'date') return 'date'
  if (type === 'array' && items === 'string') return 'words'
  return undefined
}

/**
 * What must be asked for before an issue can be made, and the names of any required fields that
 * can't be filled in here, such as a person.
 */
export function requiredFields(fields: CreateField[], epic: boolean) {
  const asked: Required[] = []
  const beyond: string[] = []
  for (const field of fields) {
    if (!field.required || field.hasDefaultValue || FILLED.has(field.fieldId)) continue
    if (epic && isEpicLink(field)) continue
    const name = (field.name?.trim() || field.fieldId).slice(0, 100)
    const kind = kindOf(field)
    if (!kind) {
      beyond.push(name)
      continue
    }
    const choices = (field.allowedValues ?? []).slice(0, CHOICES).flatMap((one) => {
      const label = one.name ?? one.value
      return one.id && label ? [{ value: one.id, label: label.slice(0, 200) }] : []
    })
    if (kind === 'choice' && choices.length === 0) beyond.push(name)
    else
      asked.push({
        id: field.fieldId,
        name,
        kind,
        choices,
        many: field.schema?.type === 'array',
        ...(holdsPeople(field) ? { people: true } : {}),
      })
  }
  return { asked, beyond }
}

/** What was said for a field, as the dialog holds it; empty if it isn't a value for it. */
export function heldValue(field: Required, said: unknown): string {
  const text = (Array.isArray(said) ? said.join(' ') : String(said ?? '')).trim()
  if (field.kind !== 'choice') return text.slice(0, 20_000)
  const wanted = text.toLowerCase()
  const found = field.choices.find(
    ({ value, label }) => value === text || label.toLowerCase() === wanted,
  )
  return found?.value ?? ''
}

const HINTS: Partial<Record<Required['kind'], string>> = {
  number: ' (a number)',
  date: ' (YYYY-MM-DD)',
  words: ' (separated by spaces)',
}

export function dialogField(
  field: Required,
  value: string,
  search?: (query: string) => Promise<{ value: string; label: string }[]>,
): DialogField {
  const shared = { id: `field.${field.id}`, required: true, value }
  const label = `${field.name.slice(0, 70)}${HINTS[field.kind] ?? ''}`
  if (field.kind === 'choice') {
    // Nothing is chosen for the user.
    const shown = field.choices.slice(0, CHOICES - 2)
    // Whoever was found by searching is still there when it's shown again.
    const held = field.choices.find((one) => one.value === value)
    if (held && !shown.includes(held)) shown.push(held)
    const options = [{ value: '', label: 'Choose…' }, ...shown]
    return { ...shared, label, type: 'select', options, ...(search ? { search } : {}) }
  }
  return { ...shared, label, type: field.kind === 'long' ? 'multiline' : 'text' }
}

/** A field's value as Jira takes it. Throws for one that isn't of its kind. */
export function jiraValue(jira: Jira, field: Required, held: string): unknown {
  const text = held.trim()
  if (field.kind === 'choice') {
    const one = field.people ? jira.person(text) : { id: text }
    return field.many ? [one] : one
  }
  if (field.kind === 'long') return jira.text(text)
  if (field.kind === 'words') return text.split(/[\s,]+/).filter(Boolean)
  if (field.kind === 'number') {
    const number = Number(text)
    if (!Number.isFinite(number)) throw new Error(`${field.name} needs a number.`)
    return number
  }
  if (field.kind === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new Error(`${field.name} needs a date as YYYY-MM-DD.`)
  }
  return text
}
