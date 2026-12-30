import { expect, test } from "bun:test";
import type { TurnSummary } from "@werft-ai/contracts";
import type { StandingFact } from "./standing-notices.ts";
import { turnNotices } from "./turn-notices.ts";

const read = (
  turn: Partial<
    Pick<TurnSummary, "status" | "terminal_reason" | "mcp_refusals">
  >,
  ...facts: StandingFact[]
) =>
  turnNotices(
    { status: "failed", terminal_reason: null, ...turn },
    facts.includes.bind(facts),
  );

test("a cut-off turn asks to be carried on until its work goes on or its session is over", () => {
  const cut = { terminal_reason: "worker_gone" };
  const standing = (...facts: StandingFact[]) => read(cut, ...facts);
  expect(standing()).toEqual([{ name: "cut_off", standing: "up" }]);
  expect(standing("gone_on", "later_turn_open")).toEqual([
    { name: "cut_off", standing: "went_on" },
  ]);
  for (const [came_to, ...facts] of [
    ["broke_off", "later_turn", "gone_on"],
    ["broke_off", "gone_on"],
    ["finished", "later_turn", "gone_on", "later_turn_done"],
    // Another turn runs since, and its session closed after.
    ["finished", "later_turn", "later_turn_done", "later_turn_open"],
    ["finished", "later_turn", "later_turn_done", "session_over"],
  ] as const) {
    expect(standing(...facts)).toEqual([
      { name: "cut_off", standing: "went_on", came_to },
    ]);
  }
  expect(standing("later_turn", "session_over")).toEqual([
    { name: "cut_off", standing: "over" },
  ]);
  expect(read({ terminal_reason: "engine_error" })).toEqual([]);
  expect(read({ ...cut, status: "completed" })).toEqual([]);
});

test("a person is asked for their own account alone, and no longer once that is over", () => {
  const refused = {
    status: "completed",
    mcp_refusals: [
      { server: "linear", reason: "reconnect", account: "own" },
      { server: "notion", reason: "not_connected" },
      { server: "drive", reason: "reconnect", account: "workspace" },
      { server: "github", reason: "blocked" },
    ],
  } as unknown as TurnSummary;
  expect(read(refused)).toEqual([
    {
      name: "reconnect_account",
      standing: "up",
      server: "linear",
      only_you: true,
    },
    {
      name: "connect_account",
      standing: "up",
      server: "notion",
      only_you: true,
    },
  ]);
  expect(read(refused, "ask_over")).toEqual([]);
});
