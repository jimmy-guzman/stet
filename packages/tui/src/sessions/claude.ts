import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import nodePath from "node:path";

import { Option, Schema } from "effect";

import { describeSession } from "./model";
import { workFolder } from "./transcript";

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

const folderIn = (line: string) =>
  Option.map(decodeFolder(line), ({ cwd }) => cwd);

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

/** Sessions from `claude agents --json`. An entry stet cannot read costs only itself. */
export const readClaudeSessions = async (output: string) => {
  const sessions = await Promise.all(
    Option.getOrElse(decodeEntries(output), () => [])
      .flatMap((raw) => Option.toArray(decodeEntry(raw)))
      .map(async ({ cwd, name, sessionId, startedAt, status }) =>
        describeSession({
          cwd: await workFolder(cwd, {
            find: () =>
              sessionId === undefined ? undefined : transcriptOf(sessionId),
            folderIn,
            stored: false,
          }),
          name,
          open: true,
          state: status === "busy" || status === "waiting" ? status : undefined,
          timestamp: startedAt,
        })
      )
  );

  return sessions.flat();
};
