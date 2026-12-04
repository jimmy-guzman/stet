import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Layer } from "effect";

import type { DiffScope } from "@/cli";
import { emptyTreeForFormat } from "@/git/repo";
import { Git, GitLive } from "@/git/service";
import { Process, ProcessLive } from "@/process";
import { stripGitEnv } from "@/utils/env";

import { createFixtureRepo, runGit } from "./helpers";

const allScope = { kind: "all", ref: "HEAD" } as const;

const revParse = (repo: string, ref: string) =>
  execFileSync("git", ["rev-parse", ref], {
    cwd: repo,
    encoding: "utf-8",
    env: stripGitEnv(process.env),
  }).trim();

const compareWhile = async (
  root: string,
  scope: DiffScope,
  change: () => void,
  {
    at = "--quiet",
    acceptBaseline,
  }: { at?: string; acceptBaseline?: () => boolean } = {}
) => {
  // Interleave the competing write while still running real Git commands.
  const interleavedProcess = Layer.effect(
    Process,
    Process.use((actual) =>
      Effect.succeed({
        run: (command, cwd, options) => {
          const run = actual.run(command, cwd, options);

          return command.includes(at)
            ? Effect.sync(change).pipe(Effect.andThen(run))
            : run;
        },
      })
    )
  ).pipe(Layer.provide(ProcessLive));

  return await Effect.runPromise(
    Git.use((git) =>
      git.pathHasChanges(root, scope, "a.txt", acceptBaseline)
    ).pipe(Effect.provide(GitLive.pipe(Layer.provide(interleavedProcess))))
  );
};

test("the path check survives staging a different file", async () => {
  const root = createFixtureRepo("git-per-path-stage-", {
    "a.txt": "old a\n",
    "b.txt": "old b\n",
  });

  writeFileSync(path.join(root, "a.txt"), "new a\n");
  writeFileSync(path.join(root, "b.txt"), "new b\n");

  const changed = await compareWhile(root, allScope, () => {
    runGit(root, ["add", "b.txt"]);
  });

  expect(changed).toBe(true);
});

test("the path check discards a comparison against a moved base ref", async () => {
  const root = createFixtureRepo("git-per-path-ref-", { "a.txt": "old a\n" });

  runGit(root, ["branch", "compare"]);
  writeFileSync(path.join(root, "a.txt"), "new a\n");
  runGit(root, ["add", "a.txt"]);
  runGit(root, ["commit", "-m", "alternate base"]);
  const alternate = revParse(root, "HEAD");

  runGit(root, ["checkout", "--detach", "compare"]);

  const changed = await compareWhile(
    root,
    { kind: "all", ref: "compare" },
    () => {
      runGit(root, ["branch", "-f", "compare", alternate]);
    }
  );

  expect(changed).toBeUndefined();
});

test("the path check discards a comparison when the selected index entry changes", async () => {
  const root = createFixtureRepo("git-per-path-index-", { "a.txt": "old a\n" });

  writeFileSync(path.join(root, "a.txt"), "new a\n");

  const changed = await compareWhile(
    root,
    { kind: "staged", ref: "HEAD" },
    () => {
      runGit(root, ["add", "a.txt"]);
    }
  );

  expect(changed).toBeUndefined();
});

test("the path check rejects endpoints first read after leaving the visit", async () => {
  const root = createFixtureRepo("git-per-path-late-baseline-", {
    "a.txt": "old a\n",
  });

  writeFileSync(path.join(root, "a.txt"), "new a\n");
  let visitActive = true;

  const changed = await compareWhile(
    root,
    { kind: "staged", ref: "HEAD" },
    () => {
      visitActive = false;
      runGit(root, ["add", "a.txt"]);
    },
    { acceptBaseline: () => visitActive, at: ":a.txt" }
  );

  expect(changed).toBeUndefined();
});

