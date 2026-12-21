import type { AgentAction, RepoPromptKey } from '@batonstand/protocol'
import { namingPrompt } from '../sessions/naming.ts'
import type { FailedCheck } from './ci-logs.ts'

/**
 * The prompts the git header's buttons send to the workspace's agent.
 * The agent replies with the pull request's URL, and the app can link it from there.
 */
export interface ActionContext {
  branch: string
  targetBranch: string
  /** The remote the target branch is on, if any. */
  remote?: string
  draft?: boolean
  /** The user's own title and description, used as they are. */
  title?: string
  body?: string
  /** The open pull request, for the actions about it. */
  pullRequest?: { number: number; githubRepo: string }
  /** Fix CI: the failed checks, with their saved logs. */
  failedChecks?: FailedCheck[]
  /** Resolve conflicts: `git config pull.rebase` says to rebase. */
  prefersRebase?: boolean
  /** Review: the user's code review preferences. */
  preferences?: string
  /** The repository's own instructions for this action, added after the app's wording. */
  instructions?: string
  /** Create pull request: what to say about the change it is part of (several workspaces). */
  change?: string
  /** A project's workspace, one of its checkouts: where the work is to be done. */
  folder?: string
  /** A project's workspace as a whole: every checkout. */
  checkouts?: readonly { folder: string; targetBranch: string; remote?: string }[]
}

/** The pull request named in a prompt, or the branch's when there's no number. */
const prName = (context: ActionContext) =>
  context.pullRequest ? `pull request #${context.pullRequest.number}` : 'this branch’s pull request'

export function fixChecksPrompt(context: ActionContext): string {
  const failed = context.failedChecks ?? []
  const list = failed.map((check) => {
    if (check.logPath) return `- ${check.name}: the end of its log is in \`${check.logPath}\``
    return `- ${check.name}${check.url ? ` (${check.url})` : ''}`
  })
  const number = context.pullRequest?.number
  return [
    `Fix the failing CI checks on ${prName(context)}.`,
    '',
    ...(list.length > 0 ? ['Failed checks:', ...list, ''] : []),
    `Read the logs and find the cause. For checks without a saved log, look with \`gh pr checks${number ? ` ${number}` : ''}\` and \`gh run view --log-failed\`. Fix the cause rather than the symptom, run the relevant tests or commands locally to confirm, then commit and push.`,
  ].join('\n')
}

export function resolveConflictsPrompt({
  remote,
  targetBranch,
  prefersRebase,
}: ActionContext): string {
  const target = remote ? `${remote}/${targetBranch}` : targetBranch
  const fetch = remote ? `\`git fetch ${remote}\`, then ` : ''
  return prefersRebase
    ? [
        `Rebase this branch onto \`${target}\` and resolve the conflicts.`,
        '',
        `${fetch}\`git rebase ${target}\`. Resolve each conflict, keeping the intent of both sides, \`git add\` the files and \`git rebase --continue\`. Run the tests, then push with \`git push --force-with-lease\`.`,
      ].join('\n')
    : [
        `Merge \`${target}\` into this branch and resolve the conflicts.`,
        '',
        `${fetch}\`git merge ${target}\`. Resolve each conflict, keeping the intent of both sides, then commit the merge. Run the tests, then push.`,
      ].join('\n')
}

export function addressReviewPrompt(context: ActionContext): string {
  const number = context.pullRequest?.number
  const repo = context.pullRequest?.githubRepo
  return [
    `A review of ${prName(context)} asked for changes. Make them.`,
    '',
    `Read the review and its comments with \`gh pr view${number ? ` ${number}` : ''} --comments\`${repo && number ? ` and \`gh api repos/${repo}/pulls/${number}/comments\`` : ''}. Make each change asked for, or say why one shouldn’t be made. Then commit and push.`,
  ].join('\n')
}

export function commitAndPushPrompt({ branch, remote }: ActionContext): string {
  const push = remote
    ? `Then push \`${branch}\` to \`${remote}\`, setting the upstream (\`git push -u ${remote} HEAD\`) if it has none.`
    : 'The repository has no remote, so there is nothing to push to.'
  return [
    'Commit and push all changes.',
    '',
    `Run \`git status\` and commit everything that isn’t committed yet, with a short message that says what changed. ${push}`,
  ].join('\n')
}

