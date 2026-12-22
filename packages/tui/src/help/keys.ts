import type { KeyActionId } from "@/keys/actions";
import { comboTextsFor } from "@/keys/registry";

/**
 * The one keybindings registry for display: the source of truth for the in-app `?` overlay
 * (`HelpDialog`), `--help` (`keyBindingsHelp` in `src/cli.ts`), and, via `script/gen-docs-keys.ts`,
 * the docs keybindings reference. Rows reference action ids from `src/keys/actions.ts` and render
 * their _current_ combos, so a config rebind shows up in `?` and `--help` (the generated docs carry
 * the defaults). A row whose every action is unbound disappears rather than advertising a dead key.
 * Overlay-internal keys (picker navigation, the quit confirm) are documented by each overlay's own
 * hint row, not here.
 */
const KEY_HELP_GROUPS: {
  entries: {
    actions: readonly [KeyActionId, ...KeyActionId[]];
    description: string;
  }[];
  heading: string;
}[] = [
  {
    entries: [
      {
        actions: ["focus-down", "focus-up", "cursor-down", "cursor-up"],
        description: "move in the tree or viewer",
      },
      {
        actions: ["collapse"],
        description: "collapse an open folder or focus its parent",
      },
      {
        actions: ["expand"],
        description: "expand a closed folder or focus the next item",
      },
      {
        actions: ["scroll-left", "scroll-right"],
        description: "scroll long lines in the viewer",
      },
      {
        actions: ["switch-pane"],
        description:
          "switch panes. In search, Tab cycles query, filter (Git only), and results",
      },
      { actions: ["open"], description: "open a file or toggle a folder" },
      {
        actions: ["first-item", "last-item"],
        description: "jump to first / last tree item",
      },
      {
        actions: ["go-to-file"],
        description: "go to file: fuzzy-search files in the tree",
      },
      {
        actions: ["latest-file"],
        description: "jump to the most recently changed file",
      },
    ],
    heading: "navigation",
  },
  {
    entries: [
      {
        actions: ["find"],
        description: "find in the viewer; n/N cycle matches, esc clears",
      },
      {
        actions: ["search"],
        description: "search file contents",
      },
      {
        actions: ["toggle-view"],
        description: "toggle diff ↔ full file view for a changed file",
      },
      {
        actions: ["toggle-preview"],
        description: "toggle source ↔ preview for a Markdown file",
      },
      {
        actions: ["fold"],
        description: "fold / unfold the region at the caret",
      },
      {
        actions: ["toggle-wrap"],
        description: "toggle long-line wrap in the viewer",
      },
      {
        actions: ["load-full"],
        description: "load full content when truncated",
      },
      {
        actions: ["half-page-down", "half-page-up"],
        description: "half-page cursor movement in the viewer",
      },
      {
        actions: ["first-line", "last-line"],
        description: "jump to first / last line",
      },
      {
        actions: ["back", "forward"],
        description: "back / forward through viewer history",
      },
      {
        actions: ["copy-reference"],
        description:
          "copy a reference: the path, or path:line in the viewer and results",
      },
      {
        actions: ["copy-text"],
        description: "copy the selected text, or the whole file",
      },
      {
        actions: ["select-up", "select-down"],
        description:
          "select lines or extend a selection; a drag selects and copies",
      },
      {
        actions: ["select-left", "select-right"],
        description: "extend a selection by one character",
      },
    ],
    heading: "viewer",
  },
  {
    entries: [
      {
        actions: ["scope"],
        description: "scope picker: kinds, or drill into recent commits",
      },
      {
        actions: ["theme"],
        description: "theme switcher: filter, live-preview, apply",
      },
      {
        actions: ["worktrees"],
        description: "switch to another git worktree or repository",
      },
      {
        actions: ["changes-only"],
        description: "toggle changes-only filter for the tree",
      },
      {
        actions: ["save-settings"],
        description: "save current settings to config",
      },
    ],
    heading: "workspace",
  },
  {
    entries: [
      {
        actions: ["toggle-sidebar"],
        description: "toggle the file tree sidebar",
      },
      {
        actions: ["shrink-pane", "grow-pane", "reset-pane"],
        description: "shrink (closes past min) / grow / reset the tree",
      },
      {
        actions: ["move-pane"],
        description: "dock the tree to the next edge, clockwise",
      },
      {
        actions: ["zoom-pane"],
        description: "toggle zooming the focused pane to fill the window",
      },
    ],
    heading: "layout",
  },
  {
    entries: [
      {
        actions: ["open-editor"],
        description:
          "open in terminal editor (suspends TUI, --editor template)",
      },
      {
        actions: ["open-ide"],
        description: "open in GUI / IDE (renderer stays live, --ide template)",
      },
      {
        actions: ["open-external"],
        description:
          "open externally in the OS default app (images, PDFs, binaries)",
      },
      {
        actions: ["context-menu"],
        description:
          "context menu for the focused row or caret (or right-click)",
      },
      {
        actions: ["help"],
        description: "show shortcuts and, in Git sessions, the marks legend",
      },
      { actions: ["quit"], description: "quit (confirm with y)" },
    ],
    heading: "app",
  },
];

const gitOnly = new Set<KeyActionId>([
  "latest-file",
  "toggle-view",
  "scope",
  "worktrees",
  "changes-only",
]);

const folderDescriptions: Partial<Record<KeyActionId, string>> = {
  "go-to-file": "go to file: fuzzy-search this folder",
  help: "show keyboard shortcuts",
  search: "search this folder for text",
  "switch-pane": "switch panes. In search, Tab cycles query and results",
};

/**
 * @returns The help groups with each row's combo column rendered from the live registry: the
 *   primary (first) combo of each referenced action, deduped and joined `g / G` style. Rows whose
 *   actions are all unbound are dropped.
 */
export const keyHelpGroups = (folderMode = false) =>
  KEY_HELP_GROUPS.map((group) => ({
    entries: group.entries
      .filter(
        (entry) => !folderMode || !entry.actions.some((id) => gitOnly.has(id))
      )
      .map((entry) => ({
        combo: joinCombos([
          ...new Set(
            entry.actions
              .map((id) => comboTextsFor(id)[0])
              .filter((text): text is string => text !== undefined)
          ),
        ]),
        description: folderMode
          ? (folderDescriptions[entry.actions[0]] ?? entry.description)
          : entry.description,
        ids: entry.actions,
      }))
      .filter((entry) => entry.combo !== ""),
    heading: group.heading,
  }));

// A row whose combos all share one modifier prefix compresses it out of the
// Tail ("Shift+↑ / Shift+↓" reads as "Shift+↑ / ↓"), keeping the combo column
// Narrow; mixed rows join in full.
const joinCombos = (texts: string[]) => {
  const parts = texts.map((text) =>
    /^(?<mod>(?:ctrl|shift)[+-])(?<key>.+)$/iu.exec(text)
  );

  const mod = parts[0]?.groups?.mod;

  const compressible =
    texts.length > 1 &&
    mod !== undefined &&
    parts.every(
      (part) => part?.groups?.mod === mod && part.groups.key !== undefined
    );

  return compressible
    ? `${mod}${parts.map((part) => part?.groups?.key ?? "").join(" / ")}`
    : texts.join(" / ");
};
