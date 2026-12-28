# @batonstand/jira

## 1.7.0

### Minor Changes

- [#168](https://github.com/jonathan-fielding/batonstand/pull/168) [`9013859`](https://github.com/jonathan-fielding/batonstand/commit/9013859e38932c9530ba94c87c55a2ccaed94cef) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Assigning a ticket to Claude now opens the New change dialog filled from the ticket, so it can start in several repositories at once or join a change that exists. A ticket moves with its change: In review once every pull request is open, Done once they are merged, and back to In progress if another workspace joins. A new setting chooses whether each ticket gets its own change, tickets of one epic share one, or you are asked each time. Needs Batonstand 1.6 or later.

### Patch Changes

- [#168](https://github.com/jonathan-fielding/batonstand/pull/168) [`9013859`](https://github.com/jonathan-fielding/batonstand/commit/9013859e38932c9530ba94c87c55a2ccaed94cef) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Tickets and issues assigned to Claude before changes (one workspace each) now move onto the change that workspace is in, once, when the extension starts, so they keep moving with it. The path for apps without changes is gone, as both need Batonstand 1.6, and with it the permissions to create workspaces and to hear a single pull request.

## 1.6.1

### Patch Changes

- [#164](https://github.com/jonathan-fielding/batonstand/pull/164) [`6727b9f`](https://github.com/jonathan-fielding/batonstand/commit/6727b9f55a517706e1b640a95651adf852714398) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Suggest Jira fields as you type their name in "Board settings": after three letters, pick a match to fill it in.

## 1.6.0

### Minor Changes

- [#159](https://github.com/jonathan-fielding/batonstand/pull/159) [`3cbcc81`](https://github.com/jonathan-fielding/batonstand/commit/3cbcc81f65f59b444329b010f3352f4f139187ba) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Show any of your Jira's fields, including custom ones such as Story Points or Team, on a board's cards and in a ticket when it's opened. Name them in each board's "Board settings". A token with scopes now also needs `read:field:jira`.

- [#160](https://github.com/jonathan-fielding/batonstand/pull/160) [`d6ea89a`](https://github.com/jonathan-fielding/batonstand/commit/d6ea89aebd3e19cd11f80e56e511d08b6cbb05cd) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - A new ticket asks for a required person, such as the assignee, instead of failing. The dialog lists people the project can give it to, and a search box finds others as you type. What Jira says of a project's fields and people is kept for 30 minutes. Extensions can make a dialog's select searchable with `search`.

## 1.5.0

### Minor Changes

- [#156](https://github.com/jonathan-fielding/batonstand/pull/156) [`f09a724`](https://github.com/jonathan-fielding/batonstand/commit/f09a7246b05e9a74dc73a5e391564dd4f6a10134) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Each board has its own settings, from the "Board settings" button beside Refresh: the column a ticket moves to when work starts, when its pull request is opened and when it's merged, chosen from the board's columns instead of typed, and the "Hide from Done" rule, moved from the menus above the board. Until a board is set, tickets move to its In Progress and In Review columns and its last column. The status settings in Settings → Plugin options are gone; a ticket moves by the settings of the board it was assigned from.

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
