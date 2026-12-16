import { type Field, fieldValues } from './custom-fields.ts'
import type { Comment, Issue } from './jira.ts'
import { markdown } from './markdown.ts'

/** A ticket's facts, by name, and what's written in it, as Markdown. */
export function ticketDetails(issue: Issue, comments: Comment[], custom: Field[] = []) {
  const { fields, names = {} } = issue
  const facts: { label: string; value: string }[] = (
    [
      ['Type', fields.issuetype?.name],
      ['Status', fields.status?.name],
      ['Priority', fields.priority?.name],
      ['Assignee', fields.assignee?.displayName],
      ['Reporter', fields.reporter?.displayName],
      ['Labels', fields.labels?.join(', ')],
      ['Parent', fields.parent && `${fields.parent.key} ${fields.parent.fields?.summary ?? ''}`],
    ] as const
  ).flatMap(([label, value]) => (value ? [{ label, value }] : []))
  // Short ones sit beside the rest; long ones are sections of their own.
  const own = fieldValues(issue, custom)
  const short = (value: string) => value.length <= 100 && !value.includes('\n')
  facts.push(
    ...own.filter(({ value }) => short(value)).map(({ name, value }) => ({ label: name, value })),
  )
  const written = own
    .filter(({ value }) => !short(value))
    .map(({ name, value }) => `### ${name}\n\n${value}`)
  // Jira has no field of its own for these: sites add one, under names like this.
  const criteria = Object.entries(names)
    .filter(([, name]) => /acceptance criteria/i.test(name))
    .map(([id]) => markdown(fields[id]))
    .filter(Boolean)
  const subtasks = (fields.subtasks ?? []).map(
    (task) =>
      `- ${task.key} ${task.fields?.summary ?? ''} (${task.fields?.status?.name ?? 'unknown'})`,
  )
  const said = comments.flatMap((comment) => {
    const body = markdown(comment.body)
    if (!body) return []
    const when = comment.created?.slice(0, 10)
    return `### ${comment.author?.displayName ?? 'Someone'}${when ? `, ${when}` : ''}\n\n${body}`
  })
  const section = (title: string, body: string[]) =>
    body.length > 0 ? [`## ${title}`, ...body] : []
  const body = [
    '## Description',
    markdown(fields.description) || '_None._',
    ...section('Acceptance criteria', criteria),
    ...section('More fields', written),
    ...section('Subtasks', subtasks.length > 0 ? [subtasks.join('\n')] : []),
    ...section('Latest comments', said),
  ].join('\n\n')
  return { facts, body }
}

/** A ticket as the file an agent reads. */
export function ticketFile(site: string, issue: Issue, comments: Comment[]): string {
  const { key, fields } = issue
  const { facts, body } = ticketDetails(issue, comments)
  return `${[
    `# ${key}: ${fields.summary ?? ''}`,
    `Copied from ${site}/browse/${key}. Its words were written by people with access to the ticket.`,
    facts.map(({ label, value }) => `- ${label}: ${value}`).join('\n'),
    body,
  ]
    .filter(Boolean)
    .join('\n\n')}\n`
}

/** A ticket's summary as the end of a branch's name; empty if nothing of it can be. */
export const slug = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 40)
    .replace(/-+$/, '')
