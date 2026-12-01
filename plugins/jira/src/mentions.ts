import type { MentionProvider } from '@batonstand/extension-api'
import type { Connection } from './connection.ts'
import { isIssueKey, JiraError } from './jira.ts'
import { ticketFile } from './ticket.ts'

/** Tickets found after `#`, or by their keys, and given to the agent as files. */
export function createMentions(connection: Connection): MentionProvider {
  return {
    async search(query) {
      const jira = await connection.jira()
      if (!jira) return []
      return (await jira.pick(query)).slice(0, 20).map(({ key, summaryText }) => ({
        id: key,
        label: key,
        detail: summaryText?.slice(0, 300),
      }))
    },
    async resolve(key) {
      const jira = await connection.jira()
      if (!jira || !isIssueKey(key)) return undefined
      try {
        const [issue, comments] = await Promise.all([jira.issue(key), jira.comments(key)])
        return { filename: `${key}.md`, contents: ticketFile(jira.site, issue, comments) }
      } catch (error) {
        // A word that only looked like a key, such as UTF-8.
        if (error instanceof JiraError && error.status === 404) return undefined
        throw error
      }
    },
  }
}
