import { expect, test } from "bun:test";

import { getBuiltInSpriteSheet } from "@pierre/trees";

import { builtinIcons } from "@/file-support/builtins";
import { terminalIcons } from "@/file-support/icon-resolver";

// Trees adds tokens in minor releases (1.3.0 added sixteen); an unmapped one silently draws `file`.
test("every icon token Trees can return reaches a catalog glyph", () => {
  const tokens = getBuiltInSpriteSheet("complete")
    .matchAll(/id="file-tree-builtin-(?<token>[a-z0-9-]+)"/gu)
    .map((match) => match.groups?.token ?? "")
    .filter((token) => token !== "default" && token !== "file-symlink")
    .toArray();

  expect(tokens.length).toBeGreaterThan(0);
  expect(
    tokens.filter(
      (token) => !builtinIcons.has(terminalIcons.get(token) ?? token)
    )
  ).toEqual([]);
});
