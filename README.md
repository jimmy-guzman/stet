# stet

`stet` is a read-only companion TUI for coding agents. The agent runs in one terminal pane, and stet runs in the next pane.

stet does two jobs. It shows what the agent changes while the agent works. It also lets you read any file in the repository, the way an editor does, without the editing. stet does not review code, approve changes, or talk to the agent. You read what changed, and you decide what to tell the agent next.

The name comes from the proofreader's mark for "let it stand": strike a word out, add dots beneath, and it stays.

![stet showing the repo tree beside a diff of a changed file](docs/public/screenshots/stet.png)

## What it does

Watch an agent work:

- Updates the tree and the diff live as the agent edits, stages, and commits. The open file and the caret stay where they are.
- Marks each changed file in the tree with its kind of change and its stage state. A fading dot marks the newest changes, and `.` opens the newest one.
- Lists the worktrees of the repository with the most recently touched first, so the worktree an agent works in is at the top.
- Opens a folder of repositories, such as `~/GitHub`, in the most recently active one, and switches between them.

Read the changes:

- Opens a changed file as a diff, with the changed words marked, and switches to the full file with `v`.
- Compares against what you choose: uncommitted, staged, or unstaged changes, everything since stet started, the last commit, or any recent commit.
- Folds code by structure, and expands the unchanged lines between changes.
- Draws PNG, JPEG, WebP, and GIF images, with the old and new versions side by side for a changed image.

Find your way:

- Shows every file in the repository, and opens any file read-only with syntax highlighting for about 190 languages.
- Opens a file by name with `ctrl-p`, finds text in a file with `/`, and searches the repository with `ctrl-f`.
- Goes back and forward through the files and lines that you visited.
- Browses any folder, with or without Git.

Point the agent at code:

- Copies selected text when you release the mouse button.
- Copies a reference with `y`: `path` in the tree, `path:line` or `path:line-line` in the viewer.
- Opens the file in your terminal editor with `e`, in your IDE with `o`, or in the default app with `O`.

## Install

```sh
# standalone binary (macOS / Linux, no runtime needed)
curl -fsSL https://raw.githubusercontent.com/jimmy-guzman/stet/main/install.sh | bash

# npm (works with npm, bun, pnpm, yarn; pulls a prebuilt binary)
npm i -g @jimmy.codes/stet

# homebrew
brew install jimmy-guzman/tap/stet
```

Run `stet` in the folder that your agent works in. Press `?` to see the keys. Run `stet upgrade` to update in place.

## Documentation

The full documentation is at [stet.jimmy.codes](https://stet.jimmy.codes):

- [Getting started](https://stet.jimmy.codes/docs): install, first run, command-line options, and requirements
- [Workflow](https://stet.jimmy.codes/docs/workflow/watch-an-agent): watch an agent work, read the changes, find your way, and point the agent at code
- [Customize](https://stet.jimmy.codes/docs/customize/layout): the layout and themes
- [Keybindings](https://stet.jimmy.codes/docs/reference/keybindings): every key, or press `?` in the app
- [Configuration](https://stet.jimmy.codes/docs/reference/configuration): every key of `~/.config/stet/config.jsonc`
- [Troubleshooting](https://stet.jimmy.codes/docs/reference/troubleshooting): icons, the clipboard, images, and configuration problems

## Requirements

- Git for diffs, scopes, worktrees, and recent activity. Without Git, stet browses folders.
- A Nerd Font for the file-type icons. This is optional. Without one, use `--no-icons`.

## Development

The TUI uses OpenTUI with SolidJS. `@pierre/trees` owns the tree hierarchy, focus, and expansion, and supplies the default file icons that stet extends. stet renders the visible rows and keeps Git metadata and viewer navigation in state.

```sh
bun install
bun run stet             # run from source (the TUI lives in packages/tui)
bun run check            # format, lint, tests, typecheck + knip
bun run build:dist       # build standalone binaries for all targets
```

`bun install` also installs the Git hooks through [lefthook](https://lefthook.dev). `pre-commit` runs `ultracite fix` on staged files. `pre-push` runs the typecheck on the whole repository and runs knip.

## Non-goals

stet is not an agent integration. It has no approvals, no accept or reject protocol, no generated review explanations, no PR workflow, and no database. The agent never hears from stet, only from you.
