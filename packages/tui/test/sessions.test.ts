import { expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";

import { runtime } from "@/runtime";
import { readClaudeSessions } from "@/sessions/claude";
import { sessionsByRoot } from "@/sessions/model";
import { parseOpencodeSessions } from "@/sessions/opencode";
import { Sessions } from "@/sessions/service";

import {
  createFixtureRepo,
  holdClaude,
  opencodeCommands,
  runGit,
  setClaudeOutput,
  setClaudeSessions,
  setClaudeTranscript,
  setOpencodeReplies,
} from "./helpers";

const listNames = async () => {
  const sessions = await runtime.runPromise(Sessions.use(({ list }) => list));

  return sessions.map(({ name }) => name);
};

const session = (
  name: string,
  timestamp: number,
  state?: "busy" | "waiting",
  open = true
) => ({ name, open, root: "/repo", state, timestamp });

const DAY = 24 * 60 * 60 * 1000;
const NOW = 100 * DAY;

const opencodeEntry = (
  id: string,
  directory: string,
  updated: number,
  rest: { parentID?: string } = {}
) => ({
  id,
  location: { directory },
  time: { created: 0, updated },
  title: id,
  ...rest,
});

const reply = (
  data:
    | Record<string, { type: string }>
    | (ReturnType<typeof opencodeEntry> | { id: string })[]
) => JSON.stringify({ data });

test("a session belongs to the nearest checkout above its folder", async () => {
  const repo = createFixtureRepo("stet-sessions-", { "src/a.ts": "a\n" });
  const linked = path.join(repo, ".wt");
  runGit(repo, ["worktree", "add", "-b", "side", linked]);

  const rootsSessions = await readClaudeSessions(
    JSON.stringify([
      { cwd: path.join(repo, "src"), name: "in main", startedAt: 1 },
      { cwd: path.join(linked, "src"), name: "in linked", startedAt: 1 },
    ])
  );

  const roots = rootsSessions.map(({ name, root }) => [name, root]);

  expect(roots).toEqual([
    ["in main", repo],
    ["in linked", linked],
  ]);
});

test("a session in a deleted worktree is not credited to the checkout around it", async () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  const gone = path.join(repo, ".wt");
  mkdirSync(gone);
  rmSync(gone, { recursive: true });

  expect(
    await readClaudeSessions(
      JSON.stringify([{ cwd: gone, name: "gone", startedAt: 1 }])
    )
  ).toEqual([]);
});

test("only a reported busy or waiting state is kept", async () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });

  const statesSessions = await readClaudeSessions(
    JSON.stringify(
      ["busy", "waiting", "idle", "something-new"].map((status) => ({
        cwd: repo,
        startedAt: 1,
        status,
      }))
    )
  );

  const states = statesSessions.map(({ state }) => state);

  expect(states).toEqual(["busy", "waiting", undefined, undefined]);
});

test("an unreadable entry costs only itself, and a name's control characters are dropped", async () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });

  const namesSessions = await readClaudeSessions(
    JSON.stringify([
      { name: "no folder", startedAt: 1 },
      { cwd: repo, name: "fix\u001B[31m\nthe wrap", startedAt: 1 },
      { cwd: repo, startedAt: 1 },
    ])
  );

  const names = namesSessions.map(({ name }) => name);

  expect(names).toEqual(["fix [31m the wrap", "unnamed session"]);
});

test("a checkout names its waiting session first, then a busy one, then the newest", () => {
  const ordered = sessionsByRoot([
    session("old", 1),
    session("new", 4),
    session("busy", 2, "busy"),
    session("waiting", 3, "waiting"),
  ]).get("/repo");

  expect(ordered?.map(({ name }) => name)).toEqual([
    "waiting",
    "busy",
    "new",
    "old",
  ]);
});

test("the service lists what claude reports, and nothing when it cannot be read", async () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  setClaudeSessions([{ cwd: repo, name: "fix it", startedAt: 1 }]);
  expect(await listNames()).toEqual(["fix it"]);

  setClaudeOutput("error: unknown option '--json'");
  expect(await listNames()).toEqual([]);

  const { PATH } = Bun.env;
  Bun.env.PATH = "/nonexistent";

  try {
    expect(await listNames()).toEqual([]);
  } finally {
    Bun.env.PATH = PATH;
  }
});

test("a stored session names a checkout only when nothing is open there", () => {
  const stored = [
    session("older", 1, undefined, false),
    session("newer", 9, undefined, false),
  ];

  const namesIn = (sessions: ReturnType<typeof session>[]) =>
    sessionsByRoot(sessions)
      .get("/repo")
      ?.map(({ name }) => name);

  expect(namesIn(stored)).toEqual(["newer"]);
  expect(namesIn([...stored, session("open", 2)])).toEqual(["open"]);
});

test("opencode sessions name a checkout for two weeks, and for as long as they run", () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });

  const sessions = parseOpencodeSessions(
    reply([
      opencodeEntry("recent", repo, NOW - 14 * DAY),
      opencodeEntry("old", repo, NOW - 15 * DAY),
      opencodeEntry("old but running", repo, NOW - 15 * DAY),
    ]),
    { now: NOW, running: [["old but running", "busy"]] }
  );

  expect(sessions.map(({ name, open, state }) => [name, open, state])).toEqual([
    ["recent", false, undefined],
    ["old but running", true, "busy"],
  ]);
});

