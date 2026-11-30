import { expect, test } from "bun:test";
import { existsSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";

import { testRender } from "@opentui/solid";
import { batch } from "solid-js";

import { App } from "@/app";
import type { DiffScope } from "@/cli";
import { state } from "@/state";

import {
  createFixtureRepo,
  cursorLineContent,
  loadModel,
  makeSettleUntil,
  runGit,
  seedState,
} from "./helpers";

const scope = { kind: "all", ref: "HEAD" } as const;
const body = Array.from({ length: 100 }, (_, index) => `line ${index + 1}`);

const fixture = () =>
  createFixtureRepo("stet-diff-reopen-", {
    "a.txt": `${body.join("\n")}\n`,
    "b.txt": "other file\n",
  });

const writeLines = (root: string, lines: string[]) => {
  writeFileSync(path.join(root, "a.txt"), `${lines.join("\n")}\n`);
};

const publishModel = async (root: string, comparison: DiffScope = scope) => {
  state.setGitModel(await loadModel(root, comparison));
};

const loaded = (file: string) =>
  state.activeDiffView()?.path === file && state.pendingRestore() === undefined;

const mount = async (root: string, comparison: DiffScope = scope) => {
  seedState(await loadModel(root, comparison), comparison);
  // The tests publish model updates at the point needed for each ordering.
  state.setRepoRoot("");

  const app = await testRender(() => <App />, { height: 24, width: 110 });
  const settle = makeSettleUntil(app);

  const click = async (file: string) => {
    const { x, y } = state.layout().sidebar.content;

    const row = state
      .treeSlice(0, state.treeRowCount())
      .findIndex(({ node }) => node.path === file);

    await app.mockMouse.click(x + 5, y + row);
  };

  const waitForDiff = async () =>
    await settle(
      "active diff",
      () =>
        loaded("a.txt") &&
        state.activeDiffView()?.showFileContent === false &&
        state.plainReopen() === undefined
    );

  return { ...app, click, settle, waitForDiff };
};

const lateEdit = (lines = body) => lines.with(89, "new edit at line 90");

test.each([
  { name: "a visit to the clean file", earlierDiff: false },
  { name: "a commit followed by another edit", earlierDiff: true },
])("opens on the first edit after $name", async ({ earlierDiff }) => {
  const root = fixture();
  const original = earlierDiff ? body.with(0, "earlier edit") : body;

  writeLines(root, original);
  const app = await mount(root);

  try {
    await app.settle("first visit", () => loaded("a.txt"));
    expect(cursorLineContent()).toBe("line 1");
    await app.click("b.txt");
    await app.settle("other file", () => loaded("b.txt"));

    if (earlierDiff) {
      runGit(root, ["add", "a.txt"]);
      runGit(root, ["commit", "-m", "commit earlier edit"]);
    }

    writeLines(root, lateEdit(original));
    await publishModel(root);
    await app.click("a.txt");

    const frame = await app.waitForDiff();

    expect(frame).toContain("new edit at line 90");
    expect(frame).not.toContain("hide 86 unmodified lines");
    expect(cursorLineContent()).toBe("line 90");
  } finally {
    app.renderer.destroy();
  }
});

test("opens on the first edit after a plain reopen before Git refreshes", async () => {
  const root = fixture();
  const app = await mount(root);

  try {
    await app.settle("first visit", () => loaded("a.txt"));
    await app.click("b.txt");
    await app.settle("other file", () => loaded("b.txt"));

    writeLines(root, lateEdit());
    await app.click("a.txt");
    await app.settle(
      "plain reopen before refresh",
      () => loaded("a.txt") && state.activeDiffView()?.showFileContent === true
    );

    await publishModel(root);
    const frame = await app.waitForDiff();

    expect(frame).toContain("new edit at line 90");
    expect(cursorLineContent()).toBe("line 90");
  } finally {
    app.renderer.destroy();
  }
});

test("Back resumes an unfinished direct reopen", async () => {
  const root = fixture();
  const app = await mount(root);

  try {
    await app.settle("first visit", () => loaded("a.txt"));
    state.selectFile("b.txt");
    await app.settle("other file", () => loaded("b.txt"));

    writeLines(root, lateEdit());
    await publishModel(root);
    batch(() => {
      state.selectFile("a.txt");
      state.selectFile("b.txt");
      state.goBack();
    });

    await app.waitForDiff();
    expect(cursorLineContent()).toBe("line 90");
  } finally {
    app.renderer.destroy();
  }
});

test("leaving before Back finishes preserves the earlier diff identity", async () => {
  const root = fixture();
  const original = body.with(0, "earlier edit");

  writeLines(root, original);
  const app = await mount(root);

  try {
    await app.waitForDiff();
    state.selectFile("b.txt");
    await app.settle("other file", () => loaded("b.txt"));

    runGit(root, ["add", "a.txt"]);
    runGit(root, ["commit", "-m", "commit earlier edit"]);
    writeLines(root, lateEdit(original));
    await publishModel(root);

    batch(() => {
      state.goBack();
      state.selectFile("b.txt");
      state.selectFile("a.txt");
    });

    await app.waitForDiff();
    expect(cursorLineContent()).toBe("line 90");
  } finally {
    app.renderer.destroy();
  }
});

test("Back resumes the first-edit jump after the plain reopen rendered", async () => {
  const root = fixture();
  const app = await mount(root);

  try {
    await app.settle("first visit", () => loaded("a.txt"));
    state.selectFile("b.txt");
    await app.settle("other file", () => loaded("b.txt"));

    writeLines(root, lateEdit());
    state.selectFile("a.txt");
    await app.settle(
      "plain reopen",
      () => loaded("a.txt") && state.activeDiffView()?.showFileContent === true
    );

    expect(await state.activeDiffView()?.plainCheck).toBe(true);
    state.selectFile("b.txt");
    await app.settle("other file again", () => loaded("b.txt"));
    await publishModel(root);

    state.goBack();
    await app.waitForDiff();
    expect(cursorLineContent()).toBe("line 90");
  } finally {
    app.renderer.destroy();
  }
});

test.each([
  { name: "unchanged metadata", touch: false },
  { name: "a changed mtime", touch: true },
])(
  "Back restores the saved line of a completed clean reopen with $name",
  async ({ touch }) => {
    const root = fixture();
    const app = await mount(root);

    try {
      await app.settle("first visit", () => loaded("a.txt"));
      state.setCursorRow(4);
      await app.click("b.txt");
      await app.settle("other file", () => loaded("b.txt"));

      if (touch) {
        const changedTime = new Date(Date.now() + 1000);

        utimesSync(path.join(root, "a.txt"), changedTime, changedTime);
      }

      await app.click("a.txt");
      await app.settle("clean reopen", () => loaded("a.txt"));
      expect(cursorLineContent()).toBe("line 5");
      await app.click("b.txt");
      await app.settle("other file again", () => loaded("b.txt"));

      writeLines(root, lateEdit());
      await publishModel(root);
      state.goBack();
      await app.waitForDiff();
      expect(cursorLineContent()).toBe("line 5");
    } finally {
      app.renderer.destroy();
    }
  }
);

test("Back reuses the completed clean visit when its diff has not arrived", async () => {
  const root = fixture();
  const app = await mount(root);

  try {
    await app.settle("first visit", () => loaded("a.txt"));
    state.setCursorRow(4);
    await app.click("b.txt");
    await app.settle("other file", () => loaded("b.txt"));

    await app.click("a.txt");
    await app.settle("clean reopen", () => loaded("a.txt"));
    const earlierCheck = state.activeDiffView()?.plainCheck;

    expect(await earlierCheck).toBe(false);
    await app.click("b.txt");
    await app.settle("other file again", () => loaded("b.txt"));

    writeLines(root, lateEdit());
    state.goBack();
    await app.settle("Back before Git refresh", () => loaded("a.txt"));

    await publishModel(root);
    await app.waitForDiff();
    expect(cursorLineContent()).toBe("line 5");
  } finally {
    app.renderer.destroy();
  }
});

test.each(["all", "unstaged"] as const)(
  "reopens on the first addition when a tracked file becomes untracked in %s",
  async (kind) => {
    const root = fixture();
    const comparison = { kind, ref: "HEAD" };
    const app = await mount(root, comparison);

    try {
      await app.settle("tracked file", () => loaded("a.txt"));
      state.setCursorRow(4);
      await app.click("b.txt");
      await app.settle("other file", () => loaded("b.txt"));

      runGit(root, ["rm", "--cached", "a.txt"]);
      await app.click("a.txt");
      await app.settle(
        "plain reopen before refresh",
        () =>
          loaded("a.txt") && state.activeDiffView()?.showFileContent === true
      );

      await publishModel(root, comparison);
      expect(state.gitModel().changedByPath.get("a.txt")?.kind).toBe(
        "untracked"
      );
      await app.waitForDiff();
      expect(cursorLineContent()).toBe("line 1");
    } finally {
      app.renderer.destroy();
    }
  }
);

test("reopening a filtered plain file does not run its clean driver", async () => {
  const root = fixture();
  const target = path.join(root, "a.txt");
  const marker = path.join(root, "clean-filter-ran");

  writeFileSync(path.join(root, ".gitattributes"), "a.txt filter=reopen\n");
  runGit(root, [
    "config",
    "filter.reopen.clean",
    "touch clean-filter-ran; cat",
  ]);
  runGit(root, ["add", ".gitattributes", "a.txt"]);
  runGit(root, ["commit", "-m", "configure clean filter"]);
  const app = await mount(root);

  try {
    state.selectFile("a.txt");
    await app.settle("first visit", () => loaded("a.txt"));
    state.selectFile("b.txt");
    await app.settle("other file", () => loaded("b.txt"));
    rmSync(marker, { force: true });

    // Force a stat mismatch too, so a Git diff without the filter guard would
    // compare the worktree bytes through the driver.
    const touched = new Date(Date.now() + 1000);

    utimesSync(target, touched, touched);
    state.selectFile("a.txt");
    await app.settle("filtered plain reopen", () => loaded("a.txt"));
    expect(existsSync(marker)).toBe(false);
  } finally {
    app.renderer.destroy();
  }
});

test.each(["filter=reopen", "-filter"])(
  "an edit with %s lands on the first change after the normal model refresh",
  async (attribute) => {
    const root = fixture();

    writeFileSync(path.join(root, ".gitattributes"), `a.txt ${attribute}\n`);
    runGit(root, ["config", "filter.reopen.clean", "cat"]);
    runGit(root, ["add", ".gitattributes", "a.txt"]);
    runGit(root, ["commit", "-m", "configure clean filter"]);

    const app = await mount(root);

    try {
      state.selectFile("a.txt");
      await app.settle("first visit", () => loaded("a.txt"));
      state.selectFile("b.txt");
      await app.settle("other file", () => loaded("b.txt"));

      writeLines(root, lateEdit());
      state.selectFile("a.txt");
      await app.settle(
        "plain reopen before refresh",
        () =>
          loaded("a.txt") && state.activeDiffView()?.showFileContent === true
      );

      await publishModel(root);
      await app.waitForDiff();
      expect(cursorLineContent()).toBe("line 90");
    } finally {
      app.renderer.destroy();
    }
  }
);

test("a new selection takes precedence over the deferred first-edit jump", async () => {
  const root = fixture();
  const app = await mount(root);

  try {
    await app.settle("first visit", () => loaded("a.txt"));
    state.setCursorRow(4);
    state.selectFile("b.txt");
    await app.settle("other file", () => loaded("b.txt"));

    writeLines(root, body.with(1, "early edit").with(8, "later edit"));
    state.selectFile("a.txt");
    await app.settle(
      "plain reopen",
      () => loaded("a.txt") && state.activeDiffView()?.showFileContent === true
    );

    state.setFocusedPane("diff");
    app.mockInput.pressArrow("down", { shift: true });
    await app.settle("selection", () => cursorLineContent() === "line 6");

    await publishModel(root);
    await app.waitForDiff();
    expect(cursorLineContent()).toBe("line 6");
  } finally {
    app.renderer.destroy();
  }
});

test.each([{ input: "keyboard" }, { input: "wheel" }])(
  "$input horizontal scroll survives a deferred diff",
  async ({ input }) => {
    const root = fixture();
    const app = await mount(root);

    try {
      await app.settle("first visit", () => loaded("a.txt"));
      state.setCursorRow(4);
      await app.click("b.txt");
      await app.settle("other file", () => loaded("b.txt"));

      writeLines(root, body.with(1, `edit ${"x".repeat(200)}`));
      await app.click("a.txt");
      await app.settle(
        "plain reopen",
        () =>
          loaded("a.txt") && state.activeDiffView()?.showFileContent === true
      );

      if (input === "keyboard") {
        state.setFocusedPane("diff");
        app.mockInput.pressKey("l");
      } else {
        const { x, y } = state.layout().viewer.content;

        await app.mockMouse.scroll(x + 10, y + 2, "right");
      }

      await app.settle(
        "scrolled horizontally",
        () => state.viewerScrollX() > 0
      );
      const offset = state.viewerScrollX();

      await publishModel(root);
      await app.waitForDiff();
      expect(state.viewerScrollX()).toBe(offset);
    } finally {
      app.renderer.destroy();
    }
  }
);

test.each([
  { visit: "Back", caret: "line 91" },
  { visit: "a direct diff reopen", caret: "line 90" },
  { visit: "an interrupted reopen", caret: "line 90" },
  { visit: "a plain reopen", caret: "line 1" },
])(
  "horizontal scroll during $visit keeps the arriving caret and scroll offset",
  async ({ caret, visit }) => {
    const root = fixture();
    const longLine = "x".repeat(200);

    writeFileSync(path.join(root, "b.txt"), `${longLine}\n`);
    runGit(root, ["add", "b.txt"]);
    runGit(root, ["commit", "-m", "lengthen the other file"]);

    if (visit === "Back") {
      writeLines(root, body.with(89, `edit ${longLine}`));
    }

    const app = await mount(root);

    try {
      await app.settle("first visit", () => loaded("a.txt"));

      if (visit === "Back") {
        state.setCursorRow(state.cursorIndex() + 2);
        expect(cursorLineContent()).toBe("line 91");
      }

      state.selectFile("b.txt");
      await app.settle("other file", () => loaded("b.txt"));
      state.setFocusedPane("diff");

      if (visit === "Back") {
        state.goBack();
      } else {
        writeLines(root, body.with(89, `edit ${longLine}`));

        if (visit !== "a plain reopen") {
          await publishModel(root);
        }

        state.selectFile("a.txt");
      }

      expect(state.activeDiffView()).toBeUndefined();
      app.mockInput.pressKey("l");
      const offset = state.viewerScrollX();
      expect(offset).toBeGreaterThan(0);

      if (visit === "an interrupted reopen") {
        state.selectFile("b.txt");
        await app.settle("other file again", () => loaded("b.txt"));
        expect(state.viewerScrollX()).toBe(0);
        state.selectFile("a.txt");
      }

      if (visit === "a plain reopen") {
        await app.settle("plain reopen", () => loaded("a.txt"));
        expect(state.viewerScrollX()).toBe(offset);
        expect(cursorLineContent()).toBe(caret);
        await publishModel(root);
      }

      await app.waitForDiff();

      if (visit !== "a plain reopen") {
        expect(cursorLineContent()).toBe(caret);
      }

      expect(state.viewerScrollX()).toBe(offset);
    } finally {
      app.renderer.destroy();
    }
  }
);

test("resumes the same diff after an unrelated commit", async () => {
  const root = fixture();

  writeLines(root, lateEdit());
  const app = await mount(root);

  try {
    await app.waitForDiff();
    state.setCursorRow(state.cursorIndex() + 2);
    expect(cursorLineContent()).toBe("line 91");
    await app.click("b.txt");
    await app.settle("other file", () => loaded("b.txt"));

    writeFileSync(path.join(root, "b.txt"), "unrelated edit\n");
    runGit(root, ["add", "b.txt"]);
    runGit(root, ["commit", "-m", "commit unrelated file"]);
    await publishModel(root);

    await app.click("a.txt");
    await app.waitForDiff();
    expect(cursorLineContent()).toBe("line 91");
  } finally {
    app.renderer.destroy();
  }
});
