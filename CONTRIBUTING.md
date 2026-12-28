# Contributing

Bug reports, ideas and code are all welcome, in English or Thai.

## Report a bug

[Open an issue](https://github.com/jukkraputp/interline/issues/new/choose) with the version of Interline, of `claude` and of `codex`, your system, and what you did. Many problems come from a new version of one of the CLIs, so those numbers matter. Leave out keys, tokens and anything private from your conversations.

## Build it

You need Rust 1.95 or later, and Node 22 or later for the page and the tests.

```sh
cargo build
./target/debug/interline
```

The page is in `web`. After changing it:

```sh
cd web && npm install && npm run build && cd .. && cargo build
```

## Test it

```sh
cargo test
cargo build && node --test tests/interline.test.mjs
```

The second one drives the real `claude` and `codex` against scripted models, so it needs both installed and uses no quota.

## Send a change

- Keep it to one thing, and say what was wrong before.
- Add a test where behaviour changes.
- Every text a person sees is there in English and Thai, side by side in `tr("English", "ไทย")`. If you know only one of them, write that one and say so in the pull request.
- For something large, start with a [discussion](https://github.com/jukkraputp/interline/discussions) first, so that no work is wasted.

Interline has a few lines it does not cross: it runs the official CLIs and never signs in for them, it does not store the keys of AI accounts, it does not switch accounts by itself when a limit is reached, and only the owner of a session answers its permission requests.
