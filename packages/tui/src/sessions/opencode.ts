import { Option, Schema } from "effect";

import { describeSession } from "./model";

// Long enough that a worktree left for a week keeps its name, short enough that a folder used once
// Does not carry an old one forever.
const STORED_MS = 14 * 24 * 60 * 60 * 1000;

const decodeList = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ data: Schema.Array(Schema.Json) }))
);

const decodeEntry = Schema.decodeUnknownOption(
  Schema.Struct({
    id: Schema.String,
    location: Schema.Struct({ directory: Schema.String }),
    parentID: Schema.optionalKey(Schema.String),
    time: Schema.Struct({ updated: Schema.Finite }),
    title: Schema.optionalKey(Schema.String),
  })
);

const decodeActive = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ data: Schema.Record(Schema.String, Schema.Json) })
  )
);

/** The ids of the sessions running now, subagents included, from `/api/session/active`. */
export const parseActiveIds = (output: string) =>
  Option.match(decodeActive(output), {
    onNone: () => [],
    onSome: ({ data }) => Object.keys(data),
  });

/** Whether a list of pending requests holds one. */
export const hasPending = (output: string) =>
  Option.match(decodeList(output), {
    onNone: () => false,
    onSome: ({ data }) => data.length > 0,
  });

/**
 * Sessions from `/api/session`: the running ones, and the ones used in the last two weeks. A
 * subagent is a session of its own there, so its state counts for the session that started it.
 */
export const parseOpencodeSessions = (
  output: string,
  {
    active,
    now,
    waiting,
  }: { active: readonly string[]; now: number; waiting: readonly string[] }
) => {
  const entries = Option.match(decodeList(output), {
    onNone: () => [],
    onSome: ({ data }) =>
      data.flatMap((raw) => Option.toArray(decodeEntry(raw))),
  });

  const parents = new Map(entries.map(({ id, parentID }) => [id, parentID]));

  const topLevel = (id: string): string => {
    const parent = parents.get(id);

    return parent === undefined ? id : topLevel(parent);
  };

  const busyIds = new Set(active.map(topLevel));
  const waitingIds = new Set(waiting.map(topLevel));

  return entries.flatMap(({ id, location, parentID, time, title }) => {
    const running = busyIds.has(id);

    // A stored session with no title would name nothing.
    const named = title !== undefined && now - time.updated <= STORED_MS;

    if (parentID !== undefined || !(running || named)) {
      return [];
    }

    const runningState = waitingIds.has(id) ? "waiting" : "busy";

    return describeSession({
      cwd: location.directory,
      name: title,
      open: running,
      state: running ? runningState : undefined,
      timestamp: time.updated,
    });
  });
};
