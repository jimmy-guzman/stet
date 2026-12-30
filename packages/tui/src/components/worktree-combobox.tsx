import nodePath from "node:path";

import type { ScrollBoxRenderable } from "@opentui/core";
import { batch, createEffect, createMemo, Index, Show } from "solid-js";

import { recencyFraction } from "@/git/activity";
import type { PickerItem } from "@/git/repos";
import { WORKTREE_ACTIVE_MS } from "@/git/worktree";
import type { Session } from "@/sessions/model";
import { state } from "@/state";
import { theme } from "@/theme/context";
import { worktreeLabel } from "@/ui-helpers";
import { lerpHex } from "@/utils/color";
import { relativeTime } from "@/utils/relative-time";
import { collapseHome, truncate, truncateLeft } from "@/utils/text";

import { ActionText, tabLabel } from "./action-text";
import { leftPress } from "./mouse";
import { hoverable } from "./pointer";
import { scrollboxBar } from "./scrollbar";

// Every cell is a fixed-width box, never a padded string: a whitespace-only `<text>` measures zero
// Cells in a flex row, so a worktree with no age would pull the columns right of it out of line.
// `11mo` is the widest age `relativeTime` produces.
const MARKER_CELLS = 2;
const AGE_CELLS = 4;
const GAP = 2;
const LABEL_MIN = 8;

// A repository row ends in the `›` that looks inside it, for the mouse: the tab naming it cannot
// Serve there, since the pointer moves the highlight on its way up to it.
const INSIDE_CELLS = 2;

// `waiting` is the widest state.
const STATE_CELLS = 7;

// Below this a session name is cut to a word or two, which says less than the branch it squeezes.
const SESSION_MIN = 12;

// The overlay's border takes two cells and each row's own padding takes two more, so the columns
// Have four fewer than `overlayWidth`. Budgeting against the padding alone overruns the row by
// Exactly the border, and the renderer silently clips the overrun off the right edge.
const CHROME_CELLS = 4;

const repoRoot = () => state.gitModel().repoRoot;

const highlighted = () =>
  state.worktreeComboboxResults()?.[state.worktreeComboboxIndex()];

const badgesOf = (item: PickerItem) =>
  item.kind === "repo"
    ? ""
    : [
        item.worktree.locked ? "locked" : "",
        item.worktree.prunable ? "prunable" : "",
      ]
        .filter((badge) => badge !== "")
        .join(" ");

const itemLabel = (item: PickerItem) =>
  item.kind === "worktree"
    ? worktreeLabel(item.worktree)
    : nodePath.basename(item.path);

const inRepos = () => state.worktreePickerTab() === "repos";

// What the marker, the age, and a repository's way in leave of a row.
const flexibleCells = () =>
  Math.max(
    LABEL_MIN,
    state.overlayWidth() -
      CHROME_CELLS -
      MARKER_CELLS -
      GAP -
      AGE_CELLS -
      (inRepos() ? INSIDE_CELLS : 0)
  );

// How many more sessions are open than the one a row names.
const othersText = (sessions: readonly Session[]) =>
  sessions.length > 1 ? `+${sessions.length - 1}` : "";

// The cells that count takes from the name beside it, with the space between them.
const othersCells = (sessions: readonly Session[]) => {
  const others = othersText(sessions);

  return others === "" ? 0 : others.length + 1;
};

// How a row that names a session splits its cells. The label is as wide as the widest one of those
// Rows, up to half, so the names line up. A row with no session keeps every cell for its label, and
// So does every row when the picker is too narrow to say anything useful. Measured over every row of
// The tab rather than the filtered ones, so typing never moves a column.
const sessionColumns = () => {
  const named = (state.pickerItems() ?? [])
    .map((item) => ({ item, sessions: state.pickerItemSessions(item) }))
    .filter(({ sessions }) => sessions.length > 0);

  const shared = flexibleCells() - STATE_CELLS - GAP * 2;

  const widest = Math.max(
    LABEL_MIN,
    ...named.map(({ item }) => {
      const badges = badgesOf(item);

      return Bun.stringWidth(
        badges === "" ? itemLabel(item) : `${itemLabel(item)} ${badges}`
      );
    })
  );

  const label = Math.min(widest, Math.max(LABEL_MIN, Math.floor(shared / 2)));
  const session = shared - label;

  const widestOthers = Math.max(
    0,
    ...named.map(({ sessions }) => othersCells(sessions))
  );

  return session - widestOthers < SESSION_MIN ? undefined : { label, session };
};

