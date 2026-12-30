import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import path from "node:path";

import { runtime } from "@/runtime";
import { readClaudeSessions } from "@/sessions/claude";
import { readCodexSessions } from "@/sessions/codex";
import { sessionsByRepo, sessionsByRoot } from "@/sessions/model";
import { parseOpencodeSessions } from "@/sessions/opencode";
import { Sessions } from "@/sessions/service";

import {
  codexFiles,
  corruptCodexDatabase,
  createFixtureRepo,
  holdClaude,
  opencodeCommands,
  runGit,
  setClaudeOutput,
  setClaudeSessions,
  setClaudeTranscript,
  setCodexThreads,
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

test("codex names come from the sessions its resume list shows", async () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  setCodexThreads([
    { cwd: repo, name: "named", updatedAt: NOW },
    { cwd: repo, name: "", preview: "first message", updatedAt: NOW - DAY },
    { cwd: repo, name: "last day", updatedAt: NOW - 14 * DAY },
    { cwd: repo, name: "too old", updatedAt: NOW - 14 * DAY - 1000 },
    { archived: 1, cwd: repo, name: "archived", updatedAt: NOW },
    { cwd: repo, name: "codex exec", source: "exec", updatedAt: NOW },
    { cwd: repo, name: "agent", source: '{"subagent":{}}', updatedAt: NOW },
    { attachedTo: "parent", cwd: repo, name: "attached", updatedAt: NOW },
    { cwd: repo, preview: "", updatedAt: NOW },
  ]);

  expect(await readCodexSessions(NOW)).toEqual(
    [
      session("named", NOW, undefined, false),
      session("first message", NOW - DAY, undefined, false),
      session("last day", NOW - 14 * DAY, undefined, false),
    ].map((expected) => ({ ...expected, root: repo }))
  );
});

test("a codex session belongs to the last worktree its commands ran in", async () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  const first = path.join(repo, "first tree");
  const last = path.join(repo, "last tree");
  runGit(repo, ["worktree", "add", "-b", "first", first]);
  runGit(repo, ["worktree", "add", "-b", "last", last]);
  setCodexThreads([
    { cwd: repo, name: "moved", ranIn: [first, last, repo], updatedAt: NOW },
    { cwd: repo, name: "stayed", ranIn: [repo], updatedAt: NOW - 1000 },
    { cwd: first, name: "in first", ranIn: [last], updatedAt: NOW - 2000 },
  ]);

  const sessions = await readCodexSessions(NOW);

  expect(sessions.map(({ name, root }) => [name, root])).toEqual([
    ["moved", last],
    ["stayed", repo],
    ["in first", first],
  ]);
});

test.each([true, false])(
  "reading codex sessions adds no file beside its database (running: %p)",
  async (running) => {
    const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
    setCodexThreads([{ cwd: repo, name: "a", updatedAt: NOW }], { running });

    const before = codexFiles();

    expect(await readCodexSessions(NOW)).toHaveLength(1);
    expect(codexFiles()).toEqual(before);
  }
);

test("codex's newest database layout is the one read", async () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  setCodexThreads([{ cwd: repo, name: "stale", updatedAt: NOW }], {
    file: "state_9.sqlite",
  });
  setCodexThreads([{ cwd: repo, name: "current", updatedAt: NOW }], {
    file: "state_10.sqlite",
  });

  const sessions = await readCodexSessions(NOW);

  expect(sessions.map(({ name }) => name)).toEqual(["current"]);
});

test("an unreadable codex database costs only codex's names", async () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  setClaudeSessions([{ cwd: repo, name: "from claude", startedAt: 1 }]);
  setCodexThreads([{ cwd: repo, name: "from codex", updatedAt: Date.now() }]);

  expect(await listNames()).toEqual(["from claude", "from codex"]);

  corruptCodexDatabase();

  expect(await listNames()).toEqual(["from claude"]);
});

test("a folder url that names no local path leaves the earlier worktree", async () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  const linked = path.join(repo, ".wt");
  runGit(repo, ["worktree", "add", "-b", "side", linked]);
  setCodexThreads([
    {
      cwd: repo,
      name: "moved",
      ranIn: [linked, "file://another-host/repo", "file:///a%2Fb"],
      updatedAt: NOW,
    },
  ]);

  const sessions = await readCodexSessions(NOW);

  expect(sessions.map(({ root }) => root)).toEqual([linked]);
});

test("a codex session whose worktree was removed names no other checkout", async () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  const first = path.join(repo, "first");
  const removed = path.join(repo, "removed");
  runGit(repo, ["worktree", "add", "-b", "first", first]);
  setCodexThreads([
    { cwd: repo, name: "done", ranIn: [first, removed, repo], updatedAt: NOW },
  ]);

  expect(await readCodexSessions(NOW)).toEqual([]);
});

