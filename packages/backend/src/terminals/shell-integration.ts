import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * zsh shell integration. Terminals start zsh
 * with `ZDOTDIR` pointing at these files. Each runs the user's own file of the same name, and
 * they add marks around every command, as `ESC ] 633 ; Batonstand ; … BEL`.
 */

/** Runs one of the user's startup files, noting if it moves `ZDOTDIR` elsewhere. */
const sourceUsers = (name: string) => `__oc_ours=$ZDOTDIR
if [[ -n $__oc_user_set ]]; then ZDOTDIR=$__oc_user_dir; else unset ZDOTDIR; fi
if [[ -f \${ZDOTDIR:-$HOME}/${name} ]]; then source \${ZDOTDIR:-$HOME}/${name}; fi
if [[ -n \${ZDOTDIR+x} ]]; then __oc_user_set=1; __oc_user_dir=$ZDOTDIR; else __oc_user_set=; __oc_user_dir=; fi
ZDOTDIR=$__oc_ours
unset __oc_ours`

/** After the last file: `ZDOTDIR` is the user's again, for the shells started from this one. */
const handBack = `if [[ -n $__oc_user_set ]]; then export ZDOTDIR=$__oc_user_dir; else unset ZDOTDIR; fi
unset __oc_user_set __oc_user_dir`

const HEADER = '# Batonstand shell integration. It runs your own startup files too.'

export const ZSH_FILES: Record<string, string> = {
  '.zshenv': `${HEADER}
typeset -g __oc_nonce=$BATONSTAND_SHELL_NONCE
typeset -g __oc_user_set=\${BATONSTAND_USER_ZDOTDIR+1} __oc_user_dir=$BATONSTAND_USER_ZDOTDIR
unset BATONSTAND_SHELL_NONCE BATONSTAND_USER_ZDOTDIR
${sourceUsers('.zshenv')}
# A shell that reads no more files (a script) is done here.
if [[ ! -o interactive && ! -o login ]]; then
${handBack}
fi
`,
  '.zprofile': `${HEADER}
${sourceUsers('.zprofile')}
`,
  '.zshrc': `${HEADER}
# macOS puts the history next to ZDOTDIR; keep it where yours is.
if [[ $HISTFILE == $ZDOTDIR/.zsh_history ]]; then
  HISTFILE=\${__oc_user_dir:-$HOME}/.zsh_history
fi
${sourceUsers('.zshrc')}

__oc_mark() { builtin printf '\\e]633;Batonstand;%s\\a' "$1" }
__oc_preexec() {
  # The GitHub token may have changed since the shell started.
  if [[ -f \${BATONSTAND_GITHUB_REFRESH-} ]]; then source $BATONSTAND_GITHUB_REFRESH; fi
  __oc_running=1
  local command=\${1[1,500]}
  __oc_mark "Start;$__oc_nonce;\${command//[[:cntrl:]]/ }"
}
__oc_precmd() {
  local code=$?
  if [[ -n $__oc_running ]]; then
    unset __oc_running
    __oc_mark "Done;$__oc_nonce;$code"
  fi
}
autoload -Uz add-zsh-hook
add-zsh-hook preexec __oc_preexec
add-zsh-hook precmd __oc_precmd

if [[ ! -o login ]]; then
${handBack}
fi
`,
  '.zlogin': `${HEADER}
${sourceUsers('.zlogin')}
${handBack}
`,
}

/** Writes the startup files under `dataDir` and returns their folder. */
export function writeZshIntegration(dataDir: string): string {
  const folder = join(dataDir, 'shell-integration', 'zsh')
  mkdirSync(folder, { recursive: true })
  for (const [name, content] of Object.entries(ZSH_FILES)) {
    writeFileSync(join(folder, name), content)
  }
  return folder
}

/** Words that run the command after them, so they aren't the program. */
const PREFIXES = new Set([
  'sudo',
  'env',
  'exec',
  'time',
  'command',
  'builtin',
  'noglob',
  'nocorrect',
])

/** Shell syntax that starts a command without naming a program. */
const SYNTAX = /^(for|while|until|if|case|repeat|select|function|\{|\(|\[\[|!)/

/** The program a command line runs, for a tab's title: `FOO=1 sudo npm test` → `npm`. */
export function programName(command: string): string | undefined {
  for (const word of command.trim().split(/\s+/)) {
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word) || PREFIXES.has(word) || word.startsWith('-')) {
      continue
    }
    if (SYNTAX.test(word)) return undefined
    const name = word.slice(word.lastIndexOf('/') + 1).replace(/[^\w.+-]/g, '')
    if (name) return name.slice(0, 40)
  }
  return undefined
}

export type ShellMark = { kind: 'start'; command: string } | { kind: 'done'; exitCode: number }

/** Reads an OSC 633 payload; undefined unless it's ours, from this shell. */
export function parseShellMark(data: string, nonce: string): ShellMark | undefined {
  const [source, kind, from, ...rest] = data.split(';')
  if (source !== 'Batonstand' || from !== nonce) return undefined
  if (kind === 'Start') return { kind: 'start', command: rest.join(';') }
  const exitCode = Number(rest[0])
  if (kind === 'Done' && Number.isInteger(exitCode)) return { kind: 'done', exitCode }
  return undefined
}
