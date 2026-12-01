import type { GitHubClient } from './client.ts'

/** Changes to a pull request's review threads on GitHub. */

export async function replyToThread(api: GitHubClient, threadId: string, body: string) {
  await api.graphql(
    'mutation ($thread: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $thread, body: $body }) { comment { id } } }',
    { thread: threadId, body },
  )
}

export async function resolveThread(api: GitHubClient, threadId: string, resolved: boolean) {
  const mutation = resolved ? 'resolveReviewThread' : 'unresolveReviewThread'
  await api.graphql(
    `mutation ($thread: ID!) { ${mutation}(input: { threadId: $thread }) { thread { isResolved } } }`,
    { thread: threadId },
  )
}
