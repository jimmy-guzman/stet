import { closeSync, fstat, read, readFile } from "node:fs";
import { promisify } from "node:util";

import { Context, Effect, Layer } from "effect";
import { constVoid } from "effect/Function";

import { classifyFileBytes, MAX_FILE_BYTES, textContent } from "@/file/content";
import type { FileContent } from "@/file/content";
import type { RepoFile } from "@/git/model";
import type { SearchMatch } from "@/git/search";

import { FolderReadError } from "./errors";
import {
  entriesIn,
  fileRevision,
  openRegular,
  openRoot,
  readLink,
  withParent,
} from "./root";

interface FolderFile extends RepoFile {
  revision: string;
}

interface SearchOptions {
  caseSensitive: boolean;
  limit: number;
  context: number;
}

interface SearchResult {
  linesByPath: Map<string, string[]>;
  matches: SearchMatch[];
}

export class Folder extends Context.Service<
  Folder,
  {
    readonly scan: (
      root: string
    ) => Effect.Effect<FolderFile[], FolderReadError>;
    readonly content: (
      root: string,
      path: string,
      full: boolean
    ) => Effect.Effect<FileContent>;
    readonly search: (
      root: string,
      files: readonly RepoFile[],
      query: string,
      options: SearchOptions
    ) => Effect.Effect<SearchResult, FolderReadError>;
  }
>()("stet/Folder") {}

const statFile = promisify(fstat);
const readAll = promisify(readFile);
const missing: FileContent = { kind: "missing" };

const withRoot = <A, E>(
  root: string,
  use: (fd: number) => Effect.Effect<A, E>
) =>
  Effect.acquireUseRelease(
    Effect.try({
      try: () => openRoot(root),
      catch: () => new FolderReadError({ root }),
    }),
    use,
    (fd) =>
      Effect.sync(() => {
        closeSync(fd);
      })
  );

const scan = (root: number) =>
  Effect.suspend(() => {
    const files: FolderFile[] = [];
    const pending = [""];

    return Effect.whileLoop({
      while: () => pending.length > 0,
      body: () =>
        Effect.acquireUseRelease(
          Effect.sync(() => {
            const parent = pending.pop() ?? "";

            return { parent, entries: entriesIn(root, parent) };
          }),
          ({ parent, entries }) =>
            Effect.gen(function* visitFolder() {
              for (const { directory, fd, name, symlink } of entries) {
                const relative = parent === "" ? name : `${parent}/${name}`;

                if (directory) {
                  pending.push(relative);
                } else {
                  files.push({
                    path: relative,
                    revision: `${symlink ? "link" : "file"}:${fileRevision(fd, name, symlink)}`,
                    symlink,
                    tracked: false,
                  });
                }

                yield* Effect.yieldNow;
              }
            }),
          ({ entries }) =>
            Effect.sync(() => {
              entries.return();
            })
        ),
      step: constVoid,
    }).pipe(
      Effect.map(() => files.toSorted((a, b) => a.path.localeCompare(b.path)))
    );
  });

const readBytes = promisify(read);

const readEntry = async (
  root: number,
  relative: string,
  full: boolean,
  allowLink: boolean,
  buffer?: Uint8Array
) => {
  try {
    return await withParent(root, relative, async (parent, name) => {
      const fd = openRegular(parent, name);

      if (fd < 0) {
        const target = allowLink ? readLink(parent, name) : undefined;

        return target === undefined ? missing : textContent(target, full);
      }

      try {
        const stat = await statFile(fd);

        if (!stat.isFile()) {
          return missing;
        }

        if (!full && stat.size > MAX_FILE_BYTES) {
          return { kind: "too-large", bytes: stat.size } satisfies FileContent;
        }

        if (full) {
          return classifyFileBytes(await readAll(fd), { full });
        }

        const bytes = buffer ?? new Uint8Array(MAX_FILE_BYTES + 1);

        const { bytesRead: count } = await readBytes(
          fd,
          bytes,
          0,
          bytes.length,
          0
        );

        return count > MAX_FILE_BYTES
          ? ({ kind: "too-large", bytes: count } satisfies FileContent)
          : classifyFileBytes(bytes.subarray(0, count), {
              full: buffer !== undefined,
            });
      } finally {
        closeSync(fd);
      }
    });
  } catch {
    // Entries can disappear while the tree or a search still refers to them.
    return missing;
  }
};

const search = (
  root: number,
  files: readonly RepoFile[],
  query: string,
  options: SearchOptions
) =>
  Effect.suspend(() => {
    const matches: SearchMatch[] = [];
    const linesByPath = new Map<string, string[]>();
    const smartCase = !options.caseSensitive && query === query.toLowerCase();
    const pattern = new RegExp(RegExp.escape(query), smartCase ? "iu" : "u");
    const buffer = new Uint8Array(MAX_FILE_BYTES + 1);
    const entries = files.values().filter((file) => !file.symlink);
    let next = entries.next();

    const searchFile = async (relative: string, signal: AbortSignal) => {
      signal.throwIfAborted();
      const content = await readEntry(root, relative, false, false, buffer);

      if (content?.kind !== "text") {
        return;
      }

      const lines = content.content.split(/\r?\n/u);
      const contextLines: string[] = [];

      for (const [index, text] of lines.entries()) {
        const hit = pattern.exec(text);

        if (hit === null) {
          continue;
        }

        matches.push({
          column: hit.index + 1,
          line: index + 1,
          path: relative,
          text,
        });

        const start = Math.max(0, index - options.context);
        const end = Math.min(lines.length, index + options.context + 1);

        for (let row = start; row < end; row += 1) {
          contextLines[row] = lines[row] ?? "";
        }

        if (matches.length === options.limit) {
          break;
        }
      }

      if (contextLines.length > 0) {
        linesByPath.set(relative, contextLines);
      }
    };

    return Effect.whileLoop({
      while: () => next.done !== true && matches.length < options.limit,
      body: () =>
        Effect.promise(async (signal) => {
          if (next.done !== true) {
            await searchFile(next.value.path, signal);
          }
        }),
      step: () => {
        next = entries.next();
      },
    }).pipe(Effect.map(() => ({ linesByPath, matches })));
  });

export const FolderLive = Layer.succeed(Folder)({
  scan: (root) => withRoot(root, scan),
  content: (root, relative, full) =>
    withRoot(root, (fd) =>
      Effect.promise(
        async () => (await readEntry(fd, relative, full, true)) ?? missing
      )
    ).pipe(Effect.orElseSucceed(() => missing)),
  search: (root, files, query, options) =>
    withRoot(root, (fd) => search(fd, files, query, options)),
});
