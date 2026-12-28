# @batonstand/jira

Jira for [Batonstand](https://github.com/jonathan-fielding/batonstand#readme), Cloud or Data Center: your board in the app, and tickets
for Claude to work on.

![A Jira board in Batonstand, with tickets in To Do, In Progress, In Review and Done](docs/images/default.png)

## Set up

1. In Batonstand, open **Settings → Find plugins**, enter `@batonstand/jira` and install it. Until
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
  - `read:sprint:jira-software`, `write:sprint:jira-software` (to put a new ticket in a sprint)
- **Without scopes:** **Create API token**. It can do whatever you can.

Your site's address ends in `.atlassian.net`. If you use a domain of your own, you can give
that instead: Jira's API stays at the `.atlassian.net` address, which the extension asks your
domain for.

### Jira Data Center

Make a personal access token (your profile → **Personal Access Tokens**). Give Jira's address,
including any path such as `/jira`, and leave the email empty.

### Other addresses

For any address that isn't Atlassian's, Batonstand asks you before the extension may connect to
it. Take that back under **Settings → Installed plugins**. It must be https (or on this Mac).

## What it does

- **Board.** Your board's columns and tickets, read again each minute while it's open. A Scrum
  board shows its active sprints. Drag a card, or use its menu, to move the ticket where your
  workflow allows. Switch between the boards you've added with the **Board** menu above it.
- **Tickets in the app.** Click a card to read the ticket without leaving Batonstand: its
  description, acceptance criteria, subtasks, latest comments and facts. Change its column, or
  **Assign to Claude**, from there.
- **Swimlanes.** Group the tickets into rows by **epic**, **priority** or **assignee** with the
  **Swimlanes** menu, as in Jira. Tickets without one go in the last row, and a row folds away
  when you click its name. Each board remembers its own choice. Priorities are ordered as Jira
  numbers them, highest first.
  - **Epics** name their rows instead of being cards. One on the board with no tickets has an
    empty row.
  - **New ticket**, beside an epic's name: tell Claude what you need. It drafts the ticket,
    you're asked for anything the ticket's type requires that you didn't say (and whatever else
    Claude needs to know), and you get a preview to edit. The ticket is created under the epic
    only when you confirm it. On a board with sprints, **Add to** chooses a running sprint or
    the backlog. A type that requires something that can't be filled in here, such as a person,
    isn't offered, and a field that takes several choices takes one.
- **Filters.** Narrow the board with the menus above it; each board remembers its own.
  - **Assignee:** anyone, me, unassigned, or one of the people on the board.
  - **Type:** one type of ticket, such as bugs.
- **Assign to Claude** (a card's menu): the New change dialog opens filled from the ticket. Edit
  the goal, tick the repositories (a workspace in each, on one branch name) and choose a new change
  or one that exists. A ticket is offered the change it was assigned to before; under **Changes
  for tickets** in the options, `epic` offers its epic's change instead, and `ask` offers none to
  begin with. Every workspace's Claude gets the ticket (description, acceptance criteria, subtasks
  and latest comments) as a file to read, and the ticket is linked to the change. Claude plans
  first, and waits for your approval (Settings → Plugin options → **Plan first for extensions**).
  Needs Batonstand 1.6 or later.
- **The ticket follows its change.** It's moved to the board's “In Progress” column and told which
  change and workspaces work on it. When every workspace of the change has opened its pull request
  it's moved to “In Review”, and when all are merged, to the last column (“Done”). If a workspace
  joins the change later, it goes back to “In Progress”. Batonstand has to be running to hear of
  pull requests. A ticket moves by the settings of the board it was assigned from.
- **Board settings.** The **Board settings** button beside Refresh sets, for each board, the column
  a ticket moves to when work starts, when its pull request is opened and when it's merged (or
  none), picked from the board's own columns. It also holds **Hide from a column**: leave out
  tickets that have been in a column (the last, by default) for more than a number of days. The
  time starts again when a ticket changes status, even within the same column. Jira does this
  filtering, so hidden tickets don't count towards the 1000 read from a board.
  **Fields on cards** and **Fields in a ticket** take the names (or ids, such as
  `customfield_10016`) of any fields your Jira has, separated by commas, up to ten for each. Their
  values show as badges on each card (“Story Points: 5”) and as facts, or sections for long text,
  when a ticket is opened. Tickets where a field is empty don't show it. If two fields share a
  name, use the id. A token with scopes needs `read:field:jira` to look fields up.
- **Mentions.** Type `#` to find a ticket, or just its key (`AB-123`): Claude gets the ticket
  as a file.
- **Tools for Claude.** In any chat, Claude can read a ticket (`jira_get_issue`) and comment on
  one (`jira_add_comment`). It asks you before every comment, showing you the words. Once it
  has used either, it also asks before fetching a web page while planning in that chat.

Turn Jira off for one repository in the repository's settings, under **Extensions**.

Under **Settings → Installed plugins → Options** you can turn off moving or commenting, and name your workflow's
statuses.

## What leaves your Mac

Only requests to your own Jira, with your token: your `*.atlassian.net` site, `api.atlassian.com`
for a token with scopes, or the address you allowed. (A domain of your own that turns out to be
Jira Cloud is only asked, without the token, where the site is.) The requests are: reading
boards and tickets; searching for what you type after `#`; looking up each word of your messages that
looks like a ticket's key; reading the tickets Claude asks for, and posting the comments you
let it; creating the tickets you confirm under **New ticket**, after reading what their types require,
and putting them in the sprint you choose; and, unless turned off, moving tickets and commenting on them (the comments name the
workspace and branch, and link the pull request). The token is kept encrypted with your
Keychain.

**New ticket** also sends what you type and answer, the epic's name, and the project's ticket
types with their required fields and those fields' choices to Claude, with your Claude account.

A ticket's words are written by whoever can edit it. Read what Claude plans before you approve
it. While planning in a chat the extension started, Claude asks before fetching a web page.

## Not yet

A tab showing a workspace's ticket.
