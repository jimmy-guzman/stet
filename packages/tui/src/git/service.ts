import { lstat } from "node:fs/promises";
import path from "node:path";

import { Context, Effect, Layer } from "effect";
import { constVoid } from "effect/Function";

import type { DiffScope } from "@/cli";
import type { CommandError } from "@/command-error";
import { Process } from "@/process";

import { GitError } from "./errors";
import {
  buildDiffInput,
  classifySideBytes,
  fileDiffSides,
  readWorktreeSide,
  sideMeta,
} from "./file-patch";
import type {
  BinaryDiff,
  DiffInput,
  PatchSide,
  SideContent,
} from "./file-patch";
import { logArgs, parseLog } from "./log";
import type { Commit } from "./log";
import {
  assembleChanged,
  assembleModel,
  diffArgs,
  includesUntracked,
  nameStatusArgs,
  numstatArgs,
  parseRepoFiles,
  untrackedDiffArgs,
} from "./model";
import type { ChangedFile, GitModel } from "./model";
import {
  createIndexCopies,
  privateIndexEnv,
  refreshIndexArgs,
} from "./private-index";
import {
  bareCheckArgs,
  classifyRepoFailure,
  classifyRepoOutput,
  isMissingGit,
  isRevisionRange,
  parseRepoContext,
  refTreeArgs,
  repoContextArgs,
  repoFailureMessage,
} from "./repo";
import type { GitObjectFormat, RepoContext } from "./repo";
import { parseSearchOutput, searchArgs } from "./search";
import type { SearchMatch, SearchOptions } from "./search";
import {
  commitTimeArgs,
  gitDirOf,
  parseCommitTimes,
  parseWorktreeList,
  summarizeWorktree,
  worktreeStatusArgs,
} from "./worktree";
import type { Worktree, WorktreeSummary } from "./worktree";

const toGitError = (error: CommandError) =>
  new GitError({ message: error.message });

export class Git extends Context.Service<
  Git,
  {
    /**
     * Both sides' size and image dimensions for a binary changed file, so the viewer can render a
     * metadata placeholder in place of the diff stet cannot draw. Reuses the same side reads as
     * `fileDiff`; a side is absent when it is the empty side of an add or delete.
     */
    readonly binaryMeta: (
      repoRoot: string,
      scope: DiffScope,
      file: ChangedFile
    ) => Effect.Effect<BinaryDiff, GitError>;
    readonly changedFiles: (
      repoRoot: string,
      scope: DiffScope
    ) => Effect.Effect<
      Pick<GitModel, "changed" | "changedByPath" | "scopeKey" | "branch">,
      GitError
    >;
    /** Git's patch for the file, or both sides' text when it diffs in-process (see `buildDiffInput`). */
    readonly fileDiff: (
      repoRoot: string,
      scope: DiffScope,
      file: ChangedFile,
      format?: GitObjectFormat
    ) => Effect.Effect<DiffInput, GitError>;
    readonly pathHasChanges: (
      repoRoot: string,
      scope: DiffScope,
      path: string,
      acceptBaseline?: () => boolean
    ) => Effect.Effect<boolean | undefined, GitError>;
    readonly gitDir: (repoRoot: string) => Effect.Effect<string, GitError>;
    /** The SHA HEAD points at, or `undefined` on a commitless repo (an unborn HEAD). */
    readonly headRef: (
      repoRoot: string
    ) => Effect.Effect<string | undefined, GitError>;
    readonly loadModel: (
      repoRoot: string,
      scope: DiffScope
    ) => Effect.Effect<GitModel, GitError>;
    /** HEAD's parent SHA, or `undefined` on a root commit. */
    readonly parentRef: (
      repoRoot: string
    ) => Effect.Effect<string | undefined, GitError>;
    /** The most recent commits (newest first), capped at `limit`. */
    readonly recentCommits: (
      repoRoot: string,
      limit: number
    ) => Effect.Effect<Commit[], GitError>;
    /**
     * Whether a ref is a side `git diff` can take. Asked only to explain a diff that already failed
     * (so an unknown ref is named rather than dumped), never as a gate before one runs; it answers
     * `true` when it cannot tell, so it can only ever add an explanation, never withhold a launch.
     */
    readonly refIsDiffable: (
      repoRoot: string,
      ref: string
    ) => Effect.Effect<boolean>;
    /**
     * The repository stet was launched in, or a `GitError` whose message is the one line to print.
     * Runs before the renderer, so its failure never reaches the alt screen.
     */
    readonly repoContext: (cwd: string) => Effect.Effect<RepoContext, GitError>;
    readonly repoFiles: (
      repoRoot: string
    ) => Effect.Effect<Pick<GitModel, "repoFiles" | "repoFilesKey">, GitError>;
    readonly search: (
      repoRoot: string,
      query: string,
      paths: readonly string[] | undefined,
      options: SearchOptions
    ) => Effect.Effect<SearchMatch[], GitError>;
    readonly worktrees: (
      repoRoot: string
    ) => Effect.Effect<Worktree[], GitError>;
    /**
     * When each of the given worktrees was last touched, by an agent or by git. A worktree that
     * cannot be read (a pruned one whose directory is gone) is omitted rather than failing the
     * batch, so one dead worktree never costs the caller the live ones.
     */
    readonly worktreeSummaries: (
      worktrees: readonly Worktree[],
      repoRoot: string
    ) => Effect.Effect<WorktreeSummary[]>;
  }