test("Git.loadModel reports a modified file with churn counts", async () => {
  const repo = createFixtureRepo("git-service-modified-", { "a.txt": "one\n" });

  writeFileSync(path.join(repo, "a.txt"), "one\ntwo\n");

  const model = await Effect.runPromise(
    Git.pipe(
      Effect.flatMap((git) => git.loadModel(repo, allScope)),
      Effect.provide(GitLive.pipe(Layer.provide(ProcessLive)))
    )
  );

  const file = model.changed.find((entry) => entry.path === "a.txt");
  expect(file?.kind).toBe("modified");
  expect(file?.additions).toBe(1);
});

test("Git.changedFiles includes an untracked file", async () => {
  const repo = createFixtureRepo("git-service-untracked-", {
    "tracked.txt": "x\n",
  });

  writeFileSync(path.join(repo, "new.txt"), "fresh\n");

  const result = await Effect.runPromise(
    Git.pipe(
      Effect.flatMap((git) => git.changedFiles(repo, allScope)),
      Effect.provide(GitLive.pipe(Layer.provide(ProcessLive)))
    )
  );

  expect(result.changed.find((entry) => entry.path === "new.txt")?.kind).toBe(
    "untracked"
  );
});

test("Git.changedFiles leaves the index untouched", async () => {
  const repo = createFixtureRepo("git-service-index-", {
    "edited.txt": "one\n",
    "mode.bin": "one\0two",
    "mode.txt": "one\n",
    "touched.bin": "one\0two",
    "touched.txt": "one\n",
  });

  writeFileSync(path.join(repo, "edited.txt"), "one\ntwo\n");
  // A mode change has no churn, so only its numstat record keeps it in the set.
  chmodSync(path.join(repo, "mode.txt"), 0o755);
  chmodSync(path.join(repo, "mode.bin"), 0o755);
  // A metadata-only change is what makes `git diff` refresh, and so rewrite, the index.
  const later = new Date(Date.now() + 60_000);
  utimesSync(path.join(repo, "touched.txt"), later, later);
  // Numstat prints a binary pair whatever its content, so only git's own content check drops it.
  utimesSync(path.join(repo, "touched.bin"), later, later);
  const index = readFileSync(path.join(repo, ".git", "index"));

  const changed = await Effect.runPromise(
    Git.pipe(
      Effect.flatMap((git) => git.changedFiles(repo, allScope)),
      Effect.provide(GitLive.pipe(Layer.provide(ProcessLive)))
    )
  );

  expect(readFileSync(path.join(repo, ".git", "index"))).toEqual(index);
  expect(changed.changed.map((file) => file.path)).toEqual([
    "edited.txt",
    "mode.bin",
    "mode.txt",
  ]);
});

test("Git.changedFiles answers while another git process holds index.lock", async () => {
  const repo = createFixtureRepo("git-service-locked-", { "a.txt": "one\n" });

  writeFileSync(path.join(repo, "a.txt"), "one\ntwo\n");
  writeFileSync(path.join(repo, ".git", "index.lock"), "");

  const changed = await Effect.runPromise(
    Git.pipe(
      Effect.flatMap((git) => git.changedFiles(repo, allScope)),
      Effect.provide(GitLive.pipe(Layer.provide(ProcessLive)))
    )
  );

  expect(changed.changed.map((file) => file.path)).toEqual(["a.txt"]);
  expect(existsSync(path.join(repo, ".git", "index.lock"))).toBe(true);
});

test("Git.changedFiles reports an edit made in the same second as the staging before it", async () => {
  const repo = createFixtureRepo("git-service-racy-", { "a.txt": "aaaa\n" });
  const file = path.join(repo, "a.txt");
  // With ctime ignored, only mtime and size can tell git the file moved on since `git add`, and both
  // match: git catches the edit only because the entry is as new as the index file itself.
  runGit(repo, ["config", "core.trustctime", "false"]);
  const second = new Date(Math.floor(Date.now() / 1000) * 1000 - 10_000);

  writeFileSync(file, "bbbb\n");
  utimesSync(file, second, second);
  runGit(repo, ["add", "a.txt"]);
  writeFileSync(file, "cccc\n");
  utimesSync(file, second, second);
  utimesSync(path.join(repo, ".git", "index"), second, second);

  const changed = await Effect.runPromise(
    Git.pipe(
      Effect.flatMap((git) =>
        git.changedFiles(repo, { kind: "unstaged", ref: "HEAD" })
      ),
      Effect.provide(GitLive.pipe(Layer.provide(ProcessLive)))
    )
  );

  expect(changed.changed.map((entry) => entry.path)).toEqual(["a.txt"]);
});

