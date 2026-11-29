import { Data } from "effect";

export class FolderReadError extends Data.TaggedError("FolderReadError")<{
  readonly root: string;
}> {}
