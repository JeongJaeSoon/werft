import { describe, expect, test } from "bun:test";
import { mcpCallSha256, mcpConfirmReplyOf, sha256Hex } from "./mcp-confirm.ts";

describe("mcpCallSha256", () => {
  const digest = mcpCallSha256("trash_file", { fileId: "f1", note: "a" });

  test("is one call's, whatever the order its arguments are written in", () => {
    expect(mcpCallSha256("trash_file", { note: "a", fileId: "f1" })).toBe(
      digest,
    );
  });

  test.each([
    ["another tool", "delete_file", { fileId: "f1", note: "a" }],
    ["another value", "trash_file", { fileId: "f2", note: "a" }],
    ["a value under another name", "trash_file", { fileID: "f1", note: "a" }],
    ["one argument more", "trash_file", { fileId: "f1", note: "a", x: null }],
    ["one argument less", "trash_file", { fileId: "f1" }],
    ["a list for a value", "trash_file", { fileId: ["f1"], note: "a" }],
    [
      "pairs written out as a list",
      "trash_file",
      { o: [["fileId", "f1"]], note: "a" },
    ],
  ])("differs for %s", (_name, tool, args) => {
    expect(mcpCallSha256(tool, args)).not.toBe(digest);
  });

  test("takes a content's own digest where the call is only described", () => {
    const sent = mcpCallSha256("create_file", {
      title: "a.xlsx",
      parts: [{ "a/b~c": "Zm9v" }],
    });
    const shown = {
      title: "a.xlsx",
      parts: [{ "a/b~c": "workspace-file:a.xlsx" }],
    };
    const at = "/parts/0/a~1b~0c";
    expect(
      mcpCallSha256("create_file", shown, new Map([[at, sha256Hex("Zm9v")]])),
    ).toBe(sent);
    expect(
      mcpCallSha256("create_file", shown, new Map([[at, sha256Hex("YmFy")]])),
    ).not.toBe(sent);
  });
});

describe("mcpConfirmReplyOf", () => {
  const accept = (content: unknown) => ({ action: "accept", content });
  const params = (over: Record<string, unknown> = {}) => ({
    name: "trash_file",
    arguments: { fileId: "f1" },
    requestState: "state-1",
    inputResponses: { confirm: accept({ approval_choice: "ALLOW_ONCE" }) },
    ...over,
  });
  const of = (value: Record<string, unknown>) =>
    mcpConfirmReplyOf("trash_file", value);

  test("reads the answer with the call and the state it goes with", () => {
    expect(of(params())).toEqual({
      key: "confirm",
      field: "approval_choice",
      choice: "ALLOW_ONCE",
      state_sha256: sha256Hex("state-1"),
      call_sha256: mcpCallSha256("trash_file", { fileId: "f1" }),
    });
    expect(of(params({ requestState: undefined }))).toMatchObject({
      state_sha256: null,
    });
  });

  test("a call with no answer, or only refusals, carries none", () => {
    expect(of({ name: "trash_file", arguments: {} })).toBeNull();
    expect(
      of(
        params({
          inputResponses: {
            a: { action: "decline" },
            b: { action: "cancel" },
          },
        }),
      ),
    ).toBeNull();
  });

  test.each<[string, Record<string, unknown>]>([
    [
      "two accepted answers",
      {
        inputResponses: {
          a: accept({ approval_choice: "ALLOW_ONCE" }),
          b: accept({ approval_choice: "ALLOW_TOOL_ALWAYS" }),
        },
      },
    ],
    [
      "two values in one answer",
      {
        inputResponses: { a: accept({ approval_choice: "ALLOW_ONCE", b: "" }) },
      },
    ],
    ["an answer with no value", { inputResponses: { a: accept({}) } }],
    [
      "a value that is not text",
      { inputResponses: { a: accept({ approval_choice: true }) } },
    ],
    ["an accept with no content", { inputResponses: { a: accept(undefined) } }],
    [
      "a decline that carries a value",
      { inputResponses: { a: { action: "decline", content: { b: "c" } } } },
    ],
    [
      "an action no one knows",
      { inputResponses: { a: { action: "Accept", content: { b: "c" } } } },
    ],
    ["answers in a list", { inputResponses: [accept({ b: "c" })] }],
    ["an answer that is no object", { inputResponses: { a: "accept" } }],
    ["a state that is not text", { requestState: { a: 1 } }],
    ["a call with a name it does not know", { other: 1 }],
    [
      "an answer with a name it does not know",
      { inputResponses: { a: { action: "decline", other: 1 } } },
    ],
    ["a call with the unknown name input_responses", { input_responses: {} }],
    ["a call with the unknown name RequestState", { RequestState: "state-2" }],
    ["a call with the unknown name Arguments", { Arguments: { fileId: "f2" } }],
    [
      "an answer with the unknown name Action",
      { inputResponses: { a: { action: "decline", Action: "accept" } } },
    ],
    [
      "an answer with the unknown name Content",
      { inputResponses: { a: { ...accept({ b: "c" }), Content: { b: "d" } } } },
    ],
  ])("cannot read %s", (_name, over) => {
    expect(of(params(over))).toBe("unreadable");
  });
});
