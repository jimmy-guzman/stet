import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { MouseButton } from "@opentui/core";
import { testRender } from "@opentui/solid";

import { App } from "@/app";
import { state } from "@/state";
import { setAppearance, setSelection } from "@/theme/active";
import { theme } from "@/theme/context";

import {
  createFixtureRepo,
  loadModel,
  makeSettleUntil,
  recordClipboard,
  seedState,
} from "./helpers";

const ALL = { kind: "all", ref: "HEAD" } as const;

const PLAN = `---
title: Plan
owner: team
---

# Rollout plan

Ship it **soon**.

\`\`\`ts
const flag = true;
\`\`\`
`;

/** `count` paragraphs, so the source line of `Step N` is 2N-1. */
const steps = (count: number) =>
  Array.from({ length: count }, (_, index) => `Step ${index + 1}.`);

const open = async (repoRoot: string) => {
  seedState(await loadModel(repoRoot, ALL), ALL);
  state.setFocusedPane("diff");
  const setup = await testRender(() => <App />, { height: 24, width: 100 });

  return { ...setup, settleUntil: makeSettleUntil(setup) };
};

const titleRow = (frame: string) =>
  frame.split("\n")[state.layout().viewer.y] ?? "";

const showsPreview = (frame: string) =>
  titleRow(frame).trimEnd().endsWith("preview");

