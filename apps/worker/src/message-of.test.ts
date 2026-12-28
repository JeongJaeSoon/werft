import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { CodedError, WorkerGatewayRequestError } from "@werft-ai/runtime-core";
import {
  fromEngine,
  inOwnWords,
  lastError,
  loggedAs,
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
  expect(lastError(error).error.message).toBe("git add failed");
});

test("a startup step's error is in the worker's own words to the end", () => {
  const required = () => {
    throw new Error("WORKER_GATEWAY_URL is required");
  };
  const caught = (() => {
    try {
      return inOwnWords(required);
    } catch (error) {
      return error;
    }
  })();
  expect(lastError(caught).error.message).toBe(
    "WORKER_GATEWAY_URL is required",
  );
});

test("an error nobody caught is its kind and the places in its stack", () => {
  const message = "what it said\n    at the harbour (quiet:1:2)";
  const last = lastError(new TypeError(message));
  expect(last.error).toMatchObject({
    name: "TypeError",
    message: "No words of its own",
  });
  expect(last.error.stack).toBeUndefined();
  expect(last.at[0]).toMatch(/message-of\.test\.ts:\d+$/);
  expect(last.at.join("\n")).not.toContain("quiet");
  const renamed = new Error("said first");
  // The engine writes the stack when it is first read.
  expect(renamed.stack).toContain("said first");
  renamed.message = "said later";
  expect(lastError(renamed).at).toEqual([]);
  renamed.name = "a sentence of its own";
  expect(lastError(renamed).error.name).toBe("Error");
  const refused = new WorkerGatewayRequestError(403, "FORBIDDEN", "no", false);
  expect(lastError(refused).error).toMatchObject({
    name: "WorkerGatewayRequestError",
    message: "No words of its own",
    code: "FORBIDDEN",
    retryable: false,
  });
  expect(lastError("a sentence").error.message).toBe("No words of its own");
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
