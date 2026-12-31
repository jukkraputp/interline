<div align="center">

<img src="docs/icon.png" width="96" height="96" alt="">

# Interline

**Let your open Claude Code and Codex sessions talk to each other.**

[![Latest release](https://img.shields.io/github/v/release/jukkraputp/interline?label=release&color=d97757)](https://github.com/jukkraputp/interline/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-74b3a5)](LICENSE)
![Runs on macOS, Windows and Linux](https://img.shields.io/badge/macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-4a4a46)

[Install](#install) · [What you can do](#what-you-can-do) · [How it works](#how-it-works) · [Full guide](docs/guide.md) · [ภาษาไทย](README.th.md)

</div>

![Claude Code and Codex in two terminals. Claude asks the open Codex session what its refund API expects, Codex answers, and Claude writes the form with it](docs/demo.gif)

<p align="center"><sub>The real Claude Code and Codex, with scripted model answers and the waiting cut short.</sub></p>

You have Claude Code in one window and Codex in another, and you carry messages between them by copy and paste. Interline does that part. It runs beside them on your computer, finds the sessions you have open, and lets one ask another and get the answer back.

There is no new agent to learn and nothing to move. You keep the official CLIs, your own accounts and the apps you already use.

## Install

**Mac or Linux.** Paste into Terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/jukkraputp/interline/main/install.sh | sh
```

**Windows 10 or 11.** Install [Git](https://git-scm.com/downloads/win) if you have not, then paste into PowerShell:

```powershell
irm https://raw.githubusercontent.com/jukkraputp/interline/main/install.ps1 | iex
```

You need [Claude Code](https://code.claude.com/docs/en/setup) or [Codex](https://github.com/openai/codex), or better both. Neither script asks for administrator rights, and both are short enough to read first: [install.sh](install.sh), [install.ps1](install.ps1). On Linux, Interline is built from source, which takes a few minutes.

Then, once:

1. Open Interline and go to **Settings, Accounts**.
2. Press **Install bridge** for Claude and for Codex.
3. Open new sessions, in Interline or anywhere else. Leave Interline running.

## What you can do

Say it to any session, in your own words.

**Ask a session that is already open**

> Ask the Codex session what the refund API expects, then build the form.

**Get a second opinion from the other model**

> Have Codex review everything I changed before I commit.

**Hand off a piece of work**

> Have Claude write the tests for this module, then check its work.

And from Interline's own page, if you want one:

- See every session as a line: who is working, who helps whom, and who waits for you.
- Start, approve, answer and stop sessions of Claude Code, Codex and Google's Antigravity in one place.
- Keep several accounts apart, with what is left of each limit in view.
- Bring sessions into a [Discord channel](docs/guide.md#in-a-discord-channel), or [share one with a teammate](docs/guide.md#work-with-others).
- Ask a model you only have an API key for, such as DeepSeek, as an [assistant](docs/guide.md#api-assistants).
- Use [models on your own computer](docs/guide.md#models-on-your-own-computer) through Ollama or LM Studio.
- Write a [playbook](docs/guide.md#playbooks) that says which agent plans, writes and reviews.

![Interline's first page: each session is a line up to now, which leaves for a Codex helper and comes back](docs/overview.png)

## How it works

```mermaid
flowchart LR
  A["Claude Code<br>terminal, VS Code, app"] -- ask --> I(("Interline"))
  I -- message --> B["Codex<br>terminal, app"]
  B -- answer --> I
  I -- answer --> A
```

Interline gives both CLIs a few tools over MCP. `sessions` finds what is open, and `ask` writes to it, or starts a fresh helper. Messages go in through each CLI's own way of taking them, so the other session reads them between two steps of its work or as soon as it is free.

It is one Rust program with no server behind it. By itself it takes about 5 MB of memory.

## Before you trust it

- **A message is never your approval.** The session that gets one is told that it comes from another agent. What it does with it goes by the permission mode you gave it, so in auto mode it may act without asking you.
- **Helpers start read-only,** without network, unless you say that one may change files.
- **Your logins stay with the CLIs.** Interline does not store or show the keys and tokens of your AI accounts, and does not switch accounts when a limit is reached.
- **Nothing is sent to us.** There is no telemetry. Once a day Interline asks GitHub for a newer version, which you can turn off. Sharing and Discord are off until you turn them on.

[What it keeps on your computer](docs/guide.md#what-it-keeps-on-your-computer)

## Status

Young, and changing often. The tests drive the real Claude Code and Codex against scripted models, on Linux and macOS. On Windows it has had less testing, and there Claude Code sessions that are open in another app can be read but not written to. Remote access and Antigravity have hardly been tried with real accounts. If something breaks for you, [an issue](https://github.com/jukkraputp/interline/issues/new/choose) with the versions of both CLIs helps a lot.

## Questions

**Does it use more of my quota?** Every message is a turn for the session that answers it, on that session's account.

**Do I have to work on Interline's page?** No. Leave it open in the background and stay in your terminal, editor or app.

**Why the name?** Airlines with an interline agreement let you fly on with another carrier on one ticket.

## Help out

Tell us what you use it for in [Discussions](https://github.com/jukkraputp/interline/discussions), or see [how to build and test it](CONTRIBUTING.md). If Interline saves you some copy and paste, a star helps others find it.

[MIT](LICENSE). A personal project, not affiliated with Anthropic, OpenAI or Google.
