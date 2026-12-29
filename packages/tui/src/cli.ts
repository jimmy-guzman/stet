import { parseArgs } from "node:util";

import { keyHelpGroups } from "@/help/keys";

export type ScopeKind =
  | "unstaged"
  | "staged"
  | "all"
  | "session"
  | "last-commit"
  | "commit";

// Picker order, also the single source of truth for the scope list. Grouped for the
// Menu: the "changes" scopes (all/staged/unstaged) then the "history" scopes
// (session/last-commit); the menu draws its section headers off this split. `commit`
// Is absent: it is entered through the picker's commit drill-down, never applied as a
// Top-level row (so `indexOf` a `commit` scope is a benign -1).
export const scopeKinds: readonly ScopeKind[] = [
  "all",
  "staged",
  "unstaged",
  "session",
  "last-commit",
];

export interface DiffScope {
  kind: ScopeKind;
  ref: string;
  /** The right-hand ref, set for the range scopes (`last-commit` and `commit`). */
  headRef?: string;
}

export interface CliOptions {
  editor: string | undefined;
  help: boolean;
  icons: boolean;
  ide: string | undefined;
  /** Long line handling: `scroll` (default) or `wrap`. */
  overflow: "scroll" | "wrap";
  scope: DiffScope;
  requiresGit: boolean;
  version: boolean;
}

export type Command =
  | { kind: "run"; options: CliOptions }
  | { kind: "upgrade" };

/**
 * Splits the reserved `upgrade` subcommand from the default TUI invocation before `parseCliArgs` runs,
 * so the "single positional = git ref" grammar never has to disambiguate it. `upgrade` takes no
 * further arguments.
 */
export const parseCommand = (args: string[]): Command => {
  if (args[0] !== "upgrade") {
    return { kind: "run", options: parseCliArgs(args) };
  }

  const [, extra] = args;

  if (extra !== undefined) {
    throw new Error(
      extra.startsWith("-")
        ? `Unknown option: ${extra}`
        : `Unexpected argument: ${extra}`
    );
  }

  return { kind: "upgrade" };
};

const scopeKind = (staged: boolean, unstaged: boolean): ScopeKind => {
  if (staged) {
    return "staged";
  }

  if (unstaged) {
    return "unstaged";
  }

  return "all";
};

export const parseCliArgs = (args: string[]): CliOptions => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    args,
    options: {
      editor: { type: "string" },
      help: { short: "h", type: "boolean" },
      ide: { type: "string" },
      "no-icons": { type: "boolean" },
      staged: { type: "boolean" },
      unstaged: { type: "boolean" },
      version: { short: "v", type: "boolean" },
      wrap: { type: "boolean" },
    },
    strict: true,
  });

  if (positionals.length > 1) {
    throw new Error(`Unexpected argument: ${positionals[1]}`);
  }

  const staged = values.staged === true;
  const unstaged = values.unstaged === true;

  if (staged && unstaged) {
    throw new Error("--staged and --unstaged are mutually exclusive");
  }

  const kind = scopeKind(staged, unstaged);

  return {
    editor: requireNonEmptyValue("--editor", values.editor),
    help: values.help ?? false,
    icons: values["no-icons"] !== true,
    ide: requireNonEmptyValue("--ide", values.ide),
    overflow: values.wrap === true ? "wrap" : "scroll",
    requiresGit: staged || unstaged || positionals.length > 0,
    scope: {
      kind,
      ref: requireNonEmptyValue("<ref>", positionals[0]) ?? "HEAD",
    },
    version: values.version ?? false,
  };
};

// A blank command template (`--editor=`) or a blank positional (`stet ""`) parses to an empty
// String. Stet rejects that as a usage error even though parseArgs accepts it: a blank ref would
// Otherwise reach git as one and be reported back as an unknown ref that names nothing.
const requireNonEmptyValue = (name: string, value: string | undefined) => {
  if (value !== undefined && value.trim() === "") {
    throw new Error(`${name} requires a non-empty value`);
  }

  return value;
};

// A repository with no commits diffs against the empty tree, which is stet's own substitution and
// Never a ref anyone typed, so it reads as the absence of a commit rather than as a sha (40
// Characters in a SHA-1 repository, 64 in a SHA-256 one, either of which crowds the branch off the
// Line, since the width budget shrinks the branch before the scope).
//
// The test is against **this scope's own ref**, never against `state.headUnborn`. The two can
// Disagree: `headUnborn` describes the base `all`/`staged` would take, while a scope picked from
// The menu during the startup load carries whatever `baseRef` held at the moment it was picked, and
// The startup batch deliberately leaves a user-touched scope alone. Labelling off the signal there
// Names a base git was never given.
const refLabel = (ref: string, emptyTree: string) =>
  ref === emptyTree ? "no commits yet" : ref;

