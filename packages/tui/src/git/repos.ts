import { existsSync, readdirSync, realpathSync } from "node:fs";
import nodePath from "node:path";

import {
  commonDirOf,
  gitDirOf,
  reflogMtime,
  repoReflogMtime,
} from "./worktree";
import type { Worktree } from "./worktree";

/** A row of the `w` picker: a worktree of the repository it looks inside, or a repository. */
export type PickerItem =
  | { kind: "worktree"; worktree: Worktree }
  | { kind: "repo"; path: string };

export const pickerItemPath = (item: PickerItem) =>
  item.kind === "worktree" ? item.worktree.path : item.path;

const expandHome = (root: string) => {
  const home = Bun.env.HOME ?? "";

  return home !== "" && (root === "~" || root.startsWith("~/"))
    ? `${home}${root.slice(1)}`
    : root;
};

const childrenOf = (root: string) => {
  try {
    return readdirSync(root, { withFileTypes: true })
      .values()
      .filter(
        (entry) =>
          (entry.isDirectory() || entry.isSymbolicLink()) &&
          !entry.name.startsWith(".")
      )
      .map((entry) => nodePath.join(root, entry.name))
      .toArray();
  } catch {
    return [];
  }
};

/**
 * The repositories directly under each root: a child directory, or a symlink to one, whose git dir
 * exists (`.git` itself in a main worktree, the dir its `.git` file names in a linked one). A
 * linked worktree whose main repository was deleted keeps its `.git` file, so the file alone would
 * offer a repository git cannot open. Plain filesystem reads, no git. Paths are real paths, since
 * that is what `rev-parse --show-toplevel` reports and the picker compares the two. They resolve
 * before the git-dir check: a linked worktree's relative `gitdir:` is relative to its real folder,
 * not to a symlink naming it, and a dangling symlink has no real path to offer.
 */
export const discoverRepos = (roots: readonly string[]) => [
  ...new Set(
    roots
      .flatMap((root) => childrenOf(expandHome(root)))
      .flatMap((child) => {
        try {
          return [realpathSync(child)];
        } catch {
          return [];
        }
      })
      .filter((child) => {
        const gitDir = gitDirOf(child);

        return gitDir !== undefined && existsSync(gitDir);
      })
  ),
];

// The current repository has one row for all its worktrees, and that row can be a linked one: a bare
// Clone has no main checkout. Any other linked worktree's row speaks for itself.
const reflogOf = (repo: string, current: string) =>
  repoReflogMtime(repo === current ? commonDirOf(repo) : gitDirOf(repo));

/** When git last moved HEAD in any of a repo's checkouts, or `undefined` when its reflog is missing. */
export const repoActivityAt = (repo: string, current: string) =>
  reflogOf(repo, current) || undefined;

/**
 * Newest first by when git last moved HEAD there. The reflogs alone, because each is a free stat and
 * this runs for every repo under a root before the first paint.
 */
// ponytail: reflog-only, so a repo with uncommitted edits but no recent git op ranks low; run
// `worktreeSummaries` per repo if that ordering proves wrong in practice.
export const orderRepos = (repos: readonly string[], current = "") => {
  const activity = new Map(
    repos.map((repo) => [
      repo,
      { own: reflogMtime(repo), whole: reflogOf(repo, current) },
    ])
  );

  const of = (repo: string) => activity.get(repo) ?? { own: 0, whole: 0 };

  // A linked worktree beside its repository ties with it when the last work was there, and then the
  // Checkout that has the work comes first.
  return repos.toSorted(
    (a, b) =>
      of(b).whole - of(a).whole || of(b).own - of(a).own || a.localeCompare(b)
  );
};
