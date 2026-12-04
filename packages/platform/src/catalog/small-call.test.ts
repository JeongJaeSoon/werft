import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import {
  smallCallBody,
  smallCallHeaders,
  smallCallText,
  smallCallUrl,
} from "./small-call.ts";

const SRC = join(import.meta.dir, "..");

describe("a small call", () => {
  test("goes to the proxy's provider route for Messages", () => {
    expect(smallCallUrl("http://egress-proxy:3129/")).toBe(
      "http://egress-proxy:3129/provider/v1/messages",
    );
  });

  test("carries the call's own key and the Messages version, nothing else", () => {
    expect(smallCallHeaders("wet_abc")).toEqual({
      "content-type": "application/json",
      "anthropic-version": "2023-06-01",
      "x-api-key": "wet_abc",
    });
  });

  test("writes its body as the titler and conversation calls always have, field for field", () => {
    expect(
      smallCallBody({
        messages: [{ role: "user", content: "hi" }],
        system: "be brief",
        maxTokens: 64,
        model: "claude-sonnet-5",
      }),
    ).toBe(
      '{"model":"claude-sonnet-5","max_tokens":64,"system":"be brief","messages":[{"role":"user","content":"hi"}]}',
    );
  });

  test("reads the text blocks of an answer, joined, and null for anything else", () => {
    expect(
      smallCallText({
        content: [
          { type: "text", text: "a" },
          { type: "tool_use", text: "x" },
          { type: "text", text: "b" },
        ],
      }),
    ).toBe("ab");
    expect(smallCallText({ content: [] })).toBeNull();
    expect(smallCallText({ content: "ab" })).toBeNull();
    expect(smallCallText(null)).toBeNull();
  });
});

function sources(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...sources(path));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      found.push(path);
    }
  }
  return found;
}

function messagesPathLiterals(file: string): number[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const lines: number[] = [];
  const visit = (node: ts.Node) => {
    if (
      (ts.isStringLiteralLike(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)) &&
      node.text.includes("/v1/messages")
    ) {
      lines.push(
        source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return lines;
}

// Parses every platform source; a slow CI runner outlasts bun's 5s default.
test("no platform source outside catalog writes the Messages path itself", () => {
  const found = sources(SRC)
    .filter((file) => !relative(SRC, file).startsWith("catalog/"))
    .flatMap((file) =>
      messagesPathLiterals(file).map(
        (line) => `${relative(SRC, file)}:${line}`,
      ),
    );
  expect(found).toEqual([]);
}, 60_000);
