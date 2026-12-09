---
'@batonstand/desktop': minor
---

GitHub Copilot is now available as a second agent. Pick it under **Settings → Chat → Agent for new chats**; each chat keeps the agent it started with. It uses the Copilot CLI you already have (run `gh copilot` once to download it, then `copilot login`), and gets Batonstand's tools and your MCP servers. It asks before commands and edits when tool approvals are on, and is stopped from editing outside the workspace. Plan mode and rewind aren't available in Copilot chats yet. To use your own model provider, set the `COPILOT_PROVIDER_*` variables in Settings → Environment.
