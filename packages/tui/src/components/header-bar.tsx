import path from "node:path";

import { Show } from "solid-js";

import { scopeLabel } from "@/cli";
import { state } from "@/state";
import { theme } from "@/theme/context";
import { truncate } from "@/utils/text";

import { ActionText } from "./action-text";
import { BAR_EDGE, BAR_SEP, ISLAND_PAD } from "./bar";
import { Island } from "./island";
import { leftPress } from "./mouse";
import { hoverable } from "./pointer";

// Nerd Font (Material Design) glyphs for the header's git identity, code points verbatim from the
// Official Nerd Fonts glyphnames.json (never hand-guessed). Repo is md-source_repository (U+F0CCF),
// Worktree is md-file_tree (U+F0645), branch is md-source_branch (U+F062C). Decorative only: gated
// On `iconsEnabled` and dropped under `--no-icons`, where the repo name and branch text carry it.
const REPO_GLYPH = "\u{F0CCF}";
const WORKTREE_GLYPH = "\u{F0645}";
const BRANCH_GLYPH = "\u{F062C}";

// A shown glyph occupies a fixed 2-cell box.
const GLYPH_CELLS = 2;

// Floors so a squeezed line degrades to a readable stub rather than a lone ellipsis, and so a branch
// With almost no room is dropped outright instead of shown as `…`.
const MIN_SCOPE = 8;
const MIN_PRIMARY = 8;
const MIN_BRANCH = 4;

// A commit scope pins a historical commit, so the identity (and especially the branch, which is
// Unrelated to a fixed commit) is dropped: the commit subject is the thing under inspection, and
// The terminal title still carries repo/worktree. This also frees the line for the subject.
const isCommit = () => state.scope().kind === "commit";

const inWorktree = () => {
  const main = state.mainWorktreePath();

  return main !== "" && state.gitModel().repoRoot !== main;
};

// In a linked worktree the primary token is the worktree folder (usually the branch); in the main
// Checkout it is the repo (the stable main worktree). The leading glyph says which of the two.
const worktreeFolder = () => path.basename(state.gitModel().repoRoot);

const primary = () =>
  inWorktree()
    ? worktreeFolder()
    : path.basename(state.mainWorktreePath()) || worktreeFolder();

// The branch shown next to the primary name, except in a worktree whose folder already is the
// Branch (strict match) where it would just duplicate the primary token.
const rawBranch = () => {
  const { branch } = state.gitModel();

  return branch === undefined || (inWorktree() && branch === worktreeFolder())
    ? undefined
    : branch;
};

const glyphCells = () => (state.iconsEnabled() ? GLYPH_CELLS : 0);

const available = () =>
  // A rule cell at each edge, and the identity and stats islands' padding.
  Math.max(0, state.terminalWidth() - BAR_EDGE * 2 - ISLAND_PAD * 4);

// The right-side field that is never truncated: the changed count.
const tail = () => `${state.gitModel().changed.length} changed`;

// A commit fills the left slot (where identity sits otherwise) and spans the width up to the tail,
// Truncating with an ellipsis only when the full subject genuinely does not fit.
const commitSubject = () => {
  const budget =
    available() - Bun.stringWidth(tail()) - Bun.stringWidth(BAR_SEP);

  return truncate(state.commitScopeLabel(), Math.max(MIN_SCOPE, budget));
};

// The changed count is never cut. The scope label shrinks (down to its floor) only once the primary
// Name is squeezed to its own floor, so on a narrow line both stay readable.
const scopeText = () => {
  const leftFloor =
    glyphCells() + Math.min(Bun.stringWidth(primary()), MIN_PRIMARY);

  const budget =
    available() -
    Bun.stringWidth(tail()) -
    Bun.stringWidth(BAR_SEP) -
    leftFloor;

  return truncate(
    scopeLabel(state.scope(), state.emptyTree()),
    Math.max(MIN_SCOPE, budget)
  );
};

