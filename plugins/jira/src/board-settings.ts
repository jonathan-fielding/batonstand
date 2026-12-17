import type { ExtensionContext } from '@batonstand/extension-api'
import type { Column } from './columns.ts'
import {
  type ChosenFields,
  type KnownField,
  MOST_FIELDS,
  namesOf,
  resolveFields,
} from './custom-fields.ts'
import { type Filters, MOST_DAYS } from './filters.ts'
import { fromChoice, type Moves, moveChoices, moveValue, STEPS } from './moves.ts'

/** What's set for one board: where its tickets go as work goes on, and what's left out. */

export interface BoardSettings {
  moves: Moves
  hide: Filters['hide']
  /** The fields of the site's own shown on its cards and in a ticket. */
  fields: ChosenFields
}

/** Fields whose name starts with, or has a word starting with, what's typed; up to 50. */
export function suggestFields(all: KnownField[], query: string) {
  const wanted = query.trim().toLowerCase()
  const rank = (field: KnownField) => {
    const name = field.name.toLowerCase()
    if (name.startsWith(wanted)) return 0
    if (name.split(/\s+/).some((word) => word.startsWith(wanted))) return 1
    return name.includes(wanted) || field.id.toLowerCase() === wanted ? 2 : 3
  }
  return all
    .map((field) => ({ field, rank: rank(field) }))
    .filter(({ rank }) => rank < 3)
    .sort((a, b) => a.rank - b.rank || a.field.name.localeCompare(b.field.name))
    .slice(0, 50)
    .map(({ field }) => ({
      value: field.name.slice(0, 100),
      label: field.custom ? `${field.name} (${field.id})` : field.name,
    }))
}

const failed = (error: Error) => ({
  problem: `Jira’s fields couldn’t be read. ${error.message}`,
})

/** Asks, with what's set now filled in; undefined if the user gives up. */
export async function askBoardSettings(
  ctx: ExtensionContext,
  boardName: string,
  columns: Column[],
  now: BoardSettings,
  /** Everything Jira has, asked for only if a name must be looked up. */
  known: () => Promise<KnownField[]>,
): Promise<BoardSettings | undefined> {
  let moves = now.moves
  let column =
    columns.find(({ title }) => title === now.hide?.column)?.title ?? columns.at(-1)?.title
  let days = now.hide ? String(now.hide.days) : ''
  let card = namesOf(now.fields.card)
  let ticket = namesOf(now.fields.ticket)
  let problem: string | undefined
  const suggest = async (query: string) => suggestFields(await known(), query)
  for (;;) {
    const answer = await ctx.ui.showDialog({
      title: `${boardName} settings`.slice(0, 100),
      message:
        problem ??
        'Where a ticket moves as its work goes on, which old tickets the board leaves out, and which fields of your Jira it shows.',
      confirmLabel: 'Save',
      fields: [
        ...STEPS.map(({ step, label }) => ({
          id: step,
          label: `Move to, ${label.charAt(0).toLowerCase()}${label.slice(1)}`,
          type: 'select' as const,
          value: moveValue(columns, moves[step]),
          options: moveChoices(columns),
        })),
        {
          id: 'column',
          label: 'Hide tickets from',
          type: 'select' as const,
          value: column,
          options: columns.map(({ title }) => ({ value: title, label: title })),
        },
        {
          id: 'days',
          label: 'Once they’ve been there this many days (empty to hide none)',
          value: days,
        },
        {
          id: 'cardFields',
          label: `Fields on cards (names or ids, separated by commas; up to ${MOST_FIELDS}. Type 3 letters for matches)`,
          value: card,
          search: suggest,
        },
        {
          id: 'ticketFields',
          label: `Fields in a ticket when it’s opened (up to ${MOST_FIELDS})`,
          value: ticket,
          search: suggest,
        },
      ],
    })
    if (!answer) return undefined
    moves = {
      start: fromChoice(answer.start),
      opened: fromChoice(answer.opened),
      merged: fromChoice(answer.merged),
    }
    column = answer.column ?? column
    days = (answer.days ?? '').trim()
    card = answer.cardFields ?? ''
    ticket = answer.ticketFields ?? ''
    const number = Number(days)
    if (days && !(/^\d+$/.test(days) && column && number >= 1 && number <= MOST_DAYS)) {
      problem = `Enter a number of days, from 1 to ${MOST_DAYS}, or leave it empty.`
      continue
    }
    const onCards = await resolveFields(card, now.fields.card, known).catch(failed)
    const inTicket = await resolveFields(ticket, now.fields.ticket, known).catch(failed)
    const wrong = 'problem' in onCards ? onCards : 'problem' in inTicket ? inTicket : undefined
    if (wrong || !('fields' in onCards) || !('fields' in inTicket)) {
      problem = wrong?.problem
      continue
    }
    return {
      moves,
      hide: days && column ? { column, days: number } : undefined,
      fields: { card: onCards.fields, ticket: inTicket.fields },
    }
  }
}