// The path is one line for the highlighted worktree, not a column on every row: the worktrees of a
// Repo share a long prefix, so a per-row path left-truncated to a fixed width slices that shared
// Prefix at a different offset on every row (`…trees/`, `…ude/`, `…ees/`) and cuts the leaf, the
// Only part that differs. Here it is complete: a real path fits the full overlay width, and
// TruncateLeft only ever fires on a genuinely narrow terminal.
const detailPath = () => {
  const item = highlighted();

  return item === undefined
    ? ""
    : truncateLeft(
        collapseHome(state.pickerTarget(item)),
        state.overlayWidth() - CHROME_CELLS
      );
};

// The age is the row: how long ago an agent (or git) last touched that worktree. A worktree whose
// Summary has not landed, or whose directory is gone so it can never be read, leaves the cell
// Empty rather than guessing. The column stays reserved either way, so a summary never shifts the
// Row.
const ageText = (at: number | undefined) =>
  at === undefined
    ? ""
    : relativeTime(Math.floor(at / 1000), Math.floor(state.now() / 1000));

// It carries the fade the dot carries elsewhere: pink on a worktree touched just now, cooling into
// The faint gray the ramp ends on as it goes quieter. It ramps over WORKTREE_ACTIVE_MS, not the
// 30s a changed file stays fresh for, because work there arrives in bursts with pauses of minutes
// Between them; the file-level window would grey out a worktree that was touched a minute ago.
// This ranks recent activity, it does not claim anyone is still there. The word itself is the
// Signal, so the row still reads under NO_COLOR; color only ranks it.
const ageColor = (at: number | undefined) => {
  const fraction = recencyFraction(at, state.now(), WORKTREE_ACTIVE_MS);

  return fraction === undefined
    ? theme.colors.text.faint
    : lerpHex(theme.colors.recency.fresh, theme.colors.recency.aged, fraction);
};

// The repository the second tab names: the one the picker is inside, or the one `⇥` would enter.
const insideName = () => {
  const item = highlighted();

  if (!inRepos()) {
    return nodePath.basename(state.pickerRepo());
  }

  return item === undefined ? "" : itemLabel(item);
};

// The cells of the row the tabs share that the name does not get: the first tab, the separator, and
// The name's own brackets.
const TAB_CELLS = " repos ".length + " · ".length + "[]".length;

const emptyText = () => {
  if (state.worktreeComboboxQuery() !== "") {
    return "no matches";
  }

  return inRepos() ? "no repositories" : "no worktrees";
};

const hint = () => {
  const inside = highlighted() === undefined ? "" : "⇥ worktrees · ";

  return `${inRepos() ? inside : "⇥ repos · "}↑↓ navigate · ⏎ switch · esc close`;
};

const onInput = (value: string) => {
  // Changing tab clears the text from state, and the input reports that as typing.
  if (value === state.worktreeComboboxQuery()) {
    return;
  }

  batch(() => {
    state.setWorktreeComboboxQuery(value);
    state.setWorktreeComboboxIndex(0);
  });
};

const switchTo = (item: PickerItem) => {
  void state.openPickerItem(item);
};

const onSubmit = () => {
  // Still loading: there is no row yet, which is not the same as none to choose.
  if (state.worktreeComboboxResults() === undefined) {
    return;
  }

  const item = highlighted();

  if (item === undefined) {
    state.setWorktreeComboboxOpen(false);
  } else {
    switchTo(item);
  }
};

