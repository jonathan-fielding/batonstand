# @batonstand/github-projects

## 1.1.2

### Patch Changes

- [#140](https://github.com/jonathan-fielding/batonstand/pull/140) [`9785462`](https://github.com/jonathan-fielding/batonstand/commit/97854625ab47ff50e089d26baf19392469fb184b) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Show the issue number first on board cards, so it stays visible when the repository name is long.

## 1.1.1

### Patch Changes

- [#88](https://github.com/jonathan-fielding/batonstand/pull/88) [`7b9622c`](https://github.com/jonathan-fielding/batonstand/commit/7b9622cd3dfd3874cdd7fb08ca1d33ae63f55c33) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Includes a screenshot, at `docs/images/default.png`, and shows it in the README.

## 1.1.0

### Minor Changes

- [#84](https://github.com/jonathan-fielding/batonstand/pull/84) [`2067492`](https://github.com/jonathan-fielding/batonstand/commit/2067492e993a8519b89decc6e05341504d9674b8) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Clicking a card on a plugin's board shows what it holds in a large window, with a menu to change its column and buttons for the board's actions, such as Assign to Claude. Jira tickets and GitHub Projects issues are read there without going to Jira or GitHub. Board providers give it with the new `getCardDetails`; the plugin API is now 1.5.0.

### Patch Changes

- [#83](https://github.com/jonathan-fielding/batonstand/pull/83) [`4eb80ec`](https://github.com/jonathan-fielding/batonstand/commit/4eb80eceb7ded394b45cc7ca5a6a8b860f071cc5) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - GitHub Projects no longer says Batonstand isn't signed in to GitHub when it is: asking for the app's sign-in now checks it with GitHub first, rather than reading a status nothing had checked yet. Its sign-in dialog also explains which projects each kind of sign-in sees.
