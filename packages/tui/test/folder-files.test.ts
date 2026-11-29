import { afterEach, expect, test } from "bun:test";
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

import { Effect } from "effect";

import { MAX_FILE_BYTES } from "@/file/content";
import { Folder } from "@/folder/service";
import { runtime } from "@/runtime";

const roots = new Set<string>();

const folderFixture = async (prefix: string) => {
  const root = await mkdtemp(path.join(tmpdir(), prefix));

  roots.add(root);

  return root;
};

afterEach(async () => {
  const fixtures = [...roots];
  roots.clear();
  await Promise.all(
    fixtures.map(async (root) => {
      await rm(root, { force: true, recursive: true });
    })
  );
});

test("folder search honors case, file size and result limits", async () => {
  const root = await folderFixture("stet-folder-files-");

  const nested = path.join(root, "nested");

  await mkdir(nested);
  await writeFile(path.join(nested, "case.txt"), "Target\ntarget");
  await writeFile(path.join(nested, "binary.dat"), "\0target");
  await writeFile(
    path.join(root, "at-limit.txt"),
    `${"x".repeat(MAX_FILE_BYTES - 7)}\ntarget`
  );
  await writeFile(
    path.join(root, "above-limit.txt"),
    `${"x".repeat(MAX_FILE_BYTES - 6)}\ntarget`
  );
  await writeFile(path.join(root, "many.txt"), "lots\n".repeat(502));
  await symlink("nested", path.join(root, "alias"));

  const result = await runtime.runPromise(
    Effect.gen(function* result() {
      const folder = yield* Folder;
      const files = yield* folder.scan(root);
      const options = { caseSensitive: true, context: 0, limit: 501 };

      return {
        exact: yield* folder.search(root, files, "target", options),
        insensitive: yield* folder.search(root, files, "target", {
          ...options,
          caseSensitive: false,
        }),
        capped: yield* folder.search(root, files, "lots", options),
        link: yield* folder.content(root, "alias", false),
        viaAlias: yield* folder.content(root, "alias/case.txt", false),
        nested: yield* folder.content(root, "nested/case.txt", false),
      };
    })
  );

  expect(
    result.exact.matches.map(({ path: file, line }) => [file, line])
  ).toEqual([
    ["at-limit.txt", 2],
    ["nested/case.txt", 2],
  ]);
  expect(result.insensitive.matches.map(({ text }) => text)).toEqual([
    "target",
    "Target",
    "target",
  ]);
  expect(result.capped.matches).toHaveLength(501);
  expect(result.capped.matches.at(-1)?.line).toBe(501);
  expect(result.link).toMatchObject({ kind: "text", content: "nested" });
  expect(result.viaAlias).toEqual({ kind: "missing" });
  expect(result.nested).toMatchObject({
    kind: "text",
    content: "Target\ntarget",
  });
});

test("folder lists, opens, and searches filenames with a leading U+FEFF", async () => {
  const root = await folderFixture("stet-folder-names-");

  const prefixed = "\uFEFFnotes.txt";
  await writeFile(path.join(root, prefixed), "prefixed marker");
  await writeFile(path.join(root, "notes.txt"), "plain marker");

  const result = await runtime.runPromise(
    Effect.gen(function* names() {
      const folder = yield* Folder;
      const files = yield* folder.scan(root);

      return {
        files: files.map((file) => file.path),
        prefixed: yield* folder.content(root, prefixed, false),
        plain: yield* folder.content(root, "notes.txt", false),
        search: yield* folder.search(root, files, "marker", {
          caseSensitive: true,
          context: 0,
          limit: 3,
        }),
      };
    })
  );

  expect(new Set(result.files)).toEqual(new Set([prefixed, "notes.txt"]));
  expect(result.files).toHaveLength(2);
  expect(result.prefixed).toMatchObject({
    kind: "text",
    content: "prefixed marker",
  });
  expect(result.plain).toMatchObject({
    kind: "text",
    content: "plain marker",
  });
  expect(
    new Map(result.search.matches.map(({ path: file, text }) => [file, text]))
  ).toEqual(
    new Map([
      [prefixed, "prefixed marker"],
      ["notes.txt", "plain marker"],
    ])
  );
});

test("folder reads reject a symlink that replaces a previously listed directory", async () => {
  const root = await folderFixture("stet-folder-paths-");

  const nested = path.join(root, "nested");
  await mkdir(nested);
  await writeFile(path.join(nested, "notes.txt"), "marker");

  const files = await runtime.runPromise(
    Folder.use((folder) => folder.scan(root))
  );

  expect(files.map((file) => file.path)).toEqual(["nested/notes.txt"]);

  await rename(nested, path.join(root, "moved"));
  await symlink("moved", nested);

  const result = await runtime.runPromise(
    Effect.gen(function* cachedPath() {
      const folder = yield* Folder;

      return {
        stale: yield* folder.content(root, "nested/notes.txt", false),
        current: yield* folder.content(root, "moved/notes.txt", false),
        search: yield* folder.search(root, files, "marker", {
          caseSensitive: true,
          context: 0,
          limit: 1,
        }),
      };
    })
  );

  expect(result.stale).toEqual({ kind: "missing" });
  expect(result.current).toMatchObject({ kind: "text", content: "marker" });
  expect(result.search.matches).toEqual([]);
});