/**
 * The active scope, named for the header.
 *
 * @param emptyTree - This repository's empty tree, so a ref holding stet's substitution reads as the
 *   absence of a commit. Required rather than optional, because omitting it prints a bare 40- or
 *   64-character sha into the densest row in the app.
 */
export const scopeLabel = (scope: DiffScope, emptyTree: string) => {
  if (scope.kind === "staged") {
    return `staged vs ${refLabel(scope.ref, emptyTree)}`;
  }

  if (scope.kind === "unstaged") {
    return "unstaged";
  }

  if (scope.kind === "session") {
    return "since session start";
  }

  if (scope.kind === "last-commit") {
    return "last commit";
  }

  // The header shows the commit's subject via commitScopeLabel; this short
  // Sha form is the fallback for any other caller (e.g. the search pane).
  if (scope.kind === "commit") {
    return `commit ${scope.headRef?.slice(0, 7) ?? ""}`;
  }

  return `uncommitted vs ${refLabel(scope.ref, emptyTree)}`;
};

// Ref-agnostic row labels for the scope picker (the active scope's full,
// Ref-bearing label still shows in the header via scopeLabel).
export const scopeMenuLabel = (kind: ScopeKind) => {
  if (kind === "staged") {
    return "staged";
  }

  if (kind === "all") {
    return "uncommitted";
  }

  if (kind === "session") {
    return "since session start";
  }

  if (kind === "last-commit") {
    return "last commit";
  }

  return "unstaged";
};

// Renders the `?` overlay registry (`keyHelpGroups`) as the `--help` Keys section,
// So the two never drift, current rebinds included. Combos align to the widest one
// By display width (wide glyphs like the arrows count correctly), grouped under
// Each section heading.
const keyBindingsHelp = () => {
  const groups = keyHelpGroups();

  const width = Math.max(
    ...groups.flatMap((group) =>
      group.entries.map((entry) => Bun.stringWidth(entry.combo))
    )
  );

  return groups
    .map(
      (group) =>
        `  ${group.heading}:\n${group.entries
          .map(
            (entry) =>
              `    ${entry.combo}${" ".repeat(width - Bun.stringWidth(entry.combo) + 2)}${entry.description}`
          )
          .join("\n")}`
    )
    .join("\n\n");
};

export const helpText = () =>
  `stet - read-only companion TUI for inspecting an agent's changes

Usage:
  stet
  stet <ref>
  stet --staged [ref]
  stet --unstaged
  stet --no-icons        (disable Nerd Font file-type icons in the tree)
  stet --wrap            (wrap long lines in the viewer instead of overflowing)
  stet --editor <template>
  stet --ide <template>
  stet upgrade           (self-update to the latest release)

Commands:
  upgrade
      Update stet to the latest release using the channel it was installed
      through: a standalone install re-runs the install script, an npm install
      runs npm, and a Homebrew install runs brew upgrade. If the install
      channel cannot be determined, it prints the upgrade commands instead.
      Checks the latest GitHub release first and does nothing when already up
      to date.

Options:
  --editor <template>
      Command template for the terminal editor (e key). The renderer
      suspends, hands the TTY to the editor, then resumes when it exits.
      Use {file} for the path and {line} for the line number.
      Examples:
        --editor "vim +{line} {file}"
        --editor "nvim +{line} {file}"
        --editor "nano +{line} {file}"
      Falls back to STET_EDITOR, then $EDITOR / $VISUAL (with known-editor
      heuristics for the line arg format), then vim.

  --ide <template>
      Command template for a GUI / IDE (o key). Spawns the process and
      returns immediately; the renderer stays live in its pane.
      Use {file} for the path, {line} for the line, and {repo} for the
      repo root so the IDE opens the file as a workspace (a bare
      code / cursor / zed / idea already does).
      Examples:
        --ide "code {repo} --goto {file}:{line}"
        --ide "zed {repo} {file}:{line}"
        --ide "idea {repo} --line {line} {file}"
      Falls back to STET_IDE, then $VISUAL when it differs from $EDITOR.
      If nothing is configured, o does nothing.

Keys:
${keyBindingsHelp()}

Outside a Git repository, stet browses and searches the current folder.

The whole repo renders as a tree with changes overlaid; open any file
read-only. The view is live: files, diffs, and recency markers refresh as an
agent edits, and checks re-run after the repo goes quiet.
`;
