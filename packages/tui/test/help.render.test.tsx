import { describe, expect, test } from "bun:test";

import { testRender } from "@opentui/solid";

import { App } from "@/app";
import { state } from "@/state";

import packageJson from "../package.json";
import {
  createFixtureRepo,
  loadModel,
  makeSettleUntil,
  seedState,
} from "./helpers";

describe("help overlay", () => {
  test("opens with ?, lists every keybinding, swallows keys, and closes with escape", async () => {
    const repoRoot = createFixtureRepo("stet-help-", {
      "src/a.ts": "export const a = 1\n",
    });

    const model = await loadModel(repoRoot, { kind: "all", ref: "HEAD" });
    seedState(model, { kind: "all", ref: "HEAD" });

    const { renderer, renderOnce, captureCharFrame, mockInput } =
      await testRender(() => <App />, {
        // Tall enough to fit the whole grouped keybindings list (its section headers
        // And spacers included), so the last-row assertions below verify it sizes to
        // Show every shortcut (no clip) when there's room.
        height: 80,
        width: 120,
      });

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      const initial = await settleUntil(
        "app chrome",
        (frame) => frame.includes("q quit"),
        5
      );

      expect(initial).toContain("? help ─ q quit");

      mockInput.pressKey("?");

      // The wait is deliberately loose, and must stay that way: it stops on the first frame that
      // Carries any row, and every assertion below reads the whole list off that one frame. That
      // Is the guard for #363, where a scrollbox came up one row shorter than the box around it
      // And clipped the last entry for a frame. Waiting for the last row instead would settle a
      // Frame later and sail straight past it.
      const help = await settleUntil("help overlay", (frame) =>
        frame.includes("switch to another git worktree")
      );

      // Section headings group the list; assert ones no description text contains, so a
      // Regression to a flat list (no headings) fails. Spread top/middle/bottom.
      expect(help).toContain("navigation");
      expect(help).toContain("workspace");
      expect(help).toContain("layout");
      // The version left the header bar for this overlay's title row; it must still be reachable.
      expect(help).toContain(`stet@${packageJson.version}`);
      expect(help).toContain("go to file: fuzzy-search files in the tree");
      expect(help).toContain("copy the selected text, or the whole file");
      // Folding took over `z`; wrap moved to `x`. Both must be listed under their keys.
      expect(help).toContain("fold / unfold the region at the caret");
      expect(help).toContain("toggle long-line wrap in the viewer");
      expect(help).toContain("toggle the file tree sidebar");
      // `]` re-opens a collapsed sidebar; the resize row documents it (and, being the
      // Row that now wraps, its text appearing proves the height fits the wrapped list).
      expect(help).toContain("shrink (closes past min)");
      expect(help).toContain("open in terminal editor");
      expect(help).toContain("open in GUI / IDE");
      // The list sizes to fit (wrapped descriptions included), so even the last
      // Row is visible without scrolling — guards the clip regression, where sizing by
      // Entry count alone clipped wrapped rows off the bottom. The terminal has to be
      // Tall enough for the whole list (`listHeight` caps at `terminalHeight - 7`), so
      // A key added to the registry raises the height here rather than weakening this.
      expect(help).toContain("back / forward through viewer history");
      expect(help).not.toContain("pin / unpin the current file as a tab");
      expect(help).toContain("quit (confirm with y)");

      // Ctrl-b must be swallowed: no sidebar toggle, overlay stays
      mockInput.pressKey("b", { ctrl: true });
      await settleUntil(
        "overlay still open",
        (frame) => frame.includes("switch to another git worktree"),
        3
      );
      expect(state.sidebarOpen()).toBe(true);

      mockInput.pressEscape();

      const closedByEscape = await settleUntil(
        "help closed by escape",
        (frame) => !frame.includes("switch to another git worktree")
      );

      expect(closedByEscape).toContain("? help ─ q quit");

      // Q must close the overlay, not quit the app
      mockInput.pressKey("?");
      await settleUntil("help overlay again", (frame) =>
        frame.includes("switch to another git worktree")
      );
      mockInput.pressKey("q");

      const closed = await settleUntil(
        "help closed by q",
        (frame) => !frame.includes("switch to another git worktree")
      );

      expect(closed).toContain("q quit");
      expect(closed).toContain("? help ─ q quit");
    } finally {
      renderer.destroy();
    }
  }, 20_000);

  test("tab switches to the marks legend and back to the keys", async () => {
    const repoRoot = createFixtureRepo("stet-marks-", {
      "src/a.ts": "export const a = 1\n",
    });

    const model = await loadModel(repoRoot, { kind: "all", ref: "HEAD" });
    seedState(model, { kind: "all", ref: "HEAD" });

    const { renderer, renderOnce, captureCharFrame, mockInput } =
      await testRender(() => <App />, {
        height: 72,
        width: 120,
      });

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      await settleUntil("app chrome", (frame) => frame.includes("q quit"), 5);

      mockInput.pressKey("?");
      await settleUntil("help keys view", (frame) =>
        frame.includes("switch to another git worktree")
      );

      // Settle on a meaning unique to the legend, so it tells the two views apart.
      mockInput.pressTab();

      const marks = await settleUntil("marks legend", (frame) =>
        frame.includes("staged and unstaged")
      );

      // The view swapped: the keybinding descriptions are gone and the marks are explained.
      expect(marks).not.toContain("switch to another git worktree");
      // The active view is bracketed (a NO_COLOR-safe cue), not just brightened, and the inactive
      // One keeps the brackets' cells, so the row holds still across the toggle.
      expect(marks).toContain(" keys  · [marks]");
      expect(marks).toContain("modified");
      // The footer names the view `tab` moves to, as the worktree picker's does.
      expect(marks).toContain("⇥ keys · esc close");

      mockInput.pressTab();

      const back = await settleUntil("back to the keys", (frame) =>
        frame.includes("switch to another git worktree")
      );

      expect(back).not.toContain("staged and unstaged");
      expect(back).toContain("[keys] ·  marks ");
      expect(back).toContain("⇥ marks · esc close");
    } finally {
      renderer.destroy();
    }
  }, 20_000);
});
