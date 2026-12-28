---
"@batonstand/jira": minor
---

Assigning a ticket to Claude now opens the New change dialog filled from the ticket, so it can start in several repositories at once or join a change that exists. A ticket moves with its change: In review once every pull request is open, Done once they are merged, and back to In progress if another workspace joins. A new setting chooses whether each ticket gets its own change, tickets of one epic share one, or you are asked each time. Needs Batonstand 1.6 or later.
