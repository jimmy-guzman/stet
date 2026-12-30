import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import nodePath from "node:path";

import { Option, Schema } from "effect";

import { gitDirOf } from "@/git/worktree";

import { checkoutOf, describeSession } from "./model";

// Transcripts grow to many megabytes, and only the latest folders matter.
const TRANSCRIPT_TAIL_BYTES = 4_000_000;

const decodeEntries = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.Json))
);

const decodeEntry = Schema.decodeUnknownOption(
  Schema.Struct({
    cwd: Schema.String,
    name: Schema.optionalKey(Schema.String),
    sessionId: Schema.optionalKey(Schema.String),
    startedAt: Schema.Finite,
    status: Schema.optionalKey(Schema.String),
  })
);

const decodeFolder = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ cwd: Schema.String }))
);

const transcriptOf = (sessionId: string) => {
  const projects = nodePath.join(
    Bun.env.CLAUDE_CONFIG_DIR ?? nodePath.join(homedir(), ".claude"),
    "projects"
  );

  return existsSync(projects)
    ? readdirSync(projects)
        .values()
        .map((project) =>
          nodePath.join(projects, project, `${sessionId}.jsonl`)
        )
        .find((file) => existsSync(file))
    : undefined;
};

/**
 * The linked worktree a session last worked in, of the main checkout with this git dir. Claude
 * reports the folder a session started in, and a session started in the main checkout often makes a
 * worktree and works there, so the reported folder alone names the wrong row. The transcript's
 * format is internal to Claude Code: this reads one field of it, and without that field the reported
 * folder stands.
 */
const lastWorktree = async (sessionId: string, mainGitDir: string) => {
  const linkedGitDirs = nodePath.join(mainGitDir, "worktrees");

  const transcript = existsSync(linkedGitDirs)
    ? transcriptOf(sessionId)
    : undefined;

  const tail =
    transcript === undefined
      ? ""
      : await Bun.file(transcript).slice(-TRANSCRIPT_TAIL_BYTES).text();

  // Decoding every line of a long transcript holds up the first keys typed in the picker, and
  // Nearly every line repeats a folder already ruled out, so those are skipped as text.
  const ruledOut: string[] = [];

  const worktreeIn = (line: string) => {
    if (
      !line.includes('"cwd":') ||
      ruledOut.some((field) => line.includes(field))
    ) {
      return [];
    }

    return Option.toArray(decodeFolder(line)).flatMap(({ cwd }) => {
      const checkout = checkoutOf(cwd);
      const gitDir = checkout === undefined ? undefined : gitDirOf(checkout);

      // Its direct child: a submodule's git dir sits deeper, inside its worktree's.
      if (
        checkout !== undefined &&
        gitDir !== undefined &&
        nodePath.dirname(gitDir) === linkedGitDirs
      ) {
        return [checkout];
      }

      ruledOut.push(`"cwd":${JSON.stringify(cwd)}`);

      return [];
    });
  };

  // The iterator stops at the first match.
  return tail.split("\n").toReversed().values().flatMap(worktreeIn).next()
    .value;
};

const workFolder = async (cwd: string, sessionId: string | undefined) => {
  const reported = checkoutOf(cwd);
  const gitDir = reported === undefined ? undefined : gitDirOf(reported);

  if (sessionId === undefined || gitDir === undefined) {
    return cwd;
  }

  try {
    // A linked worktree's git dir holds no worktrees, so a session started in one stays there.
    return (await lastWorktree(sessionId, gitDir)) ?? cwd;
  } catch {
    return cwd;
  }
};

/** Sessions from `claude agents --json`. An entry stet cannot read costs only itself. */
export const readClaudeSessions = async (output: string) => {
  const sessions = await Promise.all(
    Option.getOrElse(decodeEntries(output), () => [])
      .flatMap((raw) => Option.toArray(decodeEntry(raw)))
      .map(async ({ cwd, name, sessionId, startedAt, status }) =>
        describeSession({
          cwd: await workFolder(cwd, sessionId),
          name,
          open: true,
          state: status === "busy" || status === "waiting" ? status : undefined,
          timestamp: startedAt,
        })
      )
  );

  return sessions.flat();
};
