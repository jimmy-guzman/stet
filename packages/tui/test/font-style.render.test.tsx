import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { TextAttributes } from "@opentui/core";
import { testRender } from "@opentui/solid";

import { App } from "@/app";

import {
  createFixtureRepo,
  loadModel,
  makeSettleUntil,
  seedState,
} from "./helpers";

const scope = { kind: "all", ref: "HEAD" } as const;

test("the viewer draws markdown emphasis bold and italic", async () => {
  const repoRoot = createFixtureRepo("stet-font-style-", {
    "notes.md": "# Notes\n",
  });

  writeFileSync(
    path.join(repoRoot, "notes.md"),
    "# Notes\n\nkeep **strong** and _soft_\n"
  );
  seedState(await loadModel(repoRoot, scope), scope);

  const app = await testRender(() => <App />, { height: 20, width: 100 });
  const settleUntil = makeSettleUntil(app);

  const attributesOf = (text: string) =>
    app
      .captureSpans()
      .lines.flatMap((line) => line.spans)
      .find((span) => span.text.includes(text))?.attributes;

  try {
    await settleUntil("diff loaded", (frame) => frame.includes("**strong**"));

    expect(attributesOf("**strong**")).toBe(TextAttributes.BOLD);
    expect(attributesOf("_soft_")).toBe(TextAttributes.ITALIC);
  } finally {
    app.renderer.destroy();
  }
});
