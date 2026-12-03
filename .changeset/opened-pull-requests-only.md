---
"@batonstand/desktop": patch
---

Workspaces no longer link pull requests the agent only read about, such as ones mentioned in a changelog, `git log` or `gh pr view`. The agent's links are now the ones it opens with `gh pr create` or a `create_pull_request` tool, or adds on purpose. Wrong links made before stay until you remove them with the × on their badge.
