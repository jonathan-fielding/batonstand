# @batonstand/jira

Jira for [Batonstand](https://github.com/jonathan-fielding/batonstand#readme), Cloud or Data Center: your board in the app, and tickets
for Claude to work on.

## Set up

1. In Batonstand, open **Settings → Plugins**, enter `@batonstand/jira` and install it. Until
   it's published, build it (`pnpm --filter @batonstand/jira build`) and use **Load from
   folder** on this folder.
2. Make a token (below).
3. Click **Jira** in the sidebar, or run **Jira: Connect** (⌘K). Give Jira's address and the
   token, with your email for Cloud, then choose a board.
4. To show other boards, choose **Add a board…** from the **Board** menu above the board, or
   run **Jira: Add a board**. **Jira: Remove a board** takes one away.

### Jira Cloud

At <https://id.atlassian.com/manage-profile/security/api-tokens>, make a token either way.
Atlassian ends tokens after a year at most.

- **With scopes** (it can then do less): **Create API token with scopes**, choose Jira, and
  select:
  - `read:jira-user`, `read:jira-work`
  - `write:jira-work` (to move tickets and comment on them)
  - `read:board-scope:jira-software`, `read:board-scope.admin:jira-software`,
    `read:project:jira`, `read:issue-details:jira`
- **Without scopes:** **Create API token**. It can do whatever you can.

Your site's address ends in `.atlassian.net`. If you use a domain of your own, you can give
that instead: Jira's API stays at the `.atlassian.net` address, which the extension asks your
domain for.

### Jira Data Center

Make a personal access token (your profile → **Personal Access Tokens**). Give Jira's address,
including any path such as `/jira`, and leave the email empty.

### Other addresses

For any address that isn't Atlassian's, Batonstand asks you before the extension may connect to
it. Take that back under **Settings → Plugins**. It must be https (or on this Mac).

## What it does

- **Board.** Your board's columns and tickets, read again each minute while it's open. A Scrum
  board shows its active sprints. Drag a card, or use its menu, to move the ticket where your
  workflow allows. Switch between the boards you've added with the **Board** menu above it.
- **Swimlanes.** Group the tickets into rows by **epic**, **priority** or **assignee** with the
  **Swimlanes** menu, as in Jira. Tickets without one go in the last row, and a row folds away
  when you click its name. Each board remembers its own choice. Priorities are ordered as Jira
  numbers them, highest first.
- **Filters.** Narrow the board with the menus above it; each board remembers its own.
  - **Assignee:** anyone, me, unassigned, or one of the people on the board.
  - **Type:** one type of ticket, such as bugs.
  - **Hide from Done:** leave out tickets that have been in the last column for more than a day,
    3 days, 1, 2 or 4 weeks. **Another column or time…** picks any column and number of days.
    The time starts again when a ticket changes status, even within the same column. Jira does
    this filtering, so hidden tickets don't count towards the 1000 read from a board.
- **Assign to Claude** (a card's menu): choose the repository and base branch, and edit the
  first message. A workspace named after the ticket starts on a branch `jira/KEY-summary`, with
  the ticket (description, acceptance criteria, subtasks and latest comments) as a file Claude
  reads. Claude plans first, and waits for your approval (Settings → Plugins → **Plan first
  for extensions**).
- **The ticket follows.** It's moved to “In Progress” and told of the workspace and branch; when
  the workspace's pull request is opened it's moved to “In Review” and given the link, and when
  it's merged, to “Done”. Batonstand has to be running to hear of pull requests.
- **Mentions.** Type `#` to find a ticket, or just its key (`AB-123`): Claude gets the ticket
  as a file.
- **Tools for Claude.** In any chat, Claude can read a ticket (`jira_get_issue`) and comment on
  one (`jira_add_comment`). It asks you before every comment, showing you the words. Once it
  has used either, it also asks before fetching a web page while planning in that chat.

Turn Jira off for one repository in the repository's settings, under **Extensions**.

Under **Settings → Plugins** you can turn off moving or commenting, and name your workflow's
statuses.

## What leaves your Mac

Only requests to your own Jira, with your token: your `*.atlassian.net` site, `api.atlassian.com`
for a token with scopes, or the address you allowed. (A domain of your own that turns out to be
Jira Cloud is only asked, without the token, where the site is.) The requests are: reading
boards and tickets; searching for what you type after `#`; looking up each word of your messages that
looks like a ticket's key; reading the tickets Claude asks for, and posting the comments you
let it; and, unless turned off, moving tickets and commenting on them (the comments name the
workspace and branch, and link the pull request). The token is kept encrypted with your
Keychain.

A ticket's words are written by whoever can edit it. Read what Claude plans before you approve
it. While planning in a chat the extension started, Claude asks before fetching a web page.

## Not yet

A tab showing a workspace's ticket.
