import type { BreakingNotice, ChangeRef } from '@batonstand/protocol'

/** What a workspace's pull request should say about the change it is one part of. */
export interface ChangePullRequestInfo {
  /** The change's name and what it is for. */
  title: string
  goal: string | null
  refs: readonly Pick<ChangeRef, 'key' | 'url'>[]
  /** The other workspaces of the change, by repository name. */
  others: readonly string[]
  /** The repository whose workspace is better released before this one, if any. */
  releaseAfter: string | null
  /** Why this part can't work alone, once its agent has said. */
  breaking: Pick<BreakingNotice, 'reason'> | null
}

/**
 * The paragraph added to the Create pull request prompt of a workspace in a change of several:
 * the description names the change and its tickets, and says what must be released first.
 */
export function changePullRequestNote(info: ChangePullRequestInfo): string {
  const lines = [
    `This pull request is one part of a larger change, “${info.title}”, which also has parts in ${info.others.join(', ')}. In the description, say which change it belongs to and what this part does on its own.`,
  ]
  if (info.goal?.trim()) lines.push(`The change’s goal: ${info.goal.trim()}`)
  if (info.refs.length > 0) {
    lines.push(
      `Name its tickets in the description: ${info.refs.map((r) => `${r.key} (${r.url})`).join(', ')}.`,
    )
  }
  if (info.releaseAfter) {
    lines.push(`Say that the pull request in ${info.releaseAfter} is best merged first.`)
  }
  if (info.breaking) {
    lines.push(
      `Say clearly that this part can’t work alone: ${info.breaking.reason}. Suggest a safe way to release it, such as behind a flag or in a maintenance window.`,
    )
  } else {
    lines.push('This part should work whichever order the pull requests are merged in.')
  }
  return lines.join('\n')
}
