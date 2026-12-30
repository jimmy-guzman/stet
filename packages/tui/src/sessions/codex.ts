import { constants, Database } from "bun:sqlite";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import nodePath from "node:path";

import { Option, Schema } from "effect";

import { describeSession, STORED_MS } from "./model";
import { workFolder } from "./transcript";

// Each session costs a transcript read. The limit is per folder, so a busy repository never takes
// The names of a quiet one.
const MAX_PER_FOLDER = 50;

// The sessions Codex's own resume list shows: no subagents or other attached threads, no `codex exec`
// Runs, nothing archived. Codex shows a session's first message until it has a name, so stet does too.
const RECENT_SESSIONS = `
  SELECT cwd, name, transcript, updatedAt FROM (
    SELECT cwd, rollout_path AS transcript, updated_at AS updatedAt,
      coalesce(nullif(name, ''), substr(preview, 1, 200)) AS name,
      row_number() OVER (PARTITION BY cwd ORDER BY updated_at DESC) AS position
    FROM threads
    WHERE archived = 0 AND source IN ('cli', 'vscode') AND attached_thread_parent_id IS NULL
      AND preview <> '' AND updated_at >= ?
  )
  WHERE position <= ${MAX_PER_FOLDER}
  ORDER BY updatedAt DESC`;

const decodeRow = Schema.decodeUnknownOption(
  Schema.Struct({
    cwd: Schema.String,
    name: Schema.String,
    transcript: Schema.String,
    updatedAt: Schema.Finite,
  })
);

const decodeCommand = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      payload: Schema.Struct({ item: Schema.Struct({ cwd: Schema.String }) }),
    })
  )
);

const folderIn = (line: string) =>
  Option.map(decodeCommand(line), ({ payload }) => payload.item.cwd);

// Codex numbers the file by its layout, so the highest number is the one in use.
const databaseIn = (folder: string) =>
  existsSync(folder)
    ? readdirSync(folder)
        .filter((file) => /^state_\d+\.sqlite$/u.test(file))
        .toSorted((a, b) => a.localeCompare(b, undefined, { numeric: true }))
        .at(-1)
    : undefined;

// Codex removes the log beside its database when it closes, and SQLite cannot open the database
// Read-only without one unless told that nothing is writing to it.
const openDatabase = (file: string) =>
  existsSync(`${file}-wal`)
    ? new Database(file, { readonly: true })
    : new Database(
        `${Bun.pathToFileURL(file).href}?immutable=1`,
        constants.SQLITE_OPEN_READONLY + constants.SQLITE_OPEN_URI
      );

/**
 * Codex sessions used in the last two weeks, from its database on disk. Its server also reports
 * which ones are busy, but a client that connects renames the server's own requests to OpenAI after
 * itself, which a tool that only inspects must not do.
 */
export const readCodexSessions = async (now: number) => {
  // ponytail: a `sqlite_home` set only in Codex's config.toml is not followed; read it if asked for.
  const folder =
    // Codex reads an empty variable as an unset one.
    [Bun.env.CODEX_SQLITE_HOME?.trim(), Bun.env.CODEX_HOME].find(
      (value) => value !== undefined && value !== ""
    ) ?? nodePath.join(homedir(), ".codex");

  const file = databaseIn(folder);

  if (file === undefined) {
    return [];
  }

  using database = openDatabase(nodePath.join(folder, file));

  const rows = database
    .query(RECENT_SESSIONS)
    .all(Math.ceil((now - STORED_MS) / 1000));

  const sessions = await Promise.all(
    rows
      .flatMap((row) => Option.toArray(decodeRow(row)))
      .map(async ({ cwd, name, transcript, updatedAt }) =>
        describeSession({
          cwd: await workFolder(cwd, {
            find: () => transcript,
            folderIn,
            stored: true,
          }),
          name,
          open: false,
          state: undefined,
          timestamp: updatedAt * 1000,
        })
      )
  );

  return sessions.flat();
};
