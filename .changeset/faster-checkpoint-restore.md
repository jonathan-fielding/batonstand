---
"@batonstand/desktop": patch
---

Restoring a large checkpoint is faster: the checks for files in the way now run several at a time, and each parent folder is checked once.
