import { afterAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { renderDiff } from "@/diff/engine";
import {
  classifyFileBytes,
  contentToContextPatch,
  loadFileContent,
  MAX_FILE_LINES,
  textContent,
} from "@/file/content";

describe("textContent", () => {
  test("normalizes the trailing newline and counts lines", () => {
    expect(textContent("a\nb\n", true)).toEqual({
      content: "a\nb",
      kind: "text",
      lineCount: 2,
      truncated: false,
    });
  });

  test("handles empty files", () => {
    expect(textContent("", true)).toEqual({
      content: "",
      kind: "text",
      lineCount: 0,
      truncated: false,
    });
  });

  test("truncates long files unless full is requested", () => {
    const long = Array.from(
      { length: MAX_FILE_LINES + 10 },
      (_, index) => `line ${index}`
    ).join("\n");

    const truncated = textContent(long, false);
    expect(truncated).toMatchObject({
      kind: "text",
      lineCount: MAX_FILE_LINES + 10,
      truncated: true,
    });
    expect(textContent(long, true)).toMatchObject({ truncated: false });
  });
});

describe("classifyFileBytes", () => {
  test("fingerprints bytes that the plain preview omits", () => {
    const preview = "plain line\n".repeat(MAX_FILE_LINES);
    const options = { fingerprint: true, full: false };
    const encoder = new TextEncoder();

    const first = classifyFileBytes(
      encoder.encode(`${preview}tail\n`),
      options
    );

    const newline = classifyFileBytes(
      encoder.encode(`${preview}tail`),
      options
    );

    const tail = classifyFileBytes(
      encoder.encode(`${preview}new tail\n`),
      options
    );

    if (
      first.kind !== "text" ||
      newline.kind !== "text" ||
      tail.kind !== "text"
    ) {
      throw new Error("expected plain text snapshots");
    }

    expect(newline.content).toBe(first.content);
    expect(tail.content).toBe(first.content);
    expect(first.fingerprint).toBeDefined();
    expect(newline.fingerprint).not.toBe(first.fingerprint);
    expect(tail.fingerprint).not.toBe(first.fingerprint);
  });

  test("flags bytes with a NUL in the first 8000 as binary", () => {
    expect(
      classifyFileBytes(new Uint8Array([0x89, 0x50, 0x00, 0x47]), {
        full: false,
      })
    ).toEqual({
      bytes: 4,
      kind: "binary",
    });
  });

  test("carries size and image dimensions for a recognized image", () => {
    // A minimal PNG header: the NUL bytes in the IHDR length flag it binary.
    const png = Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48,
      0x44, 0x52, 0, 0, 0, 16, 0, 0, 0, 8,
    ]);

    expect(classifyFileBytes(png, { full: false })).toEqual({
      bytes: 24,
      // The bytes ride along so the viewer can draw the image.
      data: png,
      image: { format: "PNG", height: 8, width: 16 },
      kind: "binary",
    });
  });

  test("decodes text bytes", () => {
    expect(
      classifyFileBytes(new TextEncoder().encode("const a = 1\n"), {
        full: false,
      })
    ).toEqual({
      content: "const a = 1",
      kind: "text",
      lineCount: 1,
      truncated: false,
    });
  });

  test("reports oversized bytes as too-large unless full is requested", () => {
    const big = new Uint8Array(1_000_001);
    expect(classifyFileBytes(big, { full: false })).toEqual({
      bytes: 1_000_001,
      kind: "too-large",
    });
    expect(classifyFileBytes(big, { full: true })).toMatchObject({
      kind: "binary",
    });
  });
});

describe("contentToContextPatch", () => {
  test("produces an all-context patch the diff engine renders with correct line numbers", async () => {
    const patch = contentToContextPatch("src/a.ts", "const a = 1\nconst b = 2");

    const { navigable } = await renderDiff({
      full: true,
      maxLines: 100,
      patch,
    });

    expect(navigable.map((line) => line.type)).toEqual(["context", "context"]);
    expect(navigable.map((line) => line.newLine)).toEqual([1, 2]);
    expect(navigable[1]?.content).toBe("const b = 2");
  });

  test("renders empty content as a patch with no navigable lines", async () => {
    const patch = contentToContextPatch("src/a.ts", "");

    const { navigable } = await renderDiff({
      full: true,
      maxLines: 100,
      patch,
    });

    expect(navigable).toEqual([]);
  });
});

describe("loadFileContent", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stet-file-view-"));

  afterAll(() => {
    rmSync(dir, { force: true, recursive: true });
  });

  test("reads text files from disk", () => {
    writeFileSync(path.join(dir, "a.ts"), "const a = 1\n");
    expect(loadFileContent(dir, "a.ts", { full: false })).toEqual({
      content: "const a = 1",
      kind: "text",
      lineCount: 1,
      truncated: false,
    });
  });

  test("detects binary files", () => {
    writeFileSync(
      path.join(dir, "blob.bin"),
      Buffer.from([0x89, 0x50, 0x00, 0x47])
    );
    expect(loadFileContent(dir, "blob.bin", { full: false })).toEqual({
      bytes: 4,
      kind: "binary",
    });
  });

  test("reports missing files", () => {
    expect(loadFileContent(dir, "nope.ts", { full: false })).toEqual({
      kind: "missing",
    });
  });

  test("reads a symlink as its target path text, matching git", () => {
    writeFileSync(path.join(dir, "target.ts"), "const real = 1\n");
    symlinkSync("target.ts", path.join(dir, "to-file"));
    expect(loadFileContent(dir, "to-file", { full: false })).toEqual({
      content: "target.ts",
      kind: "text",
      lineCount: 1,
      truncated: false,
    });
  });

  test("reads a directory symlink as text, not binary", () => {
    mkdirSync(path.join(dir, "pkg"));
    symlinkSync("pkg", path.join(dir, "to-dir"));
    expect(loadFileContent(dir, "to-dir", { full: false })).toMatchObject({
      content: "pkg",
      kind: "text",
    });
  });

  test("reads a dangling symlink as its target path, not missing", () => {
    symlinkSync("../nowhere", path.join(dir, "broken"));
    expect(loadFileContent(dir, "broken", { full: false })).toMatchObject({
      content: "../nowhere",
      kind: "text",
    });
  });
});
