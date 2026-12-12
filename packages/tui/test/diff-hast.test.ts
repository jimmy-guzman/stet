import { describe, expect, test } from "bun:test";

import { createTextAttributes, TextAttributes } from "@opentui/core";
import type { RenderDiffFilesResult } from "@pierre/diffs";

import { flattenLineSpans } from "@/diff/hast";

type HastNode = RenderDiffFilesResult["additionLines"][number];

const text = (value: string): HastNode => ({ type: "text", value });

const element = (children: HastNode[], style?: string): HastNode => ({
  children,
  properties: style === undefined ? {} : { style },
  tagName: style === undefined ? "div" : "span",
  type: "element",
});

const span = (color: string, value: string) =>
  element([text(value)], `color:${color}`);

describe("flattenLineSpans", () => {
  test("flattens a line div of colored token spans into ordered spans", () => {
    const line = element([span("#F97583", "const"), span("#79B8FF", " b")]);

    expect(flattenLineSpans(line)).toEqual([
      { fg: "#F97583", text: "const" },
      { fg: "#79B8FF", text: " b" },
    ]);
  });

  test("inherits color from an ancestor span when a child has none", () => {
    const line = element([element([text("nested")], "color:#abcdef")]);

    expect(flattenLineSpans(line)).toEqual([{ fg: "#abcdef", text: "nested" }]);
  });

  test("emits an uncolored span for plain text without a color style", () => {
    const line = element([text("plain")]);

    expect(flattenLineSpans(line)).toEqual([{ text: "plain" }]);
  });

  test("carries a token's font style as text attributes", () => {
    const line = element([
      element([text("strong")], "color:#fff;font-weight:bold"),
      element([text("both")], "color:#fff;font-style:italic;font-weight:700"),
      element([text("gone")], "color:#fff;text-decoration:line-through"),
      span("#fff", "plain"),
    ]);

    expect(flattenLineSpans(line)).toEqual([
      { attributes: TextAttributes.BOLD, fg: "#fff", text: "strong" },
      {
        attributes: createTextAttributes({ bold: true, italic: true }),
        fg: "#fff",
        text: "both",
      },
      { attributes: TextAttributes.STRIKETHROUGH, fg: "#fff", text: "gone" },
      { fg: "#fff", text: "plain" },
    ]);
  });

  test("inherits a font style from an ancestor span", () => {
    const line = element([
      element([span("#abcdef", "nested")], "font-style:italic"),
    ]);

    expect(flattenLineSpans(line)).toEqual([
      { attributes: TextAttributes.ITALIC, fg: "#abcdef", text: "nested" },
    ]);
  });

  test("lets a span's own font style replace its ancestor's", () => {
    const line = element([
      element(
        [element([text("x")], "color:#fff;font-weight:bold")],
        "font-style:italic"
      ),
    ]);

    expect(flattenLineSpans(line)).toEqual([
      { attributes: TextAttributes.BOLD, fg: "#fff", text: "x" },
    ]);
  });

  test("strips a trailing newline from the final span", () => {
    const line = element([span("#fff", "end\n")]);

    expect(flattenLineSpans(line)).toEqual([{ fg: "#fff", text: "end" }]);
  });

  test("returns no spans for a missing or empty line node", () => {
    expect(flattenLineSpans(undefined)).toEqual([]);
    expect(flattenLineSpans(element([]))).toEqual([]);
  });
});