export function createPullRequestPrompt(context: ActionContext): string {
  const { branch, targetBranch, remote, draft, title, body } = context
  const base = remote ? `${remote}/${targetBranch}` : targetBranch
  const words =
    title !== undefined
      ? [
          'Use this title and description exactly as they are:',
          '',
          '<title>',
          title,
          '</title>',
          '<description>',
          body ?? '',
          '</description>',
        ]
      : [
          'Write the title and description yourself. If the repository has a pull request template (such as `.github/pull_request_template.md`), follow it. Otherwise keep the title under 80 characters and the description under five sentences, covering all of the branch’s changes, not just the latest ones.',
        ]
  return [
    `Create a ${draft ? 'draft ' : ''}pull request for this branch, \`${branch}\`, into \`${targetBranch}\`.`,
    '',
    '1. If you have a skill for creating pull requests, use it.',
    '2. Run `git status` and commit anything that isn’t committed yet.',
    `3. If the branch has no upstream, or has commits that aren’t pushed, push it with \`git push -u ${remote ?? 'origin'} HEAD\`.`,
    `4. Review everything the branch changes with \`git diff ${base}...HEAD\`.`,
    `5. Create it with \`gh pr create --base ${targetBranch}${draft ? ' --draft' : ''}\`.`,
    '6. Reply with the pull request’s URL.',
    '',
    ...(context.change ? [context.change, ''] : []),
    ...words,
  ].join('\n')
}

/**
 * The AI review: what to look for, how to read the diff with the app's
 * tools, and posting each finding on its line.
 */
export function reviewPrompt({ remote, targetBranch, preferences }: ActionContext): string {
  const target = remote ? `${remote}/${targetBranch}` : targetBranch
  const wanted = preferences?.trim()
  return [
    `Review the changes in this workspace, compared with \`${target}\`. Don’t change any files.`,
    '',
    'Look for problems these changes introduce that the author would want to fix: wrong behaviour, crashes, lost data, security holes and mishandled edge cases. Report only what you can point to in the code and explain. Leave out guesses, matters of style, and problems that were there before. If nothing is worth reporting, say so.',
    '',
    `1. Read the diff with the GetWorkspaceDiff tool: first with \`stat\` for the list of files, then file by file. Without that tool, use \`git diff $(git merge-base HEAD ${target})\`.`,
    '2. Read the surrounding code where you need it to be sure.',
    '3. Post each problem once with the DiffComment tool, on the line it is about. Say briefly and plainly what goes wrong and when, quoting no more than three lines of code. If there is a clear fix to that one line, add it in a ```suggestion block: it replaces the line commented on, so keep its indentation.',
    '4. Finish by listing the findings here, the most serious first.',
    ...(wanted
      ? ['', 'The user’s code review preferences:', '', '<preferences>', wanted, '</preferences>']
      : []),
  ].join('\n')
}

/** One line for each checkout, with what it merges into. */
const checkoutList = (checkouts: NonNullable<ActionContext['checkouts']>) =>
  checkouts.map(
    ({ folder, targetBranch, remote }) =>
      `- \`${folder}/\`, merging into \`${remote ? `${remote}/` : ''}${targetBranch}\``,
  )

