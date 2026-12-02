---
'@batonstand/desktop': patch
---

Updates install again. Checking a downloaded version failed with "directory not empty", because the app in it couldn't be deleted afterwards, and every later try failed the same way without saying so. The leftover is now cleared, and a failed update shows again when you try once more.