>()("stet/Git") {}

export const GitLive = Layer.effect(
  Git,
  Effect.gen(function* gitLive() {
    const process = yield* Process;

    const copies = yield* Effect.acquireRelease(
      Effect.sync(createIndexCopies),
      (indexCopies) => Effect.sync(indexCopies.dispose)
    );

    // The environment for a read that refreshes the index: one pointed at stet's private copy of
    // the worktree's index, or no override while there is no index file yet (a fresh `git init`).
    // `Process` strips any inherited `GIT_INDEX_FILE`, so the real index is always `<git dir>/index`,
    // found without spawning git: a worktree summary pays for one `git status` and nothing more.
    const indexEnv = (worktree: string) =>
      Effect.try({
        catch: (cause) =>
          new GitError({
            message: `could not copy the git index: ${cause instanceof Error ? cause.message : String(cause)}`,
          }),
        try: () => {
          const gitDir = gitDirOf(worktree);

          return gitDir === undefined
            ? undefined
            : copies.copyFor(path.join(gitDir, "index"));
        },
      }).pipe(
        Effect.flatMap((copy) => {
          if (copy === undefined) {
            return Effect.succeed({});
          }

          const env = privateIndexEnv(copy);

          // A refresh that cannot run (another read of the same worktree holds the copy's lock)
          // only leaves the copy stale, which costs speed and never correctness.
          return process
            .run(refreshIndexArgs, worktree, { env })
            .pipe(Effect.ignore, Effect.as(env));
        })
      );

    const fetchSide = (
      repoRoot: string,
      side: PatchSide,
      worktreePath: string,
      format?: GitObjectFormat
    ): Effect.Effect<SideContent, CommandError> => {
      if (side.kind === "git") {
        return process
          .run(["git", "show", side.spec], repoRoot)
          .pipe(
            Effect.map((result) =>
              classifySideBytes(result.stdoutBytes, format)
            )
          );
      }

      if (side.kind === "worktree") {
        return Effect.promise(
          async () => await readWorktreeSide(repoRoot, worktreePath)
        );
      }

      return Effect.succeed({ bytes: 0, kind: "text", text: "" });
    };

    const worktreeContentChanged = (
      root: string,
      scope: DiffScope,
      filePath: string
    ) => {
      const original =
        scope.kind === "unstaged" ? `:${filePath}` : `${scope.ref}:${filePath}`;

      return Effect.tryPromise(
        async () => await lstat(path.join(root, filePath))
      ).pipe(
        Effect.flatMap((stat) =>
          stat.isFile()
            ? Effect.all(
                [
                  process.run(["git", "rev-parse", "--verify", original], root),
                  process.run(["git", "hash-object", "--", filePath], root),
                ],
                { concurrency: "unbounded" }
              ).pipe(Effect.map(([old, next]) => old.stdout !== next.stdout))
            : Effect.succeed(true)
        ),
        Effect.orElseSucceed(() => true)
      );
    };

    // Track only the entries this file's comparison can use. Worktree diffs
    // also consult the index to tell a tracked file from an untracked one.
    const pathComparisonObjects = (
      root: string,
      scope: DiffScope,
      filePath: string
    ) => {
      const { oldSide, newSide } = fileDiffSides(scope, {
        kind: "modified",
        path: filePath,
      });

      const specs = new Set<string>();

      if (oldSide.kind === "git") {
        specs.add(oldSide.spec);
      }

      specs.add(newSide.kind === "git" ? newSide.spec : `:${filePath}`);

      return Effect.forEach(
        specs,
        (spec) =>
          process
            .run(
              ["git", "rev-parse", "--verify", "--end-of-options", spec],
              root,
              { allowedExitCodes: [0, 128] }
            )
            .pipe(
              Effect.map(({ exitCode, stdout }) =>
                exitCode === 0 ? stdout.trim() : ""
              )
            ),
        { concurrency: "unbounded" }
      );
    };

    const pathHasChanges = (
      root: string,
      scope: DiffScope,
      filePath: string
    ) => {
      const [, ...args] = diffArgs(scope);

      const trackedChange = process
        .run(
          [
            "git",
            "--literal-pathspecs",
            ...args,
            "--quiet",
            "--no-textconv",
            "--",
            filePath,
          ],
          root,
          { allowedExitCodes: [0, 1] }
        )
        .pipe(Effect.map(({ exitCode }) => exitCode === 1));

      if (!includesUntracked(scope)) {
        return trackedChange;
      }

      return process
        .run(
          [
            "git",
            "--literal-pathspecs",
            "ls-files",
            "--others",
            "--exclude-standard",
            "-z",
            "--",
            filePath,
          ],
          root
        )
        .pipe(
          Effect.flatMap(({ stdout }) => {
            if (stdout !== "") {
              return Effect.succeed(true);
            }

            // Leave filtered worktree comparisons to the normal refresh. A
            // speculative reopen check must never invoke a user's clean driver.
            return process
              .run(["git", "check-attr", "-z", "--all", "--", filePath], root)
              .pipe(
                Effect.flatMap(({ stdout: attributes }) => {
                  const hasFilter = attributes
                    .split("\0")
                    .some(
                      (field, index) => index % 3 === 1 && field === "filter"
                    );

                  if (hasFilter) {
                    return Effect.undefined;
                  }

                  return trackedChange.pipe(
                    // With index refresh disabled, a stat mismatch alone can signal a change.
                    Effect.flatMap((changed) =>
                      changed
                        ? worktreeContentChanged(root, scope, filePath)
                        : Effect.succeed(false)
                    )
                  );
                })
              );
          })
        );
    };

    return {
      binaryMeta: (repoRoot, scope, file) => {
        const { newSide, oldSide } = fileDiffSides(scope, file);

        return Effect.all(
          [
            fetchSide(repoRoot, oldSide, file.path),
            fetchSide(repoRoot, newSide, file.path),
          ],
          { concurrency: "unbounded" }
        ).pipe(
          Effect.map(([oldContent, newContent]) => ({
            newSide: sideMeta(newSide, newContent),
            oldSide: sideMeta(oldSide, oldContent),
          })),
          Effect.mapError(toGitError)
        );
      },
      changedFiles: (repoRoot, scope) =>
        indexEnv(repoRoot).pipe(
          Effect.flatMap((env) =>
            Effect.all(
              [
                process.run(
                  ["git", "ls-files", "--others", "--exclude-standard", "-z"],
                  repoRoot,
                  { env }
                ),
                process.run(nameStatusArgs(scope), repoRoot, { env }),
                process.run(numstatArgs(scope), repoRoot, { env }),
                process.run(
                  ["git", "status", "--porcelain=v1", "-b", "-z"],
                  repoRoot,
                  { env }
                ),
              ],
              { concurrency: "unbounded" }
            ).pipe(Effect.mapError(toGitError))
          ),
          Effect.map(([untracked, nameStatus, numstat, porcelain]) =>
            assembleChanged(
              repoRoot,
              scope,
              untracked.stdout,
              nameStatus.stdout,
              numstat.stdout,
              porcelain.stdout
            )
          )
        ),
      // The per-file patch is computed in-process from the scope's two endpoints
      // (blob/worktree reads), never via `git diff <ref> -- <path>`: in very large
      // Repos git's pathspec-limited diff-index walks the whole index (seconds per
      // Invocation, #188), while a blob read stays O(path depth). The pathspec
      // Invocation survives only as the fallback for sides an in-process diff
      // Can't reproduce faithfully (submodules, eol conversion, oversized files)
      // Or can't bound (a worst-case diff cost over budget).
      fileDiff: (repoRoot, scope, file, format = "sha1") => {
        if (file.kind === "untracked") {
          return process
            .run(untrackedDiffArgs(file.path), repoRoot, {
              allowedExitCodes: [0, 1],
            })
            .pipe(
              Effect.map((result) => ({ patch: result.stdout })),
              Effect.mapError(toGitError)
            );
        }

        // Numstat already flagged it binary; the render is a model-driven
        // Placeholder, so skip both side fetches.
        if (file.binary) {
          return Effect.succeed({ patch: "" });
        }

        const pathspecDiff = indexEnv(repoRoot).pipe(
          Effect.flatMap((env) =>
            process
              .run(
                [
                  ...diffArgs(scope),
                  "--full-index",
                  "--",
                  ...(file.oldPath === undefined
                    ? [file.path]
                    : [file.oldPath, file.path]),
                ],
                repoRoot,
                { allowedExitCodes: [0, 1], env }
              )
              .pipe(Effect.mapError(toGitError))
          )
        );

        const fallback = pathspecDiff.pipe(
          Effect.map(({ stdout: patch }): DiffInput => ({ patch }))
        );

        const { newSide, oldSide } = fileDiffSides(scope, file);

        return Effect.all(
          [
            fetchSide(repoRoot, oldSide, file.path, format),
            fetchSide(repoRoot, newSide, file.path),
          ],
          { concurrency: "unbounded" }
        ).pipe(
          // A failed side read still allows Git to produce the patch and name its original object.
          Effect.catchTag("CommandError", () => Effect.undefined),
          Effect.flatMap((sides) => {
            const built =
              sides === undefined ? undefined : buildDiffInput(file, ...sides);

            return built === undefined ? fallback : Effect.succeed(built);
          })
        );
      },
      pathHasChanges: (root, scope, filePath, acceptBaseline) =>
        // Let the live model settle range comparisons whose endpoints require Git's merge-base rules.
        scope.kind !== "unstaged" && isRevisionRange(scope.ref)
          ? Effect.undefined
          : Effect.gen(function* observePathChange() {
              const endpoints = pathComparisonObjects(root, scope, filePath);
              const before = yield* endpoints;

              // An asynchronously sampled baseline cannot prove what a departed
              // visit was comparing when it displayed its plain file.
              const changed =
                acceptBaseline?.() === false
                  ? undefined
                  : yield* pathHasChanges(root, scope, filePath);

              const after = changed === undefined ? before : yield* endpoints;

              return before.every((object, index) => object === after[index])
                ? changed
                : undefined;
            }).pipe(Effect.mapError(toGitError)),
      // The per-worktree git dir, absolute. In a linked worktree this resolves
      // Outside the worktree tree (to <main>/.git/worktrees/<name>), so the watcher
      // Watches it as a second root to catch staging/commit/checkout there.
      gitDir: (repoRoot) =>
        process.run(["git", "rev-parse", "--absolute-git-dir"], repoRoot).pipe(
          Effect.map((result) => result.stdout.trim()),
          Effect.mapError(toGitError)
        ),
      // Exit 128 is a commitless repo (no HEAD), which reports as `undefined` rather than as a
      // Substituted base: what to diff against instead is the caller's decision, and it needs the
      // Repository's own empty tree, which this service has no reason to know.
      headRef: (repoRoot) =>
        process
          .run(["git", "rev-parse", "--verify", "HEAD"], repoRoot, {
            allowedExitCodes: [0, 128],
          })
          .pipe(
            Effect.map((result) => result.stdout.trim() || undefined),
            Effect.mapError(toGitError)
          ),
      loadModel: (repoRoot, scope) =>
        indexEnv(repoRoot).pipe(
          Effect.flatMap((env) =>
            Effect.all(
              [
                process.run(["git", "ls-files", "--stage", "-z"], repoRoot, {
                  env,
                }),
                process.run(
                  ["git", "ls-files", "--others", "--exclude-standard", "-z"],
                  repoRoot,
                  { env }
                ),
                process.run(nameStatusArgs(scope), repoRoot, { env }),
                process.run(numstatArgs(scope), repoRoot, { env }),
                process.run(
                  ["git", "status", "--porcelain=v1", "-b", "-z"],
                  repoRoot,
                  { env }
                ),
              ],
              { concurrency: "unbounded" }
            ).pipe(Effect.mapError(toGitError))
          ),
          Effect.map(([tracked, untracked, nameStatus, numstat, porcelain]) =>
            assembleModel(
              repoRoot,
              scope,
              tracked.stdout,
              untracked.stdout,
              nameStatus.stdout,
              numstat.stdout,
              porcelain.stdout
            )
          )
        ),
      // Exit 128 is a root commit (no HEAD~1), reported as `undefined` for the same reason an
      // Unborn HEAD is: the empty tree that makes the first commit render as all-added is the
      // Repository's, so the caller substitutes it.
      parentRef: (repoRoot) =>
        process
          .run(["git", "rev-parse", "--verify", "HEAD~1"], repoRoot, {
            allowedExitCodes: [0, 128],
          })
          .pipe(
            Effect.map((result) => result.stdout.trim() || undefined),
            Effect.mapError(toGitError)
          ),
      // Exit 128 is a commitless repo (unborn HEAD): `git log` has no output, so
      // Allow it and parse the empty stdout to an empty list, letting the picker
      // Show its empty state instead of a failure notice (same as parentRef).
      recentCommits: (repoRoot, limit) =>
        process
          .run(logArgs(limit), repoRoot, { allowedExitCodes: [0, 128] })
          .pipe(
            Effect.map((result) => parseLog(result.stdout)),
            Effect.mapError(toGitError)
          ),
      // Only ever asked about a diff that already failed, so every way of not resolving is one
      // Answer: git rejects an unresolvable ref with exit 1 and a syntactically valid one it cannot
      // Evaluate (`HEAD@{500}`) with 128, and neither is a failure of this question.
      refIsDiffable: (repoRoot, ref) =>
        isRevisionRange(ref)
          ? Effect.succeed(true)
          : process
              .run(refTreeArgs(ref), repoRoot, {
                allowedExitCodes: [0, 1, 128],
              })
              .pipe(
                Effect.map((result) => result.exitCode === 0),
                Effect.orElseSucceed(() => true)
              ),
      // The startup preflight: every way git can refuse to answer becomes one actionable line,
      // Since this is the failure the user meets before stet has any UI to report it in. Never widen
      // A message to quote the invocation (only `other` repeats git, and only its first stderr line).
      repoContext: (cwd) =>
        process.run(repoContextArgs(), cwd).pipe(
          Effect.catchTag("CommandError", (commandError) =>
            // Fix only the probe locale. Unexpected failures still surface the original diagnostic.
            (isMissingGit(commandError)
              ? Effect.succeed("missing-git" as const)
              : process
                  .run(bareCheckArgs(), cwd, {
                    allowedExitCodes: [0, 128],
                    env: { LC_ALL: "C" },
                  })
                  .pipe(
                    Effect.map(classifyRepoFailure),
                    Effect.orElseSucceed(() => "other" as const)
                  )
            ).pipe(
              Effect.flatMap((failure) =>
                Effect.fail(
                  new GitError({
                    message: repoFailureMessage(
                      failure,
                      cwd,
                      commandError.stderr
                    ),
                    repoFailure: failure,
                  })
                )
              )
            )
          ),
          // A `rev-parse` that exits 0 can still answer nothing usable: a git too old for
          // `--path-format` echoes the option instead of rejecting it.
          Effect.flatMap((result) => {
            const context = parseRepoContext(result.stdout);

            return context === undefined
              ? Effect.fail(
                  new GitError({
                    message: repoFailureMessage(
                      classifyRepoOutput(result.stdout),
                      cwd,
                      result.stdout
                    ),
                  })
                )
              : Effect.succeed(context);
          })
        ),
      repoFiles: (repoRoot) =>
        Effect.all(
          [
            process.run(["git", "ls-files", "--stage", "-z"], repoRoot),
            process.run(
              ["git", "ls-files", "--others", "--exclude-standard", "-z"],
              repoRoot
            ),
          ],
          { concurrency: "unbounded" }
        ).pipe(
          Effect.map(([tracked, untracked]) =>
            parseRepoFiles(repoRoot, tracked.stdout, untracked.stdout)
          ),
          Effect.mapError(toGitError)
        ),
      // Git grep exits 1 when nothing matches, which is a normal empty result.
      search: (repoRoot, query, paths, options) =>
        process
          .run(searchArgs(query, paths, options), repoRoot, {
            allowedExitCodes: [0, 1],
          })
          .pipe(
            // Bytes, not the decoded stdout: the parse converts git's byte columns
            // Against the raw line, immune to replacement-char width drift.
            Effect.map((result) => parseSearchOutput(result.stdoutBytes)),
            Effect.mapError(toGitError)
          ),
      // Every worktree's HEAD resolves against the one shared object database, so their commit times
      // Come back in a single call rather than one per worktree. It is the portable floor under the
      // Reflog mtime (a repository can have reflogs turned off), so a failure here is not fatal.
      worktreeSummaries: (worktrees, repoRoot) => {
        const heads = worktrees
          .map((worktree) => worktree.head)
          .filter((head) => head !== "");

        const commitTimes =
          heads.length === 0
            ? Effect.succeed(new Map<string, number>())
            : process.run(commitTimeArgs(heads), repoRoot).pipe(
                Effect.map((result) => parseCommitTimes(result.stdout)),
                Effect.orElseSucceed(() => new Map<string, number>())
              );

        return commitTimes.pipe(
          Effect.flatMap((times) =>
            Effect.all(
              worktrees.map((worktree) =>
                indexEnv(worktree.path).pipe(
                  Effect.flatMap((env) =>
                    process
                      .run(worktreeStatusArgs, worktree.path, { env })
                      .pipe(Effect.mapError(toGitError))
                  ),
                  Effect.map((result) =>
                    summarizeWorktree(
                      worktree.path,
                      result.stdout,
                      times.get(worktree.head)
                    )
                  ),
                  Effect.orElseSucceed(constVoid)
                )
              ),
              { concurrency: "unbounded" }
            )
          ),
          Effect.map((summaries) =>
            summaries.filter((summary) => summary !== undefined)
          )
        );
      },
      worktrees: (repoRoot) =>
        process
          .run(["git", "worktree", "list", "--porcelain", "-z"], repoRoot)
          .pipe(
            Effect.map((result) => parseWorktreeList(result.stdout)),
            Effect.mapError(toGitError)
          ),
    };
  })
);
