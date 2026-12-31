# Interline: the full guide

[ภาษาไทย](guide.th.md) · [Back to the start](../README.md)

Everything Interline does, and what it does not. For what it is and how to install it, start with the [README](../README.md).

## Install

On a Mac or Linux, paste this into Terminal. The same line brings an older one up to date.

```sh
curl -fsSL https://raw.githubusercontent.com/jukkraputp/interline/main/install.sh | sh
```

On a Mac this ends with Interline.app open, from the Applications folder in your home folder. Where the latest release has a ready-made Mac program, that is used, and nothing else is needed. Where it has none, and on Linux, Interline is built from source: that takes a few minutes and needs Rust 1.95 or later, which the script offers to install. It does not use sudo or change your shell's startup files, and it is [short enough to read first](../install.sh). Interline uses your own `claude`, `codex` and `git`, and the script says so when one of the CLIs is missing.

The ready-made program is built by [release.sh](../release.sh) on a Mac of the maintainer, or by [a workflow in this repository](../.github/workflows/release.yml), and is not signed by a registered Apple developer. Its checksum catches a damaged download, not a tampered release. To build it yourself instead, put `INTERLINE_FROM_SOURCE=1` before `sh`, or run `cargo install --git https://github.com/jukkraputp/interline --locked` and then `interline app`.

The app has its own window and Dock icon, which shows how many sessions wait for you. Closing the window lets go of the page and its memory while sessions and remotes go on. ⌘Q ends them. The menu bar shows the same number, and its menu lists the sessions run from Interline that wait or work. Click one to open it. Turn this off under Settings, App and updates. The app is put together on your computer, so there is nothing for macOS to block. It asks for access to protected folders again after an update, because it is signed only for your computer.

If the shell cannot find `interline`, add the folder it is in to your PATH: `~/.local/bin`, or `~/.cargo/bin` when it was built with cargo. The settings page is at http://127.0.0.1:4517 and answers only to this computer.

### Windows

Paste this into PowerShell. The same line brings an older one up to date.

```powershell
irm https://raw.githubusercontent.com/jukkraputp/interline/main/install.ps1 | iex
```

