import { describe, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";

import { testRender } from "@opentui/solid";
import { batch } from "solid-js";

import { App } from "@/app";
import { state } from "@/state";

import {
  claudeIsHeld,
  createFixtureRepo,
  holdClaude,
  loadModel,
  makeSettleUntil,
  runGit,
  seedState,
  setClaudeSessions,
  setCodexThreads,
} from "./helpers";

describe("worktree picker", () => {
  test.each([
    {
      edit: undefined,
      name: "clean",
      preview: "Worktree overview",
      selected: "README.md",
    },
    {
      edit: "export const x = 2\n",
      name: "changed",
      preview: "export const x = 2",
      selected: "src/app.ts",
    },
  ])(
    "preserves project search when switching to a $name worktree",
    async ({ edit, preview, selected }) => {
      const repoRoot = createFixtureRepo("stet-worktree-search-", {
        "README.md": "# Worktree overview\n",
        "src/app.ts": "export const x = 1\n",
      });

      const linkedRoot = path.join(repoRoot, ".wt");
      const scope = { kind: "all", ref: "HEAD" } as const;

      runGit(repoRoot, ["worktree", "add", "-b", "other-branch", linkedRoot]);

      if (edit !== undefined) {
        writeFileSync(path.join(linkedRoot, "src/app.ts"), edit);
      }

      seedState(await loadModel(repoRoot, scope), scope);
      state.selectFile("src/app.ts");

      const { renderer, renderOnce, captureCharFrame, mockInput, mockMouse } =
        await testRender(() => <App />, { height: 30, width: 120 });

      const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

      try {
        await settleUntil("app chrome", (frame) => frame.includes("q quit"));
        mockInput.pressKey("f", { ctrl: true });

        const search = await settleUntil("project search", (frame) =>
          frame.includes("search…")
        );

        const header = search.split("\n")[0] ?? "";
        const repoColumn = header.indexOf("stet-worktree-search-");
        expect(repoColumn).toBeGreaterThanOrEqual(0);

        await mockMouse.click(Bun.stringWidth(header.slice(0, repoColumn)), 0);
        await settleUntil("worktree picker", (frame) =>
          frame.includes("other-branch")
        );
        await mockInput.typeText("other-branch");
        await settleUntil(
          "one worktree match",
          () => state.worktreeComboboxResults()?.length === 1
        );
        mockInput.pressEnter();

        const switched = await settleUntil(
          "linked worktree file listing",
          () => state.repoRoot() === linkedRoot && !state.repoFilesLoading()
        );

        expect(switched).toContain("search…");
        expect(state.mainView()).toBe("search");
        expect(state.focusedPane()).toBe("tree");

        mockInput.pressEscape();
        await settleUntil("file preview", (frame) => frame.includes(preview));
        expect(state.selectedPath()).toBe(selected);
      } finally {
        renderer.destroy();
      }
    }
  );

  test("opens with w, escape keeps the current worktree, enter switches the whole app", async () => {
    const repoRoot = createFixtureRepo("stet-worktree-", {
      "README.md": "# Fixture\n",
      "src/main-only.ts": "export const main = true\n",
    });

    const linkedRoot = path.join(repoRoot, ".wt");
    runGit(repoRoot, ["worktree", "add", "-b", "side-branch", linkedRoot]);
    writeFileSync(
      path.join(linkedRoot, "side-only.ts"),
      "export const side = true\n"
    );
    writeFileSync(
      path.join(repoRoot, "src", "main-only.ts"),
      "export const main = false\n"
    );

    const model = await loadModel(repoRoot, { kind: "all", ref: "HEAD" });
    seedState(model, { kind: "all", ref: "HEAD" });

    const { renderer, renderOnce, captureCharFrame, mockInput } =
      await testRender(() => <App />, {
        height: 34,
        width: 120,
      });

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      const initial = await settleUntil(
        "app chrome",
        (frame) => frame.includes("q quit") && frame.includes("main-only.ts"),
        5
      );

      expect(initial).toContain("main-only.ts");
      expect(initial).not.toContain("side-only.ts");

      state.selectFile("README.md");
      state.selectFile("src/main-only.ts");
      state.goBack();
      expect(state.canGoBack()).toBe(true);
      expect(state.canGoForward()).toBe(true);

      mockInput.pressKey("w");

      const picker = await settleUntil(
        "worktree picker",
        (frame) =>
          frame.includes("switch worktree") && frame.includes("side-branch")
      );

      expect(picker).toContain("side-branch");

      mockInput.pressEscape();

      const closed = await settleUntil(
        "picker closed",
        (frame) => !frame.includes("side-branch")
      );

      expect(closed).toContain("main-only.ts");
      expect(closed).not.toContain("side-only.ts");

      mockInput.pressKey("w");
      await settleUntil("worktree picker again", (frame) =>
        frame.includes("side-branch")
      );
      mockInput.pressArrow("down");
      // Let the cursor move commit before enter, as a real key cadence would
      await settleUntil("picker cursor moved", () => true, 2);
      mockInput.pressEnter();

      const switched = await settleUntil(
        "linked worktree loaded",
        (frame) =>
          frame.includes("side-only.ts") &&
          frame.includes("side-branch") &&
          frame.includes("uncommitted vs HEAD")
      );

      expect(switched).toContain("side-only.ts");
      expect(switched).toContain("side-branch");
      expect(switched).toContain("uncommitted vs HEAD");
      expect(state.canGoBack()).toBe(false);
      expect(state.canGoForward()).toBe(false);
    } finally {
      renderer.destroy();
    }
  }, 20_000);

  test("each row says how much work sits in that worktree and how recently it moved", async () => {
    const repoRoot = createFixtureRepo("stet-worktree-activity-", {
      "README.md": "# Fixture\n",
    });

    // Outside the repo, so the main worktree reads as genuinely clean: a nested worktree is an
    // Untracked entry in its parent (real setups gitignore theirs, as this repo does).
    const linkedRoot = `${repoRoot}-linked`;
    runGit(repoRoot, ["worktree", "add", "-b", "busy-branch", linkedRoot]);
    writeFileSync(path.join(linkedRoot, "one.ts"), "export const one = 1\n");
    writeFileSync(path.join(linkedRoot, "two.ts"), "export const two = 2\n");

    const model = await loadModel(repoRoot, { kind: "all", ref: "HEAD" });
    seedState(model, { kind: "all", ref: "HEAD" });

    const { renderer, renderOnce, captureCharFrame, mockInput } =
      await testRender(() => <App />, {
        height: 34,
        width: 120,
      });

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      await settleUntil("app chrome", (frame) => frame.includes("q quit"), 5);

      // The picker orders its rows once, on open, by the summaries the background poll has
      // landed, and its ages read the same map: wait for them, as a user opening it a moment
      // after launch would.
      await settleUntil(
        "worktree summaries",
        () => state.worktreeSummaries().size === 2
      );
      mockInput.pressKey("w");

      // Loose on purpose, and load-bearing: this stops on the first frame carrying a row, and both
      // Rows are one update with the scrollbox's height, so a frame with one and not the other
      // Means the viewport came up a row short of its box. That is #363, and waiting for the
      // Second row here would settle a frame later and never see it.
      const picker = await settleUntil(
        "worktree summaries",
        (frame) => frame.includes("busy-branch") && frame.includes("now")
      );

      // Asserted against the frame first so a regression prints it, not just a row count.
      expect(picker).toMatch(/● (?:main|master)/u);

      // Every worktree carries an age, and the one just written in sorts to the top. `relativeTime`
      // Calls anything under a minute "now", and the fixture just committed, so both read "now".
      const rows = picker
        .split("\n")
        .filter((line) => /busy-branch|● (?<default>main|master)/u.test(line));

      expect(rows).toHaveLength(2);
      expect(rows[0]).toContain("busy-branch");

      for (const row of rows) {
        expect(row).toContain("now");
      }
    } finally {
      renderer.destroy();
      rmSync(linkedRoot, { force: true, recursive: true });
    }
  }, 20_000);

  test("the footer carries the highlighted worktree's whole path, and follows the cursor", async () => {
    const repoRoot = createFixtureRepo("stet-wt-path-", {
      "README.md": "# Fixture\n",
    });

    const linkedRoot = `${repoRoot}-linked`;
    runGit(repoRoot, ["worktree", "add", "-b", "other-branch", linkedRoot]);

    const model = await loadModel(repoRoot, { kind: "all", ref: "HEAD" });
    seedState(model, { kind: "all", ref: "HEAD" });

    const { renderer, renderOnce, captureCharFrame, mockInput } =
      await testRender(() => <App />, {
        height: 30,
        width: 160,
      });

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      await settleUntil("app chrome", (frame) => frame.includes("q quit"), 5);
      // The picker orders its rows once, on open, by the summaries the background poll has
      // landed, and its ages read the same map: wait for them, as a user opening it a moment
      // after launch would.
      await settleUntil(
        "worktree summaries",
        () => state.worktreeSummaries().size === 2
      );
      mockInput.pressKey("w");
      await settleUntil("worktree rows", (frame) =>
        frame.includes("other-branch")
      );

      // The path arrives *whole*. The old per-row column clipped its last characters against the
      // Overlay's border (`…trees/lsp-watched-file`, no `s`), so the complete directory name is the
      // Witness: the footer left-truncates only a head that does not fit, never a tail.
      const mainName = path.basename(repoRoot);
      const linkedName = path.basename(linkedRoot);

      // The picker opens on the worktree being inspected, so the footer starts on the main one.
      const onMain = await settleUntil("main's path", (frame) =>
        frame.includes(mainName)
      );

      expect(onMain).toContain(mainName);
      expect(onMain).not.toContain(linkedName);

      // Moving the cursor swaps the footer to the newly highlighted worktree.
      mockInput.pressArrow("up");

      const onLinked = await settleUntil(
        "the linked worktree's path",
        (frame) => frame.includes(linkedName)
      );

      expect(onLinked).toContain(linkedName);
    } finally {
      renderer.destroy();
      rmSync(linkedRoot, { force: true, recursive: true });
    }
  }, 20_000);

  test("the age holds its column whatever the marker, label, or badges", async () => {
    const repoRoot = createFixtureRepo("stet-worktree-align-", {
      "README.md": "# Fixture\n",
    });

    const busyRoot = `${repoRoot}-busy`;
    const lockedRoot = `${repoRoot}-locked`;
    const quietRoot = `${repoRoot}-quiet`;
    runGit(repoRoot, ["worktree", "add", "-b", "feat/busy-branch", busyRoot]);
    runGit(repoRoot, [
      "worktree",
      "add",
      "-b",
      "chore/a-very-long-branch-name",
      lockedRoot,
    ]);
    runGit(repoRoot, ["worktree", "add", "-b", "docs/quiet", quietRoot]);
    runGit(repoRoot, ["worktree", "lock", lockedRoot]);
    writeFileSync(path.join(busyRoot, "a.ts"), "export const a = 1\n");
    writeFileSync(path.join(busyRoot, "b.ts"), "export const b = 2\n");

    const model = await loadModel(repoRoot, { kind: "all", ref: "HEAD" });
    seedState(model, { kind: "all", ref: "HEAD" });

    const { renderer, renderOnce, captureCharFrame, mockInput } =
      await testRender(() => <App />, {
        height: 30,
        width: 120,
      });

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      await settleUntil("app chrome", (frame) => frame.includes("q quit"), 5);
      // The picker orders its rows once, on open, by the summaries the background poll has
      // landed, and its ages read the same map: wait for them, as a user opening it a moment
      // after launch would.
      await settleUntil(
        "worktree summaries",
        () => state.worktreeSummaries().size === 4
      );
      mockInput.pressKey("w");

      const frame = await settleUntil(
        "worktree rows",
        (candidate) =>
          candidate.includes("busy-branch") && candidate.includes("locked")
      );

      // Cells that render nothing (the marker box on every row but the current one) used to be
      // Whitespace-only `<text>`s, which measure zero cells in a flex row and slid everything right
      // Of them out of line. The age is the witness: an absent marker, a long label, and a `locked`
      // Badge must all leave it exactly where it was.
      const ageStarts = new Set(
        frame
          .split("\n")
          .filter((line) =>
            /feat\/|chore\/|docs\/|● (?<default>main|master)/u.test(line)
          )
          .map((line) => {
            const match = /\bnow\b/u.exec(line);

            return match === null ? -1 : match.index;
          })
      );

      expect(ageStarts.size).toBeGreaterThan(0);
      expect(ageStarts.has(-1)).toBe(false);
      expect(ageStarts.size).toBe(1);
    } finally {
      renderer.destroy();

      for (const root of [busyRoot, lockedRoot, quietRoot]) {
        rmSync(root, { force: true, recursive: true });
      }
    }
  }, 20_000);

  test("typing filters the worktree list", async () => {
    const repoRoot = createFixtureRepo("stet-worktree-filter-", {
      "README.md": "# Fixture\n",
    });

    const linkedRoot = path.join(repoRoot, ".wt");
    runGit(repoRoot, ["worktree", "add", "-b", "side-branch", linkedRoot]);

    const model = await loadModel(repoRoot, { kind: "all", ref: "HEAD" });
    seedState(model, { kind: "all", ref: "HEAD" });

    const { renderer, renderOnce, captureCharFrame, mockInput } =
      await testRender(() => <App />, {
        height: 34,
        width: 120,
      });

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      await settleUntil("app chrome", (frame) => frame.includes("q quit"), 5);

      // The main worktree is the row carrying the current-worktree marker, so it is the witness for
      // Both halves of the filter: it starts on screen, and typing a branch that is not its own
      // Takes it off.
      const mainRow = /● (?<default>main|master)/u;

      mockInput.pressKey("w");
      await settleUntil(
        "worktree picker",
        (frame) => frame.includes("side-branch") && mainRow.test(frame)
      );

      // Both queries below are matched against the branch plus the path's *distinguishing tail*,
      // Which this fixture owns end to end (`main` with no tail, `side-branch .wt`). Neither can be
      // Satisfied through the temp directory the fixture does not choose. When the picker filtered
      // On the whole absolute path, `branchzzz` was a subsequence of it whenever the random mkdtemp
      // Suffix happened to carry two more z's, the row survived, and this test failed on ~1.5% of
      // Runs.
      await mockInput.typeText("branch");

      const filtered = await settleUntil(
        "filtered to side-branch",
        (frame) => frame.includes("side-branch") && !mainRow.test(frame)
      );

      expect(filtered).toContain("side-branch");
      expect(filtered).not.toMatch(mainRow);

      await mockInput.typeText("zzz");

      const empty = await settleUntil(
        "no matches",
        (frame) =>
          frame.includes("no matches") && !frame.includes("side-branch")
      );

      expect(empty).toContain("no matches");
    } finally {
      renderer.destroy();
    }
  }, 20_000);

  const LONG_BRANCH = "quiet-branch-with-a-long-name";

  test.each([120, 60])(
    "rows name the sessions open in each worktree at %i columns",
    async (width) => {
      const repoRoot = createFixtureRepo("stet-worktree-sessions-", {
        "README.md": "# Fixture\n",
      });

      const linkedRoot = path.join(repoRoot, ".wt");
      const quietRoot = path.join(repoRoot, ".quiet");
      runGit(repoRoot, ["worktree", "add", "-b", "side-branch", linkedRoot]);
      runGit(repoRoot, ["worktree", "add", "-b", LONG_BRANCH, quietRoot]);
      setClaudeSessions([
        { cwd: repoRoot, name: "Plan it", startedAt: 1, status: "idle" },
        { cwd: linkedRoot, name: "Old one", startedAt: 1, status: "idle" },
        { cwd: linkedRoot, name: "Fix wrap", startedAt: 2, status: "waiting" },
      ]);

      const model = await loadModel(repoRoot, { kind: "all", ref: "HEAD" });
      seedState(model, { kind: "all", ref: "HEAD" });

      const { renderer, renderOnce, captureCharFrame, mockInput } =
        await testRender(() => <App />, { height: 34, width });

      const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

      try {
        await settleUntil("app chrome", (frame) => frame.includes("q quit"), 5);
        await settleUntil(
          "worktree summaries",
          () => state.worktreeSummaries().size === 3
        );
        mockInput.pressKey("w");

        const frame = await settleUntil("session names", (candidate) =>
          candidate.includes("Fix wrap")
        );

        const rowWith = (text: string) =>
          frame.split("\n").find((line) => line.includes(text)) ?? "";

        const main = rowWith("Plan it");
        const linked = rowWith("side-branch");
        const quiet = rowWith("quiet-branch");

        expect(main).toMatch(/● (?:main|master)/u);
        expect(main).not.toMatch(/idle|\+1/u);
        expect(linked).toMatch(/Fix wrap \+1 +waiting +now/u);
        // A row with no session gives no cells to the columns it does not use.
        expect(quiet).toMatch(/quiet-branch-with-a-long-name +now/u);

        // The ages share one column whatever the cells before them hold.
        expect(
          new Set([main, linked, quiet].map((row) => row.search(/\bnow\b/u)))
            .size
        ).toBe(1);

        await mockInput.typeText("wrap");

        const filtered = await settleUntil(
          "filtered by session name",
          (candidate) => !candidate.includes("quiet-branch")
        );

        expect(filtered).toContain("side-branch");
      } finally {
        renderer.destroy();
      }
    },
    20_000
  );

  test("the highlight stays on its worktree when session names add rows", async () => {
    const repoRoot = createFixtureRepo("stet-worktree-late-", {
      "README.md": "# Fixture\n",
    });

    const wrapRoot = path.join(repoRoot, ".a");
    const otherRoot = path.join(repoRoot, ".b");
    runGit(repoRoot, ["worktree", "add", "-b", "fix-wrap", wrapRoot]);
    runGit(repoRoot, ["worktree", "add", "-b", "other", otherRoot]);
    // The most recently touched worktree comes first, so its late row lands above the highlight.
    writeFileSync(path.join(otherRoot, "new.ts"), "export {}\n");
    utimesSync(
      path.join(otherRoot, "new.ts"),
      new Date(Date.now() + 5000),
      new Date(Date.now() + 5000)
    );
    setClaudeSessions([{ cwd: otherRoot, name: "Tidy wrap", startedAt: 1 }]);
    holdClaude(true);

    const model = await loadModel(repoRoot, { kind: "all", ref: "HEAD" });
    seedState(model, { kind: "all", ref: "HEAD" });

    const { renderer, renderOnce, captureCharFrame, mockInput } =
      await testRender(() => <App />, { height: 34, width: 120 });

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      await settleUntil("app chrome", (frame) => frame.includes("q quit"), 5);
      await settleUntil(
        "worktree summaries",
        () => state.worktreeSummaries().size === 3
      );
      mockInput.pressKey("w");
      await settleUntil("rows", (frame) => frame.includes("fix-wrap"));
      await mockInput.typeText("wrap");
      await settleUntil(
        "one match",
        () => state.worktreeComboboxResults()?.length === 1
      );

      holdClaude(false);
      await settleUntil(
        "the named row",
        () => state.worktreeComboboxResults()?.length === 2
      );

      const paths = state
        .worktreeComboboxResults()
        ?.map((item) =>
          item.kind === "worktree" ? item.worktree.path : item.path
        );

      expect(paths).toEqual([otherRoot, wrapRoot]);
      expect(paths?.[state.worktreeComboboxIndex()]).toBe(wrapRoot);
    } finally {
      renderer.destroy();
    }
  }, 20_000);

  test("a slow read from an earlier open never replaces newer names", async () => {
    const repoRoot = createFixtureRepo("stet-worktree-stale-", {
      "README.md": "# Fixture\n",
    });

    const model = await loadModel(repoRoot, { kind: "all", ref: "HEAD" });
    seedState(model, { kind: "all", ref: "HEAD" });
    setClaudeSessions([{ cwd: repoRoot, name: "older name", startedAt: 1 }]);
    holdClaude(true);

    const { renderer, renderOnce, captureCharFrame, mockInput } =
      await testRender(() => <App />, { height: 34, width: 120 });

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      await settleUntil("app chrome", (frame) => frame.includes("q quit"), 5);
      mockInput.pressKey("w");
      await settleUntil("the first read", claudeIsHeld);
      mockInput.pressEscape();
      await settleUntil("closed", () => !state.worktreeComboboxOpen());

      setClaudeSessions([{ cwd: repoRoot, name: "newer name", startedAt: 1 }]);
      mockInput.pressKey("w");
      await settleUntil("newer", (frame) => frame.includes("newer name"));

      holdClaude(false);
      // Long enough for the released read to land, which nothing on screen announces.
      await Bun.sleep(300);
      await renderOnce();

      expect(captureCharFrame()).toContain("newer name");
    } finally {
      renderer.destroy();
    }
  }, 20_000);

  test("no row names a session when the count leaves its name too few cells", async () => {
    const repoRoot = createFixtureRepo("stet-worktree-count-", {
      "README.md": "# Fixture\n",
    });

    const linkedRoot = path.join(repoRoot, ".wt");
    runGit(repoRoot, ["worktree", "add", "-b", "side-branch", linkedRoot]);
    setClaudeSessions([
      { cwd: linkedRoot, name: "ABCDEFGHIJKLMNOP", startedAt: 2 },
      { cwd: linkedRoot, name: "Another", startedAt: 1 },
    ]);

    const model = await loadModel(repoRoot, { kind: "all", ref: "HEAD" });
    seedState(model, { kind: "all", ref: "HEAD" });

    const { renderer, renderOnce, captureCharFrame, mockInput } =
      await testRender(() => <App />, { height: 34, width: 54 });

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      await settleUntil("app chrome", (frame) => frame.includes("q quit"), 5);
      mockInput.pressKey("w");

      const frame = await settleUntil(
        "sessions read",
        (candidate) =>
          candidate.includes("side-branch") && state.agentSessions().size === 1
      );

      expect(frame).not.toContain("ABC");
    } finally {
      renderer.destroy();
    }
  }, 20_000);

  test("a narrow picker keeps the branch over the session", async () => {
    const repoRoot = createFixtureRepo("stet-worktree-narrow-", {
      "README.md": "# Fixture\n",
    });

    const linkedRoot = path.join(repoRoot, ".wt");
    runGit(repoRoot, ["worktree", "add", "-b", "side-branch", linkedRoot]);
    setClaudeSessions([{ cwd: linkedRoot, name: "Fix wrap", startedAt: 1 }]);

    const model = await loadModel(repoRoot, { kind: "all", ref: "HEAD" });
    seedState(model, { kind: "all", ref: "HEAD" });

    const { renderer, renderOnce, captureCharFrame, mockInput } =
      await testRender(() => <App />, { height: 34, width: 40 });

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      await settleUntil("app chrome", (frame) => frame.includes("q quit"), 5);
      mockInput.pressKey("w");

      const frame = await settleUntil(
        "sessions read",
        (candidate) =>
          candidate.includes("side-branch") && state.agentSessions().size === 1
      );

      expect(frame).not.toContain("Fix wrap");
    } finally {
      renderer.destroy();
    }
  }, 20_000);

  test("lists sibling repositories one level up and switches to one", async () => {
    const home = createFixtureRepo("stet-picker-home-", { "x.txt": "x\n" });
    const current = path.join(home, "current-repo");
    const sibling = path.join(home, "sibling-repo");
    const scope = { kind: "all", ref: "HEAD" } as const;

    for (const [repo, file] of [
      [current, "current.txt"],
      [sibling, "sibling.txt"],
    ] as const) {
      mkdirSync(repo);
      writeFileSync(path.join(repo, file), `${file}\n`);
      runGit(repo, ["init"]);
      runGit(repo, ["add", "."]);
      runGit(repo, ["commit", "-m", "init"]);
    }

    seedState(await loadModel(current, scope), scope);
    state.setRepoRoots([home]);

    const { renderer, renderOnce, captureCharFrame, mockInput } =
      await testRender(() => <App />, { height: 30, width: 120 });

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      await settleUntil("app chrome", (frame) => frame.includes("q quit"));
      mockInput.pressKey("w");

      const inside = await settleUntil(
        "the current repo's worktrees",
        (frame) => frame.includes(" repos  · [current-repo]")
      );

      expect(inside).not.toContain("sibling-repo");
      mockInput.pressTab();

      const repos = await settleUntil("repo rows", (frame) =>
        frame.includes("sibling-repo")
      );

      // It opens on the repository the user is in, which the second tab names.
      expect(repos).toContain("[repos] ·  current-repo ");
      expect(repos).toMatch(/● current-repo/u);
      await mockInput.typeText("sibling");
      await settleUntil(
        "one repo match",
        () => state.worktreeComboboxResults()?.length === 1
      );
      mockInput.pressEnter();

      await settleUntil(
        "sibling tree",
        (frame) => state.repoRoot() === sibling && frame.includes("sibling.txt")
      );
      expect(state.mainWorktreePath()).toBe(sibling);
    } finally {
      renderer.destroy();
    }
  }, 20_000);

  test("repo ages count from when the picker opens, not from launch", async () => {
    const home = createFixtureRepo("stet-picker-clock-", { "x.txt": "x\n" });
    const sibling = path.join(home, "sibling-repo");
    mkdirSync(sibling);
    runGit(sibling, ["init"]);
    runGit(sibling, ["commit", "--allow-empty", "-m", "init"]);
    const touched = new Date(Date.now() - 5 * 60_000);
    utimesSync(path.join(sibling, ".git", "logs", "HEAD"), touched, touched);

    batch(() => {
      state.setFolderMode(true);
      state.setGitModel((model) => ({ ...model, repoRoot: home }));
      state.setRepoRoot(home);
      state.setRepoRoots([home]);
    });

    const { renderer, renderOnce, captureCharFrame, mockInput } =
      await testRender(() => <App />, { height: 30, width: 120 });

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      await settleUntil("app chrome", (frame) => frame.includes("q quit"));
      setSystemTime(new Date(Date.now() + 60 * 60_000));
      mockInput.pressKey("w");

      await settleUntil("repo row", (frame) => /sibling-repo +1h/u.test(frame));
    } finally {
      renderer.destroy();
    }
  }, 20_000);

  test("a repository names the open session in one of its worktrees, and filters by it", async () => {
    const home = createFixtureRepo("stet-picker-names-", { "x.txt": "x\n" });

    for (const name of ["working-repo", "quiet-repo"]) {
      const repo = path.join(home, name);
      mkdirSync(repo);
      runGit(repo, ["init"]);
      runGit(repo, ["commit", "--allow-empty", "-m", "init"]);
    }

    const linked = path.join(home, "working-repo", ".wt");
    runGit(path.join(home, "working-repo"), [
      "worktree",
      "add",
      "-b",
      "side",
      linked,
    ]);
    setClaudeSessions([
      { cwd: linked, name: "Fix the wrap", startedAt: 1, status: "waiting" },
      { cwd: linked, name: "Older one", startedAt: 0 },
    ]);
    setCodexThreads([
      {
        cwd: path.join(home, "quiet-repo"),
        name: "Closed last week",
        updatedAt: Date.now(),
      },
    ]);

    // Folder mode has no worktrees, so the picker opens on the repos tab.
    batch(() => {
      state.setFolderMode(true);
      state.setGitModel((model) => ({ ...model, repoRoot: home }));
      state.setRepoRoot(home);
      state.setRepoRoots([home]);
    });

    const { renderer, renderOnce, captureCharFrame, mockInput } =
      await testRender(() => <App />, { height: 30, width: 120 });

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      await settleUntil("app chrome", (frame) => frame.includes("q quit"));
      mockInput.pressKey("w");

      const frame = await settleUntil("session name", (candidate) =>
        candidate.includes("Fix the wrap")
      );

      expect(frame).toMatch(/working-repo +Fix the wrap \+1 +waiting/u);
      expect(frame).toContain("quiet-repo");
      expect(frame).not.toContain("Closed last week");

      await mockInput.typeText("the wrap");
      await settleUntil(
        "one match",
        (candidate) => !candidate.includes("quiet-repo")
      );

      expect(captureCharFrame()).toContain("working-repo");
    } finally {
      renderer.destroy();
    }
  }, 20_000);

  test("a deleted repository moves to the most active one left under the roots", async () => {
    const home = createFixtureRepo("stet-recover-home-", { "x.txt": "x\n" });
    const current = path.join(home, "current-repo");
    const survivor = path.join(home, "survivor-repo");
    const scope = { kind: "all", ref: "HEAD" } as const;

    for (const [repo, file] of [
      [current, "current.txt"],
      [survivor, "survivor.txt"],
    ] as const) {
      mkdirSync(repo);
      writeFileSync(path.join(repo, file), `${file}\n`);
      runGit(repo, ["init"]);
      runGit(repo, ["add", "."]);
      runGit(repo, ["commit", "-m", "init"]);
    }

    seedState(await loadModel(current, scope), scope);
    state.setRepoRoots([home]);

    const { renderer, renderOnce, captureCharFrame } = await testRender(
      () => <App />,
      { height: 30, width: 120 }
    );

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      await settleUntil("app chrome", (frame) => frame.includes("q quit"));
      rmSync(current, { force: true, recursive: true });
      state.setCurrentWorktreeDeleted(true);

      const landed = await settleUntil(
        "survivor tree",
        (frame) =>
          state.repoRoot() === survivor && frame.includes("survivor.txt")
      );

      expect(landed).toContain("repository deleted, switched to survivor-repo");
    } finally {
      renderer.destroy();
    }
  }, 20_000);

  test("a bare clone's worktree reads as linked, and its deletion moves to the most active sibling", async () => {
    const source = createFixtureRepo("stet-bare-src-", { "a.txt": "a\n" });
    const home = createFixtureRepo("stet-bare-recover-", { "x.txt": "x\n" });
    // The `project/.git` layout: the bare dir ends in `/.git`, so `project` reads as the main
    // Worktree though it has no work tree, and switching to it fails.
    const project = path.join(home, "project");
    const bare = path.join(project, ".git");
    const first = path.join(project, "w1");
    const second = path.join(project, "w2");
    const feature = path.join(project, "feature");
    const scope = { kind: "all", ref: "HEAD" } as const;
    runGit(home, ["clone", "--bare", source, bare]);
    runGit(bare, ["worktree", "add", "--detach", first]);
    runGit(bare, ["worktree", "add", "--detach", second]);
    runGit(bare, ["worktree", "add", "-b", "feature", feature]);
    // An untracked edit an hour ahead makes w2 the most recently active worktree.
    const edit = path.join(second, "edit.txt");
    writeFileSync(edit, "edit\n");
    const later = new Date(Date.now() + 60 * 60_000);
    utimesSync(edit, later, later);

    seedState(await loadModel(first, scope), scope);

    const { renderer, renderOnce, captureCharFrame } = await testRender(
      () => <App />,
      { height: 30, width: 120 }
    );

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      await settleUntil("app chrome", (frame) => frame.includes("q quit"));
      await state.switchRoot(feature);

      const header = await settleUntil(
        "feature header",
        () =>
          state.repoRoot() === feature && state.gitModel().branch === "feature"
      );

      // The linked form names the folder once, since the branch matches it; the main-checkout form
      // Would repeat it as `feature ─ feature`.
      expect(header.split("\n")[0]?.match(/feature/gu)).toHaveLength(1);

      await settleUntil(
        "sibling summaries",
        () =>
          state.worktreeSummaries().has(first) &&
          state.worktreeSummaries().get(second)?.lastActivityAt ===
            later.getTime()
      );
      // The failed switch this test exists for: `project` must be the first candidate.
      expect(state.mainWorktreePath()).toBe(project);
      rmSync(feature, { force: true, recursive: true });
      state.setCurrentWorktreeDeleted(true);

      const landed = await settleUntil(
        "sibling tree",
        (frame) => state.repoRoot() === second && frame.includes("edit.txt")
      );

      expect(landed).toContain("worktree deleted, switched to w2");
    } finally {
      renderer.destroy();
    }
  }, 20_000);

  test("a deleted linked worktree moves to the main worktree before a busier sibling", async () => {
    const repo = createFixtureRepo("stet-recover-main-", { "a.txt": "a\n" });
    const current = path.join(repo, ".wt-current");
    const busy = path.join(repo, ".wt-busy");
    const scope = { kind: "all", ref: "HEAD" } as const;
    runGit(repo, ["worktree", "add", "-b", "current", current]);
    runGit(repo, ["worktree", "add", "-b", "busy", busy]);
    // An untracked edit an hour ahead makes the sibling more recently active than main.
    const edit = path.join(busy, "edit.txt");
    writeFileSync(edit, "edit\n");
    const later = new Date(Date.now() + 60 * 60_000);
    utimesSync(edit, later, later);

    seedState(await loadModel(current, scope), scope);

    const { renderer, renderOnce, captureCharFrame } = await testRender(
      () => <App />,
      { height: 30, width: 120 }
    );

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      await settleUntil("app chrome", (frame) => frame.includes("q quit"));
      await settleUntil(
        "sibling summary",
        () =>
          state.worktreeSummaries().get(busy)?.lastActivityAt ===
          later.getTime()
      );
      rmSync(current, { force: true, recursive: true });
      state.setCurrentWorktreeDeleted(true);

      const landed = await settleUntil(
        "main tree",
        (frame) => state.repoRoot() === repo && frame.includes("a.txt")
      );

      expect(landed).toContain(
        `worktree deleted, switched to ${path.basename(repo)}`
      );
    } finally {
      renderer.destroy();
    }
  }, 20_000);

  test("a deleted bare git dir moves to a repository under the roots", async () => {
    const source = createFixtureRepo("stet-bare-gone-src-", { "a.txt": "a\n" });
    const home = createFixtureRepo("stet-bare-gone-", { "x.txt": "x\n" });
    const bare = path.join(home, "repo.git");
    const worktree = path.join(home, "w1");
    const survivor = path.join(home, "survivor-repo");
    const scope = { kind: "all", ref: "HEAD" } as const;
    runGit(home, ["clone", "--bare", source, bare]);
    runGit(bare, ["worktree", "add", "--detach", worktree]);
    mkdirSync(survivor);
    writeFileSync(path.join(survivor, "survivor.txt"), "survivor\n");
    runGit(survivor, ["init"]);
    runGit(survivor, ["add", "."]);
    runGit(survivor, ["commit", "-m", "init"]);

    seedState(await loadModel(worktree, scope), scope);
    state.setRepoRoots([home]);

    const { renderer, renderOnce, captureCharFrame } = await testRender(
      () => <App />,
      { height: 30, width: 120 }
    );

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      await settleUntil("app chrome", (frame) => frame.includes("q quit"));
      // The worktree's own folder survives; only the repository behind it is gone.
      rmSync(bare, { force: true, recursive: true });
      // An edit wakes the watcher, so the heartbeat's next read fails and flags the deletion.
      writeFileSync(path.join(worktree, "a.txt"), "edited\n");

      const landed = await settleUntil(
        "survivor tree",
        (frame) =>
          state.repoRoot() === survivor && frame.includes("survivor.txt")
      );

      expect(landed).toContain("repository deleted, switched to survivor-repo");
    } finally {
      renderer.destroy();
    }
  }, 20_000);

  test("a bare clone's last deleted worktree reports a worktree lost, wherever recovery lands", async () => {
    const source = createFixtureRepo("stet-bare-last-src-", { "a.txt": "a\n" });
    const home = createFixtureRepo("stet-bare-last-", { "x.txt": "x\n" });
    const bare = path.join(home, "repo.git");
    const worktree = path.join(home, "w1");
    const survivor = path.join(home, "survivor-repo");
    const scope = { kind: "all", ref: "HEAD" } as const;
    runGit(home, ["clone", "--bare", source, bare]);
    runGit(bare, ["worktree", "add", "--detach", worktree]);
    mkdirSync(survivor);
    writeFileSync(path.join(survivor, "survivor.txt"), "survivor\n");
    runGit(survivor, ["init"]);
    runGit(survivor, ["add", "."]);
    runGit(survivor, ["commit", "-m", "init"]);

    seedState(await loadModel(worktree, scope), scope);
    state.setRepoRoots([home]);

    const { renderer, renderOnce, captureCharFrame } = await testRender(
      () => <App />,
      { height: 30, width: 120 }
    );

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      await settleUntil("app chrome", (frame) => frame.includes("q quit"));
      // The bare git dir survives, so only the worktree is gone.
      rmSync(worktree, { force: true, recursive: true });
      state.setCurrentWorktreeDeleted(true);

      const landed = await settleUntil(
        "survivor tree",
        (frame) =>
          state.repoRoot() === survivor && frame.includes("survivor.txt")
      );

      expect(landed).toContain("worktree deleted, switched to survivor-repo");
    } finally {
      renderer.destroy();
    }
  }, 20_000);

  test("clicking the tabs and a row's › moves between repositories and worktrees", async () => {
    const home = createFixtureRepo("stet-picker-click-", { "x.txt": "x\n" });

    for (const name of ["current-repo", "sibling-repo"]) {
      mkdirSync(path.join(home, name));
      runGit(path.join(home, name), ["init", "-b", `${name}-branch`]);
      runGit(path.join(home, name), ["commit", "--allow-empty", "-m", "init"]);
    }

    const scope = { kind: "all", ref: "HEAD" } as const;
    const current = path.join(home, "current-repo");
    seedState(await loadModel(current, scope), scope);
    state.setRepoRoots([home]);

    const { renderer, renderOnce, captureCharFrame, mockInput, mockMouse } =
      await testRender(() => <App />, { height: 30, width: 120 });

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    const click = async (line: RegExp, text: string) => {
      const lines = captureCharFrame().split("\n");
      const y = lines.findIndex((candidate) => line.test(candidate));
      const row = lines[y] ?? "";
      await mockMouse.click(
        Bun.stringWidth(row.slice(0, row.lastIndexOf(text))),
        y
      );
    };

    try {
      await settleUntil("app chrome", (frame) => frame.includes("q quit"));
      mockInput.pressKey("w");
      await settleUntil("worktrees", (frame) =>
        /● current-repo-branch/u.test(frame)
      );

      await click(/· \[current-repo\]/u, "repos");
      await settleUntil("repos", (frame) => /● current-repo +/u.test(frame));

      const sibling = captureCharFrame()
        .split("\n")
        .findIndex((line) => /sibling-repo +now/u.test(line));

      await mockMouse.moveTo(60, sibling);
      await settleUntil("the way in", (frame) =>
        /sibling-repo +now +›/u.test(frame)
      );
      await click(/sibling-repo +now +›/u, "›");

      const inside = await settleUntil("inside the sibling", (frame) =>
        frame.includes("sibling-repo-branch")
      );

      expect(inside).toContain(" repos  · [sibling-repo]");
      expect(state.repoRoot()).toBe(current);
    } finally {
      renderer.destroy();
    }
  }, 20_000);

  test("tab looks inside another repository, and only enter goes there", async () => {
    const home = createFixtureRepo("stet-picker-peek-", { "x.txt": "x\n" });
    const current = path.join(home, "current-repo");
    const other = path.join(home, "other-repo");

    for (const repo of [current, other]) {
      mkdirSync(repo);
      runGit(repo, ["init"]);
      runGit(repo, ["commit", "--allow-empty", "-m", "init"]);
    }

    const login = path.join(other, ".login");
    const billing = path.join(other, ".billing");
    runGit(other, ["worktree", "add", "-b", "fix-login", login]);
    runGit(other, ["worktree", "add", "-b", "add-billing", billing]);
    // An edit git has not recorded: the reflogs alone would rank this worktree below the others.
    writeFileSync(path.join(login, "new.ts"), "export {}\n");

    const later = new Date(Date.now() + 5000);
    utimesSync(path.join(login, "new.ts"), later, later);
    setClaudeSessions([
      { cwd: billing, name: "Add invoices", startedAt: 1, status: "waiting" },
    ]);

    const scope = { kind: "all", ref: "HEAD" } as const;
    seedState(await loadModel(current, scope), scope);
    state.setRepoRoots([home]);

    const { renderer, renderOnce, captureCharFrame, mockInput } =
      await testRender(() => <App />, { height: 30, width: 120 });

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      await settleUntil("app chrome", (frame) => frame.includes("q quit"));
      mockInput.pressKey("w");
      await settleUntil("worktrees", (frame) => /● m\w+ +/u.test(frame));
      mockInput.pressTab();
      await settleUntil("the named repo", (frame) =>
        /other-repo +Add invoices +waiting/u.test(frame)
      );
      await mockInput.typeText("other");
      // The path is where enter goes: the worktree the named session works in.
      await settleUntil("its session's worktree", (frame) =>
        frame.includes("other-repo/.billing")
      );
      mockInput.pressTab();

      const inside = await settleUntil("inside the other repo", (frame) =>
        frame.includes("fix-login")
      );

      expect(inside).toContain(" repos  · [other-repo]");
      // The typed text named a repository, so it does not filter the worktrees.
      expect(state.worktreeComboboxQuery()).toBe("");
      expect(inside).toContain("switch worktree…");
      expect(inside).toContain("other-repo/.billing");
      expect(
        state
          .worktreeComboboxResults()
          ?.map((item) => (item.kind === "worktree" ? item.worktree.path : ""))
          .at(0)
      ).toBe(login);

      mockInput.pressTab();
      await settleUntil("back out, on the same repo", (frame) =>
        frame.includes("[repos] ·  other-repo ")
      );
      mockInput.pressEscape();
      await settleUntil("closed", () => !state.worktreeComboboxOpen());
      expect(state.repoRoot()).toBe(current);

      mockInput.pressKey("w");
      await settleUntil("worktrees again", (frame) =>
        frame.includes("[current-repo]")
      );
      mockInput.pressTab();
      await mockInput.typeText("invoices");
      await settleUntil(
        "one match",
        () => state.worktreeComboboxResults()?.length === 1
      );
      mockInput.pressEnter();
      await settleUntil("landed", () => state.repoRoot() === billing);
    } finally {
      renderer.destroy();
    }
  }, 20_000);

  test("enter waits for the worktrees of the repository just looked into", async () => {
    const home = createFixtureRepo("stet-picker-early-", { "x.txt": "x\n" });

    for (const name of ["current-repo", "other-repo"]) {
      mkdirSync(path.join(home, name));
      runGit(path.join(home, name), ["init"]);
      runGit(path.join(home, name), ["commit", "--allow-empty", "-m", "init"]);
    }

    const scope = { kind: "all", ref: "HEAD" } as const;
    const other = path.join(home, "other-repo");
    seedState(await loadModel(path.join(home, "current-repo"), scope), scope);
    state.setRepoRoots([home]);

    const { renderer, renderOnce, captureCharFrame, mockInput } =
      await testRender(() => <App />, { height: 30, width: 120 });

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      await settleUntil("app chrome", (frame) => frame.includes("q quit"));
      mockInput.pressKey("w");
      await settleUntil("worktrees", (frame) => frame.includes("[current-"));
      mockInput.pressTab();
      await mockInput.typeText("other");
      await settleUntil(
        "one match",
        () => state.worktreeComboboxResults()?.length === 1
      );
      mockInput.pressTab();
      mockInput.pressEnter();
      expect(state.worktrees()).toBeUndefined();
      expect(state.worktreeComboboxOpen()).toBe(true);

      await settleUntil("its worktrees", () => state.worktrees() !== undefined);
      mockInput.pressEnter();
      await settleUntil("landed", () => state.repoRoot() === other);
    } finally {
      renderer.destroy();
    }
  }, 20_000);

  test("without roots the repos tab lists the current one and says how to add others", async () => {
    const repoRoot = createFixtureRepo("stet-picker-empty-", {
      "a.txt": "a\n",
    });

    const scope = { kind: "all", ref: "HEAD" } as const;

    seedState(await loadModel(repoRoot, scope), scope);

    const { renderer, renderOnce, captureCharFrame, mockInput } =
      await testRender(() => <App />, { height: 30, width: 120 });

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      await settleUntil("app chrome", (frame) => frame.includes("q quit"));
      mockInput.pressKey("w");
      await settleUntil("worktrees tab", (frame) =>
        frame.includes(" repos  · [stet-picker-empty-")
      );
      mockInput.pressTab();

      const repos = await settleUntil("repos hint", (frame) =>
        frame.includes("set repos.roots in the config")
      );

      expect(repos).toMatch(/● stet-picker-empty-/u);
    } finally {
      renderer.destroy();
    }
  }, 20_000);
});
