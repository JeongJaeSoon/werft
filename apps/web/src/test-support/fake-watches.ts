import type { components } from "@werft-ai/client";
import type { Wait, Watch } from "../components/watched-wait.tsx";
import { AGENT_ID } from "./fake-agents.ts";
import { json, USER_ID } from "./fake-api.ts";

// Lines of GET /v1/watches, for every screen that lists them.

type FollowUp = components["schemas"]["ListFollowUpsResponse"]["items"][number];
export type WaitEvent = Wait["events"][number];

export const THREAD_URL =
  "https://example.slack.com/archives/C01/p1700000000000100";
export const PULL_URL = "https://github.com/hanbit/payments/pull/491";
export const SET_AT = "2026-12-14T03:00:00.000Z";
export const WATCHED_SESSION_ID = crypto.randomUUID();

const thread = {
  team_id: "T01",
  channel_id: "C01",
  thread_ts: "1700000000.000100",
  url: THREAD_URL,
};

export function followUp(
  over: Partial<FollowUp> = {},
  sessionId: string | null = null,
): Watch & { type: "follow_up" } {
  return {
    type: "follow_up",
    agent_id: AGENT_ID,
    session_id: sessionId,
    follow_up: {
      id: crypto.randomUUID(),
      state: "pending",
      end_reason: null,
      due_at: "2026-12-17T00:00:00.000Z",
      created_at: SET_AT,
      ended_at: null,
      held_at: null,
      asked_by: { kind: "user", user_id: USER_ID },
      ended_by_user_id: null,
      armed_turn_id: crypto.randomUUID(),
      woken_turn_id: null,
      slack_thread: thread,
      note: "PR 리뷰가 달렸는지 본다",
      ...over,
    },
  };
}

export function wait(over: Partial<Wait> = {}): Watch & { type: "wait" } {
  return {
    type: "wait",
    wait: {
      id: crypto.randomUUID(),
      agent_id: AGENT_ID,
      session_id: WATCHED_SESSION_ID,
      state: "waiting",
      held_reason: null,
      connection_refused: false,
      end_reason: null,
      target: {
        kind: "pr_checks",
        repository: "hanbit/payments",
        pull_request_number: 491,
        branch: null,
        url: PULL_URL,
      },
      asked_by: { kind: "user", user_id: USER_ID },
      created_at: SET_AT,
      expires_at: "2026-12-21T03:00:00.000Z",
      held_at: null,
      ended_at: null,
      slack_thread: thread,
      note: "실패하면 고쳐서 다시 올리기",
      events: [],
      ...over,
    },
  };
}

export const waitEvent = (over: Partial<WaitEvent>): WaitEvent => ({
  id: crypto.randomUUID(),
  kind: "pr_checks",
  received_at: "2026-12-14T04:00:00.000Z",
  state: "received",
  drop_reason: null,
  turn_id: null,
  checks: null,
  review: null,
  merged: null,
  push_failure: null,
  ...over,
});

export const watchPage = (
  items: readonly Watch[],
  open = items.length,
  ended = 0,
) =>
  json(200, {
    items,
    next_cursor: null,
    open_count: open,
    ended_count: ended,
  });

/** Answers the open and the ended read apart, as the API does. */
export const watchServer =
  (open: readonly Watch[], ended: readonly Watch[] = []) =>
  (request: Request) =>
    watchPage(
      new URL(request.url).searchParams.get("state") === "ended" ? ended : open,
      open.length,
      ended.length,
    );
