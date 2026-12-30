import { existsSync, realpathSync } from "node:fs";
import nodePath from "node:path";

import { Option } from "effect";

import { gitDirOf, isLinkedGitDir } from "@/git/worktree";

import { checkoutOf } from "./model";

// Transcripts grow to many megabytes, and only the latest folders matter.
const TRANSCRIPT_TAIL_BYTES = 4_000_000;

interface Transcript {
  /** The transcript's path. Called only when the session could have worked in a linked worktree. */
  find: () => string | undefined;
  /** The `cwd` one line records, as written there: a path or a `file:` URL. */
  folderIn: (line: string) => Option.Option<string>;
  /** Whether the session may be closed, so that a folder that is gone ends its work. */
  stored: boolean;
}

// None for a URL that names no local path, such as one on another host.
const pathOf = (recorded: string) =>
  recorded.startsWith("file:")
    ? Option.getOrUndefined(Option.liftThrowable(Bun.fileURLToPath)(recorded))
    : recorded;

const nearestFolder = (folder: string): string =>
  existsSync(folder) ? folder : nearestFolder(nodePath.dirname(folder));

const lastWorktree = async (
  mainGitDir: string,
  { find, folderIn, stored }: Transcript
) => {
  const linkedGitDirs = nodePath.join(mainGitDir, "worktrees");

  // Git deletes this folder with the last linked worktree, so without it an open session is in the
  // Main checkout, but a stored one may have worked in a worktree that is gone.
  const transcript = stored || existsSync(linkedGitDirs) ? find() : undefined;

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

    return Option.toArray(folderIn(line)).flatMap((recorded) => {
      const folder = pathOf(recorded);

      // A deleted subfolder still belongs to the worktree around it.
      const checkout =
        folder === undefined ? undefined : checkoutOf(nearestFolder(folder));

      const gitDir = checkout === undefined ? undefined : gitDirOf(checkout);

      // Its direct child: a submodule's git dir sits deeper, inside its worktree's.
      if (
        checkout !== undefined &&
        gitDir !== undefined &&
        nodePath.dirname(gitDir) === linkedGitDirs
      ) {
        return [checkout];
      }

      // Most likely a removed worktree. An earlier folder would name a row the session's work is
      // Not in, so the answer is the folder that is gone, which belongs to no checkout.
      if (stored && folder !== undefined && !existsSync(folder)) {
        return [folder];
      }

      ruledOut.push(`"cwd":${JSON.stringify(recorded)}`);

      return [];
    });
  };

  // The iterator stops at the first match.
  return tail.split("\n").toReversed().values().flatMap(worktreeIn).next()
    .value;
};

/**
 * The folder a session works in. An agent reports the folder a session started in, and a session
 * started in the main checkout often makes a worktree and works there, so the reported folder alone
 * names the wrong row: the last linked worktree in its transcript names the right one. A transcript's format is
 * internal to its agent, so this reads one field of it, and without that field the reported folder
 * stands.
 */
export const workFolder = async (cwd: string, transcript: Transcript) => {
  const reported = checkoutOf(cwd);
  const gitDir = reported === undefined ? undefined : gitDirOf(reported);

  // A session started in a linked worktree stays there.
  if (gitDir === undefined || isLinkedGitDir(gitDir)) {
    return cwd;
  }

  try {
    // Linked worktrees name the real git dir, which a main checkout's `.git` may only link to.
    return (await lastWorktree(realpathSync(gitDir), transcript)) ?? cwd;
  } catch {
    return cwd;
  }
};
