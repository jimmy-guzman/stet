/**
 * Zed-format themes for docs code blocks, so highlighted code reads identically to the TUI: both
 * highlight with `@pierre/highlights`. The token hexes are copied from `stetDark`/`stetLight` in
 * `packages/tui/src/theme/builtins.ts`, and which token colors which scope from `paletteTheme` in
 * `packages/tui/src/theme/palette.ts`. Keep in sync with those files; this is a deliberate
 * duplication so the docs build never reaches outside `docs/`.
 */
interface Tokens {
  bg: string;
  fg: string;
  comment: string;
  function: string;
  keyword: string;
  keywordControl: string;
  keywordImport: string;
  member: string;
  number: string;
  operator: string;
  punctuation: string;
  string: string;
  tag: string;
  type: string;
}

const buildTheme = (name: string, appearance: "dark" | "light", t: Tokens) => ({
  appearance,
  name,
  style: {
    "editor.background": t.bg,
    "editor.foreground": t.fg,
    syntax: {
      attribute: t.type,
      boolean: t.number,
      comment: t.comment,
      constant: t.number,
      constructor: t.type,
      emphasis: { color: t.fg, font_style: "italic" as const },
      "emphasis.strong": { color: t.fg, font_weight: 700 },
      function: t.function,
      keyword: t.keyword,
      "keyword.control": t.keywordControl,
      "keyword.import": t.keywordImport,
      "keyword.operator": t.operator,
      label: t.member,
      link_uri: t.function,
      namespace: t.member,
      number: t.number,
      operator: t.operator,
      property: t.member,
      punctuation: t.punctuation,
      string: t.string,
      "string.escape": t.operator,
      "string.regex": t.operator,
      tag: t.tag,
      "text.literal": t.string,
      title: t.keyword,
      type: t.type,
      variable: t.fg,
    },
  },
});

export const stetDark = buildTheme("stet-dark", "dark", {
  bg: "#191b1d",
  fg: "#e9ebee",
  comment: "#707274",
  function: "#71c1f7",
  keyword: "#ffa7d9",
  keywordControl: "#eeae7b",
  keywordImport: "#c79ef7",
  member: "#7aacf6",
  number: "#e7d398",
  operator: "#78d0e5",
  punctuation: "#7e8083",
  string: "#91d39f",
  tag: "#b4b9eb",
  type: "#77ddca",
});

export const stetLight = buildTheme("stet-light", "light", {
  bg: "#f7f8fa",
  fg: "#2a2e33",
  comment: "#7e8083",
  function: "#006aa5",
  keyword: "#ab3276",
  keywordControl: "#a36328",
  keywordImport: "#7d4dad",
  member: "#2a61b1",
  number: "#90782a",
  operator: "#007890",
  punctuation: "#5c5e60",
  string: "#287c42",
  tag: "#5e61a1",
  type: "#007565",
});
