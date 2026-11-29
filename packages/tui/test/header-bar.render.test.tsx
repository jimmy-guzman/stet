import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { testRender } from "@opentui/solid";

import { App } from "@/app";
import { state } from "@/state";

import {
  createFixtureRepo,
  loadModel,
  makeSettleUntil,
  seedState,
} from "./helpers";

test("a repo name wider than the header truncates and keeps the changed count", async () => {
  // `mkdtemp` appends six characters, so the repo folder is 76 cells: wider than the 78 an
  // 80-column header has once the scope and the changed count are placed.
  const repoRoot = createFixtureRepo(`stet-${"long-repo-name-".repeat(4)}x-`, {
    "src/a.ts": "const a = 1\n",
  });

  writeFileSync(path.join(repoRoot, "src/a.ts"), "const a = 2\n");

  const model = await loadModel(repoRoot, { kind: "all", ref: "HEAD" });
  seedState(model, { kind: "all", ref: "HEAD" });

  const { renderer, renderOnce, captureCharFrame } = await testRender(
    () => <App />,
    { height: 24, width: 80 }
  );

  const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

  try {
    const frame = await settleUntil("app chrome", (text) =>
      text.includes("q quit")
    );

    const [header = ""] = frame.split("\n");
    expect(header).toContain("1 changed");
    expect(header).toContain("stet-long-repo-name-");
    expect(header).toContain("…");
  } finally {
    renderer.destroy();
  }
}, 20_000);

test("a long folder name uses the narrow header without a mode label", async () => {
  const name = "long-folder-name-".repeat(3);

  state.setFolderMode(true);
  state.setGitModel((model) => ({
    ...model,
    repoRoot: path.join("/folders", name),
  }));

  const width = 32;

  const { renderer, renderOnce, captureCharFrame } = await testRender(
    () => <App />,
    { height: 24, width }
  );

  try {
    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });
    const visibleName = `${name.slice(0, width - 5)}…`;

    const frame = await settleUntil("truncated folder name", (text) =>
      text.startsWith(`─ ${visibleName}`)
    );

    const [header = ""] = frame.split("\n");

    expect(header).not.toContain("Folder mode");
    expect(header).not.toContain("changed");
    expect(Bun.stringWidth(header)).toBe(width);
  } finally {
    renderer.destroy();
  }
});
