---
'@batonstand/jira': minor
---

In the Epics swimlanes, epics name their rows instead of also being cards, and one without tickets has an empty row. Each row has a **New ticket** button: tell Claude what you need, answer what the ticket's type requires, check the preview, and it's created under that epic, in a running sprint or the backlog. This needs the new permission to ask Claude, and a Jira token with scopes needs `read:sprint:jira-software` and `write:sprint:jira-software` for sprints.
