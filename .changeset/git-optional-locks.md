---
"@batonstand/desktop": patch
---

`git add` and `git commit` in a workspace no longer fail now and then with "index.lock: File exists" while Batonstand is open. Batonstand's own git status checks no longer lock or rewrite the index, which also stops each check from setting off another refresh of the diff.
