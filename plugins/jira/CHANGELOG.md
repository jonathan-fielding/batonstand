# @batonstand/jira

## 1.4.1

### Patch Changes

- [#88](https://github.com/jonathan-fielding/batonstand/pull/88) [`7b9622c`](https://github.com/jonathan-fielding/batonstand/commit/7b9622cd3dfd3874cdd7fb08ca1d33ae63f55c33) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Includes a screenshot, at `docs/images/default.png`, and shows it in the README.

## 1.4.0

### Minor Changes

- [#84](https://github.com/jonathan-fielding/batonstand/pull/84) [`2067492`](https://github.com/jonathan-fielding/batonstand/commit/2067492e993a8519b89decc6e05341504d9674b8) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Clicking a card on a plugin's board shows what it holds in a large window, with a menu to change its column and buttons for the board's actions, such as Assign to Claude. Jira tickets and GitHub Projects issues are read there without going to Jira or GitHub. Board providers give it with the new `getCardDetails`; the plugin API is now 1.5.0.

## 1.3.0

### Minor Changes

- [#55](https://github.com/jonathan-fielding/batonstand/pull/55) [`c0a8196`](https://github.com/jonathan-fielding/batonstand/commit/c0a819674305a0b3839af6fff7d30af339ead470) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - In the Epics swimlanes, epics name their rows instead of also being cards, and one without tickets has an empty row. Each row has a **New ticket** button: tell Claude what you need, answer what the ticket's type requires, check the preview, and it's created under that epic, in a running sprint or the backlog. This needs the new permission to ask Claude, and a Jira token with scopes needs `read:sprint:jira-software` and `write:sprint:jira-software` for sprints.

## 1.2.1

### Patch Changes

- [#53](https://github.com/jonathan-fielding/batonstand/pull/53) [`6dbc2c1`](https://github.com/jonathan-fielding/batonstand/commit/6dbc2c10f2647b630720269007a998fc0b3ab65a) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Published again through npm’s trusted publishing, so each package is linked to the workflow that builds it.

## 1.2.0

### Minor Changes

- [#50](https://github.com/jonathan-fielding/batonstand/pull/50) [`476b2f1`](https://github.com/jonathan-fielding/batonstand/commit/476b2f1be35def5d523806f523f04835b164e7a1) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Filter the Jira board by assignee or ticket type, and hide tickets that have been in Done, or another column, for longer than you choose. Each board remembers its filters.

## 1.1.0

### Minor Changes

- [#48](https://github.com/jonathan-fielding/batonstand/pull/48) [`a87db45`](https://github.com/jonathan-fielding/batonstand/commit/a87db453947b842acc5c7a8697c4c396c8b6337f) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Add more than one Jira board and switch between them above the board. Group tickets into swimlanes by epic, priority or assignee, remembered for each board. “Jira: Choose a board” is now “Jira: Add a board”, and “Jira: Remove a board” takes one away.
