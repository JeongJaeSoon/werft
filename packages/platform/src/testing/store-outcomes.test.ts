import { describe, expect, test } from "bun:test";
import { SessionServiceError } from "../access-control/service-errors.ts";
import {
  answerOf,
  type OutcomeRow,
  outsideTypeRows,
} from "./store-outcomes.ts";

describe("store-outcome table helpers", () => {
  test("an answer is what the write gave back: a refusal's bytes, another throw's class, or the value", async () => {
    expect(
      await answerOf(async () => {
        throw new SessionServiceError("NOT_FOUND", "Resource not found");
      }),
    ).toEqual({
      code: "NOT_FOUND",
      message: "Resource not found",
      status: 404,
      retry: undefined,
      details: null,
    });
    expect(
      await answerOf(async () => {
        throw new TypeError("no member");
      }),
    ).toEqual({ thrown: "TypeError" });
    expect(await answerOf(async () => ({ id: 1 }))).toEqual({ id: 1 });
  });

  const ROWS: OutcomeRow<"a" | "b" | "c">[] = [
    ["a", { outcome: "gone" }, { code: "NOT_FOUND" }],
    ["b", { outcome: "gone" }, { code: "NOT_FOUND" }],
    ["a", { outcome: "busy" }, { code: "REVISION_CONFLICT" }],
    ["b", { outcome: "busy" }, { code: "CONFLICT_OF_B" }],
  ];

  test("a kind outside a write's type takes the answer every other write gives it", () => {
    expect(outsideTypeRows(ROWS, { c: ["gone"] })).toEqual([
      ["c", { outcome: "gone" }, { code: "NOT_FOUND" }],
    ]);
  });

  test("a kind no other write has, or one the other writes answer differently, is written out instead", () => {
    expect(() => outsideTypeRows(ROWS, { c: ["lost"] })).toThrow(
      "c → lost: no other write has this kind",
    );
    expect(() => outsideTypeRows(ROWS, { c: ["busy"] })).toThrow(
      "c → busy: the other writes differ; write the row out",
    );
  });
});
