import vm from 'node:vm'

/**
 * Finding what a mention's `pattern` matches in a message, such as a ticket's
 * key. The pattern is an extension's, so it matches whole words only, no match holds a space,
 * and it has a time limit: a pattern that takes forever doesn't take the app with it.
 */

const TIME_LIMIT_MS = 100
/** The longest a thing typed can be. */
const LONGEST = 100

const context = vm.createContext({})
const search = new vm.Script('Array.from(text.matchAll(pattern), (match) => match[0])')

export function typedMatches(pattern: string, text: string): string[] {
  try {
    context.pattern = new RegExp(`(?<![A-Za-z0-9_-])(?:${pattern})(?![A-Za-z0-9_-])`, 'g')
    context.text = text
    const found = search.runInContext(context, { timeout: TIME_LIMIT_MS }) as string[]
    return [
      ...new Set(
        found.filter((match) => match !== '' && match.length <= LONGEST && !/\s/.test(match)),
      ),
    ]
  } catch (error) {
    console.warn(`[extensions] the pattern ${pattern} couldn’t be used:`, error)
    return []
  } finally {
    context.text = ''
  }
}