export const WorktreeCombobox = () => {
  let worktreeComboboxRef: ScrollBoxRenderable | undefined;
  const bar = scrollboxBar();
  const columns = createMemo(sessionColumns);

  // A list keeps the height of the one before it while it loads, which is most often a few frames, so
  // Looking inside a repository does not shrink the box and grow it back.
  const rowCount = createMemo<number>(
    (previous) => state.worktreeComboboxResults()?.length ?? previous,
    1
  );

  createEffect(() => {
    worktreeComboboxRef?.scrollChildIntoView(
      `worktree-combobox-${state.worktreeComboboxIndex()}`
    );
  });

  return (
    <box
      position="absolute"
      left={state.overlayLeft()}
      top={1}
      width={state.overlayWidth()}
      flexDirection="column"
      borderStyle="single"
      borderColor={theme.colors.border.focused}
      backgroundColor={theme.colors.surface.panel}
      zIndex={100}
    >
      <input
        focused
        width="100%"
        value={state.worktreeComboboxQuery()}
        placeholder={inRepos() ? "switch repository…" : "switch worktree…"}
        backgroundColor={theme.colors.surface.panel}
        focusedBackgroundColor={theme.colors.surface.panel}
        textColor={theme.colors.text.primary}
        focusedTextColor={theme.colors.text.primary}
        cursorColor={theme.colors.accent.primary}
        onInput={onInput}
        onSubmit={onSubmit}
      />
      <box
        height={1}
        flexDirection="row"
        paddingLeft={1}
        backgroundColor={theme.colors.surface.panel}
      >
        <ActionText
          label={tabLabel("repos", inRepos())}
          fg={inRepos() ? theme.colors.text.strong : theme.colors.text.faint}
          onPress={() => {
            if (!inRepos()) {
              state.togglePickerLevel();
            }
          }}
        />
        <Show when={insideName() !== ""}>
          <text selectable={false} fg={theme.colors.text.faint}>
            {" · "}
          </text>
          <ActionText
            label={tabLabel(
              truncate(
                insideName(),
                state.overlayWidth() - CHROME_CELLS - TAB_CELLS
              ),
              !inRepos()
            )}
            fg={inRepos() ? theme.colors.text.faint : theme.colors.text.strong}
            onPress={() => {
              if (inRepos()) {
                state.togglePickerLevel();
              }
            }}
          />
        </Show>
      </box>
      <scrollbox
        ref={(el) => {
          worktreeComboboxRef = el;
          bar.ref(el);
        }}
        width="100%"
        height={Math.min(12, Math.max(1, rowCount()))}
        scrollbarOptions={bar.options()}
        onMouseDown={bar.onMouseDown}
        onMouseUp={bar.onMouseUp}
      >
        <Show
          when={state.worktreeComboboxResults() !== undefined}
          fallback={
            <box id="worktree-combobox-loading" paddingLeft={1}>
              <text fg={theme.colors.text.muted}>loading…</text>
            </box>
          }
        >
          <Show
            when={(state.worktreeComboboxResults()?.length ?? 0) > 0}
            fallback={
              <box id="worktree-combobox-empty" paddingLeft={1}>
                <text fg={theme.colors.text.muted}>{emptyText()}</text>
              </box>
            }
          >
            {/* Id-by-index is required: reordering must never change a live renderable's id */}
            <Index each={state.worktreeComboboxResults()}>
              {(item, index) => {
                // A repo's age is a read of its reflogs. A memo, so the clock's ticks re-read `now`
                // And not the filesystem.
                const activityAt = createMemo(() =>
                  state.pickerItemActivityAt(item())
                );

                const current = () => {
                  const row = item();

                  return row.kind === "repo"
                    ? row.path === state.currentRepo()
                    : row.worktree.path === repoRoot();
                };

                const badges = () => badgesOf(item());

                const sessions = () => state.pickerItemSessions(item());

                const lead = () => sessions()[0];

                const sessionCells = () =>
                  lead() === undefined ? 0 : (columns()?.session ?? 0);

                const labelCells = () =>
                  sessionCells() === 0
                    ? flexibleCells()
                    : (columns()?.label ?? flexibleCells());

                const nameFg = () =>
                  index === state.worktreeComboboxIndex()
                    ? theme.colors.text.selected
                    : theme.colors.text.strong;

                // The badge shares the label's column rather than claiming one of its own: `locked`
                // And `prunable` are rare, and a column reserved for them on every row would be
                // Empty nearly always while costing the branch name the cells it needs.
                const nameCells = () =>
                  Math.max(
                    4,
                    labelCells() - (badges() === "" ? 0 : badges().length + 1)
                  );

                return (
                  <box
                    id={`worktree-combobox-${index}`}
                    height={1}
                    width="100%"
                    flexDirection="row"
                    paddingLeft={1}
                    paddingRight={1}
                    backgroundColor={
                      index === state.worktreeComboboxIndex()
                        ? theme.colors.surface.cursor
                        : theme.colors.surface.panel
                    }
                    ref={hoverable("pointer").ref}
                    onMouseMove={() => {
                      state.setWorktreeComboboxIndex(index);
                    }}
                    onMouseDown={leftPress(() => {
                      switchTo(item());
                    })}
                  >
                    {/* One line: a branch name or path long enough to wrap would break off at a word
                        and hide the rest. */}
                    <box
                      width={MARKER_CELLS}
                      flexShrink={0}
                      flexDirection="row"
                    >
                      <Show when={current()}>
                        <text selectable={false} wrapMode="none" fg={nameFg()}>
                          ●
                        </text>
                      </Show>
                    </box>
                    <box
                      width={labelCells()}
                      flexShrink={0}
                      flexDirection="row"
                    >
                      <text selectable={false} wrapMode="none" fg={nameFg()}>
                        {truncate(itemLabel(item()), nameCells())}
                      </text>
                      <Show when={badges() !== ""}>
                        <text
                          selectable={false}
                          wrapMode="none"
                          marginLeft={1}
                          fg={theme.colors.severity.warning}
                        >
                          {badges()}
                        </text>
                      </Show>
                    </box>
                    <Show when={sessionCells() > 0}>
                      <box
                        width={sessionCells()}
                        marginLeft={GAP}
                        flexShrink={0}
                        flexDirection="row"
                      >
                        <Show when={lead()}>
                          {(session) => (
                            <text
                              selectable={false}
                              wrapMode="none"
                              fg={theme.colors.text.secondary}
                            >
                              {truncate(
                                session().name,
                                sessionCells() - othersCells(sessions())
                              )}
                            </text>
                          )}
                        </Show>
                        <Show when={sessions().length > 1}>
                          <text
                            selectable={false}
                            wrapMode="none"
                            marginLeft={1}
                            fg={theme.colors.text.muted}
                          >
                            {othersText(sessions())}
                          </text>
                        </Show>
                      </box>
                      <box
                        width={STATE_CELLS}
                        marginLeft={GAP}
                        flexShrink={0}
                        flexDirection="row"
                      >
                        <Show when={lead()?.state}>
                          {(sessionState) => (
                            <text
                              selectable={false}
                              wrapMode="none"
                              fg={
                                sessionState() === "waiting"
                                  ? theme.colors.severity.warning
                                  : theme.colors.text.secondary
                              }
                            >
                              {sessionState()}
                            </text>
                          )}
                        </Show>
                      </box>
                    </Show>
                    <box
                      width={AGE_CELLS}
                      marginLeft={GAP}
                      flexShrink={0}
                      flexDirection="row"
                      justifyContent="flex-end"
                    >
                      <Show when={ageText(activityAt()) !== ""}>
                        <text
                          selectable={false}
                          wrapMode="none"
                          fg={ageColor(activityAt())}
                        >
                          {ageText(activityAt())}
                        </text>
                      </Show>
                    </box>
                    <Show when={inRepos()}>
                      <box
                        width={INSIDE_CELLS}
                        flexShrink={0}
                        flexDirection="row"
                        justifyContent="flex-end"
                        onMouseDown={(event) => {
                          leftPress(() => {
                            event.stopPropagation();
                            state.setWorktreeComboboxIndex(index);
                            state.togglePickerLevel();
                          })(event);
                        }}
                      >
                        <Show when={index === state.worktreeComboboxIndex()}>
                          <text
                            selectable={false}
                            wrapMode="none"
                            fg={theme.colors.text.secondary}
                          >
                            ›
                          </text>
                        </Show>
                      </box>
                    </Show>
                  </box>
                );
              }}
            </Index>
          </Show>
        </Show>
      </scrollbox>
      {/* The list can only hold the current repository until roots name others. */}
      <Show when={inRepos() && state.repoRoots().length === 0}>
        <box height={1} paddingLeft={1}>
          <text wrapMode="none" fg={theme.colors.text.muted}>
            set repos.roots in the config to list others
          </text>
        </box>
      </Show>
      {/* Where the highlighted row opens. Fixed height whether or not a row is
          highlighted (loading, no matches), so the overlay never shifts under the hint. */}
      <box
        height={1}
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={theme.colors.surface.panel}
      >
        <text wrapMode="none" fg={theme.colors.text.muted}>
          {detailPath()}
        </text>
      </box>
      <box
        height={1}
        paddingLeft={1}
        backgroundColor={theme.colors.surface.panel}
      >
        <text fg={theme.colors.text.muted}>{hint()}</text>
      </box>
    </box>
  );
};
