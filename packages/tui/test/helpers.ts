import { Database } from "bun:sqlite";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { Effect, Layer } from "effect";
import { batch } from "solid-js";

import type { DiffScope } from "@/cli";
import { registerClipboard } from "@/clipboard/registry";
import { File, FileLive } from "@/file/service";
import type { ChangedFile, GitModel } from "@/git/model";
import {
  emptyTreeForFormat,
  parseRepoContext,
  repoContextArgs,
} from "@/git/repo";
import type { GitObjectFormat } from "@/git/repo";
import { Git, GitLive } from "@/git/service";
import { defaultExpandedDirectories, expandAncestorsForPath } from "@/git/tree";
import type { FileTreeRow } from "@/git/tree";
import type { Worktree } from "@/git/worktree";
import { ProcessLive } from "@/process";
import { state } from "@/state";
import { stripGitEnv } from "@/utils/env";

const GitTestLive = GitLive.pipe(Layer.provide(ProcessLive));
const FileTestLive = FileLive.pipe(Layer.provide(ProcessLive));

/**
 * Run the File service against a fixture repo's git-show path, the same path the app uses for
 * deleted files, so tests exercise the production classification.
 */
export const loadGitShowContent = async (repoRoot: string, file: string) =>
  await Effect.runPromise(
    File.pipe(
      Effect.flatMap((service) =>
        service.content(repoRoot, file, {
          full: false,
          gitSpec: `HEAD:${file}`,
        })
      ),
      Effect.provide(FileTestLive)
    )
  );

/**
 * Run the Git service against a fixture repo, the same path the app uses, so tests exercise the
 * production load instead of a mock.
 */
export const loadModel = async (repoRoot: string, scope: DiffScope) =>
  await Effect.runPromise(
    Git.pipe(
      Effect.flatMap((git) => git.loadModel(repoRoot, scope)),
      Effect.provide(GitTestLive)
    )
  );

export const loadWorktrees = async (repoRoot: string) =>
  await Effect.runPromise(
    Git.pipe(
      Effect.flatMap((git) => git.worktrees(repoRoot)),
      Effect.provide(GitTestLive)
    )
  );

export const loadWorktreeSummaries = async (
  worktrees: readonly Worktree[],
  repoRoot: string
) =>
  await Effect.runPromise(
    Git.pipe(
      Effect.flatMap((git) => git.worktreeSummaries(worktrees, repoRoot)),
      Effect.provide(GitTestLive)
    )
  );

export const loadRecentCommits = async (repoRoot: string, limit: number) =>
  await Effect.runPromise(
    Git.pipe(
      Effect.flatMap((git) => git.recentCommits(repoRoot, limit)),
      Effect.provide(GitTestLive)
    )
  );

export const loadFileDiff = async (
  repoRoot: string,
  scope: DiffScope,
  changed: ChangedFile
) =>
  await Effect.runPromise(
    Git.pipe(
      Effect.flatMap((git) => git.fileDiff(repoRoot, scope, changed)),
      Effect.provide(GitTestLive)
    )
  );

export const loadBinaryMeta = async (
  repoRoot: string,
  scope: DiffScope,
  changed: ChangedFile
) =>
  await Effect.runPromise(
    Git.pipe(
      Effect.flatMap((git) => git.binaryMeta(repoRoot, scope, changed)),
      Effect.provide(GitTestLive)
    )
  );

/**
 * The repository context git reports for a fixture, read with the preflight's own command, since
 * the common dir is `<root>/.git` and the root its own main worktree only in a main checkout: a
 * linked worktree shares its main checkout's, and a bare clone's worktrees share the bare dir, with
 * no main worktree unless that dir is `<folder>/.git`. Undefined for a model with no repository or no directory behind it, which
 * `spawnSync` reports as no stdout (a missing directory) or an empty one (not a repository), where
 * `execFileSync` would throw.
 */
const contextOf = (repoRoot: string) =>
  repoRoot === ""
    ? undefined
    : parseRepoContext(
        spawnSync("git", repoContextArgs().slice(1), {
          cwd: repoRoot,
          encoding: "utf-8",
          env: stripGitEnv(process.env),
        }).stdout ?? ""
      );

/**
 * State is a global singleton, so render tests seed it fresh (and reset the UI signals that might
 * bleed from a prior test) before rendering App. Mirrors the startup seeding in main.tsx.
 */
