---
"@batonstand/extension-api": minor
"@batonstand/desktop": minor
---

Extension API 1.6: extensions with the `changes` permission can list, create and read changes, add workspaces to them, set their shared notes and link references. Workspace, session and pull request events carry `changeId`, and new `change.*` events say when a change is created, gains or loses a workspace, moves on, reaches pull requests that are open, passing or merged, or is archived.
