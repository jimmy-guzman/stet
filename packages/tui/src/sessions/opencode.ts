import { Option, Schema } from "effect";

import { describeSession, STORED_MS } from "./model";
import type { Session } from "./model";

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

/** Whether a list of pending requests holds one, or nothing when the reply cannot be read. */
export const hasPending = (output: string) =>
  Option.getOrUndefined(
    Option.map(decodeList(output), ({ data }) => data.length > 0)
  );

/** What a running session is doing. A check that failed leaves it unknown, never busy. */
export const runningState = (
  pending: readonly (boolean | undefined)[]
): Session["state"] => {
  if (pending.includes(true)) {
    return "waiting";
  }

  return pending.includes(undefined) ? undefined : "busy";
};

/**
 * Sessions from `/api/session`: the running ones, and the ones used in the last two weeks. A
 * subagent is a session of its own there, so its state counts for the session that started it.
 */
export const parseOpencodeSessions = (
  output: string,
  {
    now,
    running,
  }: {
    now: number;
    /** The running sessions' ids, subagents included, each with its state. */
    running: readonly (readonly [id: string, state: Session["state"]])[];
  }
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

  const statesById = Map.groupBy(running, ([id]) => topLevel(id));

  return entries.flatMap(({ id, location, parentID, time, title }) => {
    const states = statesById.get(id)?.map(([, state]) => state);

    // A stored session with no title would name nothing.
    const named = title !== undefined && now - time.updated <= STORED_MS;

    if (parentID !== undefined || (states === undefined && !named)) {
      return [];
    }

    return describeSession({
      cwd: location.directory,
      name: title,
      open: states !== undefined,
      state:
        states === undefined
          ? undefined
          : runningState(
              states.map((state) =>
                state === undefined ? undefined : state === "waiting"
              )
            ),
      timestamp: time.updated,
    });
  });
};
