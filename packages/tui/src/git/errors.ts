import { Data } from "effect";

import type { RepoFailure } from "./repo";

export class GitError extends Data.TaggedError("GitError")<{
  readonly message: string;
  readonly repoFailure?: RepoFailure;
}> {}
