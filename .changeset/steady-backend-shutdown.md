---
"@batonstand/desktop": patch
---

Long chats are quicker to send to and finish turns in, as the backend reads less of their history each time. When the app quits, Claude Code is always stopped and the database closed, even if an earlier step fails, and one stray error no longer restarts the backend in the middle of a turn.
