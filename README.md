# stet

`stet` is a read-only companion TUI for coding agents. Run your agent in one terminal pane and stet in the next. stet shows what the agent changes, live, and lets you read any file. It never writes to the repository or talks to the agent.

The name is the proofreader's mark for "let it stand".

![stet showing the repo tree beside a diff of a changed file](docs/public/screenshots/stet.png)

## What it does

- Updates live as the agent edits, stages, and commits, and marks the newest changes.
- Opens changed files as diffs, against any scope or commit, and any other file as source.
- Puts the worktree an agent works in at the top of the `w` list.
- Finds files with `ctrl-p`, text with `/`, and searches the repository with `ctrl-f`.
- Copies code, or a `path:line` reference with `y`, to paste back to the agent.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/jimmy-guzman/stet/main/install.sh | bash
npm i -g @jimmy.codes/stet
brew install jimmy-guzman/tap/stet
```

Run `stet` in the folder that your agent works in. Press `?` for the keys.

Docs: [stet.jimmy.codes](https://stet.jimmy.codes).

## Development

```sh
bun install
bun run stet    # run from source
bun run check   # format, lint, tests, typecheck, knip
```

## Non-goals

No approvals, no accept or reject, no review explanations, no PR workflow, no database. The agent never hears from stet, only from you.
