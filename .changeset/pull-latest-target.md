---
"@batonstand/desktop": minor
---

Pull the latest target branch into a workspace in one step: a "Pull latest" button in the git header when the branch is behind its target, File → Pull Latest from Target (⇧⌘U) and the command palette. It fetches and rebases or merges as `pull.rebase` says, refuses while a rebase or merge is in progress, and on conflicts leaves them in place and offers Resolve conflicts. It works for each repository of a project workspace.
