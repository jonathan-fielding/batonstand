---
"@batonstand/desktop": minor
---

Change a workspace's target branch from the git header: a button beside the pull request controls shows the current target and opens a picker of the repository's branches. The Changes list, "Pull latest" and the next pull request use the new branch straight away; a pull request that's already open keeps its base on GitHub, and the dialog says so. It works for each repository of a project workspace.