/** The actions that can be about every repository of a project's workspace at once. */
function projectPrompt(action: AgentAction, context: ActionContext): string | undefined {
  const { checkouts, branch, draft, title, body, preferences } = context
  if (!checkouts) return undefined
  const intro =
    'This workspace holds a git worktree for each repository of a project, each on the branch ' +
    `\`${branch}\`:`
  const head = [intro, ...checkoutList(checkouts), '']
  if (action === 'commitAndPush') {
    return [
      'Commit and push all changes, in every repository.',
      '',
      ...head,
      'In each folder with changes, run `git status`, commit everything that isn’t committed yet with a short message that says what changed, and push with `git push -u <remote> HEAD`. A repository without a remote has nothing to push to.',
    ].join('\n')
  }
  if (action === 'createPullRequest') {
    return [
      `Create ${draft ? 'draft ' : ''}pull requests for this work.`,
      '',
      ...head,
      'For each repository whose branch changes something compared with its target (`git diff <target>...`), and has a remote:',
      '1. Commit anything that isn’t committed yet and push the branch with `git push -u <remote> HEAD`.',
      `2. In its folder, run \`gh pr create --base <target branch>${draft ? ' --draft' : ''}\`, following the repository’s pull request template if it has one.`,
      'Then add to each description a line linking the others, with `gh pr edit`, and reply with all the URLs.',
      ...(title !== undefined
        ? [
            '',
            'Use this title and description:',
            '',
            '<title>',
            title,
            '</title>',
            '<description>',
            body ?? '',
            '</description>',
          ]
        : []),
    ].join('\n')
  }
  if (action === 'review') {
    const wanted = preferences?.trim()
    return [
      'Review the changes in this workspace. Don’t change any files.',
      '',
      ...head,
      'Look for problems these changes introduce that the author would want to fix, including ones between the repositories, such as one side of an interface changed and not the other. Report only what you can point to in the code and explain.',
      '',
      '1. Read the diff with the GetWorkspaceDiff tool: first with `stat` for the list of files, then file by file. Without that tool, run `git diff $(git merge-base HEAD <target>)` in each folder.',
      '2. Post each problem once with the DiffComment tool, on the line it is about, with the path starting at the repository’s folder.',
      '3. Finish by listing the findings here, the most serious first.',
      ...(wanted
        ? ['', 'The user’s code review preferences:', '', '<preferences>', wanted, '</preferences>']
        : []),
    ].join('\n')
  }
  return undefined
}

export function agentActionPrompt(action: AgentAction, context: ActionContext): string {
  return withInstructions(action, basePrompt(action, context), context.instructions)
}

/** The repository's own instructions, after the app's wording. The review has its own place for them. */
function withInstructions(action: AgentAction, prompt: string, instructions?: string): string {
  const wanted = instructions?.trim()
  if (!wanted || action === 'review') return prompt
  return [
    prompt,
    '',
    'The repository’s own instructions for this:',
    '',
    '<instructions>',
    wanted,
    '</instructions>',
  ].join('\n')
}

function basePrompt(action: AgentAction, context: ActionContext): string {
  const whole = projectPrompt(action, context)
  if (whole) return whole
  const prompt = actionPrompt(action, context)
  if (!context.folder) return prompt
  return [
    `This is about the repository in the \`${context.folder}/\` folder of the workspace: run git and gh there.`,
    '',
    prompt,
  ].join('\n')
}

function actionPrompt(action: AgentAction, context: ActionContext): string {
  switch (action) {
    case 'commitAndPush':
      return commitAndPushPrompt(context)
    case 'createPullRequest':
      return createPullRequestPrompt(context)
    case 'fixChecks':
      return fixChecksPrompt(context)
    case 'resolveConflicts':
      return resolveConflictsPrompt(context)
    case 'addressReview':
      return addressReviewPrompt(context)
    case 'review':
      return reviewPrompt(context)
  }
}

/** What an action sends with `text` as the repository's instructions, with example details. */
export function promptPreview(key: RepoPromptKey, project: boolean, text: string): string {
  const instructions = text.trim() || undefined
  if (key === 'general') {
    return [
      'Your first message in a chat, as typed.',
      '',
      ...(instructions ? ['<user-preferences>', instructions, '</user-preferences>'] : []),
    ].join('\n')
  }
  if (key === 'branchRename') return namingPrompt('Add a shopping cart', instructions)
  const context: ActionContext = {
    branch: 'add-cart',
    targetBranch: 'main',
    remote: 'origin',
    pullRequest: { number: 42, githubRepo: 'owner/name' },
    failedChecks: [{ name: 'test', url: 'https://github.com/owner/name/actions/runs/1' }],
    ...(project && {
      checkouts: [
        { folder: 'web', targetBranch: 'main', remote: 'origin' },
        { folder: 'api', targetBranch: 'main', remote: 'origin' },
      ],
    }),
    ...(key === 'review' ? { preferences: instructions } : { instructions }),
  }
  return agentActionPrompt(key, context)
}
