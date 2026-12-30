#!/usr/bin/env bash
# Gives an Ubuntu runner what the unit tests expect from a Mac, so `pnpm check` can run there
# (macOS runners are scarce: the end-to-end tests need them). Run after `pnpm install`.
set -euo pipefail

# zsh: the setup and archive scripts, terminals and the login-shell environment run in /bin/zsh.
# ripgrep: Search in files. The app bundles its own, which is fetched for macOS only.
sudo apt-get update -qq
sudo apt-get install -y -qq --no-install-recommends zsh ripgrep > /dev/null

# Ubuntu's /etc/zsh/zshrc runs compinit, which stops interactive shells at a prompt about the
# runner's group-writable folders. macOS's /etc/zshrc doesn't run it; skip it here too.
echo 'skip_global_compinit=1' | sudo tee -a /etc/zsh/zshenv > /dev/null
# And macOS's sets the history file, which the terminal tests check stays the user's.
# shellcheck disable=SC2016
echo 'HISTFILE=${ZDOTDIR:-$HOME}/.zsh_history' | sudo tee -a /etc/zsh/zshrc > /dev/null

# The terminals' port finder runs /usr/sbin/lsof, where macOS keeps it.
if [ ! -e /usr/sbin/lsof ]; then
  sudo ln -s "$(command -v lsof)" /usr/sbin/lsof
fi

# The search tests look for the bundled ripgrep at resources/rg/<arch>/rg.
arch=$(node -p process.arch)
mkdir -p "resources/rg/$arch"
ln -sf "$(command -v rg)" "resources/rg/$arch/rg"

# Tests that commit, merge and rebase need an identity; the macOS runner makes one up.
git config --global user.name "CI"
git config --global user.email "ci@example.invalid"

# node-pty ships prebuilds for macOS and Windows only, and the workspace doesn't let its install
# script run, so build it here. It's a Node-API module, so the one build serves Node and Electron.
pty=$(cd packages/backend && node -p "require('node:path').dirname(require.resolve('node-pty/package.json'))")
(cd "$pty" && npx --yes node-gyp@13.2.0 rebuild > /dev/null)