test("a session names its worktree however many newer ones started beside it", async () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  const linked = path.join(repo, ".wt");
  runGit(repo, ["worktree", "add", "-b", "side", linked]);
  setCodexThreads([
    { cwd: repo, name: "quiet", ranIn: [linked], updatedAt: NOW - DAY },
    ...Array.from({ length: 60 }, (_, index) => ({
      cwd: repo,
      name: `busy ${index}`,
      updatedAt: NOW,
    })),
  ]);

  const sessions = await readCodexSessions(NOW);

  expect(
    sessions.filter(({ root }) => root === linked).map(({ name }) => name)
  ).toEqual(["quiet"]);
});

test("a codex session whose only worktree was removed names no other checkout", async () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  const linked = path.join(repo, ".wt");
  runGit(repo, ["worktree", "add", "-b", "side", linked]);
  runGit(repo, ["worktree", "remove", linked]);
  setCodexThreads([
    { cwd: repo, name: "done", ranIn: [linked, repo], updatedAt: NOW },
    { cwd: repo, name: "in main", ranIn: [repo], updatedAt: NOW - 1000 },
  ]);

  const sessions = await readCodexSessions(NOW);

  expect(sessions.map(({ name, root }) => [name, root])).toEqual([
    ["in main", repo],
  ]);
});

test("a deleted subfolder leaves a codex session on its worktree", async () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  const linked = path.join(repo, ".wt");
  runGit(repo, ["worktree", "add", "-b", "side", linked]);
  setCodexThreads([
    {
      cwd: repo,
      name: "built",
      ranIn: [linked, path.join(linked, "build/out")],
      updatedAt: NOW,
    },
  ]);

  const sessions = await readCodexSessions(NOW);

  expect(sessions.map(({ root }) => root)).toEqual([linked]);
});

test("a codex session started in a linked worktree stays there", async () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  const linked = path.join(repo, ".wt");
  runGit(repo, ["worktree", "add", "-b", "side", linked]);
  setCodexThreads([
    {
      cwd: linked,
      name: "stays",
      ranIn: [path.join(repo, "gone")],
      updatedAt: NOW,
    },
  ]);

  const sessions = await readCodexSessions(NOW);

  expect(sessions.map(({ root }) => root)).toEqual([linked]);
});

// Bun fixes the home folder at startup, so only a process of its own can have another one. Setting
// `HOME` here instead would read the developer's sessions.
const codexNamesWith = (env: Record<string, string>) =>
  execFileSync(
    process.execPath,
    [
      "-e",
      `const { readCodexSessions } = await import("@/sessions/codex");
       const sessions = await readCodexSessions(${NOW});
       console.log(sessions.map(({ name }) => name).join());`,
    ],
    {
      cwd: path.join(import.meta.dir, ".."),
      encoding: "utf-8",
      env: { ...Bun.env, ...env },
    }
  ).trim();

test("codex's own variables pick the database, then the home folder does", () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  const HOME = createFixtureRepo("stet-codex-", { "a.ts": "a\n" });
  const CODEX_HOME = path.join(HOME, "codex");
  const CODEX_SQLITE_HOME = path.join(HOME, "sqlite");

  for (const [name, home] of [
    ["codex home", CODEX_HOME],
    ["sqlite home", CODEX_SQLITE_HOME],
    ["default", path.join(HOME, ".codex")],
  ] as const) {
    setCodexThreads([{ cwd: repo, name, updatedAt: NOW }], { home });
  }

  expect([
    codexNamesWith({ CODEX_HOME, CODEX_SQLITE_HOME, HOME }),
    codexNamesWith({ CODEX_HOME, CODEX_SQLITE_HOME: "", HOME }),
    codexNamesWith({ CODEX_HOME: "", CODEX_SQLITE_HOME: "", HOME }),
  ]).toEqual(["sqlite home", "codex home", "default"]);
});

const namesByRepo = (
  sessions: readonly (readonly [
    name: string,
    root: string,
    timestamp: number,
    state?: "busy" | "waiting",
  ])[],
  repos: readonly string[]
) =>
  [
    ...sessionsByRepo(
      sessions.map(([name, root, timestamp, state]) => ({
        name,
        open: true,
        root,
        state,
        timestamp,
      })),
      repos
    ),
  ].map(([repo, found]) => [repo, found.map(({ name }) => name)]);

test("a repository's row speaks for the sessions in all its worktrees", () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  const other = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  const unlisted = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  const linked = path.join(repo, ".wt");
  runGit(repo, ["worktree", "add", "-b", "side", linked]);

  expect(
    namesByRepo(
      [
        ["in main", repo, 3],
        ["busy", repo, 2, "busy"],
        ["in linked", linked, 1, "waiting"],
        ["in other", other, 1],
        ["in unlisted", unlisted, 1],
      ],
      [repo, other]
    )
  ).toEqual([
    [repo, ["in linked", "busy", "in main"]],
    [other, ["in other"]],
  ]);
});

