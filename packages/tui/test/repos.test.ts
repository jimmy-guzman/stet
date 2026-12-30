import { expect, test } from "bun:test";
import {
  chmodSync,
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

import {
  createFixtureRepo,
  loadModel,
  runGit,
  seedState,
  setClaudeSessions,
} from "./helpers";

const until = async (settled: () => boolean) => {
  const reached = Promise.withResolvers<undefined>();

  createRoot((dispose) => {
    createEffect(() => {
      if (settled()) {
        dispose();
        reached.resolve(undefined);
      }
    });
  });

  await reached.promise;
};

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

test("work in a linked worktree counts for its repository", () => {
  const home = createFixtureRepo("stet-repos-linked-", { "a.txt": "a\n" });
  const quiet = path.join(home, "quiet");
  const busy = path.join(home, "busy");

  for (const repo of [quiet, busy]) {
    mkdirSync(repo);
    runGit(repo, ["init"]);
    runGit(repo, ["commit", "--allow-empty", "-m", "init"]);
  }

  runGit(busy, ["worktree", "add", "-b", "side", path.join(home, "side")]);

  const [old, older] = [new Date(2000), new Date(1000)];
  utimesSync(path.join(quiet, ".git", "logs", "HEAD"), old, old);
  utimesSync(path.join(busy, ".git", "logs", "HEAD"), older, older);

  expect(orderRepos([quiet, busy])).toEqual([busy, quiet]);
});

test("the worktree with the last work comes before the repository beside it", () => {
  const home = createFixtureRepo("stet-repos-tie-", { "a.txt": "a\n" });
  const app = path.join(home, "app");
  const feature = path.join(home, "app-feature");
  mkdirSync(app);
  runGit(app, ["init"]);
  runGit(app, ["commit", "--allow-empty", "-m", "init"]);
  runGit(app, ["worktree", "add", "-b", "feature", feature]);
  utimesSync(path.join(app, ".git", "logs", "HEAD"), new Date(1), new Date(1));

  expect(orderRepos([app, feature])).toEqual([feature, app]);
});

test("a repository whose worktrees folder cannot be read keeps its place", () => {
  const home = createFixtureRepo("stet-repos-locked-", { "a.txt": "a\n" });
  const newer = path.join(home, "newer");
  const locked = path.join(home, "locked");

  for (const repo of [newer, locked]) {
    mkdirSync(repo);
    runGit(repo, ["init"]);
    runGit(repo, ["commit", "--allow-empty", "-m", "init"]);
  }

  const worktrees = path.join(locked, ".git", "worktrees");
  const old = new Date(1000);
  utimesSync(path.join(locked, ".git", "logs", "HEAD"), old, old);
  mkdirSync(worktrees, { mode: 0o000 });

  try {
    expect(orderRepos([locked, newer])).toEqual([newer, locked]);
  } finally {
    chmodSync(worktrees, 0o755);
  }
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

test("the picker opens on the repositories until the user has picked one", async () => {
  const home = createFixtureRepo("stet-home-first-", { "x.txt": "x\n" });
  const opened = path.join(home, "opened");
  const other = path.join(home, "other");

  for (const repo of [opened, other]) {
    mkdirSync(repo);
    runGit(repo, ["init"]);
    runGit(repo, ["commit", "--allow-empty", "-m", "init"]);
  }

  const scope = { kind: "all", ref: "HEAD" } as const;
  seedState(await loadModel(opened, scope), scope);
  state.setRepoRoots([home]);
  state.setReposFirst(true);

  state.openWorktreePicker();
  expect(state.worktreePickerTab()).toBe("repos");
  expect(
    state.worktreeComboboxResults()?.[state.worktreeComboboxIndex()]
  ).toEqual({ kind: "repo", path: opened });

  // Closing without a pick leaves it unpicked.
  state.setWorktreeComboboxOpen(false);
  state.openWorktreePicker();
  expect(state.worktreePickerTab()).toBe("repos");

  await state.openPickerItem({ kind: "repo", path: other });
  expect(state.repoRoot()).toBe(other);
  state.openWorktreePicker();
  expect(state.worktreePickerTab()).toBe("worktrees");
});

test("leaving a repository before its worktrees load never shows them in the next one", async () => {
  const home = createFixtureRepo("stet-peek-race-", { "x.txt": "x\n" });
  const repos = ["one", "two"].map((name) => path.join(home, name));

  for (const repo of repos) {
    mkdirSync(repo);
    runGit(repo, ["init"]);
    runGit(repo, ["commit", "--allow-empty", "-m", "init"]);
  }

  batch(() => {
    state.setFolderMode(true);
    state.setGitModel((model) => ({ ...model, repoRoot: home }));
    state.setRepoRoot(home);
    state.setRepoRoots([home]);
  });
  state.openWorktreePicker();
  state.setWorktreeComboboxIndex(0);
  state.togglePickerLevel();
  state.togglePickerLevel();
  state.setWorktreeComboboxIndex(1);

  const target = state.worktreeComboboxResults()?.[1];
  state.togglePickerLevel();
  await Bun.sleep(400);

  expect(state.worktrees()?.map((worktree) => worktree.path)).toEqual([
    target?.kind === "repo" ? target.path : "",
  ]);
});

test("a repository whose worktrees git cannot list leaves the picker on the repositories", async () => {
  const home = createFixtureRepo("stet-peek-broken-", { "x.txt": "x\n" });

  for (const name of ["broken", "fine"]) {
    mkdirSync(path.join(home, name));
    runGit(path.join(home, name), ["init"]);
    runGit(path.join(home, name), ["commit", "--allow-empty", "-m", "init"]);
  }

  const scope = { kind: "all", ref: "HEAD" } as const;
  seedState(await loadModel(path.join(home, "fine"), scope), scope);
  state.setRepoRoots([home]);
  state.setReposFirst(true);
  writeFileSync(path.join(home, "broken", ".git", "config"), "[broken\n");
  state.openWorktreePicker();

  const broken = { kind: "repo", path: path.join(home, "broken") } as const;
  state.setWorktreeComboboxIndex(
    state
      .worktreeComboboxResults()
      ?.findIndex(
        (item) => item.kind === "repo" && item.path === broken.path
      ) ?? -1
  );
  state.togglePickerLevel();
  expect(state.worktreePickerTab()).toBe("worktrees");
  await Bun.sleep(300);

  expect(state.worktreePickerTab()).toBe("repos");
  expect(
    state.worktreeComboboxResults()?.[state.worktreeComboboxIndex()]
  ).toEqual(broken);
  const status = state.statusBarModel();
  expect("message" in status ? status.message : "").toContain(
    "couldn't list worktrees in broken"
  );

  // Opening the picker again is the retry, so it does not start with the old failure.
  state.setWorktreeComboboxOpen(false);
  state.openWorktreePicker();
  expect(state.statusBarModel()).not.toHaveProperty("message");
});

test("a session in the folder of a bare clone is passed over for one with a checkout", async () => {
  const home = createFixtureRepo("stet-bare-target-", { "x.txt": "x\n" });
  const project = path.join(home, "project");
  const main = path.join(project, "main");
  const elsewhere = path.join(home, "elsewhere");
  const dir = path.join(project, ".git");
  runGit(home, ["clone", "--bare", home, dir]);
  runGit(dir, ["worktree", "add", "-b", "one", main]);
  // Git reads this as bare too.
  runGit(dir, ["config", "core.bare", "yes"]);
  mkdirSync(elsewhere);
  runGit(elsewhere, ["init"]);
  runGit(elsewhere, ["commit", "--allow-empty", "-m", "init"]);
  setClaudeSessions([
    { cwd: project, name: "Plan it", startedAt: 2, status: "waiting" },
    { cwd: main, name: "Build it", startedAt: 1, status: "busy" },
  ]);

  const scope = { kind: "all", ref: "HEAD" } as const;
  seedState(await loadModel(elsewhere, scope), scope);
  state.setRepoRoots([home]);
  state.setReposFirst(true);
  state.openWorktreePicker();

  const row = { kind: "repo", path: project } as const;
  await until(() => state.pickerItemSessions(row).length === 2);

  expect(state.pickerItemSessions(row)[0]?.name).toBe("Build it");
  expect(state.pickerTarget(row)).toBe(main);
});

test("a switch between a bare clone's worktrees keeps the picker's row and ages", async () => {
  const home = createFixtureRepo("stet-bare-row-", { "x.txt": "x\n" });
  const project = path.join(home, "project");
  const bare = path.join(project, ".bare");
  const one = path.join(project, "one");
  const two = path.join(project, "two");
  const other = path.join(home, "other");
  runGit(home, ["clone", "--bare", home, bare]);
  writeFileSync(path.join(project, ".git"), "gitdir: ./.bare\n");
  runGit(bare, ["worktree", "add", "-b", "one", one]);
  runGit(bare, ["worktree", "add", "-b", "two", two]);
  mkdirSync(other);
  runGit(other, ["init"]);
  runGit(other, ["commit", "--allow-empty", "-m", "init"]);

  // The work is in the worktree the user is not in.
  const now = Date.now() / 1000;
  utimesSync(path.join(bare, "worktrees/one/logs/HEAD"), now, now - 86_400);
  utimesSync(path.join(other, ".git/logs/HEAD"), now, now - 3600);

  const scope = { kind: "all", ref: "HEAD" } as const;
  seedState(await loadModel(one, scope), scope);
  state.setRepoRoots([home]);

  const switching = state.switchRoot(two);
  state.openWorktreePicker();
  state.togglePickerLevel();
  expect(state.worktreeComboboxResults()).toEqual([
    { kind: "repo", path: project },
    { kind: "repo", path: other },
  ]);
  state.togglePickerLevel();
  await switching;
  await until(() => state.worktrees() !== undefined);

  expect(state.repoRoot()).toBe(two);
  expect(state.currentRepo()).toBe(project);

  const row = { kind: "repo", path: project } as const;
  expect(state.pickerTarget(row)).toBe(two);
  await until(
    () =>
      state
        .worktreeComboboxResults()
        ?.every((item) => state.pickerItemActivityAt(item) !== undefined) ===
      true
  );
});

test("the current repository's age counts every worktree of a bare clone no root holds", async () => {
  const home = createFixtureRepo("stet-bare-age-", { "x.txt": "x\n" });
  const bare = path.join(home, "project.git");
  const one = path.join(home, "one");
  runGit(home, ["clone", "--bare", home, bare]);
  runGit(bare, ["worktree", "add", "-b", "one", one]);
  runGit(bare, ["worktree", "add", "-b", "two", path.join(home, "two")]);
  utimesSync(path.join(bare, "worktrees/one/logs/HEAD"), 1, 1);

  const scope = { kind: "all", ref: "HEAD" } as const;
  seedState(await loadModel(one, scope), scope);
  state.openWorktreePicker();
  state.togglePickerLevel();

  const row = { kind: "repo", path: one } as const;
  expect(state.worktreeComboboxResults()).toEqual([row]);
  expect(state.pickerItemActivityAt(row)).toBeGreaterThan(1000);
});

test("a switch that lands leaves an open picker as it was", async () => {
  const home = createFixtureRepo("stet-reopen-", { "x.txt": "x\n" });
  const from = path.join(home, "from");
  const to = path.join(home, "to");

  for (const repo of [from, to]) {
    mkdirSync(repo);
    runGit(repo, ["init"]);
    runGit(repo, ["commit", "--allow-empty", "-m", "init"]);
  }

  const scope = { kind: "all", ref: "HEAD" } as const;
  seedState(await loadModel(from, scope), scope);
  state.setRepoRoots([home]);

  // Listing the repository left: its worktrees stay, with their ages.
  const away = state.openPickerItem({ kind: "repo", path: to });
  state.openWorktreePicker();
  await away;
  await until(() => state.worktrees() !== undefined);
  expect(state.repoRoot()).toBe(to);
  expect(state.worktrees()?.map((worktree) => worktree.path)).toEqual([from]);

  const row = state.worktreeComboboxResults()?.[0];
  await until(
    () => row !== undefined && state.pickerItemActivityAt(row) !== undefined
  );
  state.setWorktreeComboboxOpen(false);

  // On the repositories: the query stays, and the mark moves to the one it landed in.
  const back = state.openPickerItem({ kind: "repo", path: from });
  state.openWorktreePicker();
  state.togglePickerLevel();
  state.setWorktreeComboboxQuery("fro");
  await back;
  expect(state.worktreePickerTab()).toBe("repos");
  expect(state.worktreeComboboxQuery()).toBe("fro");
  expect(state.currentRepo()).toBe(from);
});

test("a pick replaced by one that fails leaves the picker opening on the repositories", async () => {
  const home = createFixtureRepo("stet-replaced-", { "x.txt": "x\n" });
  const opened = path.join(home, "opened");
  const other = path.join(home, "other");

  for (const repo of [opened, other]) {
    mkdirSync(repo);
    runGit(repo, ["init"]);
    runGit(repo, ["commit", "--allow-empty", "-m", "init"]);
  }

  const scope = { kind: "all", ref: "HEAD" } as const;
  seedState(await loadModel(opened, scope), scope);
  state.setRepoRoots([home]);
  state.setReposFirst(true);

  await Promise.all([
    state.openPickerItem({ kind: "repo", path: other }),
    state.openPickerItem({ kind: "repo", path: path.join(home, "gone") }),
  ]);
  expect(state.repoRoot()).toBe(opened);

  state.openWorktreePicker();
  expect(state.worktreePickerTab()).toBe("repos");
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
