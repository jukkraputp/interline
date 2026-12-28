#!/bin/sh
# Puts out a new release of Interline from a Mac, without GitHub Actions:
#   curl -fsSL https://raw.githubusercontent.com/jukkraputp/interline/main/release.sh | sh
#
# It takes the main branch as it is on GitHub, builds it for both kinds of Mac and for Windows, and only
# then makes the release, with the files already in it. With `gh` signed in that is all. Without it, the
# release page opens in the browser with everything filled in, and the files are dragged onto it by hand.
# The Windows program needs mingw-w64, which Homebrew has. A release can go out without it.
#
#   INTERLINE_YES=1   do not ask before the release goes out

set -eu

repo=${INTERLINE_REPO:-https://github.com/jukkraputp/interline}
file=interline-macos.tar.gz
winfile=interline-windows.tar.gz

say() { printf '%s\n' "$*"; }
stop() { printf '\n%s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
# The script itself comes in on standard input, so answers are read from the terminal.
ask() {
  [ -z "${INTERLINE_YES:-}" ] || return 0
  (: </dev/tty) 2>/dev/null || return 1
  printf '%s [y/N] ' "$1" >/dev/tty; read -r answer </dev/tty || return 1
  case $answer in y | Y | yes | YES) return 0 ;; *) return 1 ;; esac
}

# Leaves the Windows program in the folder given. Fails when it cannot be built here.
for_windows() {
  if ! have x86_64-w64-mingw32-gcc; then
    have brew && ask "mingw-w64 is needed to build for Windows (about 1 GB). Install it with Homebrew?" && brew install mingw-w64 && hash -r || return 1
  fi
  rustup target add --toolchain stable x86_64-pc-windows-gnu >/dev/null || return 1
  CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER=x86_64-w64-mingw32-gcc CC_x86_64_pc_windows_gnu=x86_64-w64-mingw32-gcc cargo +stable build --release --locked --target x86_64-pc-windows-gnu || return 1
  cp target/x86_64-pc-windows-gnu/release/interline.exe "$1/interline.exe"
}
main() {
  [ "$(uname -s)" = Darwin ] || stop "This builds the Mac program, so it needs a Mac"
  PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"; export PATH
  xcode-select -p >/dev/null 2>&1 || stop "Apple's Command Line Tools are needed first: xcode-select --install"
  work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
  # Rust from Homebrew builds for this kind of Mac only. It can stay: this one comes beside it, and only this script looks there first.
  if ! have rustup; then
    ask "rustup is needed, to build for both kinds of Mac. Install it into ${CARGO_HOME:-$HOME/.cargo}? Your shell and any other Rust stay as they are (rustup self uninstall removes it later)" || stop "Nothing was installed. Install rustup from https://rustup.rs yourself, then run the same command again"
    curl -fsSL "${INTERLINE_RUSTUP:-https://sh.rustup.rs}" -o "$work/rustup.sh" || stop "Could not download rustup"
    sh "$work/rustup.sh" -y --profile minimal --no-modify-path </dev/null || stop "rustup could not be installed"
    hash -r; have rustup || stop "rustup was installed, but is not where it should be: ${CARGO_HOME:-$HOME/.cargo}/bin"
  fi
  git clone -q "$repo" "$work/interline" || stop "Could not get the source from GitHub. Check the internet and run the same command again"
  cd "$work/interline"
  version=$(sed -n 's/^version = "\(.*\)"$/\1/p' Cargo.toml | head -n 1); tag=v$version
  if curl -fsSLI -o /dev/null "$repo/releases/download/$tag/$file.sha256" 2>/dev/null; then stop "$tag is already out, with its files. Raise the version in Cargo.toml first"; fi
  # A release that is out without files gets the ones that belong to it.
  if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then out=1; git checkout -q "$tag"; else out=; fi
  commit=$(git rev-parse HEAD)
  before=$(git describe --tags --abbrev=0 --exclude "$tag" 2>/dev/null || true)
  notes=$(git log --no-merges --format='- %s%n%b' "${before:+$before..}HEAD" | sed -e 's/: [0-9][0-9.]*$//' -e '/^$/d')

  say "Building Interline $version for both kinds of Mac. This takes a few minutes"
  rustup toolchain install stable --profile minimal --target aarch64-apple-darwin,x86_64-apple-darwin >/dev/null || stop "Could not get Rust ready"
  for t in aarch64-apple-darwin x86_64-apple-darwin; do MACOSX_DEPLOYMENT_TARGET=11.0 cargo +stable build --release --locked --target "$t"; done
  mkdir "$work/out"
  lipo -create -output "$work/out/interline" target/aarch64-apple-darwin/release/interline target/x86_64-apple-darwin/release/interline
  codesign --force --sign - "$work/out/interline"
  [ "$("$work/out/interline" --version)" = "interline $version" ] || stop "The program that was built does not run, or says another version. Nothing was put out"
  say "Building Interline $version for Windows"
  files="$file $file.sha256"
  if for_windows "$work/out"; then files="$files $winfile $winfile.sha256"; else ask "There is no Windows program this time. Go on with the Mac alone?" || stop "Nothing was put out"; fi
  # Without this, tar on a Mac puts files of its own beside the program.
  COPYFILE_DISABLE=1; export COPYFILE_DISABLE
  cd "$work/out"
  tar -czf "$file" interline && shasum -a 256 "$file" >"$file.sha256"
  [ ! -e interline.exe ] || { tar -czf "$winfile" interline.exe && shasum -a 256 "$winfile" >"$winfile.sha256"; }

  say ""; say "Ready: $tag at $(printf '%.7s' "$commit")"; say "$notes"; say ""
  if have gh && gh auth status >/dev/null 2>&1; then
    ask "Put it out on GitHub now?" || stop "Nothing was put out"
    if [ -n "$out" ]; then gh release upload "$tag" $files --repo "$repo"
    else gh release create "$tag" $files --repo "$repo" --target "$commit" --title "$tag" --notes "$notes"; fi
    say "Out: $repo/releases/tag/$tag"
  else
    dir=$HOME/Downloads/interline-$tag; mkdir -p "$dir"; cp $files "$dir/"
    if [ -n "$out" ]; then page=$repo/releases/edit/$tag; else page="$repo/releases/new?tag=$tag&target=main&title=$tag"; fi
    open "$dir"; open "$page"
    say "Not signed in with gh, so the rest is by hand: drag the files from $dir onto the page that opened, then publish it"
  fi
}
main
