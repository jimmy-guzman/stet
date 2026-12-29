import { describe, expect, test } from "bun:test";

import {
  activityOnArrival,
  directoryRecency,
  emptyActivityLog,
  lastChangedAt,
  latestActivity,
  recencyFraction,
  recordActivity,
  RECENT_MS,
} from "@/git/activity";

describe("recordActivity", () => {
  test("returns the same log when nothing changed", () => {
    expect(recordActivity(emptyActivityLog, [], 1000)).toBe(emptyActivityLog);
  });

  test("appends events with the injected clock", () => {
    const log = recordActivity(
      emptyActivityLog,
      [{ kind: "changed", path: "a.ts" }],
      1000
    );

    expect(log.events).toEqual([{ at: 1000, kind: "changed", path: "a.ts" }]);
  });

  test("caps the log at the most recent events", () => {
    let log = emptyActivityLog;

    for (let index = 0; index < 1200; index += 1) {
      log = recordActivity(
        log,
        [{ kind: "changed", path: `f${index}.ts` }],
        index
      );
    }

    expect(log.events.length).toBe(1000);
    expect(log.events[0]?.path).toBe("f200.ts");
  });
});

describe("derived views", () => {
  test("lastChangedAt keeps the latest timestamp per path", () => {
    let log = recordActivity(
      emptyActivityLog,
      [{ kind: "appeared", path: "a.ts" }],
      1000
    );

    log = recordActivity(
      log,
      [
        { kind: "changed", path: "a.ts" },
        { kind: "changed", path: "b.ts" },
      ],
      2000
    );

    expect(lastChangedAt(log).get("a.ts")).toBe(2000);
    expect(lastChangedAt(log).get("b.ts")).toBe(2000);
  });

  test("latestActivity returns the newest event", () => {
    let log = recordActivity(
      emptyActivityLog,
      [{ kind: "changed", path: "a.ts" }],
      1000
    );

    log = recordActivity(log, [{ kind: "removed", path: "b.ts" }], 2000);

    expect(latestActivity(log)).toEqual({
      at: 2000,
      kind: "removed",
      path: "b.ts",
    });
  });
});

describe("directoryRecency", () => {
  test("keeps the max descendant timestamp for every ancestor", () => {
    const byDirectory = directoryRecency(
      new Map([
        ["src/git/a.ts", 1000],
        ["src/git/b.ts", 3000],
        ["src/c.ts", 2000],
      ])
    );

    expect(byDirectory.get("src/git")).toBe(3000);
    expect(byDirectory.get("src")).toBe(3000);
  });

  test("root-level files produce no directory entries", () => {
    expect(directoryRecency(new Map([["a.ts", 1000]])).size).toBe(0);
  });

  test("an unrelated directory has no key", () => {
    const byDirectory = directoryRecency(new Map([["src/a.ts", 1000]]));
    expect(byDirectory.has("test")).toBe(false);
  });
});

describe("recencyFraction", () => {
  test("runs 0 at the change to just under 1, then undefined once aged out", () => {
    expect(recencyFraction(1000, 1000)).toBe(0);
    expect(recencyFraction(1000, 1000 + RECENT_MS / 2)).toBeCloseTo(0.5);
    expect(recencyFraction(1000, 1000 + RECENT_MS - 1)).toBeCloseTo(
      (RECENT_MS - 1) / RECENT_MS
    );
    expect(recencyFraction(1000, 1000 + RECENT_MS)).toBeUndefined();
    expect(recencyFraction(undefined, 1000)).toBeUndefined();
  });
});

describe("activityOnArrival", () => {
  test("orders uncommitted files by mtime and caps future ones", () => {
    const log = activityOnArrival(
      [
        { mtimeMs: 9000, path: "a-latest.ts", uncommitted: true },
        { mtimeMs: 6000, path: "future.ts", uncommitted: true },
        { mtimeMs: 0, path: "deleted.ts", uncommitted: true },
        { mtimeMs: 4000, path: "committed.ts", uncommitted: false },
        { mtimeMs: 4000, path: "nested/", uncommitted: true },
        { mtimeMs: 1000, path: "old.ts", uncommitted: true },
      ],
      5000
    );

    expect(log.events).toEqual([
      { at: 1000, kind: "changed", path: "old.ts" },
      { at: 5000, kind: "changed", path: "future.ts" },
      { at: 5000, kind: "changed", path: "a-latest.ts" },
    ]);
  });
});
