# @batonstand/github-projects

GitHub Projects for [Batonstand](https://github.com/jonathan-fielding/batonstand#readme): your
project's board in the app, and issues for Claude to work on.

![A GitHub project’s board in Batonstand, with a column for each status](docs/images/default.png)

## Set up

1. In Batonstand, open **Settings → Find plugins**, enter `@batonstand/github-projects` and install
   it. Until it's published, build it (`pnpm --filter @batonstand/github-projects build`) and use
   **Load from folder** on this folder.
2. Sign Batonstand in to GitHub under **Settings → GitHub**, if it isn't already. With the
   GitHub CLI or a token, GitHub Projects uses that sign-in and there's nothing more to give.
   With Batonstand's GitHub App, it asks for a token of its own (see below for why).
3. Click **GitHub Projects** in the sidebar, or run **GitHub Projects: Connect** (⌘K), and choose
   a project.
4. To show other projects, choose **Add a project…** from the **Project** menu above the board,
   or run **GitHub Projects: Add a project**. A project that isn't listed, such as another
   organisation's, can be added by its address. **GitHub Projects: Remove a project** takes one
   away.

### Signing in, and why it may need a token

GitHub Projects asks GitHub through the app, as the app is signed in under **Settings → GitHub**;
it never sees the sign-in. What that reaches depends on how the app signs in:

- **The GitHub CLI** (`gh`): whatever your account can, once `gh` has the `project` scope. Add it
  with `gh auth refresh -s project`.
- **A token**: whatever the token can (see below).
- **Batonstand's GitHub App**: GitHub limits what any GitHub App can see. It can't see projects
  owned by a personal account at all, and sees an organisation's projects only where the App is
  installed with the organisation **Projects** permission. This is GitHub's limit, not
  Batonstand's. So when Batonstand signs in this way, GitHub Projects explains this and asks for
  a token of its own. You can leave it empty to use only organisations' projects.

GitHub Projects also asks for a token when the App's sign-in turns out not to reach a project,
and **Use a token of its own…** in the project list asks for one at any time. **GitHub Projects:
Disconnect** forgets it.

The dialog links to
<https://github.com/settings/tokens/new?scopes=project,repo,read:org&description=Batonstand%20GitHub%20Projects>,
which makes a classic token with the scopes it needs ticked. A token is either:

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
  Switch between the projects you've added with the **Project** menu above it. To make the
  columns of another single select field, choose **Make columns of another field…** from the
  **Project** menu.
- **Issues in the app.** Click a card to read the issue, pull request or draft without leaving
  Batonstand: its description, sub-issues, latest comments and facts. Change its column, or
  **Assign to Claude**, from there.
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
- **Assign to Claude** (a card's menu, for an issue or a draft): the New change dialog opens
  filled from the issue, with the issue's own repository ticked if Batonstand has it. Edit the
  goal, tick more repositories and choose a new change or one that exists; an issue is offered
  the change it was assigned to before. Every workspace's Claude gets the issue (description,
  sub-issues and latest comments) as a file to read, and is asked to write “Closes owner/name#123”
  in its pull request if its repository is the issue's, and “Part of owner/name#123” in any other,
  so only the right pull request closes it. Claude plans first, and waits for your approval
  (Settings → Plugins → **Plan first for extensions**). Needs Batonstand 1.6 or later.
- **The item follows its change.** Its status changes when work starts, when every workspace of
  the change has opened its pull request, and when all are merged, to statuses of the project's
  own; a workspace joining later puts it back to the first. The first time you assign one of a
  project's items, you choose which (or to leave it where it is) from that project's statuses,
  guessed from their names: “In progress”, “In review” and “Done”, say. Each project keeps its
  own choice; change it with **Statuses items move to…** in the **Project** menu, or
  **GitHub Projects: Choose where items move**. The issue is told which change and workspaces
  work on it. Batonstand has to be running to hear of pull requests.
- **Mentions.** Type `#` to find an issue or pull request in the repositories of your projects'
  owners, or write one as `owner/name#123`: Claude gets it as a file.
- **Tools for Claude.** In any chat, Claude can read an issue or pull request
  (`github_get_issue`) and comment on one (`github_add_comment`). It asks you before every
  comment, showing you the words.

Turn GitHub Projects off for one repository in the repository's settings, under **Extensions**.

Under **Settings → Installed plugins → Options** you can turn off moving items or commenting.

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
