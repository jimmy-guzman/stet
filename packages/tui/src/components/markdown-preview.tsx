import {
  BoxRenderable,
  fg,
  StyledText,
  SyntaxStyle,
  TextRenderable,
} from "@opentui/core";
import type {
  CliRenderer,
  MarkdownBlock,
  MarkdownRenderable,
  MouseEvent,
  Renderable,
} from "@opentui/core";
import { useRenderer } from "@opentui/solid";
import {
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  Show,
} from "solid-js";

import { highlightSnippet } from "@/diff/engine";
import { state } from "@/state";
import { theme } from "@/theme/context";

import { ListScrollbar } from "./list-scrollbar";
import { windowWheelHandler } from "./wheel";

// Past this many columns a line of prose is hard to follow back to the next one.
const READING_WIDTH = 100;

/**
 * Frontmatter as a YAML block. CommonMark has no frontmatter: it reads the opening fence as a rule
 * and the closing one as an underline, which turns the last key into a heading. After a blank line
 * only a key counts, since a document can also open with a rule and prose. The fence outruns every
 * run of tildes in the YAML, which would otherwise close it early.
 */
const fenceFrontmatter = (content: string) =>
  content.replace(
    /^---[ \t]*\r?\n(?!---[ \t]*\r?\n)(?:\s*\n(?=[\w-]+:\s))?(?<yaml>\S[\s\S]*?)\r?\n---[ \t]*(?=\r?\n|$)/u,
    (_, yaml: string) => {
      const runs = yaml.match(/~{3,}/gu) ?? [];

      const fence = "~".repeat(
        Math.max(3, ...runs.map((run) => run.length)) + 1
      );

      return `${fence}yaml\n${yaml}\n${fence}`;
    }
  );

// Weight, underline, and brightness carry the structure, so it reads in a monochrome theme.
const proseStyles = () => {
  const { accent, border, surface, text } = theme.colors;
  const heading = { bold: true, fg: text.secondary };

  return {
    conceal: { fg: border.unfocused },
    default: { fg: text.primary },
    "markup.heading": heading,
    "markup.heading.1": { bold: true, fg: accent.primary, underline: true },
    "markup.heading.2": { bold: true, fg: accent.primary },
    "markup.heading.3": heading,
    "markup.heading.4": heading,
    "markup.heading.5": heading,
    "markup.heading.6": heading,
    "markup.italic": { italic: true },
    "markup.link": { fg: text.secondary },
    "markup.link.label": { fg: text.primary, underline: true },
    "markup.link.url": { fg: text.muted },
    "markup.list": { fg: text.muted },
    "markup.quote": { fg: text.secondary },
    "markup.raw": { bg: surface.panel, fg: text.primary },
    "markup.strikethrough": { fg: text.muted, strikethrough: true },
    "markup.strong": { bold: true, fg: text.primary },
  };
};

/**
 * A code block in the viewer's own highlighting, since OpenTUI's default goes through Tree-sitter
 * and its own scopes. It paints plain and is colored in place, with the same text, so nothing moves.
 */
const codeBlock = (renderer: CliRenderer, block: MarkdownBlock) => {
  const box = new BoxRenderable(renderer, {
    backgroundColor: theme.colors.surface.panel,
    flexShrink: 0,
    paddingX: 1,
    width: "100%",
  });

  const code = new TextRenderable(renderer, {
    content: block.text,
    fg: theme.colors.text.primary,
    wrapMode: "char",
  });

  box.add(code);

  const highlight = async () => {
    const lines = await highlightSnippet(block.text, block.lang ?? "text");

    if (code.isDestroyed) {
      return;
    }

    code.content = new StyledText(
      lines.flatMap((spans, index) => [
        ...(index === 0 ? [] : [fg(theme.colors.text.primary)("\n")]),
        ...spans.map((span) => ({
          ...fg(span.fg ?? theme.colors.text.primary)(span.text),
          attributes: span.attributes,
        })),
      ])
    );
  };

  void highlight();

  return box;
};

const reportRows = function reportRows(this: Renderable) {
  state.setPreviewRows(this.height);
};

/**
 * A Markdown file rendered as a document. It has no caret, so the pane scrolls by rows. Every block
 * stays mounted, unlike the windowed lists, because a block's height is known only once it is laid
 * out; a block is a paragraph rather than a line, and the viewer's line cap bounds them until `f`
 * loads the whole file.
 */
export const MarkdownPreview = (props: {
  content: string;
  onMouseDown: (event: MouseEvent) => void;
}) => {
  const renderer = useRenderer();

  const syntaxStyle = createMemo(() => {
    const style = SyntaxStyle.fromStyles(proseStyles(), renderer.nativeScene);

    onCleanup(() => {
      style.destroy();
    });

    return style;
  });

  const [document, setDocument] = createSignal<MarkdownRenderable>();
  const [isEmpty, setIsEmpty] = createSignal(false);

  // A file can render nothing: a blank one, link definitions alone (no blocks), or an image without
  // Alt text (a block without text). The height cannot tell, since an empty document is one row tall.
  createEffect(
    on([document, () => props.content], ([node]) => {
      setIsEmpty(
        node?.blocks.every(
          ({ renderable }) =>
            renderable instanceof TextRenderable &&
            renderable.plainText.trim() === ""
        ) ?? false
      );
    })
  );

  const view = {
    rowCount: state.previewRows,
    scrollTop: state.previewScrollTop,
    setScrollTop: (next: number) => {
      state.setPreviewScrollTop(next);
    },
    viewport: state.viewerHeight,
  };

  return (
    <box
      height={state.viewerHeight()}
      flexDirection="row"
      onMouseDown={props.onMouseDown}
      onMouseScroll={windowWheelHandler(view)}
    >
      <box flexGrow={1} height="100%" overflow="hidden">
        <box
          position="absolute"
          top={-state.previewScrollTop()}
          left={0}
          width="100%"
          paddingLeft={1}
          paddingRight={1}
          onSizeChange={reportRows}
        >
          <Show when={isEmpty()}>
            <text fg={theme.colors.text.muted}>nothing to preview</text>
          </Show>
          <markdown
            ref={(node) => {
              setDocument(node);
            }}
            syntaxStyle={syntaxStyle()}
            fg={theme.colors.text.primary}
            width="100%"
            maxWidth={READING_WIDTH}
            tableOptions={{ cellPaddingX: 1, widthMode: "content" }}
            renderBlock={(block) =>
              block.kind === "code" ? codeBlock(renderer, block) : undefined
            }
            content={fenceFrontmatter(props.content)}
          />
        </box>
      </box>
      <ListScrollbar {...view} />
    </box>
  );
};
