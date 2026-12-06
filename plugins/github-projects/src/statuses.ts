import type { DialogField, ExtensionContext } from '@batonstand/extension-api'
import type { Field, Project } from './github.ts'

/**
 * Each project's own workflow: the single select field its columns are made of, and which of
 * that field's choices an item moves to as its work goes. Nothing is named in advance: the
 * choices are the project's, and guessed from their names until the user picks.
 */

export const STAGES = [
  {
    id: 'start',
    label: 'Status when work starts',
    guess: /progress|doing|started|active|working/i,
  },
  { id: 'review', label: 'Status when its pull request is opened', guess: /review/i },
  { id: 'done', label: 'Status when it’s merged', guess: /done|complete|closed|shipped|finished/i },
] as const
export type Stage = (typeof STAGES)[number]['id']

/** An option's id for each stage; empty leaves the item where it is. */
export type Moves = Record<Stage, string>

type Workflow = { field?: string; moves?: Moves }

export const WORKFLOW_PREFIX = 'workflow:'
const keyOf = (projectId: string) => `${WORKFLOW_PREFIX}${projectId}`

/** What doesn't move an item. */
const LEAVE = ''

export const selectFields = (project: Project) => project.fields.filter((field) => field.options)

/** The field chosen for the columns; else GitHub's own Status, else the first single select. */
export function columnsField(project: Project, chosen: string | undefined): Field | undefined {
  const selects = selectFields(project)
  return (
    selects.find((field) => field.id === chosen) ??
    selects.find((field) => field.name.toLowerCase() === 'status') ??
    selects[0]
  )
}

/** The option of a field each stage's name suggests; none where no name does. */
export function guessed(field: Field | undefined): Moves {
  const options = field?.options ?? []
  const find = (pattern: RegExp) => options.find((option) => pattern.test(option.name))?.id
  return Object.fromEntries(STAGES.map((stage) => [stage.id, find(stage.guess) ?? LEAVE])) as Moves
}

export function createStatuses(ctx: ExtensionContext) {
  const read = async (projectId: string): Promise<Workflow> =>
    (await ctx.storage.kv.get<Workflow>(keyOf(projectId))) ?? {}
  const write = (projectId: string, workflow: Workflow) =>
    ctx.storage.kv.set(keyOf(projectId), JSON.parse(JSON.stringify(workflow)))

  /** The moves kept for the project's columns field, those it no longer has guessed again. */
  async function movesOf(project: Project) {
    const workflow = await read(project.id)
    const field = columnsField(project, workflow.field)
    const guess = guessed(field)
    const has = (id: string) => id === LEAVE || !!field?.options?.some((one) => one.id === id)
    const kept = workflow.moves
    const moves = Object.fromEntries(
      STAGES.map(({ id }) => {
        const value = kept?.[id]
        return [id, value !== undefined && has(value) ? value : guess[id]]
      }),
    ) as Moves
    return { field, moves, chosen: kept !== undefined }
  }

  /** Dialog fields to choose the moves, from the field's own options. */
  function fields(field: Field | undefined, moves: Moves): DialogField[] {
    const options = [
      { value: LEAVE, label: 'Leave it where it is' },
      ...(field?.options ?? []).slice(0, 199).map((one) => ({
        value: one.id,
        label: one.name.slice(0, 200),
      })),
    ]
    return STAGES.map((stage) => ({
      id: `move.${stage.id}`,
      label: stage.label,
      type: 'select',
      value: moves[stage.id],
      options,
    }))
  }

  /** Keeps what was chosen in fields made by `fields`. */
  async function keep(project: Project, answer: Record<string, string>) {
    const { field, moves } = await movesOf(project)
    const has = (id: string) => id === LEAVE || !!field?.options?.some((one) => one.id === id)
    const chosen = Object.fromEntries(
      STAGES.map(({ id }) => {
        const value = answer[`move.${id}`]
        return [id, value !== undefined && has(value) ? value : moves[id]]
      }),
    ) as Moves
    await write(project.id, { ...(await read(project.id)), moves: chosen })
  }

  /** The id of the field chosen for a project's columns, if one was. */
  const chosenField = async (projectId: string) => (await read(projectId)).field

  async function chooseField(project: Project, fieldId: string) {
    if (!selectFields(project).some((field) => field.id === fieldId)) {
      throw new Error('There’s no such choice.')
    }
    // Moves are a field's options: another field's are chosen again.
    await write(project.id, { field: fieldId })
  }

  return {
    chosenField,
    chooseField,
    /** Asks which single select field makes the columns; false if the user gives up. */
    async askField(project: Project): Promise<boolean> {
      const current = columnsField(project, await chosenField(project.id))
      const answer = await ctx.ui.showDialog({
        title: `Columns of ${project.title}`.slice(0, 100),
        message:
          'A column for each choice of this field. Where items move as the work goes is chosen again, from its choices.',
        confirmLabel: 'Show',
        fields: [
          {
            id: 'field',
            label: 'Field',
            type: 'select',
            value: current?.id ?? '',
            options: selectFields(project)
              .slice(0, 200)
              .map((field) => ({ value: field.id, label: field.name.slice(0, 200) })),
          },
        ],
      })
      if (!answer?.field || answer.field === current?.id) return false
      await chooseField(project, answer.field)
      return true
    },
    movesOf,
    fields,
    keep,
    /** Asks which status each stage moves to; false if the user gives up. */
    async ask(project: Project): Promise<boolean> {
      const { field, moves } = await movesOf(project)
      if (!field) throw new Error(`${project.title} has no single select field to move items in.`)
      const answer = await ctx.ui.showDialog({
        title: `Statuses in ${project.title}`.slice(0, 100),
        message: `Where an item moves, of ${field.name}’s choices, as the work on it goes.`,
        confirmLabel: 'Save',
        fields: fields(field, moves),
      })
      if (!answer) return false
      await keep(project, answer)
      return true
    },
  }
}

export type Statuses = ReturnType<typeof createStatuses>
