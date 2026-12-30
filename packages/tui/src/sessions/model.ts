import { existsSync, realpathSync } from "node:fs";
import nodePath from "node:path";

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

/**
 * Sessions by checkout, the one a row names first: waiting, then busy, then the newest. A stored
 * session only names a checkout with nothing open in it, and only the newest one does.
 */
export const sessionsByRoot = (sessions: readonly Session[]) => {
  const ordered = sessions.toSorted(
    (a, b) => urgency(a) - urgency(b) || b.timestamp - a.timestamp
  );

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
