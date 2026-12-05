---
'@batonstand/desktop': patch
---

Long-running chats and terminals no longer lose their GitHub sign-in. Renewing the GitHub App's token ends the one before it, so git and `gh` now get the current token as they run instead of keeping the one they started with.
