import {
  Bell,
  Bot,
  Braces,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  Keyboard,
  MessageSquare,
  PackageSearch,
  Palette,
  Plug,
  Puzzle,
  RefreshCw,
  Settings2,
  Shapes,
  SlidersHorizontal,
} from 'lucide-react'

/** Settings pages, by group. Only what exists so far. */
export const GROUPS = [
  {
    title: 'General',
    pages: [
      {
        id: 'chat',
        icon: MessageSquare,
        title: 'Chat',
        description: 'What new chats start with, and how messages reach the agent.',
        keywords:
          'model effort default new chats follow-up behavior queue steer send expand collapse tool calls caffeinate keep awake sleep',
      },
      {
        id: 'notifications',
        icon: Bell,
        title: 'Notifications',
        description: 'How you hear that a chat has finished or needs you.',
        keywords: 'agent notifications completion sound alert',
      },
      {
        id: 'appearance',
        icon: Palette,
        title: 'Appearance',
        description: 'The sidebar’s grouping, and the app’s colours, in code and the terminal too.',
        keywords:
          'sidebar group by repository status change ungrouped theme light dark system colours colors catppuccin gruvbox nord tokyo night',
      },
      {
        id: 'git',
        icon: GitBranch,
        title: 'Git',
        description: 'The branches of your workspaces.',
        keywords: 'branch name prefix rename delete on archive merge',
      },
      {
        id: 'shortcuts',
        icon: Keyboard,
        title: 'Keyboard shortcuts',
        description: 'The keys for what you do most. Click one to change it.',
        keywords: 'keys bindings hotkeys',
      },
      {
        id: 'updates',
        icon: RefreshCw,
        title: 'Updates',
        description: 'New versions of Batonstand, from its releases on GitHub.',
        keywords: 'update upgrade version release beta channel download check skip',
      },
    ],
  },
  {
    title: 'Plugins',
    pages: [
      {
        id: 'plugins-find',
        icon: PackageSearch,
        title: 'Find plugins',
        description: 'Themes and extensions from npm. A package is checked before it’s installed.',
        keywords: 'plugins themes extensions npm install packages gallery search browse folder',
      },
      {
        id: 'plugins-installed',
        icon: Puzzle,
        title: 'Installed plugins',
        description: 'What you’ve installed, its settings and its updates.',
        keywords: 'plugins themes extensions updates upgrade remove disable permissions settings',
      },
      {
        id: 'plugins-options',
        icon: Settings2,
        title: 'Plugin options',
        description: 'How plugins are installed and run.',
        keywords: 'extensions disable plan registry mirror provenance npm',
      },
    ],
  },
  {
    title: 'Connections',
    pages: [
      {
        id: 'github',
        icon: GitPullRequest,
        title: 'GitHub',
        description: 'Your GitHub account, for pushing branches, pull requests and checks.',
        keywords: 'account sign in access token app repositories',
      },
    ],
  },
  {
    title: 'Agents & environment',
    pages: [
      {
        id: 'claude-code',
        icon: Bot,
        title: 'Claude Code',
        description: 'How Claude Code runs in your workspaces.',
        keywords:
          'sign in tool approvals api key review comments edit workspaces review model preferences',
      },
      {
        id: 'copilot',
        icon: Bot,
        title: 'GitHub Copilot',
        description: 'Whether the Copilot CLI is found, and which of its models you can pick.',
        keywords:
          'copilot github cli install sign in login models model picker agent gh copilot status',
      },
      {
        id: 'environment',
        icon: Braces,
        title: 'Environment',
        description:
          'Variables passed to agents, terminals and scripts in every repository. They reach chats, terminals and scripts started after you save.',
        keywords: 'environment variables env vars api key path token',
      },
      {
        id: 'mcp',
        icon: Plug,
        title: 'MCP servers',
        description:
          'Tools from servers you choose, for your agents. Changes apply to chats started afterwards.',
        keywords: 'mcp tools connect oauth token headers integrations',
      },
      {
        id: 'artifacts',
        icon: Shapes,
        title: 'Artifacts',
        description: 'The pages agents publish, and the templates they can make them from.',
        keywords: 'enable artifacts tab published templates import export diagram slides',
      },
    ],
  },
  {
    title: 'Repositories & advanced',
    pages: [
      {
        id: 'repositories',
        icon: FolderGit2,
        title: 'Repositories',
        description:
          'Each repository’s scripts, preview addresses, variables and branch, on its own page.',
        keywords:
          'setup script archive script run script actions preview urls copy files default branch spotlight environment per repository',
      },
      {
        id: 'advanced',
        icon: SlidersHorizontal,
        title: 'Advanced',
        description: 'Where Claude Code is run from, and how much history a terminal keeps.',
        keywords: 'claude executable path binary location cli terminal scrollback history lines',
      },
    ],
  },
] as const

type Page = (typeof GROUPS)[number]['pages'][number]

export type PageId = Page['id']

export const PAGES: readonly Page[] = GROUPS.flatMap((group): readonly Page[] => group.pages)
