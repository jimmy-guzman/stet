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
   * The git dir every worktree of this repository shares, which is what makes two worktrees one
   * repository. `mainWorktreePath` cannot answer that: a bare clone has no main worktree.
   */
  commonDir: string;
  /**
   * The repository's main checkout: the checkout itself when its git dir is the common dir, else the
   * common dir's parent when that is `<main>/.git`. It lives outside any linked worktree's tree, so
   * it survives that worktree's deletion and is the first recovery target when one disappears
   * mid-session. Empty when there is none git can name from here: a bare clone's worktrees, or a
   * linked worktree whose common dir is not `<main>/.git` (a submodule's or a `--separate-git-dir`
   * checkout's), so a linked worktree never passes for the main one. A bare clone kept at
   * `<folder>/.git` is the exception git's output cannot tell apart: this names `<folder>`, which has
   * no work tree, so switching to it fails and recovery moves on.
   */
  mainWorktreePath: string;
  /**
   * This repository's empty tree object, the base a diff takes when there is no commit on the other
   * side. Its value follows the repository's hash algorithm, so it is read here rather than named
   * as a constant: handing a SHA-1 empty tree to a SHA-256 repository names an object its database
   * does not contain, and git rejects the whole command.
   *
   * Re-read on every switch, since a switch can land in another repository. Linked worktrees share
   * one object database, so a worktree switch reads back the same value.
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

// One rev-parse yields the paths and the hash algorithm, so the preflight stays a single spawn
// Ahead of the first paint. `--path-format=absolute` is what makes the git dirs absolute;
// `--show-toplevel` is absolute either way, and `--show-object-format` is unaffected by it.
// Folding the format in is safe at stet's git floor: `--show-object-format` landed in 2.29 and
// `--path-format` in 2.31, so a git that accepts the latter always understands the former.
// `--git-dir` is what tells a main checkout (its git dir is the common dir, a submodule and a
// `--separate-git-dir` checkout included) from a linked worktree (its own dir under `worktrees/`).
export const repoContextArgs = () => [
  "git",
  "rev-parse",
  "--path-format=absolute",
  "--show-toplevel",
  "--git-dir",
  "--git-common-dir",
  "--show-object-format",
];

// The main worktree for a checkout whose git dir and common dir are known. A linked worktree's main
// worktree is the common dir's parent only when the common dir is `<main>/.git`; anywhere else
// (a bare clone, a submodule, a `--separate-git-dir` store) git cannot name it from here.
const mainWorktreeOf = (
  repoRoot: string,
  gitDir: string,
  commonDir: string
) => {
  const suffix = "/.git";

  if (gitDir === commonDir) {
    return repoRoot;
  }

  return commonDir.endsWith(suffix) ? commonDir.slice(0, -suffix.length) : "";
};

/**
 * The repo root, git dirs, main worktree, and empty tree, or `undefined` when the output is not
 * three absolute paths followed by a hash algorithm.
 *
 * A git that predates an option does not fail on it: `rev-parse` echoes an option it does not
 * recognize back to stdout and exits 0, so an unusable answer arrives as success. Requiring four
 * lines, three of them absolute paths and none of them an option, is what catches that, which is
 * why the caller classifies `undefined` rather than trusting the exit code.
 */
export const parseRepoContext = (stdout: string): RepoContext | undefined => {
  const lines = stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

  const [repoRoot, gitDir, commonDir, format] = lines;

  if (
    lines.length !== 4 ||
    repoRoot === undefined ||
    gitDir === undefined ||
    commonDir === undefined ||
    format === undefined
  ) {
    return undefined;
  }

  if (
    !repoRoot.startsWith("/") ||
    !gitDir.startsWith("/") ||
    !commonDir.startsWith("/") ||
    format.startsWith("-")
  ) {
    return undefined;
  }

  const objectFormat = format === "sha256" ? "sha256" : "sha1";

  return {
    commonDir,
    objectFormat,
    emptyTree: emptyTreeForFormat(objectFormat),
    mainWorktreePath: mainWorktreeOf(repoRoot, gitDir, commonDir),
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
