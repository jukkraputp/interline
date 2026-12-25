#!/bin/sh
# Installs Interline, or brings it up to date:
#   curl -fsSL https://raw.githubusercontent.com/jukkraputp/interline/main/install.sh | sh
#
# On a Mac it takes the ready-made program of the latest release. Where there is none it builds that
# release from source, and asks before it installs Rust for that. It never uses sudo, writes only below
# your home folder and leaves your shell's startup files alone.
#
#   INTERLINE_VERSION=0.21.0   another version than the latest
#   INTERLINE_FROM_SOURCE=1    build it even if there is a ready-made one
#   INTERLINE_YES=1            do not ask

set -eu

repo=${INTERLINE_REPO:-https://github.com/jukkraputp/interline}
downloads=${INTERLINE_DOWNLOADS:-$repo/releases/download}
cargo_home=${CARGO_HOME:-$HOME/.cargo}
file=interline-macos.tar.gz

say() { printf '%s\n' "$*"; }
stop() { printf '\n%s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
# The script itself comes in on standard input, so answers are read from the terminal.
ask() {
  [ -z "${INTERLINE_YES:-}" ] || return 0
  (: </dev/tty) 2>/dev/null || return 1 # in a shell of its own, which this would otherwise end
  printf '%s [y/N] ' "$1" >/dev/tty; read -r answer </dev/tty || return 1
  case $answer in y | Y | yes | YES) return 0 ;; *) return 1 ;; esac
}

latest() {
  [ -z "${INTERLINE_VERSION:-}" ] || { printf '%s' "${INTERLINE_VERSION#v}"; return; }
  # The address of the latest release ends with its tag.
  at=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "$repo/releases/latest") || return 1
  case $at in */tag/v*) printf '%s' "${at##*/tag/v}" ;; *) return 1 ;; esac
}

# Puts the ready-made program in $work. Fails when this release has none.
ready_made() {
  [ "$(uname -s)" = Darwin ] && [ -z "${INTERLINE_FROM_SOURCE:-}" ] || return 1
  curl -fsSL -o "$work/$file.sha256" "$downloads/v$version/$file.sha256" 2>/dev/null || return 1
  say "Downloading Interline $version"
  curl -fL --progress-bar -o "$work/$file" "$downloads/v$version/$file" || stop "The download failed. Check the internet and run the same command again"
  (cd "$work" && shasum -a 256 -c "$file.sha256" >/dev/null 2>&1) || stop "The downloaded file is incomplete or not the one announced, so it was not installed. Try the same command again"
  tar -xzf "$work/$file" -C "$work" interline
}

rust_is_new_enough() {
  have cargo || return 1
  v=$(cargo --version 2>/dev/null | cut -d' ' -f2); major=${v%%.*}; rest=${v#*.}; minor=${rest%%.*}
  [ "${major:-0}" -gt 1 ] 2>/dev/null || { [ "${major:-0}" -eq 1 ] && [ "${minor:-0}" -ge 95 ]; } 2>/dev/null
}
from_source() {
  if [ "$(uname -s)" = Darwin ] && ! xcode-select -p >/dev/null 2>&1; then
    xcode-select --install >/dev/null 2>&1 || true
    stop "Apple's Command Line Tools are needed first. Install them in the window that just opened, then run the same command again"
  fi
  have git || stop "git was not found. Install it, then run the same command again"
  PATH="$cargo_home/bin:$PATH"; export PATH
  if ! rust_is_new_enough; then
    if have rustup; then
      ask "Rust 1.95 or later is needed. Update the Rust on this computer?" || stop "Nothing was installed. You can update Rust yourself with rustup update stable"
      rustup update stable
    else
      ask "Interline has to be built from source, which needs Rust. Install Rust from rustup.rs into $cargo_home? (rustup self uninstall removes it later)" || stop "Nothing was installed. Install Rust 1.95 or later yourself, then run the same command again"
      curl -fsSL https://sh.rustup.rs -o "$work/rustup.sh" || stop "Could not download Rust"
      sh "$work/rustup.sh" -y --profile minimal --no-modify-path
    fi
    hash -r; rust_is_new_enough || stop "The Rust in use is still older than 1.95. If it came from Homebrew, run brew upgrade rust, then the same command again"
  fi
  say "Building Interline $version from source. This usually takes a few minutes"
  CARGO_HOME="$cargo_home" cargo install --git "$repo" --tag "v$version" --locked --force interline
  program=$cargo_home/bin/interline
}

main() {
  have curl || stop "curl was not found"
  case $(uname -s) in Darwin | Linux) ;; *) stop "This installer is for macOS and Linux" ;; esac
  version=$(latest) || stop "Could not find the latest version on GitHub. Check the internet and run the same command again"
  work=$(mktemp -d); trap 'rm -rf "$work"' EXIT

  if ready_made; then
    [ "$("$work/interline" --version 2>/dev/null)" = "interline $version" ] || stop "The downloaded file does not run on this computer. Try again with INTERLINE_FROM_SOURCE=1"
    # Next to the one that cargo put there, so that there are never two.
    dir=$HOME/.local/bin; [ ! -e "$cargo_home/bin/interline" ] || dir=$cargo_home/bin
    mkdir -p "$dir"; program=$dir/interline
    # Swapped in whole: one that is running keeps the file it was started from.
    cp "$work/interline" "$program.new"; chmod 755 "$program.new"; mv -f "$program.new" "$program"
  else
    from_source
  fi

  say ""
  if [ "$(uname -s)" = Darwin ]; then "$program" app; else say "Interline $version is installed. Open it with $program"; fi
  missing=
  have claude || missing="$missing\n  Claude Code  https://code.claude.com/docs/en/setup"
  have codex || missing="$missing\n  Codex        https://developers.openai.com/codex/cli"
  [ -z "$missing" ] || printf '\nInterline runs the official CLIs. Not found on this computer yet:%b\n' "$missing"
}
main
