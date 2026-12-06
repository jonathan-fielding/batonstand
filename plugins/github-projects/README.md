# @batonstand/github-projects

GitHub Projects for [Batonstand](https://github.com/jonathan-fielding/batonstand#readme): your
project's board in the app, and issues for Claude to work on.

## Set up

1. In Batonstand, open **Settings → Plugins**, enter `@batonstand/github-projects` and install
   it. Until it's published, build it (`pnpm --filter @batonstand/github-projects build`) and use
   **Load from folder** on this folder.
2. Sign Batonstand in to GitHub under **Settings → GitHub**, if it isn't already. GitHub Projects
   uses that sign-in: there's no token to copy.
3. Click **GitHub Projects** in the sidebar, or run **GitHub Projects: Connect** (⌘K), and choose
   a project.
4. To show other projects, choose **Add a project…** from the **Project** menu above the board,
   or run **GitHub Projects: Add a project**. A project that isn't listed, such as another
   organisation's, can be added by its address. **GitHub Projects: Remove a project** takes one
   away.

### Signing in

GitHub Projects asks GitHub through the app, as the app is signed in under **Settings → GitHub**;
it never sees the sign-in. What it can reach depends on how the app signs in:

- **The GitHub CLI** (`gh`): whatever your account can, once `gh` has the `project` scope. Add it
  with `gh auth refresh -s project`.
- **A token**: whatever the token can (see below).
- **Batonstand's GitHub App**: only what the App is installed on and allowed to do. It needs the
  organisation **Projects** permission to reach an organisation's projects, and may not reach
  projects owned by a personal account at all.

When the app's sign-in can't see your projects, GitHub Projects offers to use a token of its own
instead (also **Use a token of its own…** in the project list). **GitHub Projects: Disconnect**
forgets it, and goes back to the app's sign-in next time.

A token, made at <https://github.com/settings/tokens>, is either:

- **Classic:** the scopes `project`, `repo` and `read:org`. `read:project` is enough to only look,
  but not to move items.
- **Fine-grained:** for the owner of the project, **Projects** (read and write) under
  organisation or account permissions; for its repositories, **Issues** (read and write) and
  **Pull requests** (read). An organisation may have to approve the token. If projects of your
  own account aren't listed, use a classic token: fine-grained ones may not reach them.

## What it does

- **Board.** A column for each choice of the project's **Status** field, and **No Status** for
  items without one, read again each minute while it's open. Drag a card, or use its menu, to
  change its status. Issues, pull requests and draft issues are shown; archived items aren't.
  Switch between the projects you've added with the **Project** menu above it. A project with
  more than one single select field has a **Columns** menu, to make the columns of another.
- **Swimlanes.** Group the cards into rows by **assignee**, **repository**, **milestone**, or any
  of the project's single select or iteration fields, such as Priority or Sprint. Items without
  one go in the last row. Each project remembers its own choice.
- **New issue**, beside each swimlane's name, or **New issue…** in the **Project** menu: tell
  Claude what you need and choose the repository, or a draft in the project only. Claude drafts
  the title, a Markdown description with acceptance criteria, and labels from the repository's
  own; it may ask up to three questions. You edit a preview, with the status it starts in, and
  it's created only when you confirm. It's added to the project, in the lane it came from: that
  lane's repository, milestone, assignee, or field value such as a priority or sprint. Also
  **GitHub Projects: New issue** (⌘K).
- **Filters.** Narrow the board with the menus above it; each project remembers its own.
  - **Assignee:** anyone, me, unassigned, or one of the people on the board.
  - **Kind:** issues, pull requests or drafts.
  - **Hide closed:** leave out issues and pull requests closed more than a day, 3 days, 1, 2 or
    4 weeks ago, or all closed ones.
- **Assign to Claude** (a card's menu, for an issue or a draft): choose the repository (the
  issue's own, if Batonstand has it) and base branch, and edit the first message. A workspace
  starts on a branch `issue/123-title`, with the issue (description, sub-issues and latest
  comments) as a file Claude reads. Claude is asked to write “Closes owner/name#123” in its pull
  request, so GitHub links the two. Claude plans first, and waits for your approval (Settings →
  Plugins → **Plan first for extensions**).
- **The item follows.** Its status changes when work starts, when the workspace's pull request is
  opened, and when it's merged, to statuses of the project's own. The first time you assign one
  of a project's items, you choose which (or to leave it where it is) from that project's
  statuses, guessed from their names: “In progress”, “In review” and “Done”, say. Each project
  keeps its own choice; change it with **Statuses items move to…** in the **Project** menu, or
  **GitHub Projects: Choose where items move**. The issue is told of the workspace and branch,
  and given the pull request's link. Batonstand has to be running to hear of pull requests.
- **Mentions.** Type `#` to find an issue or pull request in the repositories of your projects'
  owners, or write one as `owner/name#123`: Claude gets it as a file.
- **Tools for Claude.** In any chat, Claude can read an issue or pull request
  (`github_get_issue`) and comment on one (`github_add_comment`). It asks you before every
  comment, showing you the words.

Turn GitHub Projects off for one repository in the repository's settings, under **Extensions**.

Under **Settings → Plugins** you can turn off moving items or commenting.

## What leaves your Mac

Only requests to `api.github.com`, made by the app with its GitHub sign-in, or with the token
you gave GitHub Projects: reading your projects, their fields and
items; searching for what you type after `#` among your projects' owners' issues; reading each
issue written as `owner/name#123` in your messages, and those Claude asks for; posting the
comments you let it; creating the issues you confirm under **New issue**, and adding them to the
project; and, unless turned off, changing items' status and commenting on issues
(the comments name the workspace and branch, and link the pull request). A token of its own is
kept encrypted with your Keychain.

**New issue** also sends what you type and answer, the repository's and project's names, the
lane's name and the repository's labels to Claude, with your Claude account.

An issue's words are written by whoever can edit it. Read what Claude plans before you approve
it.

## Not yet

GitHub Enterprise Server, issue types and fields when creating an issue, and column limits.