test("Git.changedFiles follows staging done between two reads", async () => {
  const repo = createFixtureRepo("git-service-restage-", { "a.txt": "one\n" });

  writeFileSync(path.join(repo, "a.txt"), "one\ntwo\n");

  const [before, after] = await Effect.runPromise(
    Git.pipe(
      Effect.flatMap((git) =>
        git.changedFiles(repo, allScope).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              runGit(repo, ["add", "a.txt"]);
            })
          ),
          Effect.flatMap((first) =>
            git
              .changedFiles(repo, allScope)
              .pipe(Effect.map((second) => [first, second] as const))
          )
        )
      ),
      Effect.provide(GitLive.pipe(Layer.provide(ProcessLive)))
    )
  );

  expect(before.changedByPath.get("a.txt")?.stage).toBe("unstaged");
  expect(after.changedByPath.get("a.txt")?.stage).toBe("staged");
});

test("Git.changedFiles reads a linked worktree whose .git names its git dir relatively", async () => {
  const repo = createFixtureRepo("git-service-relative-", {
    "edited.txt": "one\n",
    "touched.txt": "one\n",
  });

  const linked = `${repo}-linked`;
  runGit(repo, ["worktree", "add", "-b", "linked", linked]);
  // The pointer git writes under `worktree.useRelativePaths`, written by hand so the case holds on
  // a git that predates the setting.
  writeFileSync(
    path.join(linked, ".git"),
    `gitdir: ../${path.basename(repo)}/.git/worktrees/${path.basename(linked)}\n`
  );
  writeFileSync(path.join(linked, "edited.txt"), "one\ntwo\n");
  const later = new Date(Date.now() + 60_000);
  utimesSync(path.join(linked, "touched.txt"), later, later);

  try {
    const changed = await Effect.runPromise(
      Git.pipe(
        Effect.flatMap((git) => git.changedFiles(linked, allScope)),
        Effect.provide(GitLive.pipe(Layer.provide(ProcessLive)))
      )
    );

    expect(changed.changed.map((entry) => entry.path)).toEqual(["edited.txt"]);
  } finally {
    rmSync(linked, { force: true, recursive: true });
  }
});

test("Git.changedFiles leaves a submodule's index untouched and still reports its edits", async () => {
  const source = createFixtureRepo("git-service-subsource-", {
    "edited.txt": "one\n",
    "touched.txt": "one\n",
  });

  const repo = createFixtureRepo("git-service-super-", { "a.txt": "one\n" });
  runGit(repo, [
    "-c",
    "protocol.file.allow=always",
    "submodule",
    "add",
    source,
    "sub",
  ]);
  runGit(repo, ["commit", "-m", "add sub"]);
  const sub = path.join(repo, "sub");
  // Git runs a nested `git status` inside the submodule to tell whether it is dirty, against the
  // submodule's own real index: the stat-only change is what would make that child rewrite it.
  writeFileSync(path.join(sub, "edited.txt"), "one\ntwo\n");
  const later = new Date(Date.now() + 60_000);
  utimesSync(path.join(sub, "touched.txt"), later, later);
  const subIndex = path.join(repo, ".git", "modules", "sub", "index");
  const index = readFileSync(subIndex);

  const changed = await Effect.runPromise(
    Git.pipe(
      Effect.flatMap((git) => git.changedFiles(repo, allScope)),
      Effect.provide(GitLive.pipe(Layer.provide(ProcessLive)))
    )
  );

  expect(readFileSync(subIndex)).toEqual(index);
  expect(changed.changed.map((entry) => entry.path)).toEqual(["sub"]);
});

