import { describe, expect, test } from "bun:test";
import {
  type AuthorizationDecision,
  apiErrorResponseSchema,
  listTurnToolCallsResponseSchema,
  type SessionEventPayload,
  type SseEvent,
  sessionEventPayloadSchema,
} from "@werft-ai/contracts";
import { createNeutralizer } from "@werft-ai/platform";
import { installedEventCodecs } from "@werft-ai/runtime-codecs";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerTurnToolCallRoutes } from "./turn-tool-calls.ts";

const createApiApp = recordRouteErrors(
  "routes/sessions/turn-tool-calls.test.ts",
);

const SESSION = crypto.randomUUID();
const HIDDEN = crypto.randomUUID();
const headers = { Authorization: bearerFor("owner-a") };
const neutralize = createNeutralizer(installedEventCodecs);

// What the Claude adapter's mapper publishes, stored as is and read back
// through the installed codecs, as the session reader serves it.
const claude: [string, Record<string, unknown>, number][] = [
  [
    "tool_use",
    {
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_1",
            name: "Bash",
            input: {
              command: "GITHUB_TOKEN=abc123 gh pr create --title x",
              description: "Open the pull request",
            },
          },
        ],
      },
      parent_tool_use_id: null,
    },
    1,
  ],
  [
    "tool_use",
    {
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_2",
            name: "Edit",
            input: { file_path: "src/a.ts", old_string: "a", new_string: "b" },
          },
        ],
      },
      parent_tool_use_id: null,
    },
    2,
  ],
  [
    "tool_result",
    {
      type: "tool_result",
      tool_use_id: "toolu_1",
      content: "boom",
      is_error: true,
    },
    4,
  ],
  [
    "tool_use",
    {
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_3",
            name: "mcp__github__get_issue",
            input: { owner: "o", repo: "r", issue_number: 1 },
          },
        ],
      },
      parent_tool_use_id: null,
    },
    5,
  ],
  [
    "tool_result",
    { type: "tool_result", tool_use_id: "toolu_2", content: "ok" },
    5,
  ],
];

const at = (second: number) =>
  new Date(Date.UTC(2026, 11, 12, 0, 0, second)).toISOString();

const frames: SseEvent[] = claude.map(([event, data, second], index) => {
  const payload = neutralize(
    "claude_agent_sdk",
    sessionEventPayloadSchema.parse({ event, data }),
  ) as SessionEventPayload;
  return {
    id: `c${index + 1}`,
    event: payload.event,
    data: {
      schema_version: 1,
      session_id: SESSION,
      turn_id: "1",
      attempt_id: "att-1",
      occurred_at: at(second),
      data: payload.data,
    },
  } as SseEvent;
});

const app = createApiApp({
  registerRoutes: (router) =>
    registerTurnToolCallRoutes(router, {
      authorization: {
        authorize: async (request) =>
          (request.resource.id === HIDDEN
            ? { outcome: "deny", reason_code: "not_found" }
            : {
                outcome: "allow",
                reason_code: "ok",
              }) as unknown as AuthorizationDecision,
      },
      reader: {
        getSession: async () =>
          ({ spec: { runtime: { kind: "claude_agent_sdk" } } }) as never,
        readEvents: async (_owner, _session, query) =>
          query.turnId === "1" ? { items: frames, more: false } : null,
      },
    }),
});

const path = (sessionId: string, turnId: string) =>
  `/v1/sessions/${sessionId}/turns/${turnId}/tool-calls`;

describe("GET /v1/sessions/{id}/turns/{turn_id}/tool-calls", () => {
  test("a Claude turn's calls, one line each, with only a command's name", async () => {
    const response = await app.request(path(SESSION, "1"), { headers });
    expect(response.status).toBe(200);
    const body = listTurnToolCallsResponseSchema.parse(await response.json());
    expect(body).toEqual({
      session_id: SESSION,
      turn_id: "1",
      items: [
        {
          kind: "run",
          name: "Bash",
          target: "gh",
          is_error: true,
          started_at: at(1),
          duration_ms: 3000,
        },
        {
          kind: "edit",
          name: "Edit",
          target: "src/a.ts",
          is_error: false,
          started_at: at(2),
          duration_ms: 3000,
        },
        {
          kind: "other",
          name: "mcp__github__get_issue",
          target: null,
          is_error: null,
          started_at: at(5),
          duration_ms: null,
        },
      ],
    });
    expect(JSON.stringify(body)).not.toContain("abc123");
  });

  test("a session the caller may not read and a turn it does not have answer 404 alike", async () => {
    for (const [sessionId, turnId] of [
      [HIDDEN, "1"],
      [SESSION, "2"],
    ] as const) {
      const response = await app.request(path(sessionId, turnId), {
        headers,
      });
      expect(response.status).toBe(404);
      expect(
        apiErrorResponseSchema.parse(await response.json()).error.code,
      ).toBe("NOT_FOUND");
    }
  });
});