test("a subagent waiting for an answer marks the session that started it", () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });

  const sessions = parseOpencodeSessions(
    reply([
      opencodeEntry("grandchild", repo, NOW, { parentID: "child" }),
      opencodeEntry("child", repo, NOW, { parentID: "parent" }),
      opencodeEntry("parent", repo, NOW),
    ]),
    {
      now: NOW,
      running: [
        ["parent", "busy"],
        ["grandchild", "waiting"],
      ],
    }
  );

  expect(sessions.map(({ name, state }) => [name, state])).toEqual([
    ["parent", "waiting"],
  ]);
});

test("the service reads a running opencode server beside claude", async () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  setClaudeSessions([{ cwd: repo, name: "from claude", startedAt: 1 }]);
  setOpencodeReplies({
    "api get /api/session/active": reply({
      asks: { type: "running" },
      works: { type: "running" },
    }),
    "api get /api/session/asks/form": reply([{ id: "form" }]),
    "api get /api/session/asks/permission": reply([]),
    "api get /api/session/works/form": reply([]),
    "api get /api/session/works/permission": reply([]),
    "api get /api/session?archived=false&limit=500": reply([
      opencodeEntry("asks", repo, 2),
      opencodeEntry("works", repo, 1),
    ]),
    "service status": "http://127.0.0.1:1",
  });

  const sessions = await runtime.runPromise(Sessions.use(({ list }) => list));

  expect(sessions.map(({ name, state }) => [name, state])).toEqual([
    ["from claude", undefined],
    ["asks", "waiting"],
    ["works", "busy"],
  ]);
});

test("a stopped opencode server is never started, and costs claude nothing", async () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  setClaudeSessions([{ cwd: repo, name: "from claude", startedAt: 1 }]);

  expect(await listNames()).toEqual(["from claude"]);
  expect(opencodeCommands()).toEqual(["service status"]);
});

const rootAfter = async (cwd: string, folders: string[]) => {
  setClaudeTranscript("moved", folders);

  const [found] = await readClaudeSessions(
    JSON.stringify([{ cwd, sessionId: "moved", startedAt: 1 }])
  );

  return found?.root;
};

test("a session started in the main checkout belongs to the last worktree it worked in", async () => {
  const repo = createFixtureRepo("stet-sessions-", { "src/a.ts": "a\n" });
  const other = createFixtureRepo("stet-sessions-other-", { "a.ts": "a\n" });
  const first = path.join(repo, ".wt-first");
  const last = path.join(repo, ".wt-last");
  const gone = path.join(repo, ".wt-gone");
  const foreign = path.join(other, ".wt");
  runGit(repo, ["worktree", "add", "-b", "first", first]);
  runGit(repo, ["worktree", "add", "-b", "last", last]);
  runGit(other, ["worktree", "add", "-b", "foreign", foreign]);

  // A step back to the main checkout, another repository, or a removed worktree changes nothing.
  expect(await rootAfter(repo, [repo, first, last, repo, foreign, gone])).toBe(
    last
  );
  expect(await rootAfter(repo, [repo, path.join(repo, "src")])).toBe(repo);
  expect(await rootAfter(first, [first, last])).toBe(first);
});

test("a submodule inside a worktree leaves the session on that worktree", async () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });

  const library = createFixtureRepo("stet-sessions-library-", {
    "b.ts": "b\n",
  });

  const linked = path.join(repo, ".wt");
  runGit(repo, ["worktree", "add", "-b", "side", linked]);
  runGit(linked, [
    "-c",
    "protocol.file.allow=always",
    "submodule",
    "add",
    library,
    "sub",
  ]);

  expect(await rootAfter(repo, [linked, path.join(linked, "sub")])).toBe(
    linked
  );
});

test("a main checkout with its git dir elsewhere still finds the worktree", async () => {
  const source = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  const main = path.join(source, "main");
  const linked = path.join(source, "linked");
  runGit(source, [
    "clone",
    "-q",
    "--separate-git-dir",
    path.join(source, "gd"),
    source,
    main,
  ]);
  runGit(main, ["worktree", "add", "-b", "side", linked]);

  expect(await rootAfter(main, [main, linked, main])).toBe(linked);
});

// The missing reply makes the permission check fail as a real command does.
test.each([
  ["a failed check", {}],
  ["an unreadable reply", { "api get /api/session/s/permission": "not json" }],
])("%s leaves a running opencode session without a state", async (_, check) => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  setOpencodeReplies({
    "api get /api/session/active": reply({ s: { type: "running" } }),
    "api get /api/session/s/form": reply([]),
    "api get /api/session?archived=false&limit=500": reply([
      opencodeEntry("s", repo, 1),
    ]),
    "service status": "http://127.0.0.1:1",
    ...check,
  });

  const sessions = await runtime.runPromise(Sessions.use(({ list }) => list));

  expect(sessions.map(({ name, open, state }) => [name, open, state])).toEqual([
    ["s", true, undefined],
  ]);
});

test("an agent slower than the timeout costs only its own names", async () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  setClaudeSessions([{ cwd: repo, name: "from claude", startedAt: 1 }]);
  holdClaude(true);
  setOpencodeReplies({
    "api get /api/session/active": reply({}),
    "api get /api/session?archived=false&limit=500": reply([
      opencodeEntry("from opencode", repo, Date.now()),
    ]),
    "service status": "http://127.0.0.1:1",
  });

  expect(await listNames()).toEqual(["from opencode"]);
}, 10_000);
