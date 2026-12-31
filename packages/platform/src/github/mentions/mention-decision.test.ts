import { describe, expect, test } from "bun:test";
import {
  mentionDecisionSystem,
  readMentionDecision,
} from "./mention-decision.ts";

const answer = (fields: Record<string, unknown>) =>
  JSON.stringify({
    body: null,
    goal: null,
    done_when: null,
    asks_change: false,
    reason: "",
    ...fields,
  });

describe("what a comment becomes", () => {
  test("handing it over is only to be had where a task has the place", () => {
    const text = answer({ decision: "route_to_task", asks_change: true });
    expect(readMentionDecision(text, true)).toEqual({
      tool: "route_to_task",
      asksChange: true,
    });
    expect(readMentionDecision(text, false)).toBeNull();

    const scene = {
      repository: "acme/webapp",
      number: 7,
      kind: "pull request",
    } as const;
    expect(mentionDecisionSystem({ ...scene, held: true }, "")).toContain(
      '"route_to_task"',
    );
    expect(mentionDecisionSystem({ ...scene, held: false }, "")).not.toContain(
      "route_to_task",
    );
  });

  test("the model names no session: one it adds is dropped", () => {
    const read = readMentionDecision(
      answer({ decision: "route_to_task", session_id: "another", task: 3 }),
      true,
    );
    expect(read).toEqual({ tool: "route_to_task", asksChange: false });
  });

  test("an answer with nothing to say, or work with no goal, is none", () => {
    expect(
      readMentionDecision(answer({ decision: "reply", body: " " }), true),
    ).toBeNull();
    expect(
      readMentionDecision(answer({ decision: "spawn_task" }), true),
    ).toBeNull();
    expect(readMentionDecision("I would reply.", true)).toBeNull();
  });
});
