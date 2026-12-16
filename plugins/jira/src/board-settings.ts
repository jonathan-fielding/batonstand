import type { ExtensionContext } from '@batonstand/extension-api'
import type { Column } from './columns.ts'
import { type Filters, MOST_DAYS } from './filters.ts'
import { fromChoice, type Moves, moveChoices, moveValue, STEPS } from './moves.ts'

/** What's set for one board: where its tickets go as work goes on, and what's left out. */

export interface BoardSettings {
  moves: Moves
  hide: Filters['hide']
}

/** Asks, with what's set now filled in; undefined if the user gives up. */
export async function askBoardSettings(
  ctx: ExtensionContext,
  boardName: string,
  columns: Column[],
  now: BoardSettings,
): Promise<BoardSettings | undefined> {
  let moves = now.moves
  let column =
    columns.find(({ title }) => title === now.hide?.column)?.title ?? columns.at(-1)?.title
  let days = now.hide ? String(now.hide.days) : ''
  let problem: string | undefined
  for (;;) {
    const answer = await ctx.ui.showDialog({
      title: `${boardName} settings`.slice(0, 100),
      message:
        problem ??
        'Where a ticket moves as its work goes on, and which old tickets the board leaves out.',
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
    if (!days) return { moves, hide: undefined }
    const number = Number(days)
    if (/^\d+$/.test(days) && column && number >= 1 && number <= MOST_DAYS) {
      return { moves, hide: { column, days: number } }
    }
    problem = `Enter a number of days, from 1 to ${MOST_DAYS}, or leave it empty.`
  }
}
