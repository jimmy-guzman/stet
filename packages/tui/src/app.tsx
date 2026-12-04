import { existsSync } from "node:fs";
import path from "node:path";

import type { MouseEvent, Selection, ThemeMode } from "@opentui/core";
import {
  useKeyboard,
  useRenderer,
  useTerminalDimensions,
} from "@opentui/solid";
import { createEffect, onCleanup, Show } from "solid-js";

import "./components/static-text";
import { CommandMenu } from "./components/command-menu";
import { FileCombobox } from "./components/file-combobox";
import { HeaderBar } from "./components/header-bar";
import { HelpDialog } from "./components/help-dialog";
import { pointerStyle, trackPointer } from "./components/pointer";
import { QuitConfirm } from "./components/quit-confirm";
import { ScopeMenu } from "./components/scope-menu";
import { Sidebar } from "./components/sidebar";
import { StatusBar } from "./components/status-bar";
import { ThemeCombobox } from "./components/theme-combobox";
import { Viewer } from "./components/viewer";
import { WorktreeCombobox } from "./components/worktree-combobox";
import { registerWidthMethod } from "./diff/cells";
import { openInEditor } from "./editor/open";
import { discoverRepos, orderRepos } from "./git/repos";
import { createKeyHandler } from "./keymap";
import type { LogLevel } from "./log/levels";
import { exitAfterRestore, quitWithUpdateNotice } from "./shutdown";
import { state } from "./state";
import { setAppearance } from "./theme/active";
import { theme } from "./theme/context";
import { refreshTerminalPalette, syncTerminalPalette } from "./theme/system";
import { worktreeLabel } from "./ui-helpers";

/**
 * A bar's backdrop: a rule across its row, with a tee where a side-docked divider meets it. The bar's
 * text paints over it on its own surface, so the bar is the border and costs no row of its own (a
 * rule in a row of its own always shows a blank strip beside the line, since a glyph fills its cell).
 */
const ruleLine = (width: number, tee: string) => {
  const { junction } = state.layout();

  return junction === undefined
    ? "─".repeat(width)
    : `${"─".repeat(junction)}${tee}${"─".repeat(Math.max(0, width - junction - 1))}`;
};

// Follow the terminal's appearance at runtime: when the OS flips dark/light
// Mid-session, the renderer emits theme_mode and the reactive theme state
// Re-themes the UI and re-renders the diff with the new palette.
const onThemeMode = (mode: ThemeMode | null) => {
  if (mode !== null) {
    setAppearance(mode);
  }
};

// Text outside the viewer is selected by OpenTUI itself (the viewer's rows are windowed, so it owns
// Its selection); a released drag copies it, as one in the viewer does. A plain click on selectable
// Text also lands here, with nothing selected.
const onNativeSelection = (selection: Selection) => {
  const text = selection.getSelectedText();

  if (text === "") {
    return;
  }

  state.clearSelection();
  state.copyCharacters(text);
};

// A recovery target's name for the notice: its branch when the picker has listed it, else its folder.
const recoveryLabel = (target: string) => {
  const cached = state
    .worktrees()
    ?.find((worktree) => worktree.path === target);

  return cached === undefined ? path.basename(target) : worktreeLabel(cached);
};

// Where a recovery can land, and the name its notice gives it.
interface RecoveryCandidate {
  label: string;
  target: string;
}

