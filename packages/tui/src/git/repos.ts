import { existsSync, readdirSync, realpathSync } from "node:fs";
import nodePath from "node:path";

import { gitDirOf, reflogMtime } from "./worktree";
import type { Worktree } from "./worktree";

/** A row of the `w` picker: a worktree of the current repository, or another repository. */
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

/** When git last moved HEAD in a repo, or `undefined` when its reflog is missing. */
export const repoActivityAt = (repo: string) => {
  const at = reflogMtime(repo);

  return at === 0 ? undefined : at;
};

/**
 * Newest first by when git last moved HEAD there. The reflog alone, because it is a free stat and
 * this runs for every repo under a root before the first paint.
 */
// ponytail: reflog-only, so a repo with uncommitted edits but no recent git op ranks low; run
// `worktreeSummaries` per repo if that ordering proves wrong in practice.
export const orderRepos = (repos: readonly string[]) => {
  const activity = new Map(repos.map((repo) => [repo, reflogMtime(repo)]));

  return repos.toSorted(
    (a, b) =>
      (activity.get(b) ?? 0) - (activity.get(a) ?? 0) || a.localeCompare(b)
  );
};