const rightText = () => `${scopeText()}${BAR_SEP}${tail()}`;

// The primary name takes whatever the right side leaves, so a long repo or worktree folder name
// Truncates with an ellipsis instead of pushing the line past the terminal edge.
const primaryText = () =>
  truncate(
    primary(),
    available() - Bun.stringWidth(rightText()) - glyphCells()
  );

// Truncate the branch to whatever the line has left after the primary name and the right side;
// Below the floor the whole branch group is dropped rather than shown as a stub.
const fitBranch = (branch: string) => {
  const leftFixed =
    glyphCells() +
    Bun.stringWidth(primaryText()) +
    Bun.stringWidth(BAR_SEP) +
    glyphCells();

  const budget = available() - Bun.stringWidth(rightText()) - leftFixed;

  return budget < MIN_BRANCH ? undefined : truncate(branch, budget);
};

const branchText = () => {
  const branch = rawBranch();

  return branch === undefined ? undefined : fitBranch(branch);
};

// The identity group opens the worktree picker (`w`), as a whole: its glyphs, name, and branch light
// Together under the pointer, so it reads as one target.
const Identity = () => {
  const hover = hoverable("pointer");

  const tone = (rest: string) =>
    hover.hovered() ? theme.colors.text.primary : rest;

  return (
    <box
      ref={hover.ref}
      flexDirection="row"
      onMouseDown={leftPress(() => {
        state.openWorktreePicker();
      })}
    >
      <Show when={state.iconsEnabled()}>
        <box width={GLYPH_CELLS} overflow="hidden">
          <text selectable={false} fg={tone(theme.colors.text.muted)}>
            {inWorktree() ? WORKTREE_GLYPH : REPO_GLYPH}
          </text>
        </box>
      </Show>
      <text selectable={false} fg={tone(theme.colors.text.secondary)}>
        {primaryText()}
      </text>
      <Show when={branchText()}>
        {(branch) => (
          <box flexDirection="row">
            <text selectable={false} fg={theme.colors.border.unfocused}>
              {BAR_SEP}
            </text>
            <Show when={state.iconsEnabled()}>
              <box width={GLYPH_CELLS} overflow="hidden">
                <text selectable={false} fg={tone(theme.colors.text.muted)}>
                  {BRANCH_GLYPH}
                </text>
              </box>
            </Show>
            <text selectable={false} fg={tone(theme.colors.text.muted)}>
              {branch()}
            </text>
          </box>
        )}
      </Show>
    </box>
  );
};

const openScopeMenu = () => {
  state.openScopeMenu();
};

const FOLDER_LABEL = "Folder mode";

export const HeaderBar = () => (
  <box
    height={1}
    flexDirection="row"
    justifyContent="space-between"
    paddingLeft={BAR_EDGE}
    paddingRight={BAR_EDGE}
  >
    <Show
      when={!state.folderMode()}
      fallback={
        <>
          <Island>
            <text selectable={false} fg={theme.colors.text.secondary}>
              {truncate(
                worktreeFolder() || state.repoRoot(),
                Math.max(1, available() - Bun.stringWidth(FOLDER_LABEL))
              )}
            </text>
          </Island>
          <Island>
            <text selectable={false} fg={theme.colors.text.muted}>
              {FOLDER_LABEL}
            </text>
          </Island>
        </>
      }
    >
      <Island>
        <Show when={isCommit()} fallback={<Identity />}>
          {/* The subject names the commit scope, so it opens the scope picker as `s` does. */}
          <ActionText label={commitSubject()} onPress={openScopeMenu} />
        </Show>
      </Island>
      <Island>
        <Show when={!isCommit()}>
          <ActionText label={scopeText()} onPress={openScopeMenu} />
          <text selectable={false} fg={theme.colors.border.unfocused}>
            {BAR_SEP}
          </text>
        </Show>
        <ActionText
          label={tail()}
          onPress={() => {
            state.toggleChangesOnly();
          }}
        />
      </Island>
    </Show>
  </box>
);
