import type { OpenApp } from '@batonstand/protocol'

/** The apps that can be offered, when they're installed. */
export interface KnownApp extends OpenApp {
  /** The names its bundle goes by, without `.app`. */
  bundles: readonly string[]
  /**
   * For a terminal that ignores a folder it's merely handed: the arguments that start it
   * there.
   */
  startingIn?: (folder: string) => string[]
}

const app = (
  kind: OpenApp['kind'],
  id: string,
  name: string,
  bundles: string[] = [name],
  startingIn?: KnownApp['startingIn'],
): KnownApp => ({ id, name, kind, bundles, startingIn })

/** In the order offered: editors, Git apps, terminals, then Finder. */
export const KNOWN_APPS: readonly KnownApp[] = [
  app('editor', 'vscode', 'VS Code', ['Visual Studio Code']),
  app('editor', 'vscode-insiders', 'VS Code Insiders', ['Visual Studio Code - Insiders']),
  app('editor', 'cursor', 'Cursor'),
  app('editor', 'windsurf', 'Windsurf'),
  app('editor', 'zed', 'Zed'),
  app('editor', 'xcode', 'Xcode'),
  app('editor', 'sublime', 'Sublime Text'),
  app('editor', 'nova', 'Nova'),
  app('editor', 'android-studio', 'Android Studio'),
  app('editor', 'intellij', 'IntelliJ IDEA', [
    'IntelliJ IDEA',
    'IntelliJ IDEA Ultimate',
    'IntelliJ IDEA CE',
    'IntelliJ IDEA Community Edition',
  ]),
  app('editor', 'webstorm', 'WebStorm'),
  app('editor', 'phpstorm', 'PhpStorm'),
  app('editor', 'pycharm', 'PyCharm', [
    'PyCharm',
    'PyCharm Professional Edition',
    'PyCharm CE',
    'PyCharm Community Edition',
  ]),
  app('editor', 'goland', 'GoLand'),
  app('editor', 'rubymine', 'RubyMine'),
  app('editor', 'rustrover', 'RustRover'),
  app('editor', 'clion', 'CLion'),
  app('editor', 'rider', 'Rider'),

  app('git', 'github-desktop', 'GitHub Desktop'),
  app('git', 'fork', 'Fork'),
  app('git', 'tower', 'Tower'),

  app('terminal', 'terminal', 'Terminal'),
  app('terminal', 'iterm', 'iTerm', ['iTerm', 'iTerm2']),
  app('terminal', 'warp', 'Warp'),
  app('terminal', 'ghostty', 'Ghostty'),
  app('terminal', 'wezterm', 'WezTerm', ['WezTerm'], (folder) => ['start', '--cwd', folder]),
  app('terminal', 'alacritty', 'Alacritty', ['Alacritty'], (folder) => [
    '--working-directory',
    folder,
  ]),
  app('terminal', 'kitty', 'kitty', ['kitty'], (folder) => ['--directory', folder]),

  app('finder', 'finder', 'Finder'),
]
