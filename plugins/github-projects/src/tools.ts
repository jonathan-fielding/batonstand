import type { AgentTools } from '@batonstand/extension-api'
import type { Connection } from './connection.ts'
import { parseReference, referenceText } from './github.ts'
import { issueFile } from './issue.ts'
import { NOT_CONNECTED } from './work.ts'

/** The tools agents get, described in package.json. */
export function registerTools(agentTools: AgentTools, connection: Connection): void {
  const connected = async () => {
    const github = await connection.github()
    if (!github) throw new Error(NOT_CONNECTED)
    return github
  }
  const referenceOf = (input: unknown) => {
    const reference = parseReference(String(input))
    if (!reference) throw new Error('Name the issue as owner/name#123, or give its address.')
    return reference
  }

  agentTools.register('github_get_issue', async (input) => {
    const github = await connected()
    const reference = referenceOf(input.issue)
    const issue = await github.issue(reference)
    if (!issue) throw new Error(`GitHub shows no ${referenceText(reference)} to your token.`)
    return issueFile(issue)
  })

  agentTools.register('github_add_comment', async (input) => {
    const github = await connected()
    const reference = referenceOf(input.issue)
    const text = String(input.text).trim()
    if (!text) throw new Error('The comment is empty.')
    const issue = await github.issue(reference)
    if (!issue) throw new Error(`GitHub shows no ${referenceText(reference)} to your token.`)
    await github.comment(issue.id, text)
    return `Commented on ${issue.url}.`
  })
}
