import { homedir } from "node:os";

import { Clock, Context, Effect, Layer, Option } from "effect";

import { Process } from "@/process";

import { readClaudeSessions } from "./claude";
import { readCodexSessions } from "./codex";
import type { Session } from "./model";
import {
  hasPending,
  parseActiveIds,
  parseOpencodeSessions,
  runningState,
} from "./opencode";

const SESSIONS_TIMEOUT = "3 seconds";
const OPENCODE_LIST = "/api/session?archived=false&limit=500";

export class Sessions extends Context.Service<
  Sessions,
  {
    /** The agent sessions that can name a checkout, or none when they cannot be read. */
    readonly list: Effect.Effect<Session[]>;
  }
>()("stet/Sessions") {}

// Any failure (not installed, too old, turned off, slow) means no names, never an error: the picker is
// Complete without them, and one agent's failure costs only its own.
const orNone = <E>(sessions: Effect.Effect<Session[], E>) =>
  sessions.pipe(
    Effect.timeout(SESSIONS_TIMEOUT),
    Effect.orElseSucceed((): Session[] => [])
  );

export const SessionsLive = Layer.effect(
  Sessions,
  Effect.gen(function* sessionsLive() {
    const process = yield* Process;

    // An agent's own command is the interface it supports for this, where it has one. Run from home, so browsing a repository never has an agent read that repository's settings.
    const run = (...command: string[]) =>
      process
        .run(command, homedir())
        .pipe(Effect.map((result) => result.stdout));

    const opencodeGet = (path: string) => run("opencode", "api", "get", path);

    const stateOf = (id: string) =>
      Effect.forEach(
        // An approval and a question are separate lists.
        ["permission", "form"],
        (kind) =>
          opencodeGet(`/api/session/${id}/${kind}`).pipe(
            Effect.map(hasPending),
            Effect.option,
            Effect.map(Option.getOrUndefined)
          ),
        { concurrency: "unbounded" }
      ).pipe(Effect.map((pending) => [id, runningState(pending)] as const));

    const claude = run("claude", "agents", "--json").pipe(
      Effect.flatMap((output) =>
        Effect.tryPromise(async () => await readClaudeSessions(output))
      )
    );

    const opencode = Effect.gen(function* opencodeSessions() {
      // `opencode api` starts a server when none is running, and stet must not. Asking first does
      // Not start one.
      const status = yield* run("opencode", "service", "status");

      if (!status.startsWith("http")) {
        return [];
      }

      const [sessions, activeIds] = yield* Effect.all(
        [opencodeGet(OPENCODE_LIST), opencodeGet("/api/session/active")],
        { concurrency: "unbounded" }
      );

      const running = yield* Effect.forEach(
        parseActiveIds(activeIds),
        stateOf,
        { concurrency: 4 }
      );

      const now = yield* Clock.currentTimeMillis;

      return parseOpencodeSessions(sessions, { now, running });
    });

    const codex = Clock.currentTimeMillis.pipe(
      Effect.flatMap((now) =>
        Effect.tryPromise(async () => await readCodexSessions(now))
      )
    );

    // Git reads its own config: `core.bare` has many spellings, and can sit in more than one file.
    const isBare = (root: string) =>
      process.run(["git", "rev-parse", "--is-inside-work-tree"], root).pipe(
        Effect.map((result) => result.stdout.trim() === "false"),
        Effect.timeout(SESSIONS_TIMEOUT),
        Effect.orElseSucceed(() => false)
      );

    const markBare = Effect.fnUntraced(function* markBare(
      sessions: readonly Session[]
    ) {
      // A stored session names no repository, so its folder is never opened from one.
      const roots = new Set(
        sessions
          .values()
          .filter((session) => session.open)
          .map((session) => session.root)
      );

      const checked = yield* Effect.forEach(
        roots,
        (root) =>
          isBare(root).pipe(Effect.map((bare) => [root, bare] as const)),
        { concurrency: 8 }
      );

      const bare = new Map(checked);

      return sessions.map((session) =>
        bare.get(session.root) === true ? { ...session, bare: true } : session
      );
    });

    return {
      list: Effect.all([orNone(claude), orNone(opencode), orNone(codex)], {
        concurrency: "unbounded",
      }).pipe(Effect.flatMap((sessions) => markBare(sessions.flat()))),
    };
  })
);
