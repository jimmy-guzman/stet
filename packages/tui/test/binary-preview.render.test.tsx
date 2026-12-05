import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { deflateSync } from "node:zlib";

import { ImageRenderable } from "@opentui/core";
import type { Renderable } from "@opentui/core";
import { testRender } from "@opentui/solid";

import { App } from "@/app";
import { state } from "@/state";

import {
  createFixtureRepo,
  loadModel,
  makeSettleUntil,
  runGit,
  seedState,
} from "./helpers";

const u32be = (n: number) => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, n);

  return [...bytes];
};

const png = (width: number, height: number, pad = 0): Uint8Array =>
  Uint8Array.from([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    0,
    0,
    0,
    13,
    0x49,
    0x48,
    0x44,
    0x52,
    ...u32be(width),
    ...u32be(height),
    ...Array.from({ length: pad }, () => 0),
  ]);

const chunk = (type: string, data: Uint8Array) => {
  const body = Uint8Array.from([...new TextEncoder().encode(type), ...data]);

  return [...u32be(data.length), ...body, ...u32be(Bun.hash.crc32(body))];
};

/** A decodable PNG of one solid color, unlike `png`, which is a header and nothing else. */
const solidPng = (width: number, height: number) => {
  const row = [0, ...Array.from({ length: width }, () => [255, 0, 0]).flat()];

  return Uint8Array.from([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...chunk(
      "IHDR",
      Uint8Array.from([...u32be(width), ...u32be(height), 8, 2, 0, 0, 0])
    ),
    ...chunk(
      "IDAT",
      deflateSync(
        Uint8Array.from(Array.from({ length: height }, () => row).flat())
      )
    ),
    ...chunk("IEND", new Uint8Array()),
  ]);
};

/** A PNG whose header decodes and whose pixel data does not: it fails only when its pixels are read. */
const damagedPng = (width: number, height: number) =>
  Uint8Array.from([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...chunk(
      "IHDR",
      Uint8Array.from([...u32be(width), ...u32be(height), 8, 2, 0, 0, 0])
    ),
    ...chunk("IDAT", Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8])),
    ...chunk("IEND", new Uint8Array()),
  ]);

const images = (root: Renderable): ImageRenderable[] => [
  ...(root instanceof ImageRenderable ? [root] : []),
  ...root.getChildren().flatMap(images),
];

