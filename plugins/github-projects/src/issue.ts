import type { Draft, Issue, Item } from './github.ts'

/** Issues and drafts as the files an agent reads, and what's said of a project's items. */

const NOTE = 'Its words were written by people with access to it.'

const people = (assignees: { nodes: { login: string }[] } | undefined) =>
  assignees?.nodes.map((person) => person.login).join(', ')

const section = (title: string, body: string[]) => (body.length > 0 ? [`## ${title}`, ...body] : [])

type Fact = { label: string; value: string }

const factsOf = (pairs: [string, string | undefined | null | false][]): Fact[] =>
  pairs.flatMap(([label, value]) => (value ? [{ label, value }] : []))

const factLines = (facts: Fact[]) =>
  facts.map(({ label, value }) => `- ${label}: ${value}`).join('\n')

/** An issue's or pull request's facts, by name, and what's written in it, as Markdown. */
export function issueDetails(issue: Issue) {
  const kind = issue.__typename === 'PullRequest' ? 'Pull request' : 'Issue'
  const state = issue.merged ? 'merged' : issue.state?.toLowerCase()
  const parent = issue.parent
  const facts = factsOf([
    ['Kind', kind],
    ['State', state],
    ['Author', issue.author?.login],
    ['Assignees', people(issue.assignees)],
    ['Labels', issue.labels?.nodes.map((label) => label.name).join(', ')],
    ['Milestone', issue.milestone?.title],
    [
      'Parent',
      parent &&
        `${parent.repository?.nameWithOwner ?? issue.repository.nameWithOwner}#${parent.number} ${parent.title}`,
    ],
  ])
  const subIssues = (issue.subIssues?.nodes ?? []).map(
    (sub) => `- #${sub.number} ${sub.title} (${sub.state?.toLowerCase() ?? 'unknown'})`,
  )
  const said = (issue.comments?.nodes ?? []).flatMap((comment) => {
    const body = comment.body?.trim()
    if (!body) return []
    const when = comment.createdAt?.slice(0, 10)
    return `### ${comment.author?.login ?? 'Someone'}${when ? `, ${when}` : ''}\n\n${body}`
  })
  const body = [
    '## Description',
    issue.body?.trim() || '_None._',
    ...section('Sub-issues', subIssues.length > 0 ? [subIssues.join('\n')] : []),
    ...section('Latest comments', said),
  ].join('\n\n')
  return { facts, body }
}

/** An issue or pull request as the file an agent reads. */
export function issueFile(issue: Issue): string {
  const reference = `${issue.repository.nameWithOwner}#${issue.number}`
  const { facts, body } = issueDetails(issue)
  return `${[
    `# ${reference}: ${issue.title}`,
    `Copied from ${issue.url}. ${NOTE}`,
    factLines(facts),
    body,
  ]
    .filter(Boolean)
    .join('\n\n')}\n`
}

/** A draft issue's facts, by name, and what's written in it, as Markdown. */
export function draftDetails(draft: Draft) {
  return {
    facts: factsOf([
      ['Kind', 'Draft issue'],
      ['Assignees', people(draft.assignees)],
    ]),
    body: ['## Description', draft.body?.trim() || '_None._'].join('\n\n'),
  }
}

/** A draft issue, which lives only in its project, as the file an agent reads. */
export function draftFile(draft: Draft, project: { title: string; url?: string }): string {
  const assignees = people(draft.assignees)
  return `${[
    `# ${draft.title}`,
    `A draft issue in the GitHub project ${project.title}${project.url ? ` (${project.url})` : ''}. ${NOTE}`,
    assignees ? `- Assignees: ${assignees}` : '',
    '## Description',
    draft.body?.trim() || '_None._',
  ]
    .filter(Boolean)
    .join('\n\n')}\n`
}

/** An item's issue or pull request as `owner/name#123`; undefined for a draft. */
export const itemReference = ({ content }: Item) =>
  content?.repository && content.number !== undefined
    ? `${content.repository.nameWithOwner}#${content.number}`
    : undefined

/** When the item's issue or pull request was closed; undefined while it's open. */
export function closedAt({ content }: Item): number | undefined {
  if (!content || content.__typename === 'DraftIssue') return undefined
  if (content.state === 'OPEN') return undefined
  const when = Date.parse(content.closedAt ?? '')
  return Number.isFinite(when) ? when : 0
}

/** The option an item has for a single select field. */
export const optionOf = (item: Item, fieldId: string) =>
  item.fieldValues?.nodes.find((value) => value.field?.id === fieldId && value.optionId)

/** The iteration an item is in, of an iteration field. */
export const iterationOf = (item: Item, fieldId: string) =>
  item.fieldValues?.nodes.find((value) => value.field?.id === fieldId && value.iterationId)

/** Text as the end of a branch's name; empty if nothing of it can be. */
export const slug = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 40)
    .replace(/-+$/, '')
