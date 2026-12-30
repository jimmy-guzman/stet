import { existsSync, realpathSync } from "node:fs";
import nodePath from "node:path";

import { commonDirOf, gitDirOf, isLinkedGitDir } from "@/git/worktree";

/**
 * How long a stored session names a checkout after its last use. Long enough that a worktree left
 * for a week keeps its name, short enough that a folder used once does not carry an old one forever.
 */
export const STORED_MS = 14 * 24 * 60 * 60 * 1000;

export interface Session {
  name: string;
  /** False for a stored session that may be closed: opencode and Codex do not say which ones are open. */
  open: boolean;
  /** The checkout the session's folder belongs to, as a real path. */
  root: string;
  /** Its folder holds a bare clone: nothing is checked out there, so there is nothing to open. */
  bare?: boolean;
  /** Only what the agent reported: an idle or unknown state is absent, never guessed. */
  state: "busy" | "waiting" | undefined;
  /** When it started, or for a stored session, when it was last used. */
  timestamp: number;
}

const nearestCheckout = (folder: string): string | undefined => {
  if (existsSync(nodePath.join(folder, ".git"))) {
    return folder;
  }

  const parent = nodePath.dirname(folder);

  return parent === folder ? undefined : nearestCheckout(parent);
};

/**
 * The nearest folder at or above `cwd` with a `.git` entry. Nearest, because linked worktrees and
 * nested repositories often live inside a main checkout that also contains the path. A folder that
 * is gone has none, or the search would climb out of a deleted worktree into that checkout.
 */
export const checkoutOf = (cwd: string): string | undefined => {
  try {
    return nearestCheckout(realpathSync(cwd));
  } catch {
    return undefined;
  }
};

/**
 * One session as an agent describes it, or none when its folder is not in a checkout. The name is
 * the agent's text, so a control character in it must not reach the terminal.
 */
export const describeSession = ({
  cwd,
  name = "",
  ...rest
}: Pick<Session, "open" | "state" | "timestamp"> & {
  cwd: string;
  name: string | undefined;
}): Session[] => {
  const root = checkoutOf(cwd);
  const printable = name.replaceAll(/\p{Cc}+/gu, " ").trim();

  return root === undefined
    ? []
    : [
        {
          ...rest,
          name: printable === "" ? "unnamed session" : printable,
          root,
        },
      ];
};

const urgency = (session: Session) => {
  if (session.state === "waiting") {
    return 0;
  }

  return session.state === "busy" ? 1 : 2;
};

const byUrgency = (a: Session, b: Session) =>
  urgency(a) - urgency(b) || b.timestamp - a.timestamp;

/**
 * Sessions by checkout, the one a row names first: waiting, then busy, then the newest. A stored
 * session only names a checkout with nothing open in it, and only the newest one does.
 */
export const sessionsByRoot = (sessions: readonly Session[]) => {
  const ordered = sessions.toSorted(byUrgency);

  const open = ordered.filter((session) => session.open);
  const openRoots = new Set(open.map((session) => session.root));
  const stored = new Map<string, Session[]>();

  for (const session of ordered) {
    if (!openRoots.has(session.root) && !stored.has(session.root)) {
      stored.set(session.root, [session]);
    }
  }

  return new Map([...Map.groupBy(open, ({ root }) => root), ...stored]);
};

const isMainCheckout = (row: string) => {
  const gitDir = gitDirOf(row);

  return gitDir !== undefined && !isLinkedGitDir(gitDir);
};

/**
 * The open sessions by repository row, in the same order. A repository's work is mostly in its
 * linked worktrees, so its main row speaks for all of them, except those at or inside another row,
 * as when a worktree sits beside the repository. Stored sessions are left out: nearly every
 * repository has one from the last two weeks, which would bury the few that are open.
 */
export const sessionsByRepo = (
  sessions: readonly Session[],
  repos: readonly string[]
) => {
  const rowsByRepo = Map.groupBy(repos, commonDirOf);

  // The closest row around the session's folder, its own included. A worktree outside every row
  // Belongs to the main checkout's, or to the first row when that is not listed. Closest first,
  // Because a bare repository in `<folder>/.git` looks like a main checkout from its files.
  const rowOf = (root: string) => {
    const commonDir = commonDirOf(root);

    const rows =
      commonDir === undefined ? [] : (rowsByRepo.get(commonDir) ?? []);

    const closest = rows
      .filter((row) =>
        `${root}${nodePath.sep}`.startsWith(`${row}${nodePath.sep}`)
      )
      .toSorted((a, b) => b.length - a.length)
      .at(0);

    return closest ?? rows.find(isMainCheckout) ?? rows[0];
  };

  const placed = sessions
    .filter((session) => session.open)
    // The row opens where the session it names works, so one with nothing to open comes last.
    .toSorted(
      (a, b) =>
        Number(a.bare ?? false) - Number(b.bare ?? false) || byUrgency(a, b)
    )
    .flatMap((session) => {
      const row = rowOf(session.root);

      return row === undefined ? [] : [{ row, session }];
    });

  return new Map(
    [...Map.groupBy(placed, ({ row }) => row)].map(([row, entries]) => [
      row,
      entries.map(({ session }) => session),
    ])
  );
};
