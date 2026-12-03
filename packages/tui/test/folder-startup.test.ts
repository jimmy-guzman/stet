import { expect, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { runGit } from "./helpers";

const main = path.resolve(import.meta.dir, "../src/main.tsx");
const preload = Bun.resolveSync("@opentui/solid/preload", import.meta.dir);

const launch = async (
  cwd: string,
  env: Record<string, string | undefined>,
  args: string[],
  live?: { ready: string; dwell?: number; act?: () => Promise<void> }
) => {
  const child = Bun.spawn(
    [process.execPath, "--preload", preload, main, "--no-icons", ...args],
    {
      cwd,
      env,
      timeout: 20_000,
      killSignal: "SIGKILL",
      stdout: "pipe",
      stderr: "pipe",
    }
  );

  try {
    const stderr = new Response(child.stderr).text();
    const ready = Promise.withResolvers<"ready">();

    const readOutput = async () => {
      const decoder = new TextDecoder();
      let out = "";

      for await (const chunk of child.stdout) {
        out += decoder.decode(chunk, { stream: true });

        if (live !== undefined && out.includes(live.ready)) {
          ready.resolve("ready");
        }
      }

      return out + decoder.decode();
    };

    const stdout = readOutput();

    if (live !== undefined) {
      const readiness = await Promise.race([
        ready.promise,
        child.exited,
        Bun.sleep(10_000),
      ]);

      if (readiness !== "ready") {
        if (readiness === undefined) {
          child.kill("SIGKILL");
        }

        const detail =
          readiness === undefined
            ? "reached the startup deadline"
            : `exited with ${readiness}`;

        throw new Error(
          `stet ${detail} before rendering "${live.ready}" with PATH=${env.PATH}\n${await stderr}`
        );
      }

      if (live.dwell !== undefined) {
        const exit = await Promise.race([child.exited, Bun.sleep(live.dwell)]);

        if (exit !== undefined) {
          throw new Error(
            `stet exited with ${exit} during the observation window`
          );
        }
      }

      // `act` makes stet exit on its own, so the run ends when stet does rather than on a signal.
      if (live.act === undefined) {
        child.kill("SIGTERM");
      } else {
        await live.act();
      }
    }

    const [code, out, err] = await Promise.all([child.exited, stdout, stderr]);

    return { code, err, out };
  } finally {
    child.kill("SIGKILL");
  }
};

const expectStartupError = async (
  cwd: string,
  env: Record<string, string | undefined>,
  args: string[],
  message: string
) => {
  const result = await launch(cwd, env, args);

  expect(result.code).toBe(1);
  expect(result.err).toContain(message);
  expect(result.out).not.toContain("\u001B[?1049h");
};

test("CLI opens plain folders quietly and reports explicitly requested Git errors", async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), "stet-folder-cli-"));

  try {
    const plain = path.join(scratch, "plain");
    const checkout = path.join(scratch, "checkout");
    const bare = path.join(scratch, "bare");
    const bin = path.join(scratch, "bin");
    const config = path.join(scratch, "stet");
    const trace = path.join(scratch, "trace");

    await Promise.all(
      [plain, checkout, bare, bin, config].map(async (dir) => {
        await mkdir(dir);
      })
    );
    await writeFile(path.join(plain, "notes.txt"), "folder contents");
    await writeFile(
      path.join(config, "config.json"),
      '{"update":{"check":false}}'
    );
    await writeFile(
      path.join(bin, "git"),
      '#!/bin/sh\nprintf "%s\\n" "$*" >> "$STET_TEST_TRACE"\nexec "$STET_TEST_GIT" "$@"\n',
      { mode: 0o755 }
    );
    runGit(checkout, ["init"]);
    runGit(bare, ["init", "--bare"]);

    const env = {
      ...Bun.env,
      TERM: "xterm-256color",
      NO_COLOR: "1",
      XDG_CONFIG_HOME: scratch,
    };

    const noGit = { ...env, PATH: plain };

    const probe = {
      ...env,
      PATH: bin,
      STET_TEST_TRACE: trace,
      STET_TEST_GIT: Bun.which("git") ?? "",
    };

    // Run the subprocesses in sequence so they do not compete to load the CLI
    // from source on CI runners.
    const folder = await launch(plain, probe, [], {
      ready: "notes.txt",
      dwell: 5200,
    });

    const missing = await launch(plain, noGit, [], {
      ready: "notes.txt",
      dwell: 200,
    });

    for (const opened of [folder, missing]) {
      expect(opened.out).toContain("plain");
      expect(opened.out).toContain("notes.txt");
      expect(opened.out).not.toContain("Folder mode");
      expect(opened.out).not.toContain("Git is unavailable");
      expect(opened.err).toBe("");
    }

    const invocations = await readFile(trace, "utf-8");

    expect(invocations.trim().split("\n")).toEqual([
      "rev-parse --path-format=absolute --show-toplevel --git-dir --git-common-dir --show-object-format",
      "rev-parse --is-bare-repository",
    ]);

    await writeFile(
      path.join(bin, "git"),
      '#!/bin/sh\nprintf "fatal: detected dubious ownership\\n" >&2\nexit 128\n'
    );

    await expectStartupError(plain, env, ["HEAD"], "not a git repository");
    await expectStartupError(plain, env, ["--staged"], "not a git repository");
    await expectStartupError(
      plain,
      env,
      ["--unstaged"],
      "not a git repository"
    );
    await expectStartupError(plain, noGit, ["HEAD"], "git is not installed");
    await expectStartupError(bare, env, [], "no git working tree");
    await expectStartupError(
      path.join(checkout, ".git"),
      env,
      [],
      "no git working tree"
    );
    await expectStartupError(
      plain,
      probe,
      [],
      "fatal: detected dubious ownership"
    );
  } finally {
    await rm(scratch, { force: true, recursive: true });
  }
}, 60_000);

