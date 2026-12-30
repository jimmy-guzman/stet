import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import nodePath from "node:path";

import { fileMtime } from "./model";

export interface Worktree {
  path: string;
  head: string;
  branch?: string;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  prunable: boolean;
}

/**
 * When a worktree was last touched, by an agent or by git. It is a real timestamp (a file mtime or
 * a commit date), never the moment we noticed, so a poll that runs late still reports an exact
 * age.
 */
export interface WorktreeSummary {
  path: string;
  lastActivityAt: number | undefined;
}

/** How often the background poll re-summarizes the worktrees. */
export const PEER_SUMMARY_MS = 5000;

/**
 * How long a worktree keeps counting as active after it was last touched. Deliberately far longer
 * than the 30s `RECENT_MS` a changed _file_ stays fresh for: that window is tuned to flash a row in
 * the tree, whereas an agent pauses for minutes at a time (thinking, running tests, waiting on a
 * build) and is plainly still working in the worktree the whole time.
 */
export const WORKTREE_ACTIVE_MS = 5 * 60_000;

// -uall so an untracked directory is not collapsed to `dir/`, whose own mtime would not move when a
// File deep inside it is written.
export const worktreeStatusArgs = [
  "git",
  "status",
  "--porcelain=v1",
  "-uall",
  "-z",
];

/** One call for every worktree's HEAD, since they all share the repository's object database. */
export const commitTimeArgs = (heads: readonly string[]) => [
  "git",
  "show",
  "-s",
  "--format=%H %ct",
  ...heads,
];

export const parseCommitTimes = (output: string) =>
  new Map(
    output
      .split("\n")
      .map((line) => line.split(" "))
      .filter((parts) => parts.length === 2)
      .flatMap(([sha, seconds]) => {
        const at = Number(seconds);

        return sha === undefined || !Number.isFinite(at)
          ? []
          : [[sha, at * 1000] as const];
      })
  );

export const parseWorktreeList = (output: string): Worktree[] => {
  const worktrees: Worktree[] = [];

  // With -z every attribute line ends in NUL and each record ends in an extra NUL
  for (const record of output.split("\0\0")) {
    const attributes = record.split("\0").filter((line) => line !== "");
    const [first] = attributes;

    if (first === undefined || !first.startsWith("worktree ")) {
      continue;
    }

    const worktree: Worktree = {
      bare: false,
      detached: false,
      head: "",
      locked: false,
      path: first.slice("worktree ".length),
      prunable: false,
    };

    for (const attribute of attributes.slice(1)) {
      if (attribute.startsWith("HEAD ")) {
        worktree.head = attribute.slice("HEAD ".length);
      } else if (attribute.startsWith("branch ")) {
        const ref = attribute.slice("branch ".length);
        worktree.branch = ref.startsWith("refs/heads/")
          ? ref.slice("refs/heads/".length)
          : ref;
      } else if (attribute === "bare") {
        worktree.bare = true;
      } else if (attribute === "detached") {
        worktree.detached = true;
      } else if (attribute === "locked" || attribute.startsWith("locked ")) {
        worktree.locked = true;
      } else if (
        attribute === "prunable" ||
        attribute.startsWith("prunable ")
      ) {
        worktree.prunable = true;
      }
    }

    worktrees.push(worktree);
  }

  return worktrees;
};

/**
 * One path per changed file. A rename/copy record's trailing original path is consumed rather than
 * counted, so a rename is one changed file: `parsePorcelainStatus` deliberately maps that original
 * as a second key (it needs the stage state under both names), which would double-count here.
 */
export const parseWorktreeStatusPaths = (output: string) => {
  const tokens = output.split("\0");
  const paths: string[] = [];

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];

    if (token === undefined || token.length < 4) {
      continue;
    }

    paths.push(token.slice(3));

    if (
      token.startsWith("R") ||
      token.startsWith("C") ||
      token[1] === "R" ||
      token[1] === "C"
    ) {
      index += 1;
    }
  }

  return paths;
};

/**
 * A worktree's git dir, without spawning git: it is `<worktree>/.git` in the main worktree, and in
 * a linked one that `.git` is a file naming the real dir (`<main>/.git/worktrees/<name>`). The name
 * is relative to the worktree when git wrote it under `worktree.useRelativePaths`. A real path,
 * since `.git` can be a symlink in either, and git dirs are compared and climbed from here.
 */
export const gitDirOf = (worktreePath: string): string | undefined => {
  const dotGit = `${worktreePath}/.git`;

  try {
    if (statSync(dotGit).isDirectory()) {
      return realpathSync(dotGit);
    }

    const pointer = readFileSync(dotGit, "utf-8").trim();

    return pointer.startsWith("gitdir: ")
      ? realpathSync(
          nodePath.resolve(worktreePath, pointer.slice("gitdir: ".length))
        )
      : undefined;
  } catch {
    return undefined;
  }
};

/** Whether a git dir belongs to a linked worktree: only those name the dir they share. */
export const isLinkedGitDir = (gitDir: string) =>
  existsSync(`${gitDir}/commondir`);

/**
 * The git dir a checkout shares with every other worktree of its repository: its own in the main
 * checkout, and in a linked one the dir `commondir` names, relative to the worktree's own.
 */