export const seedState = (
  model: GitModel,
  scope: DiffScope,
  emptyTree = emptyTreeForFormat("sha1"),
  objectFormat: GitObjectFormat = "sha1"
) => {
  const selected = model.changed[0]?.path ?? model.repoFiles[0]?.path;

  const baseExpanded = defaultExpandedDirectories(
    model.changed.map((file) => file.path)
  );

  const expanded =
    selected === undefined
      ? baseExpanded
      : expandAncestorsForPath(baseExpanded, selected);

  const context = contextOf(model.repoRoot);
  const commonDir = context?.commonDir ?? "";

  batch(() => {
    state.setScope(scope);
    state.setCommonDir(commonDir);
    state.setLaunchBase({ commonDir, ref: scope.ref });
    state.setSessionBase("HEAD");
    state.setScopeMenuOpen(false);
    state.setScopeMenuIndex(0);
    state.setScopeMenuView("kinds");
    state.setCommits([]);
    state.setIconsEnabled(true);
    state.setChangesOnly(false);
    state.setNotice(undefined);
    state.setGitModel(model);
    state.setRepoRoot(model.repoRoot);
    // A synthetic model with no repository behind it stands as its own main worktree.
    state.setMainWorktreePath(context?.mainWorktreePath ?? model.repoRoot);
    // Most fixture repos are a plain `git init`; a SHA-256 one passes its own.
    state.setEmptyTree(emptyTree);
    state.setObjectFormat(objectFormat);
    state.setCurrentWorktreeDeleted(false);
    state.setLastChange(Date.now());
    state.seedNav(selected);
    state.focusTreeNode(selected === undefined ? "" : `file:${selected}`);
    state.setExpandedDirectories(expanded);
    state.setFileView(false);
    state.setFullContentPaths(new Set<string>());
    state.setFocusedPane("tree");
    state.setFileComboboxOpen(false);
    state.setFileComboboxQuery("");
    state.setFileComboboxIndex(0);
    state.setWorktreeComboboxOpen(false);
    state.setWorktreeComboboxIndex(0);
    state.setWorktreeComboboxQuery("");
    state.setWorktrees(undefined);
    state.setWorktreeSummaries(new Map());
    state.setHelpDialogOpen(false);
    state.setCursorIndex(0);
    state.closeSearch();
    state.setSearchQuery("");
    state.setSearchGlob("");
    state.setSearchIndex(0);
    state.setSearchScrollTop(0);
    state.setSidebarScrollTop(0);

    if (state.searchRegex()) {
      state.toggleSearchRegex();
    }

    if (state.searchCaseSensitive()) {
      state.toggleSearchCase();
    }

    if (state.searchScope() !== "changed") {
      state.toggleSearchScope();
    }

    state.setThemeComboboxQuery("");
    state.setThemeComboboxIndex(0);
  });
};

export const focusedRow = (): FileTreeRow | undefined => state.focusedTreeRow();

export const runGit = (repoRoot: string, args: string[]) => {
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Stet Test",
      "-c",
      "user.email=stet-test@example.com",
      ...args,
    ],
    {
      cwd: repoRoot,
      env: stripGitEnv(process.env),
      stdio: "ignore",
    }
  );
};

const fixtureRepoRoots = new Set<string>();

export const sweepFixtureRepos = () => {
  for (const repoRoot of fixtureRepoRoots) {
    rmSync(repoRoot, { force: true, recursive: true });
  }

  fixtureRepoRoots.clear();
};

/**
 * A fixture repository, swept by the preload's `afterEach` however the test ends (a timeout or a
 * failed assertion never reaches a test's own `finally`, which is why cleanup lives there).
 *
 * @param objectFormat - Git's hash algorithm, for the SHA-256 cases where the empty tree is a
 *   different object than the SHA-1 one.
 * @param commit - Whether to commit the seeded files. `false` leaves `HEAD` unborn, the state the
 *   commitless cases need.
 */
export const createFixtureRepo = (
  prefix: string,
  files: Record<string, string>,
  { commit = true, objectFormat = "sha1" } = {}
) => {
  /**
   * Realpath, because that is what the app gets: it takes repoRoot from `git rev-parse
   * --show-toplevel`, and git resolves symlinks (on macOS /var/folders is a link to /private/var).
   * A fixture rooted at the unresolved path would not match the paths git reports back, so anything
   * comparing the two (the picker's current-worktree marker, a worktree summary's key) would miss.
   */
  const repoRoot = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  fixtureRepoRoots.add(repoRoot);

  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(repoRoot, file)), { recursive: true });
    writeFileSync(path.join(repoRoot, file), content);
  }

  // A pinned branch, so a test naming `main` passes whatever `init.defaultBranch` the machine has (CI's is `master`).
  runGit(repoRoot, [
    "init",
    "--initial-branch=main",
    `--object-format=${objectFormat}`,
  ]);
  /**
   * Since git 2.47 every commit detaches `git maintenance run --auto`, which can keep writing into
   * `.git` after the commit returns. Racing the sweep's `rmSync`, it re-creates the directory, so the
   * fixture outlives the sweep with no error (about 1 in 100 locally; it failed macOS CI on #386).
   * Repo-local, so it holds for every later commit in the fixture, including tests that spawn git
   * themselves; an environment override would not, since `stripGitEnv` drops every `GIT_*` name.
   */
  runGit(repoRoot, ["config", "maintenance.auto", "false"]);

  if (commit) {
    runGit(repoRoot, ["add", "."]);
    runGit(repoRoot, ["commit", "-m", "fixture"]);
  }

  return repoRoot;
};

