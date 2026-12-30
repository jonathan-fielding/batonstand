---
'@batonstand/desktop': minor
---

A change can now read other repositories for context without changing them. Mark a repository "Read only" when starting a change, add one later with "Read it for context", or type `@` and a repository's name in the first prompt of a new workspace. Batonstand keeps a separate copy of each at the latest commit (or the branch or tag you pick), every agent in the change can read it, and edits there are refused.
