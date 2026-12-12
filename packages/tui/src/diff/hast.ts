import { createTextAttributes } from "@opentui/core";
import type { RenderDiffFilesResult } from "@pierre/diffs";
import { Predicate } from "effect";

/*
 * Flattens the per-line HAST that `@pierre/diffs` emits (one <div> per line,
 * children are <span style="color:#rrggbb;font-style:italic">text</span>) into
 * terminal-ready spans. `@pierre/diffs` renders for the DOM; this is the piece
 * it cannot give us. The node type comes from the library's own result, so no
 * `hast` or DOM dependency is needed.
 */

type HastNode = RenderDiffFilesResult["additionLines"][number];

export interface RenderSpan {
  text: string;
  fg?: string;
  /** The theme's font style as OpenTUI `TextAttributes` bits (bold, italic, underline, strikethrough). */
  attributes?: number;
  /** Inside a changed word run of a paired removed/added line (the library's `data-diff-span`). */
  changed?: true;
}

type SpanStyle = Omit<RenderSpan, "text">;

const colorFromStyle = (style: string) =>
  /color:\s*(?<color>#[0-9a-fA-F]{3,8}|[a-zA-Z]+)/u.exec(style)?.groups?.color;

// A theme's `font_style`/`font_weight` (italic comments, bold markdown) arrives as CSS beside the color.
const attributesFromStyle = (style: string) =>
  createTextAttributes({
    bold: /font-weight:\s*(?:bold|[6-9]00)/u.test(style),
    italic: /font-style:\s*italic/u.test(style),
    strikethrough: /text-decoration:[^;]*line-through/u.test(style),
    underline: /text-decoration:[^;]*underline/u.test(style),
  });

const walk = (node: HastNode, inherited: SpanStyle, out: RenderSpan[]) => {
  if (node.type === "text") {
    if (node.value !== "") {
      out.push({ ...inherited, text: node.value });
    }

    return;
  }

  if (node.type !== "element") {
    return;
  }

  const { style } = node.properties;
  const color = Predicate.isString(style) ? colorFromStyle(style) : undefined;
  const fg = color ?? inherited.fg;
  const own = Predicate.isString(style) ? attributesFromStyle(style) : 0;
  // A token span carries its whole style, so its own font style replaces an ancestor's.
  const attributes = own === 0 ? (inherited.attributes ?? 0) : own;

  const next: SpanStyle = {};

  if (fg !== undefined) {
    next.fg = fg;
  }

  if (attributes !== 0) {
    next.attributes = attributes;
  }

  if (inherited.changed === true || "data-diff-span" in node.properties) {
    next.changed = true;
  }

  for (const child of node.children) {
    walk(child, next, out);
  }
};

/**
 * Flatten one line node into ordered spans. A missing node (line absent from the highlighted
 * result) yields no spans so the caller can fall back to plain text.
 */
export const flattenLineSpans = (line: HastNode | undefined): RenderSpan[] => {
  const out: RenderSpan[] = [];

  if (line?.type === "element") {
    for (const child of line.children) {
      walk(child, {}, out);
    }
  }

  const last = out.at(-1);

  if (last !== undefined && last.text.endsWith("\n")) {
    last.text = last.text.slice(0, -1);
  }

  return out;
};
