import { expect, test } from "bun:test";

import { createTestRenderer } from "@opentui/core/testing";
import { batch, createRoot } from "solid-js";

import { state } from "@/state";
import { syncTerminalTitle } from "@/terminal-title";

/**
 * A test renderer skips terminal setup, so OpenTUI throws on any title write to it. That throw is
 * what these cases observe: none while the gate holds, one the moment the effect writes.
 */

test("the title waits out a suspension and is written when it ends", async () => {
  const { renderer } = await createTestRenderer({ height: 10, width: 40 });
  state.setTerminalSuspended(true);

  const dispose = createRoot((disposeRoot) => {
    syncTerminalTitle(renderer);

    return disposeRoot;
  });

  try {
    expect(() => {
      state.setTerminalSuspended(false);
    }).toThrow("InvalidPhase");
  } finally {
    dispose();
    renderer.destroy();
  }
});

test.each([
  { commonDir: "/home/repo.git", title: "w1 · repo · stet" },
  { commonDir: "/home/project/.bare", title: "w1 · project · stet" },
])(
  "a worktree of a bare clone at $commonDir names the repository after it",
  async ({ commonDir, title }) => {
    const { renderer } = await createTestRenderer({ height: 10, width: 40 });
    const titles: string[] = [];
    // The test renderer has no terminal to title, so the write is recorded instead.
    renderer.setTerminalTitle = (next) => {
      titles.push(next);
    };

    batch(() => {
      state.setGitModel((model) => ({ ...model, repoRoot: "/home/w1" }));
      state.setMainWorktreePath("");
      state.setCommonDir(commonDir);
    });

    const dispose = createRoot((disposeRoot) => {
      syncTerminalTitle(renderer);

      return disposeRoot;
    });

    try {
      expect(titles.at(-1)).toBe(title);
    } finally {
      dispose();
      renderer.destroy();
    }
  }
);

test("a destroyed renderer gets no title write", async () => {
  const { renderer } = await createTestRenderer({ height: 10, width: 40 });
  state.setTerminalSuspended(true);

  const dispose = createRoot((disposeRoot) => {
    syncTerminalTitle(renderer);

    return disposeRoot;
  });

  try {
    renderer.destroy();

    expect(() => {
      state.setTerminalSuspended(false);
    }).not.toThrow();
  } finally {
    dispose();
  }
});