test("Git.changedFiles adds no file to a split index's git dir", async () => {
  const repo = createFixtureRepo("git-service-split-", {
    "edited.txt": "one\n",
    "touched.txt": "one\n",
  });

  // A zero threshold makes every write of a split index write a new shared index beside it.
  runGit(repo, ["config", "core.splitIndex", "true"]);
  runGit(repo, ["config", "splitIndex.maxPercentChange", "0"]);
  runGit(repo, ["update-index", "--split-index"]);
  writeFileSync(path.join(repo, "edited.txt"), "one\ntwo\n");
  const later = new Date(Date.now() + 60_000);
  utimesSync(path.join(repo, "touched.txt"), later, later);
  const before = readdirSync(path.join(repo, ".git")).toSorted();

  const changed = await Effect.runPromise(
    Git.pipe(
      Effect.flatMap((git) =>
        git
          .changedFiles(repo, allScope)
          .pipe(Effect.flatMap(() => git.changedFiles(repo, allScope)))
      ),
      Effect.provide(GitLive.pipe(Layer.provide(ProcessLive)))
    )
  );

  expect(readdirSync(path.join(repo, ".git")).toSorted()).toEqual(before);
  expect(changed.changed.map((entry) => entry.path)).toEqual(["edited.txt"]);
});

// The caller substitutes this repository's empty tree; the service only reports that there is no
// parent, since only the caller knows which empty tree this repository uses.
test("Git.parentRef reports no parent on a root commit", async () => {
  const repo = createFixtureRepo("git-service-rootcommit-", {
    "a.txt": "one\n",
  });

  const parent = await Effect.runPromise(
    Git.pipe(
      Effect.flatMap((git) => git.parentRef(repo)),
      Effect.provide(GitLive.pipe(Layer.provide(ProcessLive)))
    )
  );

  expect(parent).toBeUndefined();
});

test("Git.parentRef returns the prior commit's SHA when one exists", async () => {
  const repo = createFixtureRepo("git-service-parent-", { "a.txt": "one\n" });

  const first = revParse(repo, "HEAD");
  writeFileSync(path.join(repo, "a.txt"), "one\ntwo\n");
  runGit(repo, ["commit", "-am", "second"]);

  const parent = await Effect.runPromise(
    Git.pipe(
      Effect.flatMap((git) => git.parentRef(repo)),
      Effect.provide(GitLive.pipe(Layer.provide(ProcessLive)))
    )
  );

  expect(parent).toBe(first);
});

test("Git.headRef returns the current HEAD SHA", async () => {
  const repo = createFixtureRepo("git-service-headref-", { "a.txt": "one\n" });

  const head = revParse(repo, "HEAD");

  const resolved = await Effect.runPromise(
    Git.pipe(
      Effect.flatMap((git) => git.headRef(repo)),
      Effect.provide(GitLive.pipe(Layer.provide(ProcessLive)))
    )
  );

  expect(resolved).toBe(head);
});

// The signal selectScope relies on to block last-commit when HEAD is unborn: a real repo always
// Resolves HEAD to a sha, so `undefined` means "no commits yet" and nothing else.
test("Git.headRef reports no HEAD when HEAD is unborn", async () => {
  const repo = mkdtempSync(path.join(tmpdir(), "git-service-unborn-"));
  runGit(repo, ["init"]);

  try {
    const resolved = await Effect.runPromise(
      Git.pipe(
        Effect.flatMap((git) => git.headRef(repo)),
        Effect.provide(GitLive.pipe(Layer.provide(ProcessLive)))
      )
    );

    expect(resolved).toBeUndefined();
  } finally {
    rmSync(repo, { force: true, recursive: true });
  }
});

