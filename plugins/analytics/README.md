# Usage, for Batonstand

A page showing how you use Batonstand: chats and messages, how long turns take, the tools agents
use and what you allow, errors, when you work, which parts of the app you use, and how you use changes: how many you start and how big they
are, how long until all their pull requests are open and merged, and what share of turns happen
in them.

![The Usage page, showing turns each day, when messages are sent and the tools used](docs/images/default.png)

## Everything stays on your Mac

- It asks for no network access, and its page can't reach the network.
- It hears counts and timings only: never your messages, the agent's replies, code, commands,
  file names, paths, branches, repository names or the titles of changes. A chat, and a change, is
  told apart by a code that means something only on your Mac.
- Tools of your own MCP servers are counted as “mcp”. A server's name is included only if you
  choose “Show server name” for it in Settings → MCP servers.
- What it records is in its own database, which is deleted when you remove it.

Recording starts when you install it. **Pause** and **Delete all** are on the page, and in the
command palette. Each event is kept for 30 days (a setting) and daily totals for a year.

Like any plugin, its code runs on your Mac with your account's access. The rules above are what
the app enforces on what it's given, and what its source does.
