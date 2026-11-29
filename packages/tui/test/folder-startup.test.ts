import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { runGit } from "./helpers";

const main = path.resolve(import.meta.dir, "../src/main.tsx");
const preload = Bun.resolveSync("@opentui/solid/preload", import.meta.dir);

const launch = async (
  cwd: string,
  env: Record<string, string | undefined>,
  args: string[],
  live?: { ready: string; dwell?: number }
) => {
  const child = Bun.spawn(
    [process.execPath, "--preload", preload, main, "--no-icons", ...args],
    {
      cwd,
      env,
      timeout: 12_000,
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
        Bun.sleep(5000),
      ]);

      if (readiness !== "ready") {
        throw new Error(
          `stet did not render "${live.ready}" before the startup deadline`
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

      child.kill("SIGTERM");
    }

    const [code, out, err] = await Promise.all([child.exited, stdout, stderr]);

    return { code, err, out };
  } finally {
    child.kill("SIGKILL");
  }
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

    const [
      folder,
      missing,
      explicitRef,
      staged,
      unstaged,
      missingRef,
      bareResult,
      dotGit,
    ] = await Promise.all([
      launch(plain, probe, [], { ready: "notes.txt", dwell: 5200 }),
      launch(plain, noGit, [], { ready: "notes.txt", dwell: 200 }),
      launch(plain, env, ["HEAD"]),
      launch(plain, env, ["--staged"]),
      launch(plain, env, ["--unstaged"]),
      launch(plain, noGit, ["HEAD"]),
      launch(bare, env, []),
      launch(path.join(checkout, ".git"), env, []),
    ]);

    for (const opened of [folder, missing]) {
      expect(opened.out).toContain("plain");
      expect(opened.out).toContain("notes.txt");
      expect(opened.out).not.toContain("Folder mode");
      expect(opened.out).not.toContain("Git is unavailable");
      expect(opened.err).toBe("");
    }

    const invocations = await readFile(trace, "utf-8");

    expect(invocations.trim().split("\n")).toEqual([
      "rev-parse --path-format=absolute --show-toplevel --git-common-dir --show-object-format",
      "rev-parse --is-bare-repository",
    ]);

    for (const failure of [explicitRef, staged, unstaged]) {
      expect(failure.err).toContain("not a git repository");
    }

    expect(missingRef.err).toContain("git is not installed");
    expect(bareResult.err).toContain("no git working tree");
    expect(dotGit.err).toContain("no git working tree");

    await writeFile(
      path.join(bin, "git"),
      '#!/bin/sh\nprintf "fatal: detected dubious ownership\\n" >&2\nexit 128\n'
    );
    const unexpected = await launch(plain, probe, []);

    expect(unexpected.err).toContain("fatal: detected dubious ownership");

    for (const failure of [
      explicitRef,
      staged,
      unstaged,
      missingRef,
      bareResult,
      dotGit,
      unexpected,
    ]) {
      expect(failure.code).toBe(1);
      expect(failure.out).not.toContain("\u001B[?1049h");
    }
  } finally {
    await rm(scratch, { force: true, recursive: true });
  }
}, 25_000);