// The unborn base in practice: with no HEAD to diff against, the empty tree is the endpoint, and a
// Repository with no commits reads as an all-added tree instead of failing the load.
test("Git.changedFiles against the empty tree lists a commitless repo's files", async () => {
  const repo = mkdtempSync(path.join(tmpdir(), "git-service-unborn-changed-"));
  runGit(repo, ["init"]);

  try {
    writeFileSync(path.join(repo, "staged.txt"), "one\n");
    writeFileSync(path.join(repo, "loose.txt"), "two\n");
    runGit(repo, ["add", "staged.txt"]);

    const result = await Effect.runPromise(
      Git.pipe(
        Effect.flatMap((git) =>
          git.changedFiles(repo, {
            kind: "all",
            ref: emptyTreeForFormat("sha1"),
          })
        ),
        Effect.provide(GitLive.pipe(Layer.provide(ProcessLive)))
      )
    );

    expect(
      result.changed.find((entry) => entry.path === "staged.txt")?.kind
    ).toBe("added");
    expect(
      result.changed.find((entry) => entry.path === "loose.txt")?.kind
    ).toBe("untracked");
    expect(result.branch).not.toBeUndefined();
  } finally {
    rmSync(repo, { force: true, recursive: true });
  }
});

test("Git.loadModel against the empty tree lists a commitless repo's tracked files", async () => {
  const repo = mkdtempSync(path.join(tmpdir(), "git-service-unborn-model-"));
  runGit(repo, ["init"]);

  try {
    writeFileSync(path.join(repo, "staged.txt"), "one\n");
    runGit(repo, ["add", "staged.txt"]);

    const model = await Effect.runPromise(
      Git.pipe(
        Effect.flatMap((git) =>
          git.loadModel(repo, { kind: "all", ref: emptyTreeForFormat("sha1") })
        ),
        Effect.provide(GitLive.pipe(Layer.provide(ProcessLive)))
      )
    );

    expect(model.repoFiles.map((file) => file.path)).toContain("staged.txt");
    expect(
      model.changed.find((entry) => entry.path === "staged.txt")?.kind
    ).toBe("added");
  } finally {
    rmSync(repo, { force: true, recursive: true });
  }
});

test("Git.repoContext resolves the repo root, main worktree, and empty tree", async () => {
  const repo = createFixtureRepo("git-service-context-", { "a.txt": "one\n" });

  const context = await Effect.runPromise(
    Git.pipe(
      Effect.flatMap((git) => git.repoContext(repo)),
      Effect.provide(GitLive.pipe(Layer.provide(ProcessLive)))
    )
  );

  expect(context).toEqual({
    commonDir: path.join(repo, ".git"),
    emptyTree: emptyTreeForFormat("sha1"),
    objectFormat: "sha1",
    mainWorktreePath: repo,
    repoRoot: repo,
  });
});

