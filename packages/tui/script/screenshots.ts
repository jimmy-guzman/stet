/**
 * Regenerate the docs screenshots by driving the real stet binary through VHS (a headless terminal
 * that renders Nerd Font icons correctly), so the icons and theme match a real terminal. Each
 * screen is a generated .tape that launches stet, drives it to a state with keystrokes, and
 * screenshots it.
 *
 * Capture against a clean checkout so the tree and diff are representative — uncommitted files show
 * up in the captured tree. By default that's this repo; set `STET_SCREENSHOT_REPO` to point stet at
 * another checkout (e.g. a clean main worktree) while the images still land in THIS repo's docs.
 * Requires `vhs` on PATH (brew install vhs) and a Nerd Font installed for the file-type icons. Pass
 * screen names to shoot a subset, e.g. `bun run screenshots find folding`.
 *
 * Screens marked `worktree: true` launch from a throwaway linked worktree instead, so the header
 * renders its worktree identity rather than the main checkout's. Screens marked `recentEdits: true`
 * append a line to real source files mid-run and restore them byte-for-byte afterwards, since a
 * launch marks only a change stet observes while it is running (a switch also marks files edited in
 * the last 30 seconds); they run last for that reason.
 */
import { existsSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

/**
 * Where the images are written: the docs site serves this dir at /screenshots, and the README links
 * into it, so it is the single committed home. Always this repo, so a PR here picks them up.
 */
const OUT = path.resolve(import.meta.dir, "../../../docs/public/screenshots");

/**
 * Which checkout stet runs against (the repo root; the tapes cd into its packages/tui); override
 * with a post-restructure checkout to capture a clean tree elsewhere.
 */
const REPO_OVERRIDE = process.env.STET_SCREENSHOT_REPO ?? "";

const REPO =
  REPO_OVERRIDE === ""
    ? path.resolve(import.meta.dir, "../../..")
    : path.resolve(REPO_OVERRIDE);

const BUN = process.execPath;
const VHS = "vhs";

/** Optional lossless PNG optimizer; when absent the raw (larger) VHS output ships unchanged. */
const OXIPNG = Bun.which("oxipng");
const TAPES = path.resolve(tmpdir(), "stet-screenshots");

/**
 * Pinned to the monorepo restructure commit: everything after it is clean feature work, so the diff
 * shows real code changes rather than the ~200 files the `src`→`packages/tui/src` move renamed. A
 * relative `HEAD~N` drifts across whatever commits happen to be there (it had slid onto release
 * commits, leaving the diff empty). Bump this when a newer, richer window exists, and re-point the
 * tapes below that name a file: they each need one that is actually changed in the window.
 */
const BASE_REF = "f1e0d21";

/**
 * A throwaway image for the binary-preview shot: an untracked PNG so the viewer draws it above its
 * metadata (type, dimensions, size) instead of a diff. Generated with ffmpeg (already required
 * by VHS) at a legible size, and planted only for that shot so it never shows up in another tree.
 */
const IMAGE_FIXTURE = `${REPO}/packages/tui/_demo-image.png`;

/**
 * A throwaway linked worktree for the `worktree: true` screens: stet derives its git identity from
 * the cwd, so launching there renders the header's worktree form (`folder · branch`, file-tree
 * glyph) instead of the main checkout's (`repo · branch`, repo glyph). It branches from `HEAD` so
 * the diff against `BASE_REF` matches every other shot, and it lives under `.claude/worktrees/`
 * (gitignored, so it never shows up in another shot's tree) because a fresh worktree has no
 * `node_modules` and bun only finds the hoisted install by walking up to the repo root. The folder
 * and branch deliberately differ, since a branch that strictly equals its folder is dropped.
 */
const WORKTREE_DIR = `${REPO}/.claude/worktrees/tidy-layout`;
const WORKTREE_BRANCH = "feat/tidy-layout";

/**
 * A throwaway config dir that every shot reads: stet reads `XDG_CONFIG_HOME`, so pointing each tape
 * here pins the theme and gives the context menu a reachable binding without reading or touching
 * the user's real stet config. It is rewritten before every shot, because `ctrl-s` makes one of them a
 * writer.
 */
const SCREENSHOT_CONFIG_DIR = path.resolve(tmpdir(), "stet-screenshots-config");

const SCREENSHOT_CONFIG_FILE = path.resolve(
  SCREENSHOT_CONFIG_DIR,
  "stet",
  "config.jsonc"
);

/** Where git and stet alike look for their per-user config when `XDG_CONFIG_HOME` is unset. */
const REAL_CONFIG_HOME =
  process.env.XDG_CONFIG_HOME ?? path.join(homedir(), ".config");

const SCREENSHOT_CONFIG = JSON.stringify(
  {
    /**
     * Pinned so the docs show stet's own look whatever the capturing user configured. Left unset,
     * stet resolves `system` from VHS's terminal palette or falls back to the user's own theme.
     */
    theme: "stet-dark",
    /**
     * VHS has no F-key: it rejects a bare `F10`, and `Shift+F10` parses as the shift modifier over
     * the literal text "F10", which it types instead of sending the key. The context menu's only
     * other opener is a right-click, which VHS cannot send either, so the shot rebinds it. Nothing
     * in the capture reveals this: the menu's footer hint names its own keys, never its opener.
     */
    keybindings: { "context-menu": "ctrl+n" },
  },
  null,
  2
);

/**
 * The recency shot's edits, applied in order while stet is already running. Recency cannot be
 * staged before launch: the activity log is built by diffing successive git models and the first
 * one is only a baseline, so a file already changed at startup carries no cue however recent its
 * mtime is. These are real source files this diff window already changed, so an appended line reads
 * as an agent's edit rather than a planted file.
 *
 * Two things here are calibrated, and the first attempt got both wrong. They all sit directly under
 * `src/`, so the jump to the newest leaves the other two on screen; three files from three
 * directories left the earliest one scrolled out of the tree. And they are spaced 6s apart, so the
 * dots land a fifth of the 30s `RECENT_MS` fade apart from each other; 3s apart put every one of
 * them at nearly the same point and the ramp the shot exists to show read as one flat state.
 *
 * `afterMs` is the wait before each edit, cumulative, and coupled to the tape's own settle below:
 * every edit must land before it presses `.`, and the oldest must still be inside the 30s window.
 */
const RECENT_EDITS = [
  { afterMs: 5000, path: `${REPO}/packages/tui/src/app.tsx` },
  { afterMs: 6000, path: `${REPO}/packages/tui/src/keymap.ts` },
  { afterMs: 6000, path: `${REPO}/packages/tui/src/state.ts` },
];

// Canvas height, shared by every capture.
const CANVAS_HEIGHT = 1520;

const header = () =>
  [
    "Set Shell zsh",
    'Set FontFamily "FiraCode Nerd Font Mono"',
    "Set FontSize 28",
    "Set Width 2560",
    `Set Height ${CANVAS_HEIGHT}`,
    "Set Padding 0",
    "Set Margin 0",
    "Set TypingSpeed 0",
  ].join("\n");

// VHS runs with cwd = the tmp tape dir, so cd into the capture target before launching stet.
// Every launch reads the throwaway config. `root` is the checkout stet reads its git identity
// From, which the `worktree: true` screens point at the demo worktree.
const launchCmd = (root = REPO) =>
  [
    "Hide",
    `Type "cd ${root}/packages/tui && XDG_CONFIG_HOME=${SCREENSHOT_CONFIG_DIR} ${BUN} run src/main.tsx ${BASE_REF}"`,
    "Enter",
    "Sleep 3s",
    "Show",
    "Sleep 500ms",
  ].join("\n");

/**
 * Open a substantial real source-file diff (the palette focuses the viewer on select), so the hero
 * and theme shots feature a changed file with hunks rather than the default docs file.
 * `git/model` is changed through the `BASE_REF..HEAD` window (+228/-196) and interleaves additions
 * and removals from its first hunk, so it reads as real review work.
 */
const openHeroDiff = [
  "Ctrl+P",
  'Type "src/git/model"',
  "Sleep 400ms",
  "Enter",
  "Sleep 800ms",
].join("\n");

/** One entry per README screenshot. `steps` run after the app is up; the end state is captured. */
const screens = [
  {
    name: "stet",
    steps: [openHeroDiff, "Sleep 1500ms"].join("\n"),
    worktree: true,
  },
  { name: "scope-picker", steps: ['Type "s"', "Sleep 800ms"].join("\n") },
  { name: "worktree-picker", steps: ['Type "w"', "Sleep 800ms"].join("\n") },
  {
    /**
     * Open a diff so a real code hunk sits behind the overlay, open the switcher, then filter to a
     * bundled theme so the shot shows the highlighted preview row with the UI and diff live-re-themed
     * to it. Filtering by name, not arrowing a positional count, keeps the shot on its target as the
     * built-in list grows.
     */
    name: "theme-switcher",
    steps: [
      openHeroDiff,
      'Type "t"',
      "Sleep 700ms",
      'Type "catppuccin-mocha"',
      "Sleep 1200ms",
    ].join("\n"),
  },
  {
    /**
     * The one shot that must land inside the 1.5s notice window, so it screenshots right after the
     * keypress. Turn wrap on (`x`), then `ctrl-s`: the planted config does not declare it, so it
     * diverges from the file and the notice names it. It writes into the throwaway config dir
     * rather than the user's own, which is why `shoot` rewrites that file before every shot.
     */
    name: "save-settings",
    steps: [
      openHeroDiff,
      'Type "x"',
      "Sleep 800ms",
      "Ctrl+S",
      "Sleep 700ms",
    ].join("\n"),
  },
  {
    /**
     * Open the context menu on a file, which the prose beside it does not enumerate. `Ctrl+N` is
     * the planted rebind; see the config's `keybindings` note for why.
     */
    name: "context-menu",
    steps: [
      "Ctrl+P",
      'Type "diff/engine"',
      "Sleep 500ms",
      "Enter",
      "Sleep 1500ms",
      'Type "v"',
      "Sleep 600ms",
      "Ctrl+N",
      "Sleep 1200ms",
    ].join("\n"),
  },
  {
    name: "go-to-file",
    steps: ["Ctrl+P", 'Type "diff"', "Sleep 600ms"].join("\n"),
  },
  {
    /**
     * Open the diff and let it focus/settle, then open the find bar and type a term present in the
     * viewport where the file opens (lowercase "branch" is smart-case, so it also matches the
     * comment and the field the first hunks of `git/model` add and remove, highlighting in
     * view rather than off-screen). Capture the open bar showing the live N/M counter and
     * highlights. No commit: a too-early `/` or a no-match Enter both collapse back to a plain diff
     * with no find UI, so generous settles and a real match matter.
     */
    name: "find",
    steps: [
      "Ctrl+P",
      'Type "src/git/model"',
      "Sleep 500ms",
      "Enter",
      "Sleep 1500ms",
      'Type "/"',
      "Sleep 600ms",
      'Type "branch"',
      "Sleep 1s",
    ].join("\n"),
  },
  {
    /**
     * The full-view search pane: type a query with matches across several changed files, wait for
     * the grep + context reads + highlight to settle, then arrow into the results so the shot shows
     * the selection tint on a match row alongside the grouped, syntax-highlighted context.
     */
    name: "search",
    steps: [
      "Ctrl+F",
      'Type "Effect"',
      "Sleep 2s",
      "Down@250ms 4",
      "Sleep 1200ms",
    ].join("\n"),
  },
  {
    /**
     * Open an unchanged file: plain syntax-highlighted source, no diff gutters. The file must stay
     * unchanged in the `BASE_REF..HEAD` window; `process.ts` used to be one and drifted into it, so
     * this shot silently became a diff. Almost every source file has changed in the window since.
     */
    name: "read-only",
    steps: [
      "Ctrl+P",
      'Type "relative-time.test"',
      "Sleep 400ms",
      "Enter",
      "Sleep 800ms",
    ].join("\n"),
    worktree: true,
  },
  {
    /**
     * Render the README and scroll a page, past the long list at its top, so headings, prose, a
     * code block, and links share the frame.
     */
    name: "markdown-preview",
    steps: [
      "Ctrl+P",
      'Type "README.md"',
      "Sleep 500ms",
      "Enter",
      "Sleep 1500ms",
      'Type "p"',
      "Sleep 1s",
      "Ctrl+D",
      "Sleep 300ms",
      "Ctrl+D",
      "Sleep 1200ms",
    ].join("\n"),
  },
  {
    /**
     * Open the planted demo image. The viewer draws it above its metadata (type, dimensions, size)
     * and the open-externally affordance instead of a blank diff pane. The image is untracked, so
     * it reads as an added binary.
     */
    imageFixture: true,
    name: "binary-preview",
    steps: [
      "Ctrl+P",
      'Type "demo-image"',
      "Sleep 500ms",
      "Enter",
      "Sleep 1200ms",
    ].join("\n"),
  },
  {
    /**
     * Open a diff, jump the caret onto a function header with `/`, and press `z` to fold its body:
     * the block collapses behind a `▸ N lines folded` marker while the header stays. `Type "z"`
     * reaches the diff pane's fold toggle (the caret is inside the function after the jump).
     * `layout/regions` is a file this window adds wholesale, so every line renders as a diff row
     * with no elided gap for the jump to miss, which an already-existing file cannot promise: the
     * old target here was unchanged in the window, so the shot was plain source, not a diff.
     */
    name: "folding",
    steps: [
      "Ctrl+P",
      'Type "layout/regions"',
      "Sleep 500ms",
      "Enter",
      "Sleep 1500ms",
      'Type "/"',
      "Sleep 300ms",
      'Type "computeLayout = ("',
      "Sleep 500ms",
      "Enter",
      "Sleep 500ms",
      "Escape",
      "Sleep 300ms",
      'Type "z"',
      "Sleep 1200ms",
    ].join("\n"),
  },
  {
    /**
     * The tree docked to the right of the diff instead of the default left: `d` rotates it
     * clockwise, so two presses carry it left -> top -> right.
     */
    name: "pane-docking",
    steps: [
      openHeroDiff,
      'Type "d"',
      "Sleep 300ms",
      'Type "d"',
      "Sleep 1200ms",
    ].join("\n"),
  },
  {
    /**
     * The tree marking what an agent just touched. The settle waits out `RECENT_EDITS` (the last of
     * them lands ~17s after launch) and leaves each one a different age inside the 30s recency
     * window, so the dots read as a ramp rather than one flat state. `.` then jumps to the newest
     * of them.
     */
    name: "recent-activity",
    recentEdits: true,
    steps: ["Sleep 18s", 'Type "."', "Sleep 1500ms"].join("\n"),
  },
];

const tapeFor = (screen: (typeof screens)[number]) =>
  [
    `# ${screen.name}.png — generated by script/screenshots.ts`,
    header(),
    launchCmd(screen.worktree === true ? WORKTREE_DIR : REPO),
    screen.steps,
    // Written next to the tape in the tmp dir (VHS's cwd), then moved into OUT.
    `Screenshot ${screen.name}.png`,
    "",
  ].join("\n\n");

// The pinned theme holds only if the caller's shell cannot force monochrome: `prefersMonochrome`
// Lets `NO_COLOR` or `FORCE_COLOR=0` replace it, and VHS hands this env down to the stet it launches.
const {
  FORCE_COLOR: _forceColor,
  NO_COLOR: _noColor,
  ...callerEnv
} = process.env;

// VHS's ttyd answers as a Sixel terminal, so OpenTUI draws images in Sixel, but VHS captures only
// xterm.js's text and cursor layers and drops the image layer Sixel paints on. Blocks are text.
const captureEnv = { ...callerEnv, OPENTUI_IMAGE_PROTOCOL: "blocks" };

const run = async (cmd: string, cmdArgs: string[], cwd = TAPES) => {
  const proc = Bun.spawn([cmd, ...cmdArgs], {
    cwd,
    env: captureEnv,
    stdio: ["inherit", "inherit", "inherit"],
  });

  const code = await proc.exited;

  if (code !== 0) {
    throw new Error(`${cmd} exited ${code}`);
  }
};

const shoot = async (screen: (typeof screens)[number]) => {
  await writeScreenshotConfig();

  await Bun.write(`${TAPES}/${screen.name}.tape`, tapeFor(screen));
  console.log(`▶ ${screen.name}`);
  await run(VHS, [`${TAPES}/${screen.name}.tape`]);
  const png = `${OUT}/${screen.name}.png`;
  await Bun.write(png, Bun.file(`${TAPES}/${screen.name}.png`));

  if (OXIPNG !== null) {
    await run(OXIPNG, ["-o", "max", "--strip", "safe", png]);
  }
};

// Refuse to clobber a path this script did not create, and tear down only what it created.
let plantedImageFixture = false;

const writeImageFixture = async () => {
  if (existsSync(IMAGE_FIXTURE)) {
    throw new Error(
      `refusing to overwrite existing ${IMAGE_FIXTURE} (not created by this script)`
    );
  }

  // A real PNG so the card reports honest dimensions and a plausible size, rather than a hand-built
  // header. ffmpeg already ships with VHS, so it adds no new dependency. The picture is a flat
  // landscape (sky, sun, two hills) because the capture draws it in blocks, where large flat shapes
  // still read and a detailed source (ffmpeg's test pattern, a fractal) looks like a broken screen.
  const front = "gt(Y,330+40*sin(X/70))";
  const back = "gt(Y,250+60*sin(X/130+1))";
  const sun = "lt(hypot(X-600,Y-140),60)";

  const shade = (hill: number, ridge: number, light: number, sky: string) =>
    `'if(${front},${hill},if(${back},${ridge},if(${sun},${light},${sky})))'`;

  try {
    await run("ffmpeg", [
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      `color=c=black:s=800x450,format=rgb24,geq=r=${shade(46, 74, 250, "110+Y*0.2")}:g=${shade(125, 96, 204, "170+Y*0.12")}:b=${shade(80, 140, 90, "235")}`,
      "-frames:v",
      "1",
      "-y",
      IMAGE_FIXTURE,
    ]);
  } catch (error) {
    // A failed run can leave a partial file behind; remove it so the ownership guard above does not
    // Refuse the next run. Flag ownership only after ffmpeg succeeds, so removeImageFixture (and its
    // Cleanup registration) stays aligned with a file this script actually created.
    rmSync(IMAGE_FIXTURE, { force: true });
    throw error;
  }

  plantedImageFixture = true;
};

const removeImageFixture = () => {
  if (!plantedImageFixture) {
    return;
  }

  rmSync(IMAGE_FIXTURE, { force: true });
  plantedImageFixture = false;
};

// Same ownership rule as the image fixture: refuse a path we did not create, tear down our own.
let plantedWorktree = false;

const addWorktree = async () => {
  if (existsSync(WORKTREE_DIR)) {
    throw new Error(
      `refusing to reuse existing ${WORKTREE_DIR} (not created by this script)`
    );
  }

  plantedWorktree = true;
  await run(
    "git",
    ["worktree", "add", "-b", WORKTREE_BRANCH, WORKTREE_DIR, "HEAD"],
    REPO
  );
};

// Sync like the other removers, so the signal handler can tear the worktree down before exit.
// `--force` for the worktree, `-D` for the branch it never merged.
const removeWorktree = () => {
  if (!plantedWorktree) {
    return;
  }

  Bun.spawnSync(["git", "worktree", "remove", "--force", WORKTREE_DIR], {
    cwd: REPO,
  });
  Bun.spawnSync(["git", "branch", "-D", WORKTREE_BRANCH], { cwd: REPO });
  plantedWorktree = false;
};

// Rewritten before every shot rather than once per run, because the save-settings
// Tape presses `ctrl-s` and leaves the keys it wrote behind; a later shot must not inherit them.
const writeScreenshotConfig = async () => {
  await Bun.write(SCREENSHOT_CONFIG_FILE, SCREENSHOT_CONFIG);
  // `XDG_CONFIG_HOME` is not stet's alone: git resolves its own global config there too, and with it
  // `core.excludesFile`. A bare override drops the user's global ignores, so files they ignore
  // (`.claude/settings.local.json`) count as changed and this shot's tree and count disagree with
  // Every other one. Link the real git config back in so only stet's config moves.
  const realGitConfig = path.join(REAL_CONFIG_HOME, "git");
  const linked = path.join(SCREENSHOT_CONFIG_DIR, "git");

  if (existsSync(realGitConfig) && !existsSync(linked)) {
    symlinkSync(realGitConfig, linked, "dir");
  }
};

// Recursive, but `rmSync` unlinks the linked-in git config rather than descending into it.
const removeScreenshotConfig = () => {
  rmSync(SCREENSHOT_CONFIG_DIR, { force: true, recursive: true });
};

/**
 * Appends a marker line to each `RECENT_EDITS` file on its own delay, so stet's watcher observes a
 * real edit while it is running rather than finding one already there. Runs alongside the vhs
 * process; the caller awaits it before restoring, so no write can land after the restore.
 */
const plantedRecentEdits: { original: string; path: string }[] = [];

const applyRecentEdits = async () => {
  for (const edit of RECENT_EDITS) {
    // oxlint-disable-next-line no-await-in-loop -- the delays are cumulative by design
    await Bun.sleep(edit.afterMs);
    // oxlint-disable-next-line no-await-in-loop -- one edit's content is read after the last landed
    const original = await Bun.file(edit.path).text();
    plantedRecentEdits.push({ original, path: edit.path });
    // oxlint-disable-next-line no-await-in-loop -- sequential so each edit is a separate watcher tick
    await Bun.write(
      edit.path,
      `${original}\n// agent edit (screenshot fixture)\n`
    );
  }
};

// Sync like the other removers so the signal handler can reach it, and byte-exact so an interrupted
// Run leaves the checkout as it found it. Draining the list keeps a second call a no-op.
const restoreRecentEdits = () => {
  for (const edit of plantedRecentEdits.splice(0)) {
    writeFileSync(edit.path, edit.original);
  }
};

const only = new Set(Bun.argv.slice(2));

const unknown = [...only].filter(
  (name) => !screens.some((screen) => screen.name === name)
);

if (unknown.length > 0) {
  console.warn(
    `ignoring unknown screen name(s): ${unknown.join(", ")} — known: ${screens.map((screen) => screen.name).join(", ")}`
  );
}

if (OXIPNG === null) {
  console.warn(
    "oxipng not found — skipping lossless compression (brew install oxipng)"
  );
}

const wanted = screens.filter(
  (screen) => only.size === 0 || only.has(screen.name)
);

const standalone = wanted.filter(
  (screen) =>
    screen.worktree !== true &&
    screen.imageFixture !== true &&
    screen.recentEdits !== true
);

const worktreed = wanted.filter((screen) => screen.worktree === true);
const imageFixtured = wanted.filter((screen) => screen.imageFixture === true);
const recentEdited = wanted.filter((screen) => screen.recentEdits === true);

// One cleanup list drives both the finally and the signal handlers, so a Ctrl-C mid-shoot leaves
// Behind neither the temp config, the demo image, nor a source file the recency shot edited.
const cleanups: (() => void)[] = [];

const cleanup = () => {
  for (const remove of cleanups.splice(0)) {
    remove();
  }
};

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    cleanup();
    process.exit(130);
  });
}

