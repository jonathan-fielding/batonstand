import type { SlashCommand } from '@batonstand/protocol'

/** The `/` commands of the chat's agent, asked for when the menu opens. */
export type ListCommands = () => Promise<SlashCommand[]>

/**
 * What's being typed after a `/` that starts the message, ending at the cursor. A second `/`
 * makes it a path.
 */
export function commandQuery(textBefore: string): string | undefined {
  return /^\/([^\s/⟦⟧]*)$/.exec(textBefore)?.[1]
}

/** How well a name answers what's typed: the lower the better; undefined when it doesn't. */
function nameRank(name: string, typed: string): number | undefined {
  const lower = name.toLowerCase()
  if (lower === typed) return 0
  if (lower.startsWith(typed)) return 1
  if (lower.split(/[-_:.\s]+/).some((word) => word.startsWith(typed))) return 2
  if (lower.includes(typed)) return 3
  return undefined
}

/** The letters of `typed`, in order, somewhere in `name`. */
function scattered(name: string, typed: string): boolean {
  let at = 0
  for (const letter of name.toLowerCase()) if (letter === typed[at]) at++
  return at === typed.length
}

function rank({ name, aliases = [], description }: SlashCommand, typed: string) {
  const ranks = [name, ...aliases].flatMap((one) => nameRank(one, typed) ?? [])
  if (ranks.length > 0) return Math.min(...ranks)
  if (scattered(name, typed)) return 4
  // A letter or two would be found in nearly every description.
  return typed.length > 2 && description.toLowerCase().includes(typed) ? 5 : undefined
}

/** The commands that answer what's typed after the `/`, best first; all of them for nothing. */
export function matchingCommands(query: string, commands: readonly SlashCommand[]): SlashCommand[] {
  const typed = query.toLowerCase()
  if (!typed) return [...commands].sort((a, b) => a.name.localeCompare(b.name))
  return commands
    .flatMap((command) => {
      const found = rank(command, typed)
      return found === undefined ? [] : [{ command, found }]
    })
    .sort((a, b) => a.found - b.found || a.command.name.localeCompare(b.command.name))
    .map(({ command }) => command)
}

/** Whether `query` is the command's whole name already. */
export const namesCommand = (query: string, { name, aliases = [] }: SlashCommand) =>
  [name, ...aliases].includes(query)
