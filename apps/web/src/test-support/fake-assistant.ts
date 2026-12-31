import {
  type Assistant,
  assistantSchema,
  type DmTalkItem,
  type PersonRoutine,
  personRoutineSchema,
  readDmTalkResponseSchema,
} from "@werft-ai/contracts";
import { json, memberMe } from "./fake-api.ts";
import type { Routes } from "./render-app.tsx";

export const ASSISTANT_ID = "7b8c9d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0e";

export function fakeAssistant(over: Partial<Assistant> = {}): Assistant {
  return assistantSchema.parse({
    id: ASSISTANT_ID,
    name: "Werft 비서",
    character: { kind: "lifebuoy", color: "orange" },
    status: "active",
    emergency_stop: null,
    awaiting_budget: null,
    usable: true,
    ready: true,
    settings: null,
    ...over,
  });
}

export function fakeRoutine(over: Partial<PersonRoutine> = {}): PersonRoutine {
  return personRoutineSchema.parse({
    id: crypto.randomUUID(),
    name: "아침 정리",
    instructions: "오늘 할 일을 세 줄로 정리합니다.",
    schedule: { kind: "daily", time: "09:00" },
    time_zone: "Asia/Seoul",
    state: "on",
    paused_reason: null,
    next_run_at: null,
    replaces_id: null,
    revision: 1,
    created_at: "2026-12-20T00:00:00.000Z",
    last_run: null,
    ...over,
  });
}

/** A member with an assistant they may use, and what they said to it. */
export function assistantWorld(
  assistant: Assistant | null = fakeAssistant(),
  items: readonly DmTalkItem[] = [],
): Routes {
  return {
    "GET /v1/auth/me": () => json(200, memberMe()),
    "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
    "GET /v1/sessions": () => json(200, { items: [], next_cursor: null }),
    "GET /v1/assistant": () => json(200, { assistant }),
    [`GET /v1/agents/${ASSISTANT_ID}/dm/talk`]: () =>
      json(
        200,
        readDmTalkResponseSchema.parse({
          items,
          next_cursor: null,
          topic_id: null,
          in_slack: null,
          hidden_topics: [],
          open: false,
          dm_enabled: true,
          rollout_on: true,
        }),
      ),
    [`GET /v1/agents/${ASSISTANT_ID}/dm/threads`]: () =>
      json(200, { items: [], next_cursor: null }),
  };
}
