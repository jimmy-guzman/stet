/**
 * Why stet cannot start here. Every branch maps to one actionable line, so a launch outside a
 * repository never prints the internal `rev-parse` invocation and git's raw stderr.
 */
export type RepoFailure =
  | "missing-git"
  | "not-a-repo"
  | "bare-repo"
  | "unsupported-git"
  | "other";

export type GitObjectFormat = "sha1" | "sha256";

export interface RepoContext {
  objectFormat: GitObjectFormat;
  repoRoot: string;
  /**
   * The worktree holding the repository's real `.git`, resolved from the common dir. It lives
   * outside any linked worktree's tree, so it survives that worktree's deletion and is the recovery
   * target when one disappears mid-session.
   */
  mainWorktreePath: string;
  /**
   * This repository's empty tree object, the base a diff takes when there is no commit on the other
   * side. Its value follows the repository's hash algorithm, so it is read here rather than named
   * as a constant: handing a SHA-1 empty tree to a SHA-256 repository names an object its database
   * does not contain, and git rejects the whole command.
   *
   * Resolved once for the session. Linked worktrees share one object database, so a worktree switch
   * never changes it.
   */
  emptyTree: string;
}

// The empty tree for each of git's two hash algorithms. Private, because `emptyTreeForFormat` is
// The only way anything should name one: a caller that reaches for a bare constant is a caller that
// Has stopped asking the repository.
const SHA1_EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

const SHA256_EMPTY_TREE =
  "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321";

/**
 * The empty tree object for a `rev-parse --show-object-format` answer.
 *
 * Git defines two hash algorithms and documents sha1 as the default, so an unrecognized token takes
 * that default rather than an arbitrary pick. It is also unreachable in practice, which is why
 * there is no third channel here: a fallback that shelled out to `git hash-object` could not be
 * tested against any git that exists.
 */
export const emptyTreeForFormat = (format: string) =>
  format === "sha256" ? SHA256_EMPTY_TREE : SHA1_EMPTY_TREE;

// One rev-parse yields both paths and the hash algorithm, so the preflight stays a single spawn
// Ahead of the first paint. `--path-format=absolute` is what makes the common dir absolute;
// `--show-toplevel` is absolute either way, and `--show-object-format` is unaffected by it.
// Folding the format in is safe at stet's git floor: `--show-object-format` landed in 2.29 and
// `--path-format` in 2.31, so a git that accepts the latter always understands the former.
export const repoContextArgs = () => [
  "git",
  "rev-parse",
  "--path-format=absolute",
  "--show-toplevel",
  "--git-common-dir",
  "--show-object-format",
];

/**
 * The repo root, main worktree, and empty tree, or `undefined` when the output is not two absolute
 * paths followed by a hash algorithm.
 *
 * A git that predates an option does not fail on it: `rev-parse` echoes an option it does not
 * recognize back to stdout and exits 0, so an unusable answer arrives as success. Requiring three
 * lines, two of them absolute paths and none of them an option, is what catches that, which is why
 * the caller classifies `undefined` rather than trusting the exit code.
 */
export const parseRepoContext = (stdout: string): RepoContext | undefined => {
  const lines = stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

  const [repoRoot, commonDir, format] = lines;

  if (
    lines.length !== 3 ||
    repoRoot === undefined ||
    commonDir === undefined ||
    format === undefined
  ) {
    return undefined;
  }

  if (
    !repoRoot.startsWith("/") ||
    !commonDir.startsWith("/") ||
    format.startsWith("-")
  ) {
    return undefined;
  }

  const suffix = "/.git";
  const objectFormat = format === "sha256" ? "sha256" : "sha1";

  return {
    objectFormat,
    emptyTree: emptyTreeForFormat(objectFormat),
    mainWorktreePath: commonDir.endsWith(suffix)
      ? commonDir.slice(0, -suffix.length)
      : repoRoot,
    repoRoot,
  };
};

/**
 * Why a `rev-parse` that exited 0 produced no usable answer. An echoed option is the old-git
 * signature (see `parseRepoContext`); anything else is a git whose output stet cannot read.
 */
export const classifyRepoOutput = (stdout: string): RepoFailure =>
  stdout.split("\n").some((line) => line.trimStart().startsWith("-"))
    ? "unsupported-git"
    : "other";

/**
 * Whether git spawned at all. `Bun.spawn` throws before there is an exit code when the executable
 * is missing, and `Process` reports that as exit `-1` with its own (untranslated) message, so this
 * is the one classification that can read text safely.
 */
export const isMissingGit = (error: { exitCode: number; message: string }) =>
  error.exitCode === -1 &&
  /not found|ENOENT|no such file/iu.test(error.message);

/**
 * The follow-up that separates "no repository here" from "a repository with no working tree here",
 * asked only once the context read has already failed.
 *
 * A successful exit finds a Git directory. A failed probe runs in the C locale so
 * its absence diagnostic can be distinguished from an unreadable repository.
 */
export const bareCheckArgs = () => ["git", "rev-parse", "--is-bare-repository"];

/** The caller fixes the probe's locale so only Git's explicit absence diagnostic allows fallback. */
export const classifyRepoFailure = (bareCheck: {
  exitCode: number;
  stderr: string;
}): RepoFailure => {
  if (bareCheck.exitCode === 0) {
    return "bare-repo";
  }

  return bareCheck.stderr.startsWith("fatal: not a git repository")
    ? "not-a-repo"
    : "other";
};

/**
 * The line the user sees. `detail` is git's own stderr, used only by `other`, where stet has
 * nothing better to say than what git said.
 */
export const repoFailureMessage = (
  failure: RepoFailure,
  cwd: string,
  detail: string
) => {
  if (failure === "missing-git") {
    return "git is not installed, or not on PATH";
  }

  if (failure === "not-a-repo") {
    return `not a git repository: ${cwd}`;
  }

  if (failure === "bare-repo") {
    return `no git working tree at ${cwd}`;
  }

  if (failure === "unsupported-git") {
    // Name the option git rejected rather than a minimum version: stet's floor is whatever the
    // Oldest of its invocations needs, and only this one has proven itself.
    return 'this git is too old for stet: it does not support "git rev-parse --path-format"';
  }

  const first = detail.trim().split("\n")[0] ?? "";

  return first === ""
    ? `could not read the git repository at ${cwd}`
    : `could not read the git repository at ${cwd}: ${first}`;
};

export const unknownRefMessage = (ref: string) => `unknown git ref: ${ref}`;

/**
 * Whether a ref is a side `git diff` can take, asked **only to explain a diff that already
 * failed**, never as a gate before one runs.
 *
 * Asked as a gate it is wrong in both directions: `rev-parse --verify` accepts any object, so a
 * blob sha passes and the diff then dies with git's usage block, while a revision range
 * (`main...HEAD`) and an unborn `HEAD` are rejected even though `git diff` takes them. Only the
 * diff knows what the diff accepts, so it runs first and this names the argument afterwards.
 * `^{tree}` is what rejects a blob; `--quiet` drops the "Needed a single revision" noise.
 */
export const refTreeArgs = (ref: string) => [
  "git",
  "rev-parse",
  "--verify",
  "--quiet",
  "--end-of-options",
  `${ref}^{tree}`,
];

/**
 * A revision range (`a..b`, `a...b`), which `git diff` takes as a whole and `rev-parse --verify`
 * cannot resolve. It is exempt from the tree check rather than failing it, so a range is never
 * accused of being the reason a diff failed.
 */
export const isRevisionRange = (ref: string) => ref.includes("..");
