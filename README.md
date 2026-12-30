# stet

`stet` is a read-only companion TUI for inspecting an agent's changes.

The agent runs in one terminal pane, but you still open an editor just to answer basic questions:

- What files are in this repo?
- What changed?
- What did the agent touch most recently?

`stet` is meant to sit in the next pane and answer those questions without becoming part of the agent loop. It does not review code, approve changes, talk to the agent, or manage a workflow. It shows you the repo and the diff. You decide what to say next.

Stet is the proofreader's mark for "let it stand": strike a word out, add dots beneath, and it stays.

![stet showing the repo tree beside a diff of a changed file](docs/public/screenshots/stet.png)

## What it does

- Shows the full repo tree, including tracked files and untracked files that are not ignored by git.
- Marks changed files in place, with staged, unstaged, mixed, and untracked states.
- Opens unchanged files read-only, with syntax highlighting for about 190 languages.
- Opens changed files as diffs, with the changed words in each modified line marked, and a toggle for the full file.
- Renders a Markdown file as a document with `p`, for reading the plans and specs an agent writes.
- Draws a PNG, JPEG, WebP, or GIF image above its type, dimensions, and size (a changed image shows its old and new versions side by side), shows any other binary file as that metadata alone, and opens either in the OS default app with `O`.
- Finds text within the open file, and searches file contents across the repo, scoped to the changes or the whole tree.
- Switches scope from a picker (all changes, staged, unstaged, since launch, or the last commit) and between git worktrees in place.
- Opens a folder of repositories (such as `~/GitHub`) in the one whose `HEAD` moved most recently, in any of its worktrees. The same picker lists them all, looks inside one with `tab`, and switches with `enter`.
- Shows which worktree an agent is working in: the picker ranks worktrees by how recently each was touched (an edit, a commit, a checkout), busiest first, each with its age beside it.
- Shows what each worktree is for: the picker names the Claude Code, opencode, or Codex session that works there. It also says when a Claude Code or opencode session is busy or waiting for you, in this repository or another one.
- Watches the filesystem and refreshes as the agent changes files, keeping the current file and selection stable.
- Marks recent activity and lets you jump to the latest touched file.
- Rearranges its own layout: the tree docks to any edge and resizes along it, with `d` cycling it clockwise, `m` toggling zoom on the focused pane, and `ctrl-s` persisting the arrangement.
- Copies text to paste back to the agent: a drag copies what it selects, and `y` copies a reference (`path` in the tree, `path:line` or `path:line-line` in the viewer).

## Install

```sh
# standalone binary (macOS / Linux, no runtime needed)
curl -fsSL https://raw.githubusercontent.com/jimmy-guzman/stet/main/install.sh | bash

# npm (works with npm, bun, pnpm, yarn; pulls a prebuilt binary)
npm i -g @jimmy.codes/stet

# homebrew
brew install jimmy-guzman/tap/stet
```

Run `stet` in any directory. In a Git repository it shows diffs and history. In a plain folder it opens a live file tree and read-only viewer, or, when the folder holds repositories, the one whose `HEAD` moved most recently. Press `ctrl-p` to find a file or `ctrl-f` to search its contents. Run `stet upgrade` to update in place.

On launch, stet opens the first changed file in the current scope. If the scope has no changes, stet opens the repo's root `README.md` when available. For the file a switch with `w` opens, see [Open a file](https://stet.jimmy.codes/docs/guides/search-and-navigation#open-a-file).

## Documentation

Full documentation lives at **[stet.jimmy.codes](https://stet.jimmy.codes)**:

- [Getting started](https://stet.jimmy.codes/docs): install, usage, flags, and requirements
- [Guides](https://stet.jimmy.codes/docs/guides/reading-files-and-diffs): reading files and diffs, search and navigation, panes and layout, scopes and worktrees, and themes
- [Keybindings](https://stet.jimmy.codes/docs/reference/keybindings): every shortcut (or press `?` in the app)
- [Configuration](https://stet.jimmy.codes/docs/reference/configuration): themes, file associations, icons, keybindings, and editor setup at `~/.config/stet/config.jsonc` (or `config.json`)

## Requirements

- Git for repository features
- a Nerd Font for the tree's file-type icons (optional; use `--no-icons` without one)

## Development

The TUI uses OpenTUI with SolidJS. `@pierre/trees` owns the tree hierarchy, focus, and expansion, and supplies the default file icons that stet's own icon rules extend. Stet renders its visible rows and keeps Git metadata and viewer navigation in state.

```sh
bun install
bun run stet             # run from source (the TUI lives in packages/tui)
bun run check            # format, lint, tests, typecheck + knip
bun run build:dist       # build standalone binaries for all targets
```

`bun install` also wires up git hooks (via [lefthook](https://lefthook.dev)): `pre-commit` runs `ultracite fix` on staged files, `pre-push` typechecks the whole repo and runs knip.

## Non-goals

`stet` reads which agent sessions exist, and never talks to an agent. It has no approvals, no accept/reject protocol, no generated review explanations, no PR workflow, and no database. The agent never hears from `stet`, only from you.
