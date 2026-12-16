import type { ExtensionContext } from '@batonstand/extension-api'
import type { Column } from './columns.ts'

/**
 * Where a board's tickets go as their work goes on: the column each is moved to when work starts,
 * when its pull request is opened and when that's merged. Each board keeps its own.
 */

export type Step = 'start' | 'opened' | 'merged'

/** Column names, or none for a step that moves nothing. */
export type Moves = Record<Step, string>

export const STEPS: { step: Step; label: string }[] = [
  { step: 'start', label: 'When work starts' },
  { step: 'opened', label: 'When a pull request is opened' },
  { step: 'merged', label: 'When it’s merged' },
]

export const MOVES_PREFIX = 'moves:'
const keyOf = (boardId: number) => `${MOVES_PREFIX}${boardId}`
const NONE = 'none'

const named = (columns: Column[], name: string) =>
  columns.find((column) => column.title.toLowerCase() === name.toLowerCase())

/** What a board does until it's told otherwise: the usual columns, and Done is the last. */
export function defaultMoves(columns: Column[]): Moves {
  return {
    start: named(columns, 'In Progress')?.title ?? '',
    opened: named(columns, 'In Review')?.title ?? '',
    merged: columns.at(-1)?.title ?? '',
  }
}

export async function movesOf(
  ctx: ExtensionContext,
  boardId: number,
  columns: Column[],
): Promise<Moves> {
  return {
    ...defaultMoves(columns),
    ...(await ctx.storage.kv.get<Partial<Moves>>(keyOf(boardId))),
  }
}

export const keepMoves = (ctx: ExtensionContext, boardId: number, moves: Moves) =>
  ctx.storage.kv.set(keyOf(boardId), moves)

/** The column a step moves to, if it moves to one the board still has. */
export const columnFor = (columns: Column[], moves: Moves, step: Step) =>
  moves[step] ? named(columns, moves[step]) : undefined

/** The choices of a step: a column, or nothing. */
export const moveChoices = (columns: Column[]) => [
  { value: NONE, label: 'Don’t move' },
  ...columns.map(({ title }) => ({ value: title, label: title })),
]

/** The choice that shows a step's column, if the board still has it. */
export const moveValue = (columns: Column[], name: string) =>
  name && named(columns, name) ? (named(columns, name)?.title ?? NONE) : NONE

export const fromChoice = (value: string | undefined) => (!value || value === NONE ? '' : value)
