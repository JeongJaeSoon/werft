import { describe, expect, test } from "bun:test";
import { markdownLines } from "@werft-ai/platform";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { parse, postprocess, preprocess } from "micromark";

/** The headings and the fenced code of the document itself, by line, as micromark reads them. */
function parsed(text: string) {
  const headings: string[] = [];
  const code: number[] = [];
  let inside = 0;
  const containers = ["blockQuote", "listOrdered", "listUnordered"];
  for (const [kind, token] of postprocess(
    parse()
      .document()
      .write(preprocess()(text, undefined, true)),
  )) {
    if (containers.includes(token.type)) inside += kind === "enter" ? 1 : -1;
    if (kind !== "enter") continue;
    const { start, end } = token;
    if (token.type === "codeFenced") {
      // A block its container ends stops at the start of the line after it.
      const last = end.column === 1 && end.line > start.line ? 1 : 0;
      for (let line = start.line; line <= end.line - last; line += 1) {
        code.push(line);
      }
    }
    if (inside > 0) continue;
    if (token.type === "atxHeading" || token.type === "setextHeading") {
      headings.push(`${start.line}-${end.line}`);
    }
  }
  return { headings, code };
}

/** A quote is passed over whole, its code with it; a blank line says nothing. */
const PASSED = /^\s*(?:>|$)/;

function read(text: string) {
  const headings: string[] = [];
  const code: number[] = [];
  markdownLines(text).lines.forEach((line, at) => {
    if (line.heading && line.heading.level < 7) {
      headings.push(`${at + 1}-${at + line.heading.lines}`);
    }
    if (line.code && !PASSED.test(line.text)) code.push(at + 1);
  });
  return { headings, code };
}

const PIECES = [
  "",
  "",
  "text",
  "## Title",
  "### Sub ##",
  "#no",
  "---",
  "===",
  "***",
  "```",
  "```sh",
  "````",
  "~~~",
  "```npm test``` passes",
  "- item",
  "-",
  "- ```sh",
  "- - ```",
  "1. one",
  "1. ```sh",
  "2. two",
  "10) ten",
  "> quote",
  "> ```",
  "> - ```",
  "<details>",
  "</details>",
  "<summary>x</summary>",
  "<!-- note -->",
  "<!-- open",
  "close -->",
  "<pre>",
  "</pre>",
  "<span>",
  "<span>word</span>",
  "**Bold**",
];
const INDENTS = ["", "", "", " ", "  ", "   ", "    ", "     ", "\t"];

describe("Markdown read line by line", () => {
  test("property: headings and fenced code are where a full parser finds them", () => {
    const line = fc
      .tuple(fc.constantFrom(...INDENTS), fc.constantFrom(...PIECES))
      .map(([indent, piece]) => `${indent}${piece}`);
    assertProperty(
      fc.property(fc.array(line, { maxLength: 9 }), (lines) => {
        const text = lines.join("\n");
        // Text under a quote's paragraph goes on with it; read as its own
        // paragraph here, which ends a section sooner, never later.
        fc.pre(
          !lines.some((one, at) => /^\s*>/.test(one) && lines[at + 1]?.trim()),
        );
        // micromark lets only "1." start a list under indented code; GitHub's
        // parser, and the specification, any number.
        fc.pre(!/^(?: {4}|\t).*\n\s*(?:\d+[.)]|-$)/m.test(text));
        // After text that goes on with an item from outside it, micromark
        // starts no block inside the item; the specification does.
        fc.pre(
          !lines.some(
            (one, at) =>
              /^ {0,4}(?:text|===|#no|```npm|<\/pre|<span|\*\*B)/.test(one) &&
              lines[at - 1]?.trim() &&
              lines.slice(0, at).some((before) => /^\s*[-\d]/.test(before)),
          ),
        );
        const { headings, code } = parsed(text);
        expect({ text, ...read(text) }).toEqual({
          text,
          headings,
          code: code.filter((at) => !PASSED.test(lines[at - 1] ?? "")),
        });
      }),
      { runs: 20_000 },
    );
  }, 60_000);
});