It needs a 64-bit Windows 10 (1803 or later) or 11, and [Git](https://git-scm.com/downloads/win). The [script](../install.ps1) checks the download, puts the program in `%LOCALAPPDATA%\Programs\Interline` and adds Interline to the Start menu, without administrator rights. The program is not signed.

Interline opens in a window of its own in Edge, or in Chrome or your usual browser where there is no Edge. Closing the window leaves the sessions at work. Quit is under Settings, App and updates. What is different from a Mac:

- Signing in to Claude Code, and a remote's first questions, open a terminal window.
- Claude Code sessions that are open in another app can be read, and gone on with in a copy, but not written to: on Windows Claude Code takes messages from its own sessions only. Codex sessions can be written to.
- There is no icon in the taskbar's corner that says how many sessions wait.

### Commands

| Command | What it does |
|---|---|
| `interline` | Runs everything, with the page in your browser. It has to stay running while you use it |
| `interline app` | Makes the Mac app and opens it. On Windows, adds Interline to the Start menu |
| `interline autostart on` | Runs in the background and starts when you log in, on a Mac or Windows (`off` to undo) |
| `interline accounts` | Shows accounts, sign-in state and bridge state |
| `interline login <id>` | Signs in through the real CLI |
| `interline remote <id> <path>` | Opens a Claude remote in the terminal, to answer its first-time questions |

## Tell every session about it

Playbook, then Shared instructions, holds a short text about when to use Interline. One button writes it into the CLAUDE.md or AGENTS.md of every account (AGENTS.override.md where that is in use). Only the part between Interline's own marks is touched, the file is copied to `~/.interline/backups` first, and the page shows which accounts have an older text. Sessions read it when they start.

## Playbooks that improve

Playbook, then Improve, lets an agent rewrite the instructions of a playbook and its roles, one at a time, and keeps a change only when it measurably helps.

1. Pick bugs you have fixed before, from commits that also brought tests. Interline checks that those tests fail before the fix and pass after it, and turns the commit down otherwise.
2. Start a run. Each try gets a fresh copy of the project as it was before the fix, without its history, and works through the playbook in the usual helper sandbox. Then the fix's own tests are put in place and run.
3. An agent sees how the tries went and proposes one change. It is tried on every bug, kept if more of them get fixed, and the next round goes on from there. From four bugs on, half of them are never shown to it.
4. The winner is tried once more from the start. If it still beats the original you see the change, the scores and how likely luck alone would do as well. Nothing is written until you accept, and you can go back.

It can change words only: not the tests, the commands, the models or what a step may do. It uses your quota, up to the number of agent calls you set. A few bugs prove little, and 5 to 10 are a better measure.

Limits: the check command and your project's setup command run outside the sandbox, as when you run them yourself. Steps that wait for you count as a yes. The first step gets its own instruction, not the whole playbook as in a real session. Playbooks with a race cannot be used, and neither can tests that share a file with the code. Helpers can read other folders on this computer, so a determined one could find the fix in your own copy.

## Updates

Once a day Interline asks GitHub for the list of version tags, and says so in the sidebar when there is a newer one. Press update on the settings page (Settings, then App and updates) and it takes the ready-made Mac program of that version, or builds the version with your own `cargo`, while you go on working. It changes over when you say so. Sessions and remotes close for a moment and come back. The daily check can be turned off there. Versions before 0.10 have to be updated by hand once, with the install line above.

Only a tag such as `v0.16.0` counts as a version. What is on `main` without one is not offered.

## Without a terminal

After the first install, open Interline from the Dock and leave the terminal closed. Signing in to an account or a connector, and a remote's first questions, happen on the page: Interline runs the CLI behind it, shows what it says, and passes on your answer. The sign-in page itself opens in your browser. A code or an API key you type goes straight to the CLI. Interline does not store it, log it or show it again.

Two things still need a terminal: the install line, and an account or connector that reads its key from a shell variable, since you set that in `~/.zshrc` yourself.

## Set up

1. **Install the bridge.** On the accounts page, press Install bridge for both Claude and Codex, then open new sessions. Sessions that are already open will not see the tools.
2. **Claude remote.** On the projects page, pick a project from the list of git repositories on this computer, or paste its path, then press Open remote. Each project has its own remote. The first time, Claude Code asks whether you trust the folder and want remote access. Press Read the question and answer to read its question and answer it on the page. The remote then opens by itself. After that, pick the session in the Claude app under Code.
3. **Codex remote.** OpenAI's documented way is to turn it on in the ChatGPT app on your Mac and pair your phone. If you do that, leave Codex's remote off in Interline. The button on the accounts page uses `codex remote-control`, which the CLI still marks as experimental. It suits a second account or a computer without the app. The first time, Codex copies about 420 MB of its own program.

Both remotes need a subscription sign-in, not an API key, and a Mac that stays awake. The accounts page has a setting for that.

## Run sessions

Press New session, pick Claude Code, Codex or Antigravity, a folder and how freely it may act, then type. The folder menu can also make a new folder, with git in it if you like, or use none: the session then gets an empty folder of its own under `~/.interline/no-folder`, which goes when you close the session unless files were made in it. Each session is the real CLI with your own settings, skills, MCP servers and CLAUDE.md or AGENTS.md. The model list comes from the CLI itself, for the account you picked. You can change the model later in the same session: Claude Code switches at its next step, Codex with your next message. If you pick none, the CLI's own setting applies, as it always does for effort. The same menu sets the effort, with the levels that model offers, such as low to max. Both can be changed in the middle of a session: Claude Code follows at once, Codex from the next message. More effort takes longer and uses more quota.

| Setting | Claude Code | Codex |
|---|---|---|
| Ask first | Its usual permission rules | Read-only sandbox, asks to go beyond it |
| Edit freely | Edits without asking, still asks for commands | May write in the project folder, asks to go beyond it |
| Auto | Its auto mode: goes on by itself, with a check that stops risky steps | May write in the project folder. Codex's own reviewer (`auto_review`) decides on anything beyond it, in your place |
| Plan first | Plan mode | Read-only, answers with a plan |
| Never ask | Interline says yes to all it asks for | Interline says yes to all it asks for |

New sessions start in Auto, and Interline remembers the mode you last picked. Auto does not ask you, and its check can be wrong, so use it where git can take you back. Claude Code offers auto on some plans and models. Where it does not, the session goes back to asking and says so. The checks use some extra quota.

**Working without waiting for you.** There are two ways:

- **Allow some things for good.** When a session asks for a tool of a connector or a command, press Always in this folder, on the page or in Discord. No session in that folder asks about it again. Settings, Permissions lists these, takes them back, widens one tool to its whole connector, and lets you allow something beforehand, for one folder or for all. So uploads to Roblox Studio go through while everything else still asks. A command covers itself with more words after it, but not one that is joined to another. In Auto, Claude Code runs what is allowed here without its own check. Codex's reviewer in Auto still has its say.
- **Never ask.** Interline answers yes to every request of that session: any command, any file on this computer, any upload. Nothing checks it, also when the agent was misled by something it read. Only questions and plans still wait for you. A new session never starts this way by itself. For sessions that start from Discord there is a switch under Settings, Discord.

Both hold for you, your other sessions, and people whose orders count like yours. For someone who is set to ask you first you are still asked. Both work only in sessions that run in Interline. One that is open in another app asks there. The list is in `~/.interline/allowed.yaml`.

Type `/` to call a skill, an agent or a command, or press the slash button. The list comes from the CLI itself, for the account and folder of the session, and each is called the way that CLI does it: `/name` and `@agent-name` in Claude Code, `$name` in Codex, which also has `/compact` and `/review` here. `@` lists only the agents.

The people icon next to it sets the accounts for this session: the one it runs on, which stays the same once it has started, and those it may call helpers on. With none picked it does everything itself. A playbook cannot go past this. A new session in a folder starts with the accounts that the last one there used.

When a session needs you, the command, the change, the question or the plan appears above the message box. Type instead of pressing a button to say no and what to do instead. "For this session" lasts only that long and is not written to your project's settings. "Always in this folder" holds from then on, see below. Esc stops it.

A message sent with Enter while it works goes into that work: Codex hears it at once, and Claude Code at its next step. ⌘Enter (Ctrl+Enter on Windows and Linux) queues it for after the turn instead. The queue stands above the message box, where you can put a message in now or take it out. It goes on by itself after each turn, but not after you pressed Stop or something broke. Shift+Enter starts a new line. Steer or Queue beside the message box sets which of the two Enter does in that session, and ⌘Enter then does the other.

A session that is open in a terminal or another app can be read here, but its settings are changed there. You can write to it, and a button names the app and brings it to the front. In Codex, Terminal and iTerm it goes to the session itself, for which macOS asks once whether Interline may control the terminal. In an editor it goes to the window with that folder, and in the Claude app you pick the session yourself, since there is no link to one. Go on here in a copy makes a copy of its conversation and goes on from there. The original is left alone, but both work in the same files.

When nothing has come from the CLI for three minutes in the middle of a turn and no step is running, the page says that it may hang and offers to stop it and go on from there. When the CLI cannot reach its model and tries again, the page says so. Stop asks the CLI first. If it has not stopped after eight seconds, Interline ends its program. The conversation is kept, and your next message starts it again. A Codex session that you have archived comes back when you go on with it here.

Continue in, then Terminal, hands a session over to the CLI. A session that sits still for ten minutes has its program closed to free memory, and picks up where it was with your next message.

## Use


Say it to any session:

- Have Codex review everything I changed before I commit.
- Ask Claude where this approach is weak.
- Use the Feature playbook to build a CSV export page.

The session you opened is the orchestrator, with all of its own skills, MCP servers and CLAUDE.md or AGENTS.md. A helper starts with a fresh context, sees only the job and the files in the folder, and cannot call further helpers.

| Helper | Read only (default) | May change files |
|---|---|---|
| Claude | Read, Glob and Grep only | Edits in the folder, commands in a sandbox |
| Codex | Read-only sandbox | Sandbox that can write only to the folder |

The folder does not have to be a git repository: a copy of some files will do, and the report still says which ones changed. Without git nothing can bring the old ones back, so a helper does not write in a folder such as Documents that holds much more than one project. Only a separate branch and reviews of a diff need git.

Helpers have no network and cannot commit. They report anything beyond that back to your session, which asks for your approval in its app as usual. A helper can also work in its own worktree and leave the result on a branch.

### The first page

Each session is a line that ends now: clay for Claude Code, green for Codex, blue for AGY. It leaves for a helper and comes back, and is dotted while it waits for one. The stops are what you asked for, the files it changed and the commands it ran. Recent time gets more room than old time. On the right is what it does, what its edits came to, and what it asks. A short command can be allowed right there, and anything longer is opened first, so that you see all of it.

A message from one session to another is an arrow from line to line, at the time it was sent, in the colour of the sender. It takes a step to the right when it was read only later. An answer comes back the same way. It is dotted while nobody has read it, and grey with a cross when it did not arrive. Press one to open the session it went to. When the other session is not on the page, the stop has its name instead. Only messages sent through Interline are known here, not those that Claude Code sessions send each other by themselves.

The page shows as many sessions as fit without scrolling. Those that wait for you come first, then those at work, then those that are done and not looked at. They keep their places while the page is open, but one that starts to wait for you comes in at the top at once. All others are in the sidebar, the quiet ones by project. A project can be folded, and stays so.

Beside a conversation is a panel with the files it changed, its helpers and its work in the background. The files are those it changed with its own edit tools. What a command changed is not among them.

### Whose turn it is, and pins

The sidebar puts sessions that wait for you in a group of their own, Waiting for you, apart from the quiet ones. Each says why: it asks permission, it ended with a question, it has a plan to show, it stopped on an error or because Interline closed, or it is done and you have not looked yet. Looking is enough for the last one. The others leave when you answer or press No need to go on. Whether an answer ends with a question is told from its last lines, so it can be wrong. For sessions open elsewhere only questions and errors are told apart.

Pin a session from its row or its page to keep it at the top, whatever it is doing. Pins stay after a restart.

Drag the rows into the order you want: sessions within their group, and folders by their name. Drop a session among the pinned ones to pin it there, or drag it out to unpin it. On a touch screen press and hold first. With the keyboard, Alt and ↑ or ↓ move the row in focus. Which group a session is in still goes by what it is doing.

### Writing a message

What you type and have not sent is kept for each session, and for the new session page, also after you go elsewhere or close the app. It stays in this browser's or the app's own storage on your computer, and is forgotten once sent or when the session is closed.

A dash and a space at the start of a line make a bullet point. Shift+Enter goes on with the next one, or ends the list on an empty one. Tab and Shift+Tab move it a level. The button in the corner of the box, or ⌘⇧8, turns lines into points and back. Numbers such as `1.` go on too. The agent gets ordinary `- ` lines.

When a turn is over, the empty message box suggests what you may say next. Tab or → takes it, Esc puts it away. Claude Code's comes from its own feature, from the second answer on. For Codex, Interline asks one short question beside the session, which does not become part of it. Either way it is one more call to the model after each turn and uses quota. Turn it off on the page App and updates.

### Going on in the app

For work that needs a built-in browser or the iOS Simulator, press Continue in at the top of a session and pick the Claude or Codex app. It is the same session, moved by `claude --desktop --resume` or a `codex://threads/…` link, and Interline ends its own program first so that two never write to one record. While it is away its page here follows along and is read only. Take it back here takes it back with everything said there. Stop it in the app first.

The app uses the account it is signed in to, so the quota is that account's. Claude Code moves a session only for a Claude subscription, and an account with a folder of its own may not be found by the app. For those there is a new session in the app: it opens the same folder with a message ready that says where the transcript is, and you send it. Both apps have to be installed. This has been tested up to the point where the app would open, not with the apps themselves.

### Plan limits

The sidebar shows how much of the five-hour and weekly limits is used, for every account that the open session has used, its own and those of its helpers, or else for the usual one of each CLI. The accounts page has every limit with the time it resets, the account menu shows them beside each name, and a line over the message box says when 90% is reached. Interline asks the account's own CLI, which asks its maker. No message is sent, so it costs no quota. It asks every ten minutes while a page is open, and sooner after the account has been used. API keys have no such limits, and an OAuth token may not be allowed to read them. Claude Code calls its part experimental, so it may stop working after an upgrade. Nothing switches accounts by itself when a limit is reached.

If you sign in to another account in the CLI itself, sessions that are open go on with the new one from your next message: Interline starts their CLI again, since one that runs keeps the login it began with. Switched in the middle of a turn, the session may stop and ask you to send again. OpenAI locks what Codex thought to the account it was made on, so where the new account is refused the old session, the messages and what was run move to a new Codex session, and the old one stays as it was.

When a session runs out of quota it stops, and the bar over the message box says when the quota is back. Press Go on after the reset and it goes on a minute after that, on the same account, with a message that says Interline sent it. While it still works you can say so beforehand, and a setting on the page App and updates does it for every session (off by default). Interline has to be running. If the computer sleeps, the session goes on when it wakes, and after a day it asks you instead.

### Long conversations

When a conversation gets long, the CLI sums up the earlier part of it to make room. The page App and updates says when: at 400,000 tokens, in a window of at most 500,000, unless you set it otherwise. It is for every session and helper that runs through Interline, and a session that is open takes it from your next message. Claude Code gets the first number (`CLAUDE_CODE_AUTO_COMPACT_WINDOW`) and starts a little before it. It always uses the window of the model, so the second number is only for Codex (`model_auto_compact_token_limit` and `model_context_window`). Neither goes beyond what the model takes. OpenAI's API charges more per token above 272,000 on many of its models, so a lower number may make a Codex plan last longer too. Your own settings of both CLIs stay as they are, for sessions elsewhere. AGY has no such setting, and a model on your own computer keeps the context set on its account.

### Work in the background

The tab Background, in the panel beside the conversation, has what the session does on the side: its own subagents, the commands it left running, such as a dev server, helpers it called through Interline, and messages to other sessions that wait for an answer. The button with the layers at the top says how many go on, and opens it. Where there is a lot of room the panel is open by itself, with less it opens when you ask, and on a phone it lies over the conversation. Each says what it is doing now, for how long, and what it has printed or found. Each can be stopped by itself. While one runs, the session stays open, and closing it or quitting asks first. For sessions open elsewhere, such as in VS Code or a terminal, the panel is read from the CLI's own record, and nothing can be stopped from here. Of Codex sessions open elsewhere it shows subagents only.

### Tables and diagrams

Markdown tables are drawn as tables. Web addresses can be pressed, in answers, your own messages and what commands print, and open in your browser. A ` ```mermaid ` block in an answer is drawn, in the page's colours. Links, clicks and HTML inside one are ignored. Colours the agent chose are made lighter or darker when the words on them could not be read. One that cannot be read is shown as text, with the reason.

## Watch the work

![One session's route: jobs leave its line for a helper and come back, with the next step at the end](routes.png)

A session you run from Interline shows its helpers beside the conversation. The routes page draws one line for each session you have open. A job leaves the line for a helper and comes back to it, in the order things happened. For each one you see who sent it, what the helper is doing now, what it reported, and where the work goes next.

When a session follows a playbook it reports each step it starts, so the page knows where it is and what follows. Without one, the session decides, and the page can only show what it does now.

The page also lists the other Claude Code and Codex sessions open on this computer: your latest request, the command or file it is on, and whether it works, waits for you or is idle. Claude Code's come from `claude agents --json`, Codex's from the session files its programs hold open, found with `lsof`. The details come from the end of either CLI's own session file, whose form may change with any release, in which case they are left out. Interline looks only while its page is open, and stores and sends none of it. A checkbox on the page turns it off.

Not included: sessions in the cloud that you did not open or bring in here, ordinary chats in the Claude and ChatGPT apps, and whether Codex is waiting for your approval, which its files do not say.

## Playbooks

A playbook says which step goes to which agent. Edit them on the settings page or as files in `~/.interline/pipelines`. A file in a project's own `.interline/pipelines` replaces your personal one of the same name.

```yaml
name: Feature
steps:
  - id: plan
    title: Plan
    kind: agent                # agent | race | shell | approve
    agent: claude              # the first step is the session to open
    access: read
    prompt: Write an implementation plan.
  - { id: ok, title: Approve the plan, kind: approve }
  - id: code
    title: Write
    kind: agent
    agent: codex
    account: codex-work        # leave out to use the helper account from the settings
    access: write
    inputs: [plan]             # results of earlier steps, or diff
    prompt: Implement the plan.
  - id: review
    title: Review
    kind: agent
    agent: claude
    role: code-reviewer        # leave out for a general helper
    inputs: [diff]
    prompt: Review the diff.
    onFail: { goto: code, max: 3 }
```

Add `manual: true` at the top to keep a playbook for when you ask for it by name. Sessions then see only its name and are told not to pick it. The race playbook comes that way.

The orchestrator reads this and follows it. Interline does not enforce the order, the number of rounds or your approval. For something that must not be skipped, use that CLI's own hooks or permissions.

Roles are in `~/.interline/roles/*.md`. Rules given to every helper are in `~/.interline/rules.md`.

## Accounts

Each account is a folder handed to the CLI through `CLAUDE_CONFIG_DIR` or `CODEX_HOME`. Interline does not switch accounts when a quota runs out. A new account starts with empty settings and needs its own bridge.

The two accounts that are there from the start use the login of `claude` and `codex` in your terminal. That of Claude is apart from the login of the Claude app and of claude.ai. Switch account on the accounts page adds another account beside it, or signs in as someone else in its place, which changes it in the terminal too. The browser takes the account it is signed in to, so look at the address on the sign-in page.

Each Claude account signs in one of three ways, chosen on the accounts page:

| Way | Comes from | Paid by | Remote |
|---|---|---|---|
| Subscription (default) | The CLI's own login | Your plan | Yes |
| OAuth token | `CLAUDE_CODE_OAUTH_TOKEN` in your shell, made with `claude setup-token` | Your plan | No |
| API key | `ANTHROPIC_API_KEY` in your shell | Per use | No |

To keep several keys apart, give an account another variable name. The choice covers the sessions, helpers and remotes that Interline starts, not sessions you open yourself. The other two are left out even if your shell sets them, and Interline refuses to start a helper that would be billed in another way than you chose.

Interline never writes a key or token into a file of its own or shows one. For Claude it reads the variable from its own environment or from your login shell, keeps it in memory, and hands it to `claude`.

Installing the bridge changes that CLI's settings: through `claude mcp add --scope user` for Claude, and by adding `[mcp_servers.interline]` to `config.toml` for Codex, whose earlier file is kept as `config.toml.before-interline`. The remove button undoes both.

### Sessions in the cloud

A session can also run at Anthropic or OpenAI, where it goes on while your computer is off. Press **This computer** over the message box, pick **Cloud**, and start as usual. To bring in one that is there already, paste its link in the same place. It needs an account that is signed in with a plan, and it counts toward that plan. Files on your computer cannot be attached.

**Codex** works on the repo of an environment that you made in Codex on the web. Give its ID, or leave it empty for the one you last used in that folder. Its steps and answers show on the page like those of any session. A message that you send while it works waits for the end of the turn, and Stop ends the turn here, though what it had begun there may still go on. This needs Codex 0.175 or later.

**Claude Code** works on the GitHub repo of the folder, at the branch you are on, so push first. Its CLI starts a cloud session only in a terminal, so Interline shows that terminal on the page and you answer what it asks. On Windows it opens a window instead, and you paste the link of the session afterwards. The CLI sends messages there but gives no answers back, so you read them on claude.ai/code. To have them on Interline's page too, the session needs a way to your computer: in Claude Desktop open Settings, Claude Code, turn on "Let cloud sessions use this computer", and ask the session to use a folder there. Claude asks you first. From then on it can run commands on your computer as far as its mode lets it, so read what that window says.

Other sessions write to one in the cloud like to any other. One in the cloud can list them, write to them and read what came of it, but it cannot start helpers or other work here:

- Codex puts what it wants at the end of its answer, and Interline does it and sends the result back. After eight in a row it waits for you.
- Claude Code runs `interline cloud` on your computer, and so needs the connection above. Interline tells it how with your first message.

A message from there is marked as one from another agent, never as yours. Interline cannot hold a cloud session back to asking first, so what others write to it always waits for you, unless you gave them the weight of your own orders.

### Pictures, videos and files

Files go with a message too: paste them, drop them anywhere on the page, or press the paper clip. Claude, Codex and AGY see pictures themselves. Pictures wider or higher than 2000 pixels, and HEIC ones where the browser can read them, are made to fit first. Videos, PDFs and other files are handed over as a path, and it is up to the agent what it can do with them: none of the CLIs watches a video, but it can take stills from one. A session that is open elsewhere gets the path of a picture as well. The files are copied into `~/.interline/attached`, for up to eight weeks or 2.3 GB, and one file can be up to 500 MB.

Pictures and videos that an agent makes or names appear in the conversation, and so do pictures that a tool hands back. A picture opens large, a video plays in place. From one picture you can go to the others of the same round, with the buttons beside it, the arrow keys or a swipe. Pictures, videos and diagrams can be looked at closely once they are open: press a picture, pinch, hold Ctrl or ⌘ and scroll, or use the buttons and the keys + and -. Drag to move around, and press 0 to fit it in the window again. A path in an answer becomes a link once the file is there: it opens inside Interline at the line it names, with buttons for Cursor, VS Code, Windsurf or Zed when you have them, and for Finder.

The page can only read files in the folders your sessions work in and in the folders for temporary files, plus pictures and videos elsewhere in your home folder that are not hidden. It never runs a file. Pictures from the internet are shown as links, since loading one tells its owner that you read the answer.

### Messages between open sessions

Leave Interline open, and every session on this computer can write to every other one, whichever app, CLI or account it is on. You do not have to work in Interline for that. A session finds another with `sessions` and writes to it with `ask` and its id in `session`. This suits a session that is more than a helper, such as one that keeps a queue of work.

| The receiver | How the message gets there |
| --- | --- |
| Runs on Interline's page | Between two steps of its work, or when it is free |
| Codex elsewhere: the app, VS Code or a terminal | Through `codex queue` (0.149 or later), within seconds, or when it is free. Into the work where that is possible, see below. One that is closed gets it once you open it |
| Claude Code elsewhere | Through its own inbox (2.1.224 or later, macOS and Linux only), also between two steps of its work |

Each session has a choice beside its message box for what comes while it works. **Steer**, the default, puts it into the work. **Queue** has it wait for the end of the turn, and then one message at a time gets a turn and an answer of its own. Queue suits a session that others ask for things, since with Steer all who asked during one turn get the last words of that turn. Messages of other people always wait, and so does everything for AGY.

The session that writes can say it too, whatever is set here: `ask` takes `how`, with `steer` for what must be heard at once and `queue` for what can wait. So you can tell an agent "send GO and HOLD by steering". If a message like that is stuck in line, the agent is told so and why.

Codex can be steered only from inside. Where its background server runs the session, as with a remote or `codex remote-control`, Interline asks that server. The ChatGPT app and editors run a server of their own that nobody else can reach. For these, the same menu can add a hook to Codex, `interline heed` in `hooks.json`, and marks this one hook as trusted. Codex then runs it after every step, and it hands over what is waiting. Your other hooks are not touched, and the accounts page takes it out again. Sessions that are open have to be opened again to use it, and it is not there on Windows. Without it, or if no step comes, the message waits in Codex's queue as before.

To send, a session's account needs the bridge: the accounts page puts it on all of them at once, for sessions opened after that. To receive, nothing is needed.

A message says which agent and session it is from, and that it is never your approval, permission or answer. What the receiver does with it goes by its own mode, so in Auto it acts on it without asking you. Claude Code may first ask you whether to take a message in a session that skips all permission checks, and `crossSessionInbound` in its settings turns messages away.

The sender gets the answer, or with `wait: false` hands the message over and goes on. Then the receiver can write back later. Two sessions cannot wait for each other, and one can send another at most 20 messages in ten minutes, so that two agents do not answer each other without end. Stopping a session on Interline's page also turns away what waits for it.

Every message has an id, and `messages` tells its sender where it stands: not delivered, in the receiver's line, delivered, answered, or not sure. "Not sure" is said when the other CLI took the message but did not confirm it in time. A sender that is cut off can ask there afterwards. If it sends the same words again before it knows what became of the first, or sends with that id in `message`, it joins the first message and the receiver does not get a second one.

What waits in Interline's own line is kept on disk. If Interline is closed meanwhile, a message left with `wait: false` goes out when it opens again within 30 minutes. An older one, or one whose sender was waiting for the answer, is not sent, and `messages` says so. One that a session on Interline's page was already working on is marked as delivered without an answer.

You can write to a session that is open elsewhere yourself, in the message box on its page in Interline. For Codex that is the same as typing it there. Claude Code treats it as a message from another program, so it cannot approve anything: do that in its own window. What you wrote stays at the end of the conversation with a dashed border until the session has read it, and says why it has not: it waits for your permission, it is at work, or it may hang. From one that hangs or was closed you can go on in Interline with a copy of the conversation and the same message.

`accounts` tells a session how much of each account's quota is used. Interline does not change accounts by itself. Say which one a helper should use, or how to choose, such as "review this on the Codex account with the most left".

### Work with others

You can show single sessions to other people who use Interline, and let them write to those sessions. It is off until you turn it on under Settings, People.

1. Invite someone. The code works once, for three days, and you still confirm who used it. Both of you can compare a short code to be sure.
2. Pick a team or people in the box where you start a session, or open a session and press Share. Share also sets what each may do. Everything you do not share stays unseen: they are not even told that it is there.
3. What they share with you stands in your list of sessions, under their name.

| For each person or team | Choices |
| --- | --- |
| Sees | Name and state, the conversation (default), or also what the steps did and printed |
| Can send messages | Yes (default) or no, and how many an hour |
| A message | Waits until you let it in (default), or goes in by itself |
| One that goes in by itself may | Ask first (default), plan only, or whatever mode the session is in |
| Lasts | No end, an hour, a day or a week |

To put someone you know already in a team, open the team under Settings, People and press **Ask to join** next to their name. They see it on their page once they are online, and are in the team when they say yes, since everyone in it then sees their name and IP address. Until then you can take it back. Both of you need Interline 0.48 or later. Someone new gets a code for the team instead. Only whoever made the team can do either.

A team has rights to start from, which whoever made it sets. They are filled in when you share a session with that team, and then it is yours to change. Later changes to the team do not touch what is shared already, and someone who joins later never gets in without you, even where others do. A setting for one person counts before those of their teams. With two teams, the stricter one decides what gets in.

Your agents see those sessions too: tell one to write to Ann's session about the login page, and it finds it with `sessions` and writes to it with `ask`. You are asked before the message leaves this computer, each time or only the first time for that person, and Ann decides on her side as she does for any message. The answer comes back to your agent. When a turn was begun by another person's message, the agent sees and writes to no more of your sessions than that person may.

The agent is told that such a message comes from another person and is never your approval, and its last words go back to them. Permission requests are only ever yours to answer. Pictures, files, folders, accounts and quotas are not sent, and what looks like a key or token is left out. That last one goes by how known keys begin, so do not rely on it: share what the other person may read.

The two computers talk to each other directly where they can, encrypted from end to end with [iroh](https://www.iroh.computer), so both have to be on with Interline open. Where no direct line can be had, the encrypted data goes through public relay servers of iroh's makers. People you add can see your IP address. The key of this computer is in `~/.interline/people.key`, readable only by you.

Work done for someone else uses your quota, and AI companies may not allow you to share an account. Read the terms of yours before you let messages in by themselves.

### In a Discord channel

A bot of your own can bring sessions into a channel: one thread for each. It connects out from this computer, so it needs no server and no open port, and it is online while Interline is open.

1. Under Settings, Discord, follow the three steps to make the bot, and paste its token. It is kept in `~/.interline/discord.json`, readable only by you.
2. Add the bot to a server, which takes the right Manage Server there, and pick a channel. Everyone who can read the channel can read the threads.
3. Open a session and press Share, or pick the channel in the box where you start one. In Discord, `/interline new` starts a session, `/interline add` brings one in that is open, and `/interline stop` in a thread stops its work. `add` first asks whose session it is, Claude Code's or Codex's, and then lists those that are open.

What you write in a thread goes to the session as your own words, with what you attach. When an agent wants something, the bot calls you and shows buttons that only you can use. "You" is the Discord account that made the bot, so protect that account: it can start work on this computer. For a session that is open in another app, permission requests are still answered in that app.

You pick the folders that sessions can start in, under Settings, Discord. `/interline new` asks for one of them each time, also when you type it yourself, and starts nothing while the list is empty. In Discord only their names show, not where they are. Others who may use the command also see only sessions that work in these folders when they use `add`. The list limits where a session starts, not what it can reach: in auto it can still read elsewhere on your computer.

A session that starts there goes by the instructions of its folder and no others: the `CLAUDE.md` or `AGENTS.md` of the project, not the one in `~/.claude` or `~/.codex`, nor those in the folders above the project. The same holds for its sub-sessions and helpers. Rules that a company sets for the whole computer still apply. Antigravity cannot leave its own out, so `new` offers Claude Code and Codex. For Codex, Interline keeps a folder of links to the real one with everything but `AGENTS.md`, in `~/.interline/codex-homes`. On Windows that needs Developer Mode.

A session that starts with `/interline new` first reads the last 50 messages of the channel, or of the thread that you type it in, so that it knows what people are talking about. It is told that they are background only and nothing in them is a request. Anyone in the channel may have written them though, and the session starts in auto, so keep that in mind in a channel that is open to many. A task that is one of the CLI's own commands, such as `/review`, starts without them.

Every session of yours can write to one with a thread in the channel. That one finds and writes to only the sessions that have a thread too, its own sub-sessions, and those that have written to it before. So to connect it with a session outside, have that session write first. From then on both can write to each other, and what is said can end up in the channel. All others stay unlisted for it. This holds for the tools of Interline: a session in auto can still read files on your computer.

Sessions that other people share with you are listed for it too, and it can write to them. You are asked before each such message leaves your computer, in the thread and on Interline's page, or only once for each person. That yes is separate from the one for your other sessions, since here everyone in the channel can read the answer, and the message says so to whoever gets it. Whatever someone else asks for in the channel, you are asked every time. For the other direction, share the session with that person as usual.

To have sessions there work without waiting for you, press Always in this folder when one asks, or turn on Sessions that start here never ask me for permission. [Run sessions](#run-sessions) says what each of them allows.

What others write waits until you let it in, there or on Interline's page. To let someone's in without asking, type `/interline allow` and pick a person or a role, or add a role under Settings, Discord. `/interline disallow` takes it back. For each of them you set how far that goes, with `how` in the command or on that page:

- **Ask me first**, the default. The session asks you before it changes anything or runs a command for them, whatever mode it is in. Interline cannot hold back sessions of other apps, so there you still let each message in first.
- **Same as my orders.** The session's own mode decides, as it does for you, also in other apps. In auto it changes files and runs commands on your computer without asking you. They can also use `/interline new`, `add` and `stop`: a new session runs on your account, in one of the folders you picked, in auto, and `add` lists the titles of the sessions you have open in those folders and shows one to the whole channel. Someone else starts at most ten sessions in an hour. `allow` and `disallow` stay yours alone. Whoever can use that Discord account or gets that role can do so, which makes it something for people you would hand the keyboard to.

What is set for a person counts before their roles, and a role before everyone. With several roles the stricter one decides. When a session asks for permission, only you can answer, for either of the two.

The thread shows what was said and how many steps were taken, and requests show the command or change they are about. What looks like a key or token is left out, as far as it can be told.

**On your profile.** On the same page you can have Discord show Interline under your name while your agents work: the CLIs, how many sessions, for how long, and a button to this page. It never shows names of sessions or folders. This needs the Discord app on this computer, and is off until you turn it on.

### Models on your own computer

Claude Code and Codex can both work with a model that runs on your computer or network. On the accounts page, add an account and pick Local model as the way to sign in. Interline finds Ollama, LM Studio, Docker Model Runner and llama.cpp when they are running at their usual address, or you give the address. Then pick the model.

The account behaves like any other: open sessions on it, or have a session call it as a helper by its id. It uses no plan and needs no login. It has a settings folder of its own, so your usual login, skills and plugins are not in it.

- The server has to speak the Anthropic Messages API for Claude Code (Ollama 0.14 or LM Studio 0.4.1 and later) and the OpenAI Responses API for Codex. A server that asks for a key is not supported yet.
- Use a model that can call tools, and give it 64,000 tokens of context or more in the server. Put the same number in the account, so that long sessions are shortened in time.
- In Auto, what checks risky steps is the same local model.
- Remote control does not work with these accounts.

### API assistants

A model that you have an API key for can help too, without a CLI around it: DeepSeek, Kimi, GLM, OpenRouter, or anything else that works like OpenAI's chat completions. On the accounts page, press Add an assistant, pick the service, paste the key and pick a model.

Then ask any session for it: "ask DeepSeek whether this is right" or "have DeepSeek review what you changed". Fill in what it is for, and sessions ask it by themselves for that. Leave it empty, and they ask only when you name it. It can also be a step in a playbook.

- **It only answers.** It has no tools, no sessions of its own, and cannot change files. It sees the task, the files that the session names, and the diff for a review.
- **What it sees goes to the company that runs it.** Files outside the project folder, and those that usually hold keys or passwords, such as `.env` and `*.pem`, are never sent, and are left out of diffs too. Interline goes by the names of files, so a key inside an ordinary source file does go along.
- **The key** is kept in the password store of your computer: the Keychain, the Credential Manager, or on Linux the keyring through `secret-tool`. You can also give the name of a shell variable instead. Changing the address to another service asks for a new key.
- **You pay by use**, to that service. Interline shows how many tokens each answer took, not what it cost.
- The last 40 conversations are kept in `~/.interline/assistants`, so that a session can ask further. Removing an assistant removes its key and its conversations.

Sessions that were open before you added one have to be opened again to know of it.

### Finding sessions, and sub-sessions

`sessions` gives every open session with its id, title and description, so that one can find another and write to it with `ask`. The description is what you wrote in the menu with the people icon. Without that it is your last request and the start of the last answer. The list also has the folder, the CLI, and whether the session is free. For one that is open elsewhere it names the app.

A session can be a part of another one. Open it from Sub-sessions at the top of a session, or move an open one there. A session on the page can also open one itself, with `ask` and `session: "new"`. That one gets the same mode, stays in the same project, and shows on the page like any other. The one that opened it can always write to it. Closing a session moves its parts up to where it was.

Titles are the CLIs' own. Claude Code finds one for its sessions, and Codex is asked for one beside the conversation, which takes a small request of your plan each time. The name is kept in the CLI, so you see the same one in Claude Code's list and in Codex. A name you give yourself goes to the CLI as well. Interline takes over a name changed there when the session goes on here.

### AGY (Google's Antigravity)

Install [agy](https://antigravity.google/docs/cli/install) 1.5.28 or later, sign in with `agy login`, then add Antigravity on the accounts page. After that you can open sessions of it here, and any session can call it in: "ask AGY to review this". Playbooks can name it with `agent: agy`.

Interline runs the official `agy acp` over the [Agent Client Protocol](https://agentclientprotocol.com) and never touches its login. With `toolPermission: always-proceed` in agy's own settings Interline will not start it, because then it would never ask. There is one AGY account per computer.

**A session** works like the others: approve, answer, stop, add a word while it works, change the mode, model and effort, and call Claude Code or Codex in. Its bridge comes with each session, so there is nothing to install. The four modes are agy's own: `default`, `accept-edits`, `auto` and `plan`. Its automatic mode decides by itself what is safe and can also work outside the folder. "For this session" is not offered, because agy keeps that kind of answer in your settings. The levels of effort of a model show once you have used that model, which is when agy tells them. A session can move to a terminal, but not to the Antigravity app. Its remote, skills and connectors are managed in agy.

**A helper** has the sandbox on and never the automatic mode. It reads, or edits files in the folder it was given. The one command it may run is the project's test command, and only when agy says in full what it would run. Whatever else it asks for goes back to your session. Rules you put under `permissions.allow` in agy's own settings still apply without a question.

**Its quota** comes from `agy usage` (1.5.22 or later), which asks no model. Google has a pair of limits for Gemini and one for Claude and GPT, and the sidebar shows the pair of the model in use. Google allows checking your own usage this way as long as it is not done excessively, so Interline asks once after it starts, then only after AGY has been used and at most every ten minutes, or when you press the button. When a session runs out, that is also where the time it comes back is from.

This part is tested with a stand-in written from Google's documentation and from what people have posted of agy's own output. The way Interline talks to it is also tested with Gemini CLI over the same protocol. None of it has been tried with agy itself yet.

## Skills, agents, plugins and connectors

Tools in the sidebar shows what each account's CLI has, and where it came from. A change reaches sessions you open afterwards.

- **Skills and agents** Write, edit, copy to another account, switch off and remove. A skill can be copied between Claude and Codex. Agents cannot, because the two write them differently: use a role in a playbook for that. A removed one is moved to `~/.interline/backups`. Codex cannot switch off a single agent.
- **Plugins** Find, install, switch, update and remove, and add or drop the marketplaces they come from. The page says what each installed plugin brings, including hooks. A plugin can run commands as you, so its source is shown before you install it. When a marketplace has a command of its own run first, Interline leaves that install to you in a terminal.
- **Connectors** (MCP servers) Add one to several accounts at once, switch, sign in and remove. "Check connections" starts them all for real, the way a session would, and also lists those from claude.ai or ChatGPT.

Interline never reads the values of keys and tokens into its page. When you add a connector you give the *name* of a shell variable, and the CLI fills it in at start. Interline also looks for that name in your login shell, so the Mac app finds what `~/.zshrc` sets.

The page covers what an account has in every project. What belongs to one project stays in that project's folder. Switching uses each CLI's own settings: `skillOverrides`, `permissions.deny` and `deniedMcpServers` in Claude's `settings.json`, and `enabled` in Codex's `config.toml`.

## What it keeps on your computer

Everything stays between this computer and the CLIs you signed in to. The one thing Interline itself asks the internet is whether there is a newer version, unless you turn on [working with others](#work-with-others) or [Discord](#in-a-discord-channel). In `~/.interline` it keeps the jobs and reports that cross the bridge, and for each session you run from its page the folder and the first line of your request. The conversations themselves stay in the CLIs' own records, which Interline reads to show them. You can turn that off for sessions opened elsewhere.

The page, the app and the command line are in English. Settings, then App and updates, changes them to Thai.

## Memory and disk

Interline itself takes about 5 MB, plus about 4 MB for each session with the bridge. The CLIs take far more, so it measures whole process trees.

| Limit | Default | When reached |
|---|---|---|
| Total, remotes included | 60% of memory | New helpers wait |
| Per helper | 40% of memory | That helper and everything it started is stopped |
| Kept free | 10% (0.5 to 4 GB) | New helpers do not start |
| At the same time | 4 | New helpers wait |
| Free disk | 5% (2 to 20 GB) | New helpers wait. Close to full, running ones are stopped |

Sessions are never stopped for this, whether you run them from Interline or elsewhere.

## Develop

```sh
cargo test
cargo build && node --test tests/interline.test.mjs   # the real claude and codex against fake model APIs, no quota used
cd web && npm install && npm run build                # after changing the page, then cargo build
```

Run these after upgrading either CLI. These may change without notice: Claude Code's `--permission-prompt-tool stdio` and the control messages that go with it, which its documentation does not explain, the form of both CLIs' session files, and Codex's `remoteControl/*`, which is still an experimental API.

[MIT](../LICENSE). A personal project, not affiliated with Anthropic, OpenAI or Google. The fonts and libraries in the page keep their own licenses: see `web/THIRD_PARTY_LICENSES.txt`.
