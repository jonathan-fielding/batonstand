import type { MentionProvider } from '@batonstand/extension-api'
import type { Connection } from './connection.ts'
import { parseReference } from './github.ts'
import { issueFile } from './issue.ts'

/**
 * Issues and pull requests found after `#` among the owners of the projects added, or named as
 * `owner/name#123`, and given to the agent as files.
 */
export function createMentions(connection: Connection): MentionProvider {
  return {
    async search(query) {
      const github = await connection.github()
      if (!github) return []
      const owners = [...new Set((await connection.projects()).map((one) => one.owner))].filter(
        Boolean,
      )
      // Without a project, what's typed would be looked for across all of GitHub.
      if (owners.length === 0) return []
      return (await github.search(query, owners)).slice(0, 20).map(({ reference, title }) => ({
        id: reference,
        label: reference,
        detail: title.slice(0, 300),
      }))
    },
    async resolve(id) {
      const github = await connection.github()
      const reference = parseReference(id)
      if (!github || !reference) return undefined
      const issue = await github.issue(reference)
      if (!issue) return undefined
      return { filename: `${reference.name}-${reference.number}.md`, contents: issueFile(issue) }
    },
  }
}