export const App = () => {
  onCleanup(state.cancelPlainProbes);

  const renderer = useRenderer();
  const dimensions = useTerminalDimensions();

  createEffect(() => {
    state.setTerminalWidth(dimensions().width);
    state.setTerminalHeight(dimensions().height);
  });

  renderer.on("theme_mode", onThemeMode);
  // Startup read the mode before its palette probe and theme import, and a flip
  // In that window emitted with no listener, so take the current mode now.
  onThemeMode(renderer.themeMode);
  // The renderer re-reads the terminal palette after a mode flip (and on resume)
  // And publishes it here, so `system` follows the terminal's own theme change.
  // A flip during startup found no listener and left the palette unread, so read
  // It once now.
  renderer.on("palette", refreshTerminalPalette);
  void syncTerminalPalette(renderer);

  // The terminal's answer about how it counts cells can land after the first paint.
  const syncWidthMethod = () => {
    registerWidthMethod(renderer.widthMethod);
  };

  syncWidthMethod();
  renderer.on("capabilities", syncWidthMethod);
  renderer.on("selection", onNativeSelection);
  onCleanup(() => {
    renderer.off("capabilities", syncWidthMethod);
    renderer.off("selection", onNativeSelection);
    renderer.off("theme_mode", onThemeMode);
    renderer.off("palette", refreshTerminalPalette);
  });

  // A read-only TUI should not show a stray terminal cursor outside its inputs.
  // The renderer shows one by default, so hide it whenever no input overlay is
  // Open (each input shows its own caret while focused); `autoFocus: false` on the
  // Renderer keeps a click from re-showing it by focusing the clicked renderable.
  createEffect(() => {
    const inputFocused =
      state.fileComboboxOpen() ||
      (state.mainView() === "search" &&
        state.focusedPane() === "search" &&
        state.searchFocus() !== "results") ||
      state.themeComboboxOpen() ||
      state.worktreeComboboxOpen() ||
      state.findOpen();

    if (!inputFocused) {
      renderer.setCursorPosition(0, 0, false);
    }
  });

  /**
   * The git poll runs on the shared runtime, not the render tree, and keeps the event loop alive, so
   * quitting tears down the screen and exits rather than waiting for the loop to drain.
   */
  const quit = (message?: { text: string; level: LogLevel }) => {
    void exitAfterRestore(renderer, 0, message);
  };

  // Nothing recoverable after a deletion. A clean exit (code 0) of a degraded condition reads as a
  // Warning, not a crash.
  const giveUp = (text: string) => {
    quit({ level: "warning", text });
  };

  // Nobody asked for a recovery switch, so it announces itself; a warning, because losing the tree
  // Under you is a degraded condition, not a routine move. A target that exists can still fail to
  // Open (a bare clone kept at `project/.git` makes `project` look like the main worktree), so a
  // Failed switch moves on to the next candidate. A failed one changes nothing the recovery effect
  // Reads, so the effect would never run again and leave stet on a dead tree: once every candidate
  // Has failed it exits, naming the last it could not open, since the alert goes with the screen.
  const recoverAlong = async (
    lost: "worktree" | "repository",
    candidates: readonly RecoveryCandidate[],
    failed?: RecoveryCandidate
  ): Promise<void> => {
    const [next, ...rest] = candidates;

    if (next === undefined) {
      giveUp(
        failed === undefined
          ? `stet: ${lost} deleted, nothing left to inspect`
          : `stet: ${lost} deleted, couldn't open ${failed.label}`
      );

      return;
    }

    const switched = await state.switchRoot(next.target, {
      label: next.label,
      successNotice: {
        level: "warning",
        text: `${lost} deleted, switched to ${next.label}`,
      },
    });

    if (!switched) {
      await recoverAlong(lost, rest, next);
    }
  };

  // The heartbeat flags a deleted current worktree; recover by switching to the main worktree, a
  // Surviving sibling, or another repository under the roots, and exit when none is left.
  createEffect(() => {
    if (!state.currentWorktreeDeleted()) {
      return;
    }

    const main = state.mainWorktreePath();
    const root = state.gitModel().repoRoot;
    const dir = state.commonDir();
    const repositoryAlive = dir === "" || existsSync(dir);

    // The flag can outlive its cause (a fresh model was seeded, or we already
    // Switched away). Act only while something is genuinely gone.
    if (
      existsSync(root) &&
      repositoryAlive &&
      (main === "" || existsSync(main))
    ) {
      state.setCurrentWorktreeDeleted(false);

      return;
    }

    const mains =
      main !== "" && main !== root && existsSync(main) ? [main] : [];

    // Then the other worktrees, most recently active first: the repository lives on in its shared
    // Git dir while any worktree does, and a bare clone has no main worktree to fall back on.
    const siblings = repositoryAlive
      ? [...state.worktreeSummaries()]
          .filter(([target]) => target !== root && existsSync(target))
          .toSorted(
            ([, a], [, b]) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)
          )
          .map(([target]) => target)
      : [];

    const worktrees = [...new Set([...mains, ...siblings])];

    // Then, rather than exiting, the most recently active repository under the roots.
    const survivors = orderRepos(
      discoverRepos(state.repoRoots()).filter(
        (repo) => repo !== root && !worktrees.includes(repo)
      )
    );

    // The notice names what was lost, not where recovery lands: a bare clone's last worktree can go
    // While its git dir survives, and a move to another repository then lost only a worktree.
    void recoverAlong(repositoryAlive ? "worktree" : "repository", [
      ...worktrees.map((target): RecoveryCandidate => ({
        label: recoveryLabel(target),
        target,
      })),
      ...survivors.map((target): RecoveryCandidate => ({
        label: path.basename(target),
        target,
      })),
    ]);
  });

  // The terminal's pointer follows what is under it. OSC 22 goes out with a frame, and a pointer
  // Move alone may not cause one.
  createEffect(() => {
    renderer.setMousePointer(pointerStyle());
    renderer.requestRender();
  });

  // OpenTUI inverts selected cells unless it is given colors; text outside the viewer wears the
  // Viewer's selection, under the primary text color, since the faint tiers would vanish into it.
  createEffect(() => {
    renderer.setSelectionColors(
      theme.colors.selection.bg,
      theme.colors.text.primary
    );
  });

  // One highlight at a time: a selection in the viewer replaces one OpenTUI holds elsewhere, as
  // `onNativeSelection` does the other way round.
  createEffect(() => {
    if (state.viewerSelection() !== undefined) {
      renderer.clearSelection();
    }
  });

  const handleKey = createKeyHandler({
    openInEditor: async (file, line, mode) => {
      await openInEditor(renderer, file, line, mode);
    },
    quit: () => {
      quitWithUpdateNotice(renderer);
    },
  });

  useKeyboard((key) => {
    if (key.name === "escape") {
      renderer.clearSelection();
    }

    handleKey(key);
  });

  return (
    <box
      width="100%"
      height="100%"
      flexDirection="column"
      backgroundColor={theme.colors.surface.base}
      onMouseMove={trackPointer}
      onMouseOver={trackPointer}
      onMouseDown={() => {
        // A press nothing claimed (a bar, a blank stretch of a pane) closes the context menu, as
        // A press on any target does.
        state.closeCommandMenu();
      }}
    >
      {/* Every region is placed at the rect `computeLayout` returned, in terminal
          cells. Nothing here re-derives a position or a size, so a pane that docks
          to another edge moves by changing the model's input, not this markup. */}
      <box
        position="absolute"
        left={state.layout().header.x}
        top={state.layout().header.y}
        width={state.layout().header.width}
        height={state.layout().header.height}
      >
        <text
          position="absolute"
          left={0}
          top={0}
          selectable={false}
          wrapMode="none"
          fg={theme.colors.border.unfocused}
        >
          {ruleLine(state.layout().header.width, "┬")}
        </text>
        <HeaderBar />
      </box>
      <Show when={state.layout().sidebar.width > 0}>
        <box
          position="absolute"
          left={state.layout().sidebar.x}
          top={state.layout().sidebar.y}
          width={state.layout().sidebar.width}
          height={state.layout().sidebar.height}
        >
          <Sidebar />
        </box>
      </Show>
      {/* Gated like the other two panes: zoom gives one pane the whole band and leaves
          the rest a zero rect, and a zero-sized box still paints its frame, which stamped
          a collapsed `┌┐` over the header. The viewer used to be exempt only because it
          was the center and always had a rect. */}
      <Show when={state.layout().viewer.width > 0}>
        <box
          position="absolute"
          left={state.layout().viewer.x}
          top={state.layout().viewer.y}
          width={state.layout().viewer.width}
          height={state.layout().viewer.height}
        >
          <Viewer />
        </box>
      </Show>
      <box
        position="absolute"
        left={state.layout().status.x}
        top={state.layout().status.y}
        width={state.layout().status.width}
        height={state.layout().status.height}
      >
        <text
          position="absolute"
          left={0}
          top={0}
          selectable={false}
          wrapMode="none"
          fg={theme.colors.border.unfocused}
        >
          {ruleLine(state.layout().status.width, "┴")}
        </text>
        <StatusBar />
      </box>
      {/* Under the browsing overlays: a press outside one lands here and closes it, rather than
          acting on the pane behind, and the wheel stops here too. Transparent, so the panes
          still show; the quit confirm brings its own scrim and never closes this way. */}
      <Show when={state.browsingOverlayOpen()}>
        <box
          position="absolute"
          left={0}
          top={0}
          width="100%"
          height="100%"
          backgroundColor={theme.rgba.transparent}
          zIndex={99}
          onMouseDown={(event: MouseEvent) => {
            event.stopPropagation();
            state.dismissOverlay();
          }}
        />
      </Show>
      <Show when={state.fileComboboxOpen()}>
        <FileCombobox />
      </Show>
      <Show when={state.worktreeComboboxOpen()}>
        <WorktreeCombobox />
      </Show>
      <Show when={state.scopeMenuOpen()}>
        <ScopeMenu />
      </Show>
      {/* Every context menu but the caret's anchors in global terminal coordinates
          (the viewer's own instance lives inside DiffView, in viewer-content space). */}
      <Show
        when={
          state.commandMenuOpen() && state.commandMenuContext() !== "viewer"
        }
      >
        <CommandMenu
          anchor={() => {
            const at = state.commandMenuAnchor();

            return at === undefined ? undefined : { col: at.x, row: at.y };
          }}
          viewportWidth={state.terminalWidth}
          viewportHeight={state.terminalHeight}
        />
      </Show>
      <Show when={state.themeComboboxOpen()}>
        <ThemeCombobox />
      </Show>
      <Show when={state.helpDialogOpen()}>
        <HelpDialog />
      </Show>
      <Show when={state.quitConfirmOpen()}>
        <QuitConfirm />
      </Show>
    </box>
  );
};