test("a worktree with a repository row of its own keeps its sessions there", () => {
  const home = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  const repo = path.join(home, "repo");
  const beside = path.join(home, "repo-side");
  const hidden = path.join(home, ".hidden");
  // Its git dir sits elsewhere, so the main checkout cannot be read off the shared dir's path.
  runGit(home, [
    "clone",
    "-q",
    "--separate-git-dir",
    path.join(home, "gd"),
    home,
    repo,
  ]);
  runGit(repo, ["worktree", "add", "-b", "side", beside]);
  runGit(repo, ["worktree", "add", "-b", "hidden", hidden]);

  expect(
    namesByRepo(
      [
        ["beside", beside, 2],
        ["hidden", hidden, 1],
      ],
      [repo, beside]
    )
  ).toEqual([
    [beside, ["beside"]],
    [repo, ["hidden"]],
  ]);
});

test("without a main checkout, the row around a session's worktree speaks for it", () => {
  const home = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  const bare = path.join(home, "api.git");
  const first = path.join(home, "api");
  const second = path.join(home, "api-next");
  const nested = path.join(second, ".wt");
  const outside = path.join(home, ".outside");
  runGit(home, ["clone", "-q", "--bare", home, bare]);

  for (const [branch, folder] of [
    ["first", first],
    ["second", second],
    ["nested", nested],
    ["outside", outside],
  ] as const) {
    runGit(bare, ["worktree", "add", "-q", "-b", branch, folder]);
  }

  expect(
    namesByRepo(
      [
        ["nested", nested, 2],
        ["outside", outside, 1],
      ],
      [first, second]
    )
  ).toEqual([
    [second, ["nested"]],
    [first, ["outside"]],
  ]);
});

test.each([
  ["a bare repository", ["--bare"], "proj/.git"],
  ["a main checkout", [], "proj"],
])(
  "beside %s, a worktree's row keeps the worktrees inside it",
  (_, flags, target) => {
    const home = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
    const proj = path.join(home, "proj");
    const beside = path.join(home, "proj-next");
    const nested = path.join(beside, ".wt");
    const inProj = path.join(proj, "feature");
    const outside = path.join(home, ".outside");
    runGit(home, ["clone", "-q", ...flags, home, path.join(home, target)]);

    for (const [branch, folder] of [
      ["beside", beside],
      ["nested", nested],
      ["in-proj", inProj],
      ["outside", outside],
    ] as const) {
      runGit(path.join(home, target), [
        "worktree",
        "add",
        "-q",
        "-b",
        branch,
        folder,
      ]);
    }

    expect(
      namesByRepo(
        [
          ["nested", nested, 3],
          ["in proj", inProj, 2],
          ["outside", outside, 1],
        ],
        [beside, proj]
      )
    ).toEqual([
      [beside, ["nested"]],
      [proj, ["in proj", "outside"]],
    ]);
  }
);

test("a symlinked git dir still ties a repository to its worktrees", async () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  const linked = path.join(repo, ".wt");
  renameSync(path.join(repo, ".git"), path.join(repo, "real-git"));
  symlinkSync(path.join(repo, "real-git"), path.join(repo, ".git"));
  runGit(repo, ["worktree", "add", "-b", "side", linked]);

  expect(namesByRepo([["in linked", linked, 1]], [repo])).toEqual([
    [repo, ["in linked"]],
  ]);
  expect(await rootAfter(repo, [linked, repo])).toBe(linked);
});

test("a linked worktree whose own .git is a symlink still belongs to its repository", async () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });
  const linked = path.join(repo, "side");
  runGit(repo, ["worktree", "add", "-b", "side", linked]);
  rmSync(path.join(linked, ".git"));
  symlinkSync(
    path.join(repo, ".git", "worktrees", "side"),
    path.join(linked, ".git")
  );

  // Git reads this layout, so a session can work in it.
  expect(
    execFileSync("git", ["branch", "--show-current"], {
      cwd: linked,
      encoding: "utf-8",
    }).trim()
  ).toBe("side");
  expect(namesByRepo([["in linked", linked, 1]], [repo])).toEqual([
    [repo, ["in linked"]],
  ]);
  expect(await rootAfter(repo, [linked, repo])).toBe(linked);
});

test("a stored session names no repository", () => {
  const repo = createFixtureRepo("stet-sessions-", { "a.ts": "a\n" });

  expect(
    sessionsByRepo(
      [{ ...session("stored", 1, undefined, false), root: repo }],
      [repo]
    )
  ).toEqual(new Map());
});