describe("binary preview", () => {
  test("a changed image renders its metadata instead of a blank diff pane", async () => {
    const repoRoot = createFixtureRepo("binary-preview-", {
      "keep.ts": "keep\n",
    });

    writeFileSync(path.join(repoRoot, "logo.png"), png(128, 64));
    runGit(repoRoot, ["add", "logo.png"]);
    runGit(repoRoot, ["commit", "-m", "add logo"]);
    writeFileSync(path.join(repoRoot, "logo.png"), png(256, 128, 200));

    const model = await loadModel(repoRoot, { kind: "all", ref: "HEAD" });
    seedState(model, { kind: "all", ref: "HEAD" });
    state.selectFile("logo.png");

    const { renderer, renderOnce, captureCharFrame } = await testRender(
      () => <App />,
      {
        height: 32,
        width: 110,
      }
    );

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      const frame = await settleUntil("binary preview", (current) =>
        current.includes("open externally")
      );

      expect(frame).toContain("PNG image");
      // Both sides' dimensions, as an old -> new delta (the diff stet cannot draw).
      expect(frame).toContain("128x64");
      expect(frame).toContain("256x128");
    } finally {
      renderer.destroy();
    }
  });

  test("browsing an unchanged image shows its type, dimensions, and size", async () => {
    const repoRoot = createFixtureRepo("binary-browse-", {
      "keep.ts": "keep\n",
    });

    writeFileSync(path.join(repoRoot, "logo.png"), png(64, 32));
    runGit(repoRoot, ["add", "logo.png"]);
    runGit(repoRoot, ["commit", "-m", "add logo"]);

    const model = await loadModel(repoRoot, { kind: "all", ref: "HEAD" });
    seedState(model, { kind: "all", ref: "HEAD" });
    // Unchanged, so it opens in full-content mode: the single side drives the card.
    state.selectFile("logo.png");

    const { renderer, renderOnce, captureCharFrame } = await testRender(
      () => <App />,
      {
        height: 32,
        width: 110,
      }
    );

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      const frame = await settleUntil("binary browse", (current) =>
        current.includes("open externally")
      );

      expect(frame).toContain("PNG image");
      expect(frame).toContain("64x32");
      expect(frame).toContain("24 B");
      // A header with no pixel data behind it: corrupt, so it keeps the metadata alone.
      expect(frame).toContain("can't preview here");
    } finally {
      renderer.destroy();
    }
  });

  test("a decodable image draws its pixels above its metadata", async () => {
    const repoRoot = createFixtureRepo("binary-draw-", {
      "keep.ts": "keep\n",
    });

    writeFileSync(path.join(repoRoot, "logo.png"), solidPng(16, 16));
    runGit(repoRoot, ["add", "logo.png"]);
    runGit(repoRoot, ["commit", "-m", "add logo"]);

    const model = await loadModel(repoRoot, { kind: "all", ref: "HEAD" });
    seedState(model, { kind: "all", ref: "HEAD" });
    state.selectFile("logo.png");

    const { renderer, renderOnce, captureCharFrame } = await testRender(
      () => <App />,
      {
        height: 32,
        width: 110,
      }
    );

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      // The test terminal reports no graphics protocol, so the pixels arrive as blocks.
      const frame = await settleUntil("image drawn", (current) =>
        current.includes("█")
      );

      expect(frame).toContain("16x16");
      expect(frame).toContain("O to open externally");
      expect(frame).not.toContain("can't preview here");
      expect(frame.indexOf("█")).toBeLessThan(frame.indexOf("PNG image"));
    } finally {
      renderer.destroy();
    }
  });

  test("a changed image draws both sides", async () => {
    const repoRoot = createFixtureRepo("binary-draw-diff-", {
      "keep.ts": "keep\n",
    });

    writeFileSync(path.join(repoRoot, "logo.png"), solidPng(16, 16));
    runGit(repoRoot, ["add", "logo.png"]);
    runGit(repoRoot, ["commit", "-m", "add logo"]);
    writeFileSync(path.join(repoRoot, "logo.png"), solidPng(16, 8));

    const model = await loadModel(repoRoot, { kind: "all", ref: "HEAD" });
    seedState(model, { kind: "all", ref: "HEAD" });
    state.selectFile("logo.png");

    const { renderer, renderOnce, captureCharFrame } = await testRender(
      () => <App />,
      {
        height: 32,
        width: 110,
      }
    );

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      const frame = await settleUntil("both sides drawn", (current) =>
        current.includes("█")
      );

      // Old beside new: one row crosses two runs of blocks with plain cells between them.
      expect(
        frame.split("\n").some((line) => line.match(/█+/gu)?.length === 2)
      ).toBe(true);
      expect(frame).toContain("16x16");
      expect(frame).toContain("16x8");
    } finally {
      renderer.destroy();
    }
  });

  test("an image whose pixel data is damaged keeps the metadata alone", async () => {
    const repoRoot = createFixtureRepo("binary-damaged-", {
      "keep.ts": "keep\n",
    });

    writeFileSync(path.join(repoRoot, "logo.png"), damagedPng(16, 16));
    runGit(repoRoot, ["add", "logo.png"]);
    runGit(repoRoot, ["commit", "-m", "add logo"]);

    const model = await loadModel(repoRoot, { kind: "all", ref: "HEAD" });
    seedState(model, { kind: "all", ref: "HEAD" });
    state.selectFile("logo.png");

    const { renderer, renderOnce, captureCharFrame } = await testRender(
      () => <App />,
      {
        height: 32,
        width: 110,
      }
    );

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      const frame = await settleUntil("damaged image", (current) =>
        current.includes("open externally")
      );

      expect(frame).toContain("PNG image");
      expect(frame).toContain("can't preview here");
      expect(frame).not.toContain("█");
    } finally {
      renderer.destroy();
    }
  });

  test("a changed image with one side that fails to decode draws neither side", async () => {
    const repoRoot = createFixtureRepo("binary-one-side-", {
      "keep.ts": "keep\n",
    });

    writeFileSync(path.join(repoRoot, "logo.png"), solidPng(16, 16));
    runGit(repoRoot, ["add", "logo.png"]);
    runGit(repoRoot, ["commit", "-m", "add logo"]);
    writeFileSync(path.join(repoRoot, "logo.png"), damagedPng(16, 8));

    const model = await loadModel(repoRoot, { kind: "all", ref: "HEAD" });
    seedState(model, { kind: "all", ref: "HEAD" });
    state.selectFile("logo.png");

    const { renderer, renderOnce, captureCharFrame } = await testRender(
      () => <App />,
      {
        height: 32,
        width: 110,
      }
    );

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      const frame = await settleUntil("one side decodes", (current) =>
        current.includes("open externally")
      );

      expect(frame).toContain("16x16");
      expect(frame).toContain("16x8");
      expect(frame).toContain("can't preview here");
      expect(frame).not.toContain("█");
    } finally {
      renderer.destroy();
    }
  });

  test("a reload with the same bytes keeps the drawn image", async () => {
    const repoRoot = createFixtureRepo("binary-reload-", {
      "keep.ts": "keep\n",
    });

    writeFileSync(path.join(repoRoot, "logo.png"), solidPng(16, 16));
    runGit(repoRoot, ["add", "logo.png"]);
    runGit(repoRoot, ["commit", "-m", "add logo"]);
    writeFileSync(path.join(repoRoot, "logo.png"), solidPng(16, 8));

    const model = await loadModel(repoRoot, { kind: "all", ref: "HEAD" });
    seedState(model, { kind: "all", ref: "HEAD" });
    state.selectFile("logo.png");

    const { renderer, renderOnce, captureCharFrame } = await testRender(
      () => <App />,
      {
        height: 32,
        width: 110,
      }
    );

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      await settleUntil("image drawn", (current) => current.includes("█"));

      const before = images(renderer.root);
      const snapshot = state.diffView();
      // A fresh model of the same repository, as a refresh that changed another file commits.
      state.setGitModel({ ...state.gitModel() });
      await settleUntil(
        "snapshot reloaded",
        () => state.diffView() !== snapshot
      );

      const after = images(renderer.root);
      expect(before).toHaveLength(2);
      expect(after).toHaveLength(2);
      expect(after.every((image, index) => image === before[index])).toBe(true);
    } finally {
      renderer.destroy();
    }
  });

  test("an oversized new side keeps the type its old side's header gave", async () => {
    const repoRoot = createFixtureRepo("binary-oversized-", {
      "keep.ts": "keep\n",
    });

    writeFileSync(path.join(repoRoot, "logo.png"), solidPng(16, 8));
    runGit(repoRoot, ["add", "logo.png"]);
    runGit(repoRoot, ["commit", "-m", "add logo"]);
    writeFileSync(path.join(repoRoot, "logo.png"), png(16, 8, 10_000_000));

    const model = await loadModel(repoRoot, { kind: "all", ref: "HEAD" });
    seedState(model, { kind: "all", ref: "HEAD" });
    state.selectFile("logo.png");

    const { renderer, renderOnce, captureCharFrame } = await testRender(
      () => <App />,
      {
        height: 32,
        width: 110,
      }
    );

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      const frame = await settleUntil("oversized side", (current) =>
        current.includes("open externally")
      );

      expect(frame).toContain("PNG image");
      expect(frame).toContain("9.5 MB");
      expect(frame).not.toContain("█");
    } finally {
      renderer.destroy();
    }
  });

  test("a text file that became an image draws neither side", async () => {
    const repoRoot = createFixtureRepo("binary-retype-", {
      "keep.ts": "keep\n",
      "logo.png": "not an image yet\n",
    });

    writeFileSync(path.join(repoRoot, "logo.png"), solidPng(16, 16));

    const model = await loadModel(repoRoot, { kind: "all", ref: "HEAD" });
    seedState(model, { kind: "all", ref: "HEAD" });
    state.selectFile("logo.png");

    const { renderer, renderOnce, captureCharFrame } = await testRender(
      () => <App />,
      {
        height: 32,
        width: 110,
      }
    );

    const settleUntil = makeSettleUntil({ captureCharFrame, renderOnce });

    try {
      const frame = await settleUntil("retyped preview", (current) =>
        current.includes("open externally")
      );

      // The text side existed, so the image is not the file's only version.
      expect(frame).not.toContain("█");
      expect(frame).not.toContain("added");
      expect(frame).toContain("PNG image");
      expect(frame).toContain("17 B  ->  16x16");
    } finally {
      renderer.destroy();
    }
  });
});