export const commonDirOf = (worktreePath: string): string | undefined => {
  const gitDir = gitDirOf(worktreePath);

  if (gitDir === undefined) {
    return undefined;
  }

  try {
    return realpathSync(
      isLinkedGitDir(gitDir)
        ? nodePath.resolve(
            gitDir,
            readFileSync(`${gitDir}/commondir`, "utf-8").trim()
          )
        : gitDir
    );
  } catch {
    return undefined;
  }
};

const mtime = (path: string) => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
};

/**
 * When git last moved HEAD here: a commit, checkout, reset, rebase, or the worktree's own creation.
 * The reflog's mtime answers all of them for the price of a stat, and unlike `index` it is never
 * rewritten by a `git status`, so stet's own polling cannot fake activity into it. Zero when the
 * repository has reflogs turned off, where the HEAD commit time is the floor instead.
 */
export const reflogMtime = (worktreePath: string) => {
  const gitDir = gitDirOf(worktreePath);

  return gitDir === undefined ? 0 : mtime(`${gitDir}/logs/HEAD`);
};

// Any failure is an empty list: git removes the folder with the last worktree, and one repository
// That cannot be read must not cost the others their order.
const linkedGitDirs = (gitDir: string) => {
  try {
    return readdirSync(`${gitDir}/worktrees`).map(
      (name) => `${gitDir}/worktrees/${name}`
    );
  } catch {
    return [];
  }
};

/**
 * `reflogMtime` for a whole repository, by the git dir its worktrees share: the newest of its main
 * checkout's and its linked worktrees', whose git dirs sit in that one. The work is mostly in linked
 * worktrees, which leave the main checkout's reflog alone. A linked worktree's own git dir answers
 * for itself only.
 */
export const repoReflogMtime = (gitDir: string | undefined) =>
  gitDir === undefined
    ? 0
    : Math.max(
        ...[gitDir, ...linkedGitDirs(gitDir)].map((dir) =>
          mtime(`${dir}/logs/HEAD`)
        )
      );

/**
 * The most recent of everything that counts as work in a worktree: an uncommitted edit (a changed
 * file's mtime), and anything git did (the reflog, or HEAD's commit date as the portable floor).
 * Edits alone are not enough: they go to zero the moment an agent commits, which is exactly when it
 * was busiest.
 */
export const summarizeWorktree = (
  path: string,
  statusOutput: string,
  commitTimeMs: number | undefined
): WorktreeSummary => {
  // A deleted (or vanished-mid-scan) file stats to 0 and so drops out of the max on its own.
  const entries = parseWorktreeStatusPaths(statusOutput);
  let newest = Math.max(reflogMtime(path), commitTimeMs ?? 0);

  for (const entry of entries) {
    newest = Math.max(newest, fileMtime(path, entry));
  }

  return { lastActivityAt: newest === 0 ? undefined : newest, path };
};

/**
 * Keeps the previous map when nothing moved, so an idle repo's poll is inert: the summaries feed
 * the recency clock, and a fresh map every tick would wake every dot on the screen to redraw itself
 * unchanged.
 */
export const mergeWorktreeSummaries = (
  previous: Map<string, WorktreeSummary>,
  next: readonly WorktreeSummary[]
) => {
  const unchanged =
    previous.size === next.length &&
    next.every(
      (summary) =>
        previous.get(summary.path)?.lastActivityAt === summary.lastActivityAt
    );

  return unchanged
    ? previous
    : new Map(next.map((summary) => [summary.path, summary]));
};

/**
 * Picker order: whatever was touched most recently, so the worktree an agent is working in is the
 * one you land on. The main worktree earns no pin, because it is only the busiest worktree when it
 * actually is. Computed once when the picker opens, never on a summary refresh, so the list cannot
 * reorder under the cursor while it is open.
 */
export const orderWorktrees = (
  worktrees: readonly Worktree[],
  summaries: ReadonlyMap<string, WorktreeSummary>
) => {
  const activity = (worktree: Worktree) =>
    summaries.get(worktree.path)?.lastActivityAt ?? 0;

  return worktrees.toSorted(
    (a, b) => activity(b) - activity(a) || a.path.localeCompare(b.path)
  );
};

/**
 * Each worktree's path keyed to the part that actually tells it apart: the segments after the
 * prefix every worktree shares. That prefix is identical in every entry, so as filter text it can
 * only ever produce a false match (`dev` matching all of them through `/Developer/`), never
 * separate two of them, which leaves the tail as the only part that distinguishes. Compared segment
 * by segment, not character by character, so a shared parent cannot slice a leaf mid-name:
 * `/t/repo` and `/t/repo-linked` share `/t`, not `/t/repo`. The worktree that _is_ the prefix (the
 * main one, when the others are nested under it) has no distinguishing text and gets an empty
 * tail.
 */
export const worktreePathTails = (worktrees: readonly Worktree[]) => {
  const paths = worktrees.map((worktree) => worktree.path.split("/"));
  const [first] = paths;

  if (first === undefined) {
    return new Map<string, string>();
  }

  const mismatch = first.findIndex((segment, index) =>
    paths.some((other) => other[index] !== segment)
  );

  const shared = mismatch === -1 ? first.length : mismatch;

  return new Map(
    paths.map((segments) => [
      segments.join("/"),
      segments.slice(shared).join("/"),
    ])
  );
};