test("CLI opens a directory of repositories in the one most recently worked in", async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), "stet-home-cli-"));

  try {
    const home = path.join(scratch, "home");
    const older = path.join(home, "older-repo");
    const newer = path.join(home, "newer-repo");

    await Promise.all(
      [older, newer, path.join(scratch, "stet")].map(async (dir) => {
        await mkdir(dir, { recursive: true });
      })
    );
    await writeFile(path.join(older, "older.txt"), "older\n");
    await writeFile(path.join(newer, "newer.txt"), "newer\n");
    await writeFile(
      path.join(scratch, "stet", "config.json"),
      '{"update":{"check":false}}'
    );

    for (const repo of [older, newer]) {
      runGit(repo, ["init"]);
      runGit(repo, ["add", "."]);
      runGit(repo, ["commit", "-m", "init"]);
    }

    const past = new Date(Date.now() - 60_000);
    await utimes(path.join(older, ".git", "logs", "HEAD"), past, past);

    const opened = await launch(
      home,
      {
        ...Bun.env,
        TERM: "xterm-256color",
        NO_COLOR: "1",
        XDG_CONFIG_HOME: scratch,
      },
      [],
      { ready: "newer.txt" }
    );

    expect(opened.out).toContain("newer-repo");
    expect(opened.out).not.toContain("older.txt");
    expect(opened.err).toBe("");
  } finally {
    await rm(scratch, { force: true, recursive: true });
  }
}, 30_000);

test("CLI exits naming the repository it could not open after the current one is deleted", async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), "stet-recover-cli-"));

  try {
    const home = path.join(scratch, "home");
    const current = path.join(home, "current-repo");
    const broken = path.join(home, "broken-repo");

    await Promise.all(
      [current, broken, path.join(scratch, "stet")].map(async (dir) => {
        await mkdir(dir, { recursive: true });
      })
    );
    await writeFile(path.join(current, "current.txt"), "current\n");
    runGit(current, ["init"]);
    runGit(current, ["add", "."]);
    runGit(current, ["commit", "-m", "init"]);
    // A git dir with no HEAD: discovery offers it, and git refuses to open it.
    runGit(broken, ["init"]);
    await rm(path.join(broken, ".git", "HEAD"));
    await writeFile(
      path.join(scratch, "stet", "config.json"),
      JSON.stringify({ repos: { roots: [home] }, update: { check: false } })
    );

    const exited = await launch(
      current,
      {
        ...Bun.env,
        TERM: "xterm-256color",
        NO_COLOR: "1",
        XDG_CONFIG_HOME: scratch,
      },
      [],
      {
        act: async () => {
          await rm(current, { force: true, recursive: true });
        },
        ready: "current.txt",
      }
    );

    expect(exited.code).toBe(0);
    expect(exited.out).toContain(
      "stet: repository deleted, couldn't open broken-repo"
    );
  } finally {
    await rm(scratch, { force: true, recursive: true });
  }
}, 40_000);

test("CLI opens a folder in folder mode when its only child repository cannot be opened", async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), "stet-dangling-cli-"));

  try {
    const home = path.join(scratch, "home");
    const refused = path.join(home, "refused-repo");

    await Promise.all(
      [refused, path.join(scratch, "stet")].map(async (dir) => {
        await mkdir(dir, { recursive: true });
      })
    );
    // A git dir with no HEAD: discovery offers it, so the launch tries it, and git refuses it.
    runGit(refused, ["init"]);
    await rm(path.join(refused, ".git", "HEAD"));
    await writeFile(path.join(home, "notes.txt"), "notes\n");
    await writeFile(
      path.join(scratch, "stet", "config.json"),
      '{"update":{"check":false}}'
    );

    const opened = await launch(
      home,
      {
        ...Bun.env,
        TERM: "xterm-256color",
        NO_COLOR: "1",
        XDG_CONFIG_HOME: scratch,
      },
      [],
      { ready: "notes.txt" }
    );

    expect(opened.out).toContain("notes.txt");
    expect(opened.err).toBe("");
  } finally {
    await rm(scratch, { force: true, recursive: true });
  }
}, 30_000);
