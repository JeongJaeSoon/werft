import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { CodedError } from "@werft-ai/runtime-core";
import {
  fromEngine,
  loggedAs,
  loggedError,
  loggedMessageOf,
  messageOf,
  quoting,
  quotingOf,
  withoutPath,
} from "./message-of.ts";

test("extracts an Error message", () => {
  expect(messageOf(new Error("failed"))).toBe("failed");
});

test("preserves a string", () => {
  expect(messageOf("failed")).toBe("failed");
});

test("a sentence that quotes has a second one with nothing quoted in it", () => {
  expect(quoting((quote) => `${quote("a.txt")} is over 5 bytes`)).toEqual({
    text: "a.txt is over 5 bytes",
    logged: "… is over 5 bytes",
  });
  expect(withoutPath('file "a b" cannot be read', "a b")).toEqual({
    text: 'file "a b" cannot be read',
    logged: "file … cannot be read",
  });
});

test("an error given words for the log keeps its own message", () => {
  const error = loggedAs(new Error("fatal: a.txt"), "git add failed");
  expect(quotingOf(error)).toEqual({
    text: "fatal: a.txt",
    logged: "git add failed",
  });
  expect(loggedError(error)).toBe("git add failed");
  const plain = new Error("no words of its own");
  expect(loggedError(plain)).toBe(plain);
});

test("a file error is logged as its code and call, without the path", async () => {
  const error = await readFile("/nowhere/a-name").catch((caught) => caught);
  expect(messageOf(error)).toContain("a-name");
  expect(loggedMessageOf(error)).toBe("ENOENT: open");
});

test("an engine's error is logged by its kind, and the worker's own as it is", () => {
  expect(loggedMessageOf(fromEngine(new TypeError("what it said")))).toBe(
    "The engine failed (TypeError)",
  );
  expect(loggedMessageOf(fromEngine("what it said"))).toBe("The engine failed");
  const own = new CodedError("EXTENSION_INVALID", "a sentence of ours");
  expect(loggedMessageOf(fromEngine(own))).toBe("a sentence of ours");
});
