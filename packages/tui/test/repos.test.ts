import { expect, test } from "bun:test";
import {
  mkdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { batch, createEffect, createRoot } from "solid-js";

import { recencyFraction } from "@/git/activity";
import { emptyTreeForFormat } from "@/git/repo";
import { discoverRepos, orderRepos } from "@/git/repos";
import { state } from "@/state";

import { createFixtureRepo, loadModel, runGit, seedState } from "./helpers";

test("discovery keeps only immediate children that hold a .git entry", () => {
  // The fixture repo doubles as the home: the sweep removes it, and every child lives inside.
  const home = createFixtureRepo("stet-home-", { "README.md": "home\n" });
  const repo = path.join(home, "app");
  mkdirSync(repo);
  runGit(repo, ["init"]);
  runGit(repo, ["commit", "--allow-empty", "-m", "init"]);
  // A linked worktree's `.git` is a file, and it is a working tree all the same.
  runGit(repo, ["worktree", "add", path.join(home, "app-linked")]);
  mkdirSync(path.join(home, "notes"));
  mkdirSync(path.join(home, "nested", "deep"), { recursive: true });
  runGit(path.join(home, "nested", "deep"), ["init"]);

  expect(discoverRepos([home]).toSorted()).toEqual([
    repo,
    path.join(home, "app-linked"),
  ]);
});

test("discovery drops a linked worktree whose repository is gone", () => {
  const home = createFixtureRepo("stet-home-", { "README.md": "home\n" });
  const repo = path.join(home, "app");
  mkdirSync(repo);
  runGit(repo, ["init"]);
  runGit(repo, ["commit", "--allow-empty", "-m", "init"]);
  runGit(repo, ["worktree", "add", path.join(home, "app-linked")]);
  rmSync(repo, { force: true, recursive: true });

  expect(discoverRepos([home])).toEqual([]);
});

test("discovery follows a symlinked repository and skips hidden folders", () => {
  const home = createFixtureRepo("stet-home-", { "README.md": "home\n" });
  const elsewhere = createFixtureRepo("stet-elsewhere-", { "a.txt": "a\n" });
  symlinkSync(elsewhere, path.join(home, "linked"));
  mkdirSync(path.join(home, ".hidden"));
  runGit(path.join(home, ".hidden"), ["init"]);

  expect(discoverRepos([home])).toEqual([elsewhere]);
});

test("discovery follows a symlink to a linked worktree whose gitdir is relative", () => {
  const home = createFixtureRepo("stet-home-", { "README.md": "home\n" });
  const elsewhere = createFixtureRepo("stet-elsewhere-", { "a.txt": "a\n" });
  const linked = path.join(elsewhere, "wt");
  runGit(elsewhere, ["worktree", "add", "-b", "side", linked]);
  // What `git worktree add --relative-paths` writes, set by hand so the test needs no git 2.48.
  writeFileSync(path.join(linked, ".git"), "gitdir: ../.git/worktrees/wt\n");
  symlinkSync(linked, path.join(home, "linked"));

  expect(discoverRepos([home])).toEqual([linked]);
});

test("a root under ~ resolves against HOME", () => {
  const home = createFixtureRepo("stet-home-", { "README.md": "home\n" });
  const repo = path.join(home, "projects", "app");
  mkdirSync(repo, { recursive: true });
  runGit(repo, ["init"]);
  const previous = Bun.env.HOME;
  Bun.env.HOME = home;

  try {
    expect(discoverRepos(["~/projects"])).toEqual([repo]);
  } finally {
    Bun.env.HOME = previous;
  }
});

test("repos order by when git last moved HEAD there", () => {
  const older = createFixtureRepo("stet-older-", { "a.txt": "a\n" });
  const newer = createFixtureRepo("stet-newer-", { "b.txt": "b\n" });
  const past = new Date(Date.now() - 60_000);
  utimesSync(path.join(older, ".git", "logs", "HEAD"), past, past);

  expect(orderRepos([older, newer])).toEqual([newer, older]);
});

test("switching to another repository adopts its context and drops a named ref", async () => {
  const first = createFixtureRepo("stet-first-", { "a.txt": "a\n" });

  const second = createFixtureRepo(
    "stet-second-",
    { "b.txt": "b\n" },
    { objectFormat: "sha256" }
  );

  seedState(await loadModel(first, { kind: "all", ref: "main~0" }), {
    kind: "all",
    ref: "main~0",
  });

  await state.switchRoot(second);

  expect(state.repoRoot()).toBe(second);
  expect(state.mainWorktreePath()).toBe(second);
  expect(state.emptyTree()).toBe(emptyTreeForFormat("sha256"));
  expect(state.scope()).toEqual({ kind: "all", ref: "HEAD" });
});

test("switching back to the launch repository restores its named ref", async () => {
  const first = createFixtureRepo("stet-first-", { "a.txt": "a\n" });
  const second = createFixtureRepo("stet-second-", { "b.txt": "b\n" });

  seedState(await loadModel(first, { kind: "all", ref: "main~0" }), {
    kind: "all",
    ref: "main~0",
  });

  await state.switchRoot(second);
  // A scope picked after the switch reads the CLI ref the session now holds, not the switch's own.
  state.selectScope("staged");
  expect(state.scope()).toEqual({ kind: "staged", ref: "HEAD" });

  await state.switchRoot(first);

  expect(state.repoRoot()).toBe(first);
  expect(state.scope()).toEqual({ kind: "staged", ref: "main~0" });
  state.selectScope("all");
  expect(state.scope()).toEqual({ kind: "all", ref: "main~0" });
});

test("switching opens the file touched last, and `.` returns to it", async () => {
  const first = createFixtureRepo("stet-first-", { "a.txt": "a\n" });

  const second = createFixtureRepo("stet-second-", {
    "a.txt": "a\n",
    "gone.txt": "gone\n",
    "z.txt": "z\n",
  });

  writeFileSync(path.join(second, "a.txt"), "edited first\n");
  writeFileSync(path.join(second, "z.txt"), "edited last\n");
  rmSync(path.join(second, "gone.txt"));
  const past = new Date(Date.now() - 60_000);
  utimesSync(path.join(second, "a.txt"), past, past);
  const scope = { kind: "all", ref: "HEAD" } as const;
  seedState(await loadModel(first, scope), scope);

  await state.switchRoot(second);

  expect(state.selectedPath()).toBe("z.txt");

  state.selectFile("a.txt");
  state.openLatestFile();

  expect(state.selectedPath()).toBe("z.txt");
});

test("switching to a worktree with only deletions opens the first one", async () => {
  const first = createFixtureRepo("stet-first-", { "a.txt": "a\n" });

  const second = createFixtureRepo("stet-second-", {
    "a.txt": "a\n",
    "b.txt": "b\n",
  });

  rmSync(path.join(second, "a.txt"));
  rmSync(path.join(second, "b.txt"));
  const scope = { kind: "all", ref: "HEAD" } as const;
  seedState(await loadModel(first, scope), scope);

  await state.switchRoot(second);

  expect(state.selectedPath()).toBe("a.txt");
});

test("switching to a fresh checkout takes no edit order from committed files", async () => {
  const repo = createFixtureRepo("stet-fresh-", { "base.txt": "base\n" });
  runGit(repo, ["branch", "-M", "main"]);
  runGit(repo, ["checkout", "-b", "feat"]);
  writeFileSync(path.join(repo, "a.txt"), "a\n");
  writeFileSync(path.join(repo, "z.txt"), "z\n");
  runGit(repo, ["add", "."]);
  runGit(repo, ["commit", "-m", "feat"]);
  runGit(repo, ["checkout", "main"]);
  const linked = path.join(repo, ".wt");
  runGit(repo, ["worktree", "add", linked, "feat"]);
  const past = new Date(Date.now() - 60_000);
  utimesSync(path.join(linked, "a.txt"), past, past);
  const scope = { kind: "all", ref: "main~0" } as const;
  seedState(await loadModel(repo, scope), scope);

  await state.switchRoot(linked);

  expect(state.gitModel().changed.map((file) => file.path)).toEqual([
    "a.txt",
    "z.txt",
  ]);
  expect(state.selectedPath()).toBe("a.txt");
  expect(state.activityLog().events).toEqual([]);
});

test("switching never opens an untracked nested repository", async () => {
  const first = createFixtureRepo("stet-first-", { "a.txt": "a\n" });
  const second = createFixtureRepo("stet-second-", { "z.txt": "z\n" });
  writeFileSync(path.join(second, "z.txt"), "edited\n");
  const past = new Date(Date.now() - 60_000);
  utimesSync(path.join(second, "z.txt"), past, past);
  const nested = path.join(second, "nested");
  mkdirSync(nested);
  runGit(nested, ["init"]);
  runGit(nested, ["commit", "--allow-empty", "-m", "init"]);
  const scope = { kind: "all", ref: "HEAD" } as const;
  seedState(await loadModel(first, scope), scope);

  await state.switchRoot(second);

  expect(state.gitModel().changed.map((file) => file.path)).toContain(
    "nested/"
  );
  expect(state.selectedPath()).toBe("z.txt");
});

test("switching to a deletion beside a nested repository opens the deletion", async () => {
  const first = createFixtureRepo("stet-first-", { "a.txt": "a\n" });
  const second = createFixtureRepo("stet-second-", { "z.txt": "z\n" });
  rmSync(path.join(second, "z.txt"));
  const nested = path.join(second, "nested");
  mkdirSync(nested);
  runGit(nested, ["init"]);
  runGit(nested, ["commit", "--allow-empty", "-m", "init"]);
  const scope = { kind: "all", ref: "HEAD" } as const;
  seedState(await loadModel(first, scope), scope);

  await state.switchRoot(second);

  expect(state.gitModel().changed[0]?.path).toBe("nested/");
  expect(state.selectedPath()).toBe("z.txt");
});

test.each([false, true])(
  "switching to only a nested repository opens the root README (changes only: %p)",
  async (changesOnly) => {
    const first = createFixtureRepo("stet-first-", { "a.txt": "a\n" });
    const second = createFixtureRepo("stet-second-", { "README.md": "home\n" });
    const nested = path.join(second, "nested");
    mkdirSync(nested);
    runGit(nested, ["init"]);
    runGit(nested, ["commit", "--allow-empty", "-m", "init"]);
    const scope = { kind: "all", ref: "HEAD" } as const;
    seedState(await loadModel(first, scope), scope);
    state.setChangesOnly(changesOnly);

    await state.switchRoot(second);

    const listed = Promise.withResolvers<undefined>();

    createRoot((dispose) => {
      createEffect(() => {
        if (!state.repoFilesLoading()) {
          dispose();
          listed.resolve(undefined);
        }
      });
    });

    await listed.promise;

    expect(state.gitModel().changed.map((file) => file.path)).toEqual([
      "nested/",
    ]);
    expect(state.selectedPath()).toBe("README.md");
  }
);

test("a switch after an idle spell ages the edits it arrives with", async () => {
  const first = createFixtureRepo("stet-first-", { "a.txt": "a\n" });
  const second = createFixtureRepo("stet-second-", { "z.txt": "z\n" });
  writeFileSync(path.join(second, "z.txt"), "edited\n");
  const edited = new Date(Date.now() - 20_000);
  utimesSync(path.join(second, "z.txt"), edited, edited);
  const scope = { kind: "all", ref: "HEAD" } as const;
  seedState(await loadModel(first, scope), scope);
  state.setNow(0);

  await state.switchRoot(second);

  expect(
    recencyFraction(state.recencyByPath().get("z.txt"), state.now())
  ).toBeGreaterThan(0.5);
});

test("the worktrees of a bare clone are one repository and keep a named ref", async () => {
  const source = createFixtureRepo("stet-bare-source-", { "a.txt": "a\n" });
  const home = createFixtureRepo("stet-bare-home-", { "README.md": "home\n" });
  const bare = path.join(home, "repo.git");
  const first = path.join(home, "w1");
  const second = path.join(home, "w2");
  runGit(home, ["clone", "--bare", source, bare]);
  runGit(bare, ["worktree", "add", "--detach", first]);
  runGit(bare, ["worktree", "add", "--detach", second]);

  const scope = { kind: "all", ref: "main~0" } as const;
  seedState(await loadModel(first, scope), scope);

  await state.switchRoot(second);

  expect(state.repoRoot()).toBe(second);
  expect(state.scope()).toEqual({ kind: "all", ref: "main~0" });
  // A bare clone has no main worktree, so no worktree of it can pass for one.
  expect(state.mainWorktreePath()).toBe("");
});

test("switching to a worktree of the same repository keeps a named ref", async () => {
  const repo = createFixtureRepo("stet-same-", { "a.txt": "a\n" });
  const linked = path.join(repo, ".wt");
  runGit(repo, ["worktree", "add", "-b", "side", linked]);

  seedState(await loadModel(repo, { kind: "all", ref: "main~0" }), {
    kind: "all",
    ref: "main~0",
  });

  await state.switchRoot(linked);

  expect(state.repoRoot()).toBe(linked);
  expect(state.scope()).toEqual({ kind: "all", ref: "main~0" });
});

test("a folder session lists the repositories under its roots and leaves folder mode on a switch", async () => {
  const home = createFixtureRepo("stet-folder-home-", {
    "README.md": "home\n",
  });

  const repo = path.join(home, "app");
  mkdirSync(repo);
  writeFileSync(path.join(repo, "app.txt"), "app\n");
  runGit(repo, ["init"]);
  runGit(repo, ["add", "."]);
  runGit(repo, ["commit", "-m", "init"]);

  batch(() => {
    state.setFolderMode(true);
    state.setGitModel((model) => ({ ...model, repoRoot: home }));
    state.setRepoRoot(home);
    state.setRepoRoots([home]);
  });
  state.openWorktreePicker();

  expect(state.worktreePickerTab()).toBe("repos");
  expect(state.worktreeComboboxResults()).toEqual([
    { kind: "repo", path: repo },
  ]);

  await state.switchRoot(repo);

  expect(state.folderMode()).toBe(false);
  expect(state.repoRoot()).toBe(repo);
  expect(state.mainWorktreePath()).toBe(repo);
});

test("the picker stays shut until the startup load names the repository", () => {
  state.openWorktreePicker();

  expect(state.worktreeComboboxOpen()).toBe(false);
});

test("a repository git can no longer list still reaches the others", async () => {
  const home = createFixtureRepo("stet-unlisted-", { "x.txt": "x\n" });
  const current = path.join(home, "current-repo");
  const survivor = path.join(home, "survivor-repo");

  for (const repo of [current, survivor]) {
    mkdirSync(repo);
    runGit(repo, ["init"]);
    runGit(repo, ["commit", "--allow-empty", "-m", "init"]);
  }

  const scope = { kind: "all", ref: "HEAD" } as const;
  seedState(await loadModel(current, scope), scope);
  state.setRepoRoots([home]);
  // `git worktree list` fails once the git dir is gone. The home is a fixture repository too, and git
  // Would find it from inside `current`.
  rmSync(path.join(current, ".git"), { force: true, recursive: true });
  rmSync(path.join(home, ".git"), { force: true, recursive: true });

  state.openWorktreePicker();

  const listed = Promise.withResolvers<undefined>();

  createRoot((dispose) => {
    createEffect(() => {
      if (state.worktrees() !== undefined || !state.worktreeComboboxOpen()) {
        dispose();
        listed.resolve(undefined);
      }
    });
  });

  await listed.promise;

  expect(state.worktreeComboboxOpen()).toBe(true);
  expect(state.worktreePickerTab()).toBe("repos");
  expect(state.worktreeComboboxResults()).toEqual([
    { kind: "repo", path: survivor },
  ]);
});

test("a switch reloads an open commits drill-down against the new history", async () => {
  const first = createFixtureRepo("stet-commits-first-", { "a.txt": "a\n" });
  const second = createFixtureRepo("stet-commits-second-", { "b.txt": "b\n" });
  runGit(second, ["commit", "--allow-empty", "-m", "second repository"]);

  const scope = { kind: "all", ref: "HEAD" } as const;
  seedState(await loadModel(first, scope), scope);

  batch(() => {
    state.setScopeMenuOpen(true);
    state.setScopeMenuView("commits");
    state.loadCommits(first);
    state.setScopeMenuIndex(29);
  });

  await state.switchRoot(second);

  const ready = Promise.withResolvers<undefined>();

  createRoot((dispose) => {
    createEffect(() => {
      if (state.commitsStatus() !== "loading") {
        dispose();
        ready.resolve(undefined);
      }
    });
  });

  await ready.promise;

  expect(state.commits()[0]?.subject).toBe("second repository");
  expect(state.scopeMenuIndex()).toBe(0);
});
