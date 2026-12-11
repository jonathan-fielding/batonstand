---
'@batonstand/desktop': patch
---

Ask less in plan mode: more read-only shell commands (`find`, `rg`, `jq`, `gh pr view`, `pnpm why`, more git reads) run without asking, quoted text such as `grep -E "a(b|c)"` no longer trips the check, and commands your own Claude Code `Bash(...)` allow rules cover are let through.
