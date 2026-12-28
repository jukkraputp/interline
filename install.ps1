# Installs Interline on Windows, or brings it up to date. In PowerShell:
#   irm https://raw.githubusercontent.com/jukkraputp/interline/main/install.ps1 | iex
#
# It takes the ready-made program of the latest release, checks it, puts it in your own Programs folder
# and adds Interline to the Start menu. It asks for no administrator rights and changes no PATH.
#
#   $env:INTERLINE_VERSION = '0.38.0'   another version than the latest

& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue' # drawing the bar makes Windows PowerShell download many times slower
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $repo = 'jukkraputp/interline'
  $downloads = if ($env:INTERLINE_DOWNLOADS) { $env:INTERLINE_DOWNLOADS } else { "https://github.com/$repo/releases/download" }
  $file = 'interline-windows.tar.gz'
  function Say($text) { Write-Host $text }

  if (-not [Environment]::Is64BitOperatingSystem) { Say 'Interline needs a 64-bit Windows.'; return }
  if (-not (Get-Command tar.exe -CommandType Application -ErrorAction SilentlyContinue)) { Say 'Interline needs Windows 10 version 1803 or later, or Windows 11.'; return }
  if ($env:INTERLINE_VERSION) { $version = $env:INTERLINE_VERSION -replace '^v', '' }
  else {
    try { $version = (Invoke-RestMethod -UseBasicParsing "https://api.github.com/repos/$repo/releases/latest").tag_name -replace '^v', '' }
    catch { Say 'Could not find the latest version on GitHub. Check the internet and run the same command again.'; return }
  }

  $work = Join-Path ([IO.Path]::GetTempPath()) ('interline-' + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $work | Out-Null
  try {
    $got = Join-Path $work $file
    try { Invoke-WebRequest -UseBasicParsing "$downloads/v$version/$file.sha256" -OutFile "$got.sha256" }
    catch { Say "Interline $version has no program for Windows yet. Try again after the next release."; return }
    Say "Downloading Interline $version"
    try { Invoke-WebRequest -UseBasicParsing "$downloads/v$version/$file" -OutFile $got }
    catch { Say 'The download failed. Check the internet and run the same command again.'; return }
    $want = ((Get-Content "$got.sha256" -Raw) -split '\s+')[0]
    if ($want.Length -ne 64 -or (Get-FileHash $got -Algorithm SHA256).Hash -ne $want) { Say 'The downloaded file is incomplete or not the one announced, so it was not installed. Try the same command again.'; return }
    Push-Location $work
    try { & tar.exe -xzf $file interline.exe } finally { Pop-Location }
    $new = Join-Path $work 'interline.exe'
    if (-not (Test-Path $new) -or (& $new --version) -ne "interline $version") { Say 'The downloaded file does not run on this computer, so it was not installed.'; return }

    $dir = Join-Path $env:LOCALAPPDATA 'Programs\Interline'
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    $program = Join-Path $dir 'interline.exe'
    # One that is running cannot be written over, but it can be moved out of the way. Interline clears it up later.
    if (Test-Path $program) { Move-Item $program (Join-Path $dir ('interline.old' + [Guid]::NewGuid().ToString('N').Substring(0, 6))) }
    Move-Item $new $program
  }
  finally { Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue }

  Say ''
  & $program app
  $missing = @()
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) { $missing += '  Git          winget install --id Git.Git -e' }
  if (-not (Get-Command claude -ErrorAction SilentlyContinue)) { $missing += '  Claude Code  https://code.claude.com/docs/en/setup' }
  if (-not (Get-Command codex -ErrorAction SilentlyContinue)) { $missing += '  Codex        https://developers.openai.com/codex/cli' }
  if ($missing) { Say ''; Say 'Interline needs Git, and runs the official CLIs. Not found on this computer yet:'; $missing | ForEach-Object { Say $_ }; Say 'Install them, then open Interline from the Start menu again.' }
}
