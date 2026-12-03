import { afterEach, expect, mock, spyOn, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { testRender } from "@opentui/solid";
import { Effect, Queue, Stream } from "effect";
import { batch } from "solid-js";

import { App } from "@/app";
import { Folder } from "@/folder/service";
import { runtime } from "@/runtime";
import { state } from "@/state";
import { Watcher } from "@/watcher/service";

import { makeSettleUntil } from "./helpers";

const roots = new Set<string>();

const folderFixture = async () => {
  const root = await mkdtemp(path.join(tmpdir(), "stet-folder-"));

  roots.add(root);

  return root;
};

afterEach(async () => {
  state.setRepoRoot("");

  mock.restore();
  await Promise.all(
    [...roots].map(async (root) => {
      await rm(root, { force: true, recursive: true });
    })
  );
  roots.clear();
});

const seedFolder = (root: string) => {
  batch(() => {
    state.setIconsEnabled(false);
    state.setFolderMode(true);
    state.setGitModel((model) => ({ ...model, repoRoot: root }));
    state.setRepoRoot(root);
  });
};

test("folder mode browses, follows live edits, and opens a literal search match", async () => {
  const root = await folderFixture();

  const { renderer, renderOnce, captureCharFrame, mockInput } =
    await testRender(() => <App />, { height: 28, width: 100 });

  const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

  try {
    seedFolder(root);

    const empty = await settleUntil(
      "empty folder",
      (frame) =>
        frame.includes(path.basename(root)) &&
        frame.includes("this folder has no files yet")
    );

    expect(empty).not.toContain("this repository has no files yet");
    expect(empty).not.toContain("Folder mode");

    mockInput.pressKey("v");
    await settleUntil("empty Git shortcut notice", (frame) =>
      frame.includes("Diffs need a Git working tree")
    );

    mockInput.pressKey("?");

    const help = await settleUntil("folder help", (frame) =>
      frame.includes("esc close")
    );

    // Folder mode has no marks legend, so the footer offers no tab to move to.
    expect(help).not.toContain("⇥");
    expect(help).not.toContain("marks legend");
    mockInput.pressEscape();

    await mkdir(path.join(root, ".git"));
    await writeFile(path.join(root, ".git", "hidden.txt"), "Value[1]");
    await writeFile(path.join(root, "notes.txt"), "one\nValue[1]\nthree");
    await symlink("notes.txt", path.join(root, "link.txt"));

    const tree = await settleUntil(
      "updated folder",
      (frame) => frame.includes("notes.txt") && frame.includes("link.txt"),
      1,
      650
    );

    expect(tree).not.toContain("hidden.txt");
    expect(tree).not.toContain("0 changed");

    mockInput.pressKey("p", { ctrl: true });
    await mockInput.typeText("notes");
    mockInput.pressEnter();
    await settleUntil("open file", (frame) => frame.includes("Value[1]"));

    mockInput.pressKey("j");
    const cursor = state.cursorIndex();
    await writeFile(path.join(root, "notes.txt"), "one\nValue[2]\nthree");
    await settleUntil(
      "edit in viewer",
      (frame) => frame.includes("Value[2]"),
      1,
      650
    );
    expect(state.cursorIndex()).toBe(cursor);

    mockInput.pressKey("f", { ctrl: true });
    await mockInput.typeText("nothing");
    mockInput.pressKey("u", { ctrl: true });
    await mockInput.typeText("value[2]");
    await settleUntil(
      "literal search result",
      (frame) =>
        frame.includes("1 match in 1 file") && frame.includes("Value[2]")
    );
    mockInput.pressTab();
    expect(state.searchFocus()).toBe("results");
    mockInput.pressKey("j");
    mockInput.pressEnter();
    await settleUntil(
      "jump to result",
      (frame) => state.mainView() === "file" && frame.includes("Value[2]")
    );

    mockInput.pressKey("s");
    expect(state.scopeMenuOpen()).toBe(false);
    await settleUntil("Git shortcut notice", (frame) =>
      frame.includes("Diff scopes need a Git working tree")
    );

    await rename(path.join(root, "notes.txt"), path.join(root, "renamed.txt"));
    await rm(path.join(root, "link.txt"));
    await settleUntil(
      "rename and remove",
      (frame) => frame.includes("renamed.txt") && !frame.includes("link.txt"),
      1,
      650
    );
  } finally {
    renderer.destroy();
  }
}, 25_000);

test("folder search cancels stale results, keeps literal jumps, and skips unchanged polls", async () => {
  const root = await folderFixture();

  const { renderer, renderOnce, captureCharFrame, mockInput } =
    await testRender(() => <App />, { height: 28, width: 100 });

  const pending = Promise.withResolvers<undefined>();
  const releaseRefresh = Promise.withResolvers<undefined>();

  try {
    const [service, watcher, updates] = await Promise.all([
      runtime.runPromise(Folder),
      runtime.runPromise(Watcher),
      runtime.runPromise(Queue.unbounded<undefined>()),
    ]);

    const scan = spyOn(service, "scan");

    const content = spyOn(service, "content");

    spyOn(watcher, "changes").mockReturnValue(Stream.fromQueue(updates));

    const oldStarted = Promise.withResolvers<AbortSignal>();
    const oldFinished = Promise.withResolvers<undefined>();
    const refreshStarted = Promise.withResolvers<AbortSignal>();
    const original = service.search;
    let holdNextRefresh = false;

    const search = spyOn(service, "search").mockImplementation(
      (folder, files, query, options) => {
        if (query !== "older") {
          const run = original(folder, files, query, options);

          if (!holdNextRefresh) {
            return run;
          }

          holdNextRefresh = false;

          return run.pipe(
            Effect.tap(() =>
              Effect.promise(async (signal) => {
                refreshStarted.resolve(signal);
                await releaseRefresh.promise;
              })
            )
          );
        }

        return Effect.promise(async (signal) => {
          oldStarted.resolve(signal);
          await pending.promise;
          oldFinished.resolve(undefined);

          return {
            linesByPath: new Map(),
            matches: [{ column: 1, line: 1, path: "stale.txt", text: "older" }],
          };
        });
      }
    );

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });
    const line = `left context needle right context ${"tail ".repeat(40)}`;
    await writeFile(path.join(root, "notes.txt"), line);
    state.setSearchRegex(true);
    seedFolder(root);
    await settleUntil("folder scan", (frame) => frame.includes("notes.txt"));

    mockInput.pressKey("f", { ctrl: true });
    await mockInput.typeText("older");
    const oldSignal = await oldStarted.promise;

    mockInput.pressKey("u", { ctrl: true });
    await mockInput.typeText("needle");
    await settleUntil(
      "replacement search ready",
      () =>
        state.searchStatus() === "ready" &&
        state.searchResults()[0]?.text === line
    );
    expect(oldSignal.aborted).toBe(true);
    pending.resolve(undefined);
    await oldFinished.promise;
    await settleUntil(
      "unchanged poll",
      () => scan.mock.calls.length >= 2,
      1,
      650
    );
    await Bun.sleep(180);
    expect(search.mock.calls.map((call) => call[2])).toEqual([
      "older",
      "needle",
    ]);
    expect(state.searchResults()[0]?.text).toBe(line);

    await symlink("notes.txt", path.join(root, "alias.txt"));
    Queue.offerUnsafe(updates, undefined);
    await settleUntil("symlink appears", (frame) =>
      frame.includes("alias.txt")
    );
    await Bun.sleep(180);
    expect(search.mock.calls).toHaveLength(2);

    holdNextRefresh = true;
    const updated = line.replace("right context", "updated context");
    await writeFile(path.join(root, "notes.txt"), updated);
    Queue.offerUnsafe(updates, undefined);
    const refreshSignal = await refreshStarted.promise;

    const latest = line.replace("right context", "latest context");
    await writeFile(path.join(root, "notes.txt"), latest);
    await writeFile(path.join(root, "new-file.txt"), "added during search");
    Queue.offerUnsafe(updates, undefined);
    await settleUntil("tree updates while search is running", (frame) =>
      frame.includes("new-file.txt")
    );
    expect(refreshSignal.aborted).toBe(false);
    expect(search.mock.calls).toHaveLength(3);

    releaseRefresh.resolve(undefined);
    await settleUntil(
      "deferred search refresh reflects regular-file edit",
      () =>
        state.searchStatus() === "ready" &&
        state.searchResults()[0]?.text === latest
    );

    mockInput.pressEnter();

    const view = await settleUntil(
      "literal reveal",
      (frame) =>
        state.mainView() === "file" && frame.includes("left context needle")
    );

    expect(view).toContain("left context needle");

    const viewerReads = content.mock.calls.length;
    await writeFile(path.join(root, "unrelated.txt"), "another file");
    Queue.offerUnsafe(updates, undefined);
    await settleUntil("unrelated path appears", (frame) =>
      frame.includes("unrelated.txt")
    );
    expect(content.mock.calls).toHaveLength(viewerReads);
  } finally {
    pending.resolve(undefined);
    releaseRefresh.resolve(undefined);
    renderer.destroy();
  }
}, 15_000);

test("folder read alert clears when the directory becomes readable", async () => {
  const parent = await folderFixture();
  const root = path.join(parent, "recovering");

  const { renderer, renderOnce, captureCharFrame } = await testRender(
    () => <App />,
    { height: 28, width: 120 }
  );

  try {
    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });
    seedFolder(root);

    await settleUntil("folder open fails", (frame) =>
      frame.includes("couldn't read folder:")
    );
    expect(state.statusBarModel()).toMatchObject({
      category: "persistent-alert",
      level: "error",
    });

    await mkdir(root);
    await writeFile(path.join(root, "recovered.txt"), "ready");
    await settleUntil(
      "folder recovers",
      (frame) =>
        frame.includes("recovered.txt") &&
        !frame.includes("couldn't read folder:"),
      1,
      650
    );
    expect(state.statusBarModel().category).toBe("guidance");
  } finally {
    renderer.destroy();
  }
}, 15_000);