interface FrameSource {
  renderOnce: () => Promise<void>;
  captureCharFrame: () => string;
}

/**
 * `maxAttempts` defaults to the same headroom already proven necessary for the slower call sites
 * (search debounce, watcher/scope re-checks) that pass an explicit override: a fixed low ceiling at
 * a nominal per-tick cost silently shrinks on a slower/loaded runner (macOS CI has flaked this way),
 * well under the generous per-test timeout callers already declare.
 */
export const makeSettleUntil =
  ({ renderOnce, captureCharFrame }: FrameSource) =>
  async (
    label: string,
    predicate: (frame: string) => boolean,
    minAttempts = 1,
    maxAttempts = 400
  ) => {
    let frame = "";

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- polling retry: each tick must complete before the next check
      await Bun.sleep(10);
      // oxlint-disable-next-line no-await-in-loop -- polling retry: each tick must complete before the next check
      await renderOnce();
      frame = captureCharFrame();

      if (attempt + 1 >= minAttempts && predicate(frame)) {
        return frame;
      }
    }

    throw new Error(`timed out waiting for ${label}\n\n${frame}`);
  };

/**
 * Render `frames` ticks and hand each frame to `check`: the counterpart of `makeSettleUntil` for
 * asserting that something never appears (a flash, a premature preview) across a stretch of frames.
 */
export const makeHoldFor =
  ({ renderOnce, captureCharFrame }: FrameSource) =>
  async (frames: number, check: (frame: string) => void) => {
    for (let attempt = 0; attempt < frames; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each frame must render before it is checked
      await Bun.sleep(10);
      // oxlint-disable-next-line no-await-in-loop -- each frame must render before it is checked
      await renderOnce();
      check(captureCharFrame());
    }
  };

const agentsDir = realpathSync(
  mkdtempSync(path.join(tmpdir(), "stet-agents-"))
);

const claudeOutput = path.join(agentsDir, "claude-output");
const claudeHold = path.join(agentsDir, "claude-hold");
const claudeHeld = path.join(agentsDir, "claude-held");
const opencodeReplies = path.join(agentsDir, "opencode-replies");
const opencodeLog = path.join(agentsDir, "opencode-log");
const codexHome = path.join(agentsDir, "codex");
const openCodexDatabases: Database[] = [];

/**
 * Put stand-ins for the agents' commands first on `PATH` for the whole run, so no test reads the
 * developer's own sessions. They are real executables, so tests cross the same process boundary the
 * app does.
 */
export const installFakeAgents = () => {
  writeFileSync(
    path.join(agentsDir, "claude"),
    `#!/bin/sh\n[ "$*" = "agents --json" ] || exit 1\noutput=$(cat "${claudeOutput}")\nif mv "${claudeHold}" "${claudeHeld}" 2>/dev/null; then while [ -e "${claudeHeld}" ]; do sleep 0.02; done; fi\nprintf '%s' "$output"\n`,
    { mode: 0o755 }
  );

  // Each reply is a file named for its arguments, so an unexpected command fails as a real one does.
  writeFileSync(
    path.join(agentsDir, "opencode"),
    `#!/bin/sh\necho "$*" >> "${opencodeLog}"\nexec cat "${opencodeReplies}/$(echo "$*" | tr '/?&= ' '_____')"\n`,
    { mode: 0o755 }
  );

  Bun.env.CLAUDE_CONFIG_DIR = agentsDir;
  Bun.env.PATH = `${agentsDir}${path.delimiter}${Bun.env.PATH ?? ""}`;
};

/** What `claude agents --json` prints, verbatim. */
export const setClaudeOutput = (output: string) => {
  writeFileSync(claudeOutput, output);
};

/** Hold the next `claude` run, with the output it was started with, until released. */
export const holdClaude = (held: boolean) => {
  if (held) {
    writeFileSync(claudeHold, "");
  } else {
    rmSync(claudeHold, { force: true });
    rmSync(claudeHeld, { force: true });
  }
};

