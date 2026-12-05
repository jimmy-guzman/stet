import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { lstat, readFile, readlink } from "node:fs/promises";

import { imageMeta } from "./image-meta";
import type { ImageMeta } from "./image-meta";

export type FileContent =
  | {
      kind: "text";
      content: string;
      lineCount: number;
      truncated: boolean;
      fingerprint?: bigint;
    }
  | { kind: "binary"; bytes: number; image?: ImageMeta; data?: Uint8Array }
  | { kind: "missing" }
  | { kind: "too-large"; bytes: number };

export const MAX_FILE_BYTES = 1_000_000;
export const MAX_FILE_LINES = 5000;

export interface LoadFileContentOptions {
  full: boolean;
  gitSpec?: string;
  fingerprint?: boolean;
}

// Local-file reads only; the File service intercepts the gitSpec (git show) path
// And routes it through the Process service for interruptibility.
export const loadFileContent = (
  repoRoot: string,
  path: string,
  options: { full: boolean }
): FileContent => {
  const absolutePath = `${repoRoot}/${path}`;
  let size: number;

  try {
    const stat = lstatSync(absolutePath);

    // Git stores a symlink's content as its target path text, never the dereferenced
    // File, so a link to a dir/binary/missing target still reads as its one-line path.
    if (stat.isSymbolicLink()) {
      return textContent(readlinkSync(absolutePath), options.full);
    }

    if (!stat.isFile()) {
      return { bytes: 0, kind: "binary" };
    }

    ({ size } = stat);
  } catch {
    return { kind: "missing" };
  }

  if (size > MAX_FILE_BYTES && !options.full) {
    return { bytes: size, kind: "too-large" };
  }

  let buffer: Buffer;

  try {
    buffer = readFileSync(absolutePath);
  } catch {
    return { kind: "missing" };
  }

  return classifyFileBytes(buffer, options);
};

// The File service's local-read path: same contract as loadFileContent, but the
// IO awaits instead of blocking, so a burst of reads (search context fetches up
// To 500 matched files per query) never freezes the render loop. Never rejects.
export const loadFileContentAsync = async (
  repoRoot: string,
  path: string,
  options: LoadFileContentOptions
): Promise<FileContent> => {
  const absolutePath = `${repoRoot}/${path}`;

  try {
    const stat = await lstat(absolutePath);

    // Git stores a symlink's content as its target path text, never the dereferenced
    // File, so a link to a dir/binary/missing target still reads as its one-line path.
    if (stat.isSymbolicLink()) {
      const target = await readlink(absolutePath);

      return fingerprintedText(target, target, options);
    }

    if (!stat.isFile()) {
      return { bytes: 0, kind: "binary" };
    }

    if (stat.size > MAX_FILE_BYTES && !options.full) {
      return { bytes: stat.size, kind: "too-large" };
    }

    return classifyFileBytes(await readFile(absolutePath), options);
  } catch {
    return { kind: "missing" };
  }
};

// Byte-level binary/size classification shared by the local-read path and the
// File service's git-show path, so deleted binaries are caught before decoding.
export const classifyFileBytes = (
  bytes: Uint8Array,
  options: LoadFileContentOptions
): FileContent => {
  if (bytes.byteLength > MAX_FILE_BYTES && !options.full) {
    return { bytes: bytes.byteLength, kind: "too-large" };
  }

  if (bytes.subarray(0, 8000).includes(0)) {
    const image = imageMeta(bytes);

    // A copy, because a folder read returns a view into a 1 MB scratch buffer, which keeping
    // the image would pin for as long as the viewer holds it.
    return {
      bytes: bytes.byteLength,
      data: image === undefined ? undefined : Uint8Array.from(bytes),
      image,
      kind: "binary",
    };
  }

  return fingerprintedText(new TextDecoder().decode(bytes), bytes, options);
};

const fingerprintedText = (
  text: string,
  raw: string | Uint8Array,
  options: LoadFileContentOptions
) => {
  const content = textContent(text, options.full);

  return options.fingerprint === true
    ? { ...content, fingerprint: Bun.hash(raw) }
    : content;
};

export const textContent = (content: string, full: boolean): FileContent => {
  const normalized = content.endsWith("\n") ? content.slice(0, -1) : content;
  const lines = normalized === "" ? [] : normalized.split("\n");

  if (!full && lines.length > MAX_FILE_LINES) {
    return {
      content: lines.slice(0, MAX_FILE_LINES).join("\n"),
      kind: "text",
      lineCount: lines.length,
      truncated: true,
    };
  }

  return {
    content: normalized,
    kind: "text",
    lineCount: lines.length,
    truncated: false,
  };
};

export const contentToContextPatch = (path: string, content: string) => {
  const header = [`--- a/${path}`, `+++ b/${path}`];

  if (content === "") {
    return header.join("\n");
  }

  const lines = content.split("\n");

  return [
    ...header,
    `@@ -1,${lines.length} +1,${lines.length} @@`,
    ...lines.map((line) => ` ${line}`),
  ].join("\n");
};