test("Git.repoContext names the directory when it is not a repository", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "git-service-norepo-"));

  try {
    const failure = await Effect.runPromise(
      Git.pipe(
        Effect.flatMap((git) => git.repoContext(dir)),
        Effect.flip,
        Effect.provide(GitLive.pipe(Layer.provide(ProcessLive)))
      )
    );

    expect(failure.message).toBe(`not a git repository: ${dir}`);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("Git.repoContext reports a bare repository as having no working tree", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "git-service-bare-"));
  runGit(dir, ["init", "--bare"]);

  try {
    const failure = await Effect.runPromise(
      Git.pipe(
        Effect.flatMap((git) => git.repoContext(dir)),
        Effect.flip,
        Effect.provide(GitLive.pipe(Layer.provide(ProcessLive)))
      )
    );

    expect(failure.message).toBe(`no git working tree at ${dir}`);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

// What `git diff` will and will not take as a side. A blob resolves as an object but has no tree,
// So `rev-parse --verify` alone would call it usable and leave the diff to fail with a usage block;
// A revision range and a reflog index git cannot evaluate are the cases that must not be rejected
// Or raised, since this question only ever explains a diff that already failed.
test("Git.refIsDiffable separates the sides git diff can take", async () => {
  const repo = createFixtureRepo("git-service-diffable-", { "a.txt": "one\n" });

  const blob = execFileSync("git", ["rev-parse", "HEAD:a.txt"], {
    cwd: repo,
    encoding: "utf-8",
    env: stripGitEnv(process.env),
  }).trim();

  runGit(repo, ["branch", "other"]);

  const answers = await Effect.runPromise(
    Git.pipe(
      Effect.flatMap((git) =>
        Effect.all(
          [
            "HEAD",
            "other",
            "other...HEAD",
            "nosuchref",
            blob,
            "HEAD@{500}",
          ].map((ref) => git.refIsDiffable(repo, ref))
        )
      ),
      Effect.provide(GitLive.pipe(Layer.provide(ProcessLive)))
    )
  );

  // A range is a whole `git diff` takes and `rev-parse` cannot resolve, so it is exempt rather
  // Than rejected: unsure never becomes an accusation.
  expect(answers.slice(0, 3)).toEqual([true, true, true]);
  // A blob resolves as an object but has no tree, and a reflog index past the end is a revision
  // Git refuses to evaluate; `git diff` rejects both (verified: exit 129 and 128), so naming them
  // Is right where quoting stet's own invocation would not be.
  expect(answers.slice(3)).toEqual([false, false, false]);
});

// GIT_DIR overrides cwd-based repo discovery for any git invocation that inherits it, even
// One passed an explicit, correct cwd. A git hook (e.g. lefthook's pre-push) sets GIT_DIR in
// Its own environment so its own git commands target the right repo; a child process that
// Inherits that environment (any execFileSync without an explicit env) has its own, unrelated
// Git commands silently redirected to that same repo instead. This is what let dozens of
// Fixture-repo commits land on a real branch during a real `git push` (see PR description).
test("an inherited GIT_DIR silently redirects an unsanitized git invocation", () => {
  const decoy = createFixtureRepo("git-env-decoy-", { "a.txt": "one\n" });
  const other = mkdtempSync(path.join(tmpdir(), "git-env-hostile-"));
  const before = revParse(decoy, "HEAD");
  const hostileEnv = { ...process.env, GIT_DIR: path.join(decoy, ".git") };

  const gitConfig = [
    "-c",
    "user.name=Stet Test",
    "-c",
    "user.email=stet-test@example.com",
  ];

  try {
    writeFileSync(path.join(other, "b.txt"), "two\n");
    execFileSync("git", [...gitConfig, "init"], {
      cwd: other,
      env: hostileEnv,
      stdio: "ignore",
    });
    execFileSync("git", ["add", "."], {
      cwd: other,
      env: hostileEnv,
      stdio: "ignore",
    });
    execFileSync("git", [...gitConfig, "commit", "-m", "leak"], {
      cwd: other,
      env: hostileEnv,
      stdio: "ignore",
    });

    // Proves the vulnerability is real: cwd pointed at `other` the whole time, yet the
    // Commit landed in `decoy` because GIT_DIR was inherited unsanitized.
    expect(revParse(decoy, "HEAD")).not.toBe(before);
  } finally {
    rmSync(other, { force: true, recursive: true });
  }
});

test("stripGitEnv neutralizes that same inherited GIT_DIR", () => {
  const decoy = createFixtureRepo("git-env-decoy2-", { "a.txt": "one\n" });
  const other = mkdtempSync(path.join(tmpdir(), "git-env-sanitized-"));
  const before = revParse(decoy, "HEAD");
  const hostileEnv = { ...process.env, GIT_DIR: path.join(decoy, ".git") };

  const gitConfig = [
    "-c",
    "user.name=Stet Test",
    "-c",
    "user.email=stet-test@example.com",
  ];

  // The exact pattern runGit uses: an explicit, freshly-computed env replaces whatever the
  // Process inherited, rather than relying on execFileSync's default env passthrough.
  const opts = {
    cwd: other,
    env: stripGitEnv(hostileEnv),
    stdio: "ignore" as const,
  };

  try {
    writeFileSync(path.join(other, "b.txt"), "two\n");
    execFileSync("git", [...gitConfig, "init"], opts);
    execFileSync("git", ["add", "."], opts);
    execFileSync("git", [...gitConfig, "commit", "-m", "child"], opts);

    expect(revParse(decoy, "HEAD")).toBe(before);
    expect(revParse(other, "HEAD")).not.toBe("");
  } finally {
    rmSync(other, { force: true, recursive: true });
  }
});