try {
  // Every shot reads a temp config via XDG_CONFIG_HOME, rewritten per shot inside `shoot`. It
  // Creates no repo file, so it never pollutes another shot's tree. Only the teardown is global.
  cleanups.push(removeScreenshotConfig);

  for (const screen of standalone) {
    // oxlint-disable-next-line no-await-in-loop -- vhs spawns a headless terminal; runs must be sequential
    await shoot(screen);
  }

  if (worktreed.length > 0) {
    // The worktree picker lists every linked worktree, so plant the demo one only after the
    // Main-checkout shots, and tear it down through the shared cleanup.
    await addWorktree();
    cleanups.push(removeWorktree);

    for (const screen of worktreed) {
      // oxlint-disable-next-line no-await-in-loop -- vhs spawns a headless terminal; runs must be sequential
      await shoot(screen);
    }
  }

  if (imageFixtured.length > 0) {
    // The untracked demo image would show in every other shot's tree, so plant it only now and
    // Tear it down through the shared cleanup.
    await writeImageFixture();
    cleanups.push(removeImageFixture);

    for (const screen of imageFixtured) {
      // oxlint-disable-next-line no-await-in-loop -- vhs spawns a headless terminal; runs must be sequential
      await shoot(screen);
    }
  }

  if (recentEdited.length > 0) {
    // Last, because these edits change real source files: their churn would show in any tree
    // Captured after them, and the recency they create would put stray dots on those rows too.
    // The edits run alongside vhs rather than before it, since stet has to be watching to see them.
    cleanups.push(restoreRecentEdits);
    // Both awaited together rather than starting the edits as a floating promise: a rejection while
    // Vhs is still running would otherwise go unhandled for the whole shot. Awaiting the edits here
    // Also guarantees no scheduled write lands after the cleanup has restored a file.
    await Promise.all([
      applyRecentEdits(),
      (async () => {
        for (const screen of recentEdited) {
          // oxlint-disable-next-line no-await-in-loop -- vhs spawns a headless terminal; runs must be sequential
          await shoot(screen);
        }
      })(),
    ]);
  }
} finally {
  cleanup();
}

console.log("done");