/** Whether a `claude` run is being held. */
export const claudeIsHeld = () => existsSync(claudeHeld);

export const setClaudeSessions = (
  sessions: readonly Record<string, number | string>[]
) => {
  setClaudeOutput(JSON.stringify(sessions));
};

/** The folders a Claude session worked in, in order, as its transcript records them. */
export const setClaudeTranscript = (
  sessionId: string,
  folders: readonly string[]
) => {
  const project = path.join(agentsDir, "projects", "a-project");
  mkdirSync(project, { recursive: true });
  writeFileSync(
    path.join(project, `${sessionId}.jsonl`),
    folders
      .map((cwd) => `${JSON.stringify({ cwd, type: "user" })}\n{"type":"x"}\n`)
      .join("")
  );
};

/** What the `opencode` command answers, by its arguments. Any other arguments fail. */
export const setOpencodeReplies = (replies: Record<string, string>) => {
  rmSync(opencodeReplies, { force: true, recursive: true });
  mkdirSync(opencodeReplies);
  writeFileSync(opencodeLog, "");

  for (const [command, output] of Object.entries(replies)) {
    writeFileSync(
      path.join(opencodeReplies, command.replaceAll(/[/?&= ]/gu, "_")),
      output
    );
  }
};

/** The `opencode` commands run since the replies were last set. */
export const opencodeCommands = () =>
  readFileSync(opencodeLog, "utf-8")
    .split("\n")
    .filter((line) => line !== "");

interface CodexThread {
  archived?: number;
  attachedTo?: string;
  cwd: string;
  name?: string;
  preview?: string;
  source?: string;
  /** The folders its commands ran in, in order: paths, or URLs taken as they are. */
  ranIn?: readonly string[];
  updatedAt: number;
}

/**
 * Codex's database, in the layout 0.179 writes. While Codex runs, a write-ahead log sits beside it,
 * and `running` leaves that log in place.
 */
export const setCodexThreads = (
  threads: readonly CodexThread[],
  { file = "state_5.sqlite", home = codexHome, running = false } = {}
) => {
  mkdirSync(home, { recursive: true });

  const database = new Database(path.join(home, file));
  database.run("PRAGMA journal_mode = WAL");
  database.run(
    "CREATE TABLE threads (cwd TEXT, rollout_path TEXT, updated_at INTEGER, name TEXT, preview TEXT, archived INTEGER, source TEXT, attached_thread_parent_id TEXT)"
  );

  for (const [index, thread] of threads.entries()) {
    const transcript = path.join(home, `rollout-${index}.jsonl`);
    writeFileSync(
      transcript,
      (thread.ranIn ?? [])
        .map((folder) => {
          const cwd = folder.startsWith("file:")
            ? folder
            : pathToFileURL(folder).href;

          const payload = { item: { cwd, type: "CommandExecution" } };

          return `${JSON.stringify({ payload, type: "event_msg" })}\n`;
        })
        .join("")
    );
    database.run("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
      thread.cwd,
      transcript,
      Math.floor(thread.updatedAt / 1000),
      thread.name ?? null,
      thread.preview ?? "a first message",
      thread.archived ?? 0,
      thread.source ?? "cli",
      thread.attachedTo ?? null,
    ]);
  }

  if (running) {
    openCodexDatabases.push(database);
  } else {
    database.close();
    rmSync(path.join(home, `${file}-wal`), { force: true });
    rmSync(path.join(home, `${file}-shm`), { force: true });
  }
};

export const corruptCodexDatabase = () => {
  writeFileSync(path.join(codexHome, "state_5.sqlite"), "not a database");
};

export const codexFiles = () => readdirSync(codexHome).toSorted();

/** Remove the Codex sessions, and point Codex's variables back at the stand-in home. */
export const clearCodexThreads = () => {
  for (const database of openCodexDatabases.splice(0)) {
    database.close();
  }

  rmSync(codexHome, { force: true, recursive: true });
  Bun.env.CODEX_HOME = codexHome;
  // Empty counts as unset, so every read also covers that.
  Bun.env.CODEX_SQLITE_HOME = "";
};

export const removeFakeAgents = () => {
  rmSync(agentsDir, { force: true, recursive: true });
};

/** Take over the clipboard for one test: every copied text, in order. The preload clears it. */
export const recordClipboard = () => {
  const copied: string[] = [];

  registerClipboard({
    writeText: async (text) => {
      copied.push(text);

      return await Promise.resolve({
        host: { status: "written" },
        terminal: { capability: "unknown", status: "not-attempted" },
      });
    },
  });

  return copied;
};

/** The caret line's source text. */
export const cursorLineContent = () =>
  state.navigableLines()[state.cursorIndex()]?.content;
