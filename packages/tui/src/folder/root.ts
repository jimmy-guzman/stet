import { dlopen, FFIType, read, toArrayBuffer } from "bun:ffi";
import { closeSync, constants, fstatSync, openSync } from "node:fs";
import path from "node:path";

const darwin = process.platform === "darwin";
const launchDirectory = process.cwd();
const libc = darwin ? "/usr/lib/libSystem.B.dylib" : "libc.so.6";

const readdir =
  darwin && process.arch === "x64" ? "readdir$INODE64" : "readdir";

// Node's path-based fs APIs resolve all ancestors again on each open. Keep each
// parent open while walking to prevent a renamed entry from redirecting the read.
const loadNative = () => {
  const { symbols } = dlopen(libc, {
    closedir: { args: ["ptr"], returns: "i32" },
    fdopendir: { args: ["i32"], returns: "ptr" },
    openat: { args: ["i32", "cstring", "i32"], returns: "i32" },
    readlinkat: {
      args: ["i32", "cstring", "ptr", "usize"],
      returns: FFIType.i64_fast,
    },
  });

  const directoryEntry = { args: ["ptr"], returns: "ptr" } as const;

  const nextEntry =
    readdir === "readdir"
      ? dlopen(libc, { readdir: directoryEntry }).symbols.readdir
      : dlopen(libc, { readdir$INODE64: directoryEntry }).symbols
          .readdir$INODE64;

  return { ...symbols, nextEntry };
};

let loaded: ReturnType<typeof loadNative> | undefined;

const native = () => {
  loaded ??= loadNative();

  return loaded;
};

// All release targets are 64-bit. The Linux and Darwin dirent layouts
// place d_type directly before d_name, at byte 18 and byte 20 respectively.
const TYPE_OFFSET = darwin ? 20 : 18;
const RECORD_LENGTH_OFFSET = 16;
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const DT_DIRECTORY = 4;
const DT_REGULAR = 8;
const DT_LINK = 10;
const CLOSE_ON_EXEC = darwin ? 0x01_00_00_00 : 0x8_00_00;

const fileFlags =
  constants.O_RDONLY +
  constants.O_NOFOLLOW +
  constants.O_NONBLOCK +
  CLOSE_ON_EXEC;

const dirFlags = fileFlags + constants.O_DIRECTORY;

const nameBytes = (name: string) => Buffer.from(`${name}\0`);

export const openRoot = (root: string) => {
  native();

  // The kernel keeps the CLI's cwd anchored if the launch directory is renamed.
  return openSync(root === launchDirectory ? "." : root, dirFlags);
};

const openChild = (fd: number, name: string, flags: number) =>
  native().openat(fd, nameBytes(name), flags);

export const openRegular = (fd: number, name: string) =>
  openChild(fd, name, fileFlags);

export const readLink = (fd: number, name: string) => {
  const buffer = Buffer.alloc(4096);

  const size = Number(
    native().readlinkat(fd, nameBytes(name), buffer, buffer.length)
  );

  return size >= 0 && size < buffer.length
    ? buffer.toString("utf-8", 0, size)
    : undefined;
};

const openDirectory = (root: number, relative: string) => {
  const parts = relative === "" ? [] : relative.split("/");
  let directory = openChild(root, ".", dirFlags);

  for (const part of parts) {
    if (directory < 0) {
      return directory;
    }

    const next = openChild(directory, part, dirFlags);
    closeSync(directory);
    directory = next;
  }

  return directory;
};

export const withParent = async <A>(
  root: number,
  relative: string,
  readEntry: (fd: number, name: string) => Promise<A>
) => {
  if (
    relative
      .split("/")
      .some(
        (part) =>
          part === "" || part === "." || part === ".." || part.includes("\0")
      )
  ) {
    return null;
  }

  const parent = path.posix.dirname(relative);
  const name = path.posix.basename(relative);
  const directory = openDirectory(root, parent === "." ? "" : parent);

  if (directory < 0) {
    return null;
  }

  try {
    return await readEntry(directory, name);
  } finally {
    closeSync(directory);
  }
};

// Network filesystems may leave the directory-entry type unknown.
const entryType = (fd: number, name: string, type: number) => {
  if (type !== 0) {
    return type;
  }

  const directory = openChild(fd, name, dirFlags);

  if (directory >= 0) {
    closeSync(directory);

    return DT_DIRECTORY;
  }

  if (readLink(fd, name) !== undefined) {
    return DT_LINK;
  }

  const file = openRegular(fd, name);

  if (file < 0) {
    return 0;
  }

  try {
    return fstatSync(file).isFile() ? DT_REGULAR : 0;
  } finally {
    closeSync(file);
  }
};

export const entriesIn = function* entriesIn(root: number, relative: string) {
  const fd = openDirectory(root, relative);

  if (fd < 0) {
    return;
  }

  const { closedir, fdopendir, nextEntry } = native();
  const directory = fdopendir(fd);

  if (directory === null) {
    closeSync(fd);

    return;
  }

  try {
    for (
      let entry = nextEntry(directory);
      entry !== null;
      entry = nextEntry(directory)
    ) {
      const nameOffset = TYPE_OFFSET + 1;
      const size = read.u16(entry, RECORD_LENGTH_OFFSET) - nameOffset;
      const bytes = new Uint8Array(toArrayBuffer(entry, nameOffset, size));
      const name = decoder.decode(bytes.subarray(0, bytes.indexOf(0)));

      if (name === "." || name === ".." || name === ".git") {
        continue;
      }

      const type = entryType(fd, name, read.u8(entry, TYPE_OFFSET));

      if (type === DT_DIRECTORY || type === DT_REGULAR || type === DT_LINK) {
        yield {
          fd,
          name,
          directory: type === DT_DIRECTORY,
          symlink: type === DT_LINK,
        };
      }
    }
  } finally {
    closedir(directory);
  }
};

export const fileRevision = (fd: number, name: string, symlink: boolean) => {
  if (symlink) {
    return readLink(fd, name) ?? "";
  }

  const file = openRegular(fd, name);

  if (file < 0) {
    return "";
  }

  try {
    const stat = fstatSync(file, { bigint: true });

    return stat.isFile()
      ? `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
      : "";
  } finally {
    closeSync(file);
  }
};