describe("markdown preview", () => {
  test("p renders the document and p again returns to its source", async () => {
    const repoRoot = createFixtureRepo("stet-md-", { "PLAN.md": PLAN });
    const { mockInput, renderer, settleUntil } = await open(repoRoot);

    try {
      await settleUntil("source", (frame) => frame.includes("# Rollout plan"));
      mockInput.pressKey("p");

      const preview = await settleUntil("preview", showsPreview, 5);
      expect(preview).toContain("Rollout plan");
      expect(preview).not.toContain("# Rollout plan");
      expect(preview).toContain("Ship it soon.");
      expect(preview).toContain("const flag = true;");
      expect(preview).not.toContain("```");
      // Frontmatter stays data instead of turning into a heading.
      expect(preview).toMatch(/title: Plan\s*│?\s*owner: team/u);

      mockInput.pressKey("p");
      await settleUntil("source again", (frame) =>
        frame.includes("# Rollout plan")
      );
    } finally {
      renderer.destroy();
    }
  });

  test("a changed file previews its new version and returns to the same diff line", async () => {
    const lines = steps(60);

    const repoRoot = createFixtureRepo("stet-md-", {
      "PLAN.md": `${lines.join("\n\n")}\n`,
    });

    writeFileSync(
      path.join(repoRoot, "PLAN.md"),
      `${lines.with(39, "Step **changed**.").join("\n\n")}\n`
    );

    const { mockInput, renderer, settleUntil } = await open(repoRoot);

    try {
      await settleUntil("diff", () => state.cursorLineNumber() === 79);
      mockInput.pressKey("k");
      expect(state.cursorLineNumber()).toBe(78);
      const scrollTop = state.viewerScrollTop();

      mockInput.pressKey("p");
      await settleUntil("preview", showsPreview, 5);
      mockInput.pressKey("G");

      const end = await settleUntil("end", (frame) =>
        frame.includes("Step 60.")
      );

      expect(end).not.toContain("Step 40.");
      // Two rows a step, so this puts step 40 on the first row.
      state.setPreviewScrollTop(78);

      const changed = await settleUntil("changed step", (frame) =>
        frame.includes("Step changed.")
      );

      expect(changed).not.toContain("Step 40.");

      mockInput.pressKey("p");
      await settleUntil(
        "diff again",
        (frame) => frame.includes("Step **changed**.") && /\+1 -1/u.test(frame)
      );
      expect(state.fileView()).toBe(false);
      expect(state.cursorLineNumber()).toBe(78);
      expect(state.viewerScrollTop()).toBe(scrollTop);
    } finally {
      renderer.destroy();
    }
  });

  test("the caret's moves and the wheel scroll it, stopping at both ends", async () => {
    const repoRoot = createFixtureRepo("stet-md-", {
      "PLAN.md": `${steps(60).join("\n\n")}\n`,
    });

    const { mockInput, mockMouse, renderer, settleUntil } =
      await open(repoRoot);

    try {
      await settleUntil("source", (frame) => frame.includes("Step 1."));
      mockInput.pressKey("p");
      await settleUntil("preview", showsPreview, 5);

      mockInput.pressKey("j");
      expect(state.previewScrollTop()).toBe(1);
      mockInput.pressKey("k");
      mockInput.pressKey("k");
      expect(state.previewScrollTop()).toBe(0);

      mockInput.pressKey("G");
      const end = state.previewScrollTop();
      expect(end).toBe(state.previewRows() - state.viewerHeight());
      await settleUntil("last step", (frame) => frame.includes("Step 60."));
      mockInput.pressKey("j");
      expect(state.previewScrollTop()).toBe(end);

      mockInput.pressKey("g");
      await settleUntil("first step", (frame) => frame.includes("Step 1."));
      const { x, y } = state.layout().viewer.content;
      await mockMouse.scroll(x + 3, y + 1, "down");
      expect(state.previewScrollTop()).toBe(3);
    } finally {
      renderer.destroy();
    }
  });

  test("y copies the path alone, since no line is marked", async () => {
    const copied = recordClipboard();
    const repoRoot = createFixtureRepo("stet-md-", { "PLAN.md": PLAN });
    const { mockInput, renderer, settleUntil } = await open(repoRoot);

    try {
      await settleUntil("source", (frame) => frame.includes("# Rollout plan"));
      mockInput.pressKey("p");
      await settleUntil("preview", showsPreview, 5);
      mockInput.pressKey("y");
      await settleUntil("copied", () => copied.length > 0);
      expect(copied).toEqual(["PLAN.md"]);
    } finally {
      renderer.destroy();
    }
  });

  test("/ finds in the source", async () => {
    const repoRoot = createFixtureRepo("stet-md-", { "PLAN.md": PLAN });
    const { mockInput, renderer, settleUntil } = await open(repoRoot);

    try {
      await settleUntil("source", (frame) => frame.includes("# Rollout plan"));
      mockInput.pressKey("p");
      await settleUntil("preview", showsPreview, 5);
      mockInput.pressKey("/");
      await mockInput.typeText("soon");

      const found = await settleUntil("match", (frame) =>
        frame.includes("1/1")
      );

      expect(found).toContain("**soon**");
    } finally {
      renderer.destroy();
    }
  });

  test("/ from a changed file's preview finds text the diff hides", async () => {
    const lines = steps(60);

    const repoRoot = createFixtureRepo("stet-md-", {
      "PLAN.md": `${lines.join("\n\n")}\n`,
    });

    writeFileSync(
      path.join(repoRoot, "PLAN.md"),
      `${lines.with(39, "Changed.").join("\n\n")}\n`
    );

    const { mockInput, renderer, settleUntil } = await open(repoRoot);

    try {
      await settleUntil("diff", (frame) => frame.includes("Changed."));
      mockInput.pressKey("p");
      await settleUntil("preview", showsPreview, 5);
      mockInput.pressKey("/");
      await mockInput.typeText("Step 2.");
      await settleUntil("match", (frame) => frame.includes("1/1"));
    } finally {
      renderer.destroy();
    }
  });

  test("the preview stays up until the diff it returns to has loaded", async () => {
    const lines = steps(60);

    const repoRoot = createFixtureRepo("stet-md-", {
      "PLAN.md": `${lines.join("\n\n")}\n`,
    });

    writeFileSync(
      path.join(repoRoot, "PLAN.md"),
      `${lines.with(39, "Changed.").join("\n\n")}\n`
    );

    const { captureCharFrame, mockInput, renderer, renderOnce, settleUntil } =
      await open(repoRoot);

    try {
      await settleUntil("diff", (frame) => /\+1 -1/u.test(frame));
      mockInput.pressKey("p");
      await settleUntil("preview", showsPreview, 5);

      mockInput.pressKey("p");
      await renderOnce();
      expect(showsPreview(captureCharFrame())).toBe(true);
      await settleUntil("diff again", (frame) => {
        expect(titleRow(frame)).not.toContain("lines");

        return /\+1 -1/u.test(frame);
      });
    } finally {
      renderer.destroy();
    }
  });

  test("leaving and reopening before the source loads keeps it scrollable", async () => {
    const repoRoot = createFixtureRepo("stet-md-", {
      "PLAN.md": `${steps(60).join("\n\n")}\n`,
    });

    const { mockInput, renderer, settleUntil } = await open(repoRoot);

    try {
      await settleUntil("source", (frame) => frame.includes("Step 1."));
      mockInput.pressKey("p");
      await settleUntil("preview", showsPreview, 5);

      mockInput.pressKey("p");
      mockInput.pressKey("p");
      await settleUntil("preview again", showsPreview, 5);
      mockInput.pressKey("G");
      await settleUntil("last step", (frame) => frame.includes("Step 60."));
    } finally {
      renderer.destroy();
    }
  });

  test.each([
    { content: "", kind: "an empty file" },
    { content: "\n\n", kind: "blank lines" },
    { content: "![](x.png)\n", kind: "an image without alt text" },
    { content: "#\n", kind: "a bare heading mark" },
  ])("$kind says there is nothing to preview", async ({ content }) => {
    const repoRoot = createFixtureRepo("stet-md-", { "PLAN.md": content });
    const { mockInput, renderer, settleUntil } = await open(repoRoot);

    try {
      await settleUntil("source", (frame) => /\d+ lines?/u.test(frame));
      mockInput.pressKey("p");
      const preview = await settleUntil("preview", showsPreview, 5);
      expect(preview).toContain("nothing to preview");
    } finally {
      renderer.destroy();
    }
  });

  test("a rule alone is a document", async () => {
    const repoRoot = createFixtureRepo("stet-md-", { "PLAN.md": "---\n" });
    const { mockInput, renderer, settleUntil } = await open(repoRoot);

    try {
      await settleUntil("source", (frame) => frame.includes("---"));
      mockInput.pressKey("p");
      const preview = await settleUntil("preview", showsPreview, 5);
      expect(preview).not.toContain("nothing to preview");
    } finally {
      renderer.destroy();
    }
  });

  test("link definitions alone say there is nothing to preview, until an edit adds text", async () => {
    const definition = "[a]: http://x.y\n";
    const repoRoot = createFixtureRepo("stet-md-", { "PLAN.md": definition });
    const { mockInput, renderer, settleUntil } = await open(repoRoot);

    try {
      await settleUntil("source", (frame) => frame.includes("[a]:"));
      mockInput.pressKey("p");
      const empty = await settleUntil("preview", showsPreview, 5);
      expect(empty).toContain("nothing to preview");

      writeFileSync(
        path.join(repoRoot, "PLAN.md"),
        `${definition}\nNow text.\n`
      );
      state.setGitModel(await loadModel(repoRoot, ALL));

      const edited = await settleUntil("edited", (frame) =>
        frame.includes("Now text.")
      );

      expect(edited).not.toContain("nothing to preview");
    } finally {
      renderer.destroy();
    }
  });

  test("headings below the title keep two levels apart without color", async () => {
    setSelection("mono-dark");

    const repoRoot = createFixtureRepo("stet-md-", {
      "PLAN.md": "## Section\n\n### Detail\n",
    });

    const { captureSpans, mockInput, renderer, settleUntil } =
      await open(repoRoot);

    const color = (heading: string) =>
      captureSpans()
        .lines.flatMap((line) => line.spans)
        .find((span) => span.text.includes(heading))
        ?.fg.toString();

    try {
      await settleUntil("source", (frame) => frame.includes("## Section"));
      mockInput.pressKey("p");
      await settleUntil("preview", showsPreview, 5);
      expect(color("Section")).toBeDefined();
      expect(color("Section")).not.toBe(color("Detail"));
    } finally {
      renderer.destroy();
    }
  });

  test("empty frontmatter leaves the document below it rendered", async () => {
    const repoRoot = createFixtureRepo("stet-md-", {
      "PLAN.md": "---\n---\n\n# Real title\n\nHello **bold**\n\n---\n\nAfter\n",
    });

    const { mockInput, renderer, settleUntil } = await open(repoRoot);

    try {
      await settleUntil("source", (frame) => frame.includes("# Real title"));
      mockInput.pressKey("p");
      const preview = await settleUntil("preview", showsPreview, 5);
      expect(preview).toContain("Hello bold");
      expect(preview).not.toContain("# Real title");
    } finally {
      renderer.destroy();
    }
  });

  test("a tilde fence inside frontmatter leaves the document below it rendered", async () => {
    const repoRoot = createFixtureRepo("stet-md-", {
      "PLAN.md":
        "---\nbody: |\n  ~~~~\n  example\n---\n\n# Real title\n\nHello **bold**\n",
    });

    const { mockInput, renderer, settleUntil } = await open(repoRoot);

    try {
      await settleUntil("source", (frame) => frame.includes("# Real title"));
      mockInput.pressKey("p");
      const preview = await settleUntil("preview", showsPreview, 5);
      expect(preview).toContain("Hello bold");
      expect(preview).not.toContain("# Real title");
    } finally {
      renderer.destroy();
    }
  });

  test("frontmatter after a blank line is still frontmatter", async () => {
    const repoRoot = createFixtureRepo("stet-md-", {
      "PLAN.md": "---\n\ntitle: Plan\nowner: team\n---\n\n# Real title\n",
    });

    const { mockInput, renderer, settleUntil } = await open(repoRoot);

    try {
      await settleUntil("source", (frame) => frame.includes("# Real title"));
      mockInput.pressKey("p");
      const preview = await settleUntil("preview", showsPreview, 5);
      expect(preview).toContain("owner: team");
      expect(preview).not.toContain("---");
    } finally {
      renderer.destroy();
    }
  });

  test("prose between two rules is not frontmatter", async () => {
    const repoRoot = createFixtureRepo("stet-md-", {
      "PLAN.md": "---\n\nHello **bold**\n\n---\n\nAfter\n",
    });

    const { mockInput, renderer, settleUntil } = await open(repoRoot);

    try {
      await settleUntil("source", (frame) => frame.includes("Hello **bold**"));
      mockInput.pressKey("p");
      const preview = await settleUntil("preview", showsPreview, 5);
      expect(preview).toContain("Hello bold");
    } finally {
      renderer.destroy();
    }
  });

  test("an mdx file has a preview", async () => {
    const repoRoot = createFixtureRepo("stet-md-", {
      "PLAN.mdx": "# Real title\n\nHello **bold**\n",
    });

    const { mockInput, renderer, settleUntil } = await open(repoRoot);

    try {
      await settleUntil("source", (frame) => frame.includes("# Real title"));
      mockInput.pressKey("p");
      const preview = await settleUntil("preview", showsPreview, 5);
      expect(preview).toContain("Hello bold");
    } finally {
      renderer.destroy();
    }
  });

  test("Shift+F10 opens the file's menu, and a scroll closes it", async () => {
    const repoRoot = createFixtureRepo("stet-md-", {
      "PLAN.md": `${steps(60).join("\n\n")}\n`,
    });

    const { mockInput, renderer, settleUntil } = await open(repoRoot);

    try {
      await settleUntil("source", (frame) => frame.includes("Step 1."));
      mockInput.pressKey("p");
      await settleUntil("preview", showsPreview, 5);
      mockInput.pressKey("F10", { shift: true });
      await settleUntil("menu", (frame) => frame.includes("Open in editor"));
      expect(state.commandMenuContext()).toBe("preview");

      state.scrollPreview(1);
      await settleUntil("closed", () => !state.commandMenuOpen());
    } finally {
      renderer.destroy();
    }
  });

  test("a menu opened on the source closes when the preview replaces it", async () => {
    const repoRoot = createFixtureRepo("stet-md-", { "PLAN.md": PLAN });
    const { mockInput, renderer, settleUntil } = await open(repoRoot);

    try {
      await settleUntil("source", (frame) => frame.includes("# Rollout plan"));
      mockInput.pressKey("p");
      mockInput.pressKey("F10", { shift: true });
      expect(state.commandMenuContext()).toBe("viewer");
      expect(state.commandMenuOpen()).toBe(true);
      await settleUntil("preview", showsPreview, 5);
      expect(state.commandMenuOpen()).toBe(false);
    } finally {
      renderer.destroy();
    }
  });

  test("x does nothing, and v opens the full file at the diff's line", async () => {
    const lines = steps(60);

    const repoRoot = createFixtureRepo("stet-md-", {
      "PLAN.md": `${lines.join("\n\n")}\n`,
    });

    writeFileSync(
      path.join(repoRoot, "PLAN.md"),
      `${lines.with(39, "Changed.").join("\n\n")}\n`
    );

    const { mockInput, renderer, settleUntil } = await open(repoRoot);

    try {
      await settleUntil("diff", () => state.cursorLineNumber() === 79);
      mockInput.pressKey("p");
      await settleUntil("preview", showsPreview, 5);

      const overflow = state.overflow();
      mockInput.pressKey("x");
      expect(state.overflow()).toBe(overflow);

      mockInput.pressKey("v");
      await settleUntil("full file", (frame) =>
        titleRow(frame).includes("119 lines")
      );
      expect(state.previewing()).toBe(false);
      expect(state.fileView()).toBe(true);
      expect(state.cursorLineNumber()).toBe(79);
    } finally {
      renderer.destroy();
    }
  });

  test("another file opens as source, and back returns to the source position", async () => {
    const repoRoot = createFixtureRepo("stet-md-", {
      "A.md": "# Alpha\n\none\n\ntwo\n",
      "B.md": "# Beta\n",
    });

    const { mockInput, renderer, settleUntil } = await open(repoRoot);

    try {
      await settleUntil("source", (frame) => frame.includes("# Alpha"));
      mockInput.pressKey("j");
      mockInput.pressKey("j");
      expect(state.cursorLineNumber()).toBe(3);
      mockInput.pressKey("p");
      await settleUntil("preview", showsPreview, 5);

      state.selectFile("B.md");
      await settleUntil("other source", (frame) => frame.includes("# Beta"));
      mockInput.pressKey("<");
      await settleUntil("first source", (frame) => frame.includes("# Alpha"));
      await settleUntil("caret", () => state.cursorLineNumber() === 3);
    } finally {
      renderer.destroy();
    }
  });

  test("it follows an edit on disk and a theme change", async () => {
    const repoRoot = createFixtureRepo("stet-md-", { "PLAN.md": PLAN });

    const { captureSpans, mockInput, renderer, settleUntil } =
      await open(repoRoot);

    const headingColor = () =>
      captureSpans()
        .lines.flatMap((line) => line.spans)
        .find((span) => span.text.includes("Rollout plan"))
        ?.fg.toString();

    try {
      await settleUntil("source", (frame) => frame.includes("# Rollout plan"));
      mockInput.pressKey("p");
      await settleUntil("preview", showsPreview, 5);

      const dark = {
        color: headingColor(),
        accent: theme.colors.accent.primary,
      };

      setAppearance("light");
      expect(theme.colors.accent.primary).not.toBe(dark.accent);
      await settleUntil("recolored", () => headingColor() !== dark.color, 3);

      writeFileSync(
        path.join(repoRoot, "PLAN.md"),
        PLAN.replace("**soon**", "**today**")
      );
      state.setGitModel(await loadModel(repoRoot, ALL));

      const edited = await settleUntil("edited", (frame) =>
        frame.includes("Ship it today.")
      );

      expect(showsPreview(edited)).toBe(true);
    } finally {
      renderer.destroy();
    }
  });

  test("a drag copies rendered text, and the title's label goes back", async () => {
    const copied = recordClipboard();
    const repoRoot = createFixtureRepo("stet-md-", { "PLAN.md": PLAN });

    const { mockInput, mockMouse, renderer, settleUntil } =
      await open(repoRoot);

    try {
      await settleUntil("source", (frame) => frame.includes("# Rollout plan"));
      mockInput.pressKey("p");
      const frame = await settleUntil("preview", showsPreview, 5);

      const rows = frame.split("\n");
      const y = rows.findIndex((row) => row.includes("Ship it soon."));
      const x = (rows[y] ?? "").indexOf("Ship");
      await mockMouse.drag(x, y, x + "Ship it soon.".length, y);
      await settleUntil("copied", () => copied.length > 0);
      expect(copied).toEqual(["Ship it soon."]);

      const label = titleRow(frame).indexOf("preview");
      await mockMouse.click(label, state.layout().viewer.y);
      await settleUntil("source again", (current) =>
        current.includes("# Rollout plan")
      );
    } finally {
      renderer.destroy();
    }
  });

  test("p ends a find and a selection, and opens at the top", async () => {
    const copied = recordClipboard();

    const repoRoot = createFixtureRepo("stet-md-", {
      "PLAN.md": `${steps(60).join("\n\n")}\n`,
    });

    const { mockInput, renderer, settleUntil } = await open(repoRoot);

    try {
      await settleUntil("source", (frame) => frame.includes("Step 1."));
      mockInput.pressKey("p");
      await settleUntil("preview", showsPreview, 5);
      mockInput.pressKey("G");
      mockInput.pressKey("p");
      await settleUntil("source again", (frame) => !showsPreview(frame));

      mockInput.pressKey("/");
      await mockInput.typeText("Step 2.");
      mockInput.pressEnter();
      mockInput.pressArrow("down", { shift: true });
      mockInput.pressKey("p");
      await settleUntil("preview again", showsPreview, 5);
      expect(state.previewScrollTop()).toBe(0);
      mockInput.pressKey("y");
      await settleUntil("copied", () => copied.length > 0);
      expect(copied).toEqual(["PLAN.md"]);
    } finally {
      renderer.destroy();
    }
  });

  test("half pages scroll it, and a right-click opens the file's menu", async () => {
    const repoRoot = createFixtureRepo("stet-md-", {
      "PLAN.md": `${steps(60).join("\n\n")}\n`,
    });

    const { mockInput, mockMouse, renderer, settleUntil } =
      await open(repoRoot);

    try {
      await settleUntil("source", (frame) => frame.includes("Step 1."));
      mockInput.pressKey("p");
      await settleUntil("preview", showsPreview, 5);
      mockInput.pressKey("d", { ctrl: true });
      expect(state.previewScrollTop()).toBe(
        Math.floor(state.viewerHeight() / 2)
      );
      mockInput.pressKey("u", { ctrl: true });
      expect(state.previewScrollTop()).toBe(0);

      const { x, y } = state.layout().viewer.content;
      await mockMouse.click(x + 3, y + 1, MouseButton.RIGHT);
      expect(state.commandMenuOpen()).toBe(true);
      expect(state.commandMenuContext()).toBe("preview");
    } finally {
      renderer.destroy();
    }
  });

  test("a code block takes the viewer's syntax colors", async () => {
    const repoRoot = createFixtureRepo("stet-md-", { "PLAN.md": PLAN });

    const { captureSpans, mockInput, renderer, settleUntil } =
      await open(repoRoot);

    const keyword = () =>
      captureSpans()
        .lines.flatMap((line) => line.spans)
        .find((span) => span.text.trim() === "const");

    try {
      await settleUntil("source", (frame) => frame.includes("# Rollout plan"));
      mockInput.pressKey("p");
      await settleUntil("preview", showsPreview, 5);
      await settleUntil("colored", () => keyword() !== undefined, 3);
    } finally {
      renderer.destroy();
    }
  });

  test("p on another kind of file says why nothing happens", async () => {
    const repoRoot = createFixtureRepo("stet-md-", {
      "a.ts": "const a = 1;\n",
    });

    const { mockInput, renderer, settleUntil } = await open(repoRoot);

    try {
      await settleUntil("source", (frame) => frame.includes("const a"));
      mockInput.pressKey("p");
      await settleUntil("notice", (frame) =>
        frame.includes("only Markdown files have a preview")
      );
    } finally {
      renderer.destroy();
    }
  });
});
