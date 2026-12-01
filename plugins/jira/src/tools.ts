import type { AgentTools } from '@batonstand/extension-api'
import type { Connection } from './connection.ts'
import { ticketFile } from './ticket.ts'
import { NOT_CONNECTED } from './work.ts'

/** The tools agents get, described in package.json. */
export function registerTools(agentTools: AgentTools, connection: Connection): void {
  const connected = async () => {
    const jira = await connection.jira()
    if (!jira) throw new Error(NOT_CONNECTED)
    return jira
  }
  const keyOf = (key: unknown) => String(key).trim().toUpperCase()

  agentTools.register('jira_get_issue', async (input) => {
    const jira = await connected()
    const key = keyOf(input.key)
    const [issue, comments] = await Promise.all([jira.issue(key), jira.comments(key)])
    return ticketFile(jira.site, issue, comments)
  })

  agentTools.register('jira_add_comment', async (input) => {
    const jira = await connected()
    const key = keyOf(input.key)
    const text = String(input.text).trim()
    if (!text) throw new Error('The comment is empty.')
    await jira.comment(key, text)
    return `Commented on ${jira.site}/browse/${key}.`
  })
}
