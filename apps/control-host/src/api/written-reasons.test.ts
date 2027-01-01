import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  adminClosePullRequestsRequestSchema,
  adminTerminateSessionRequestSchema,
  agentEmergencyStopRequestSchema,
  auditReadRequestSchema,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  closeSessionRequestSchema,
  conversationAuditReadResponseSchema,
  createEgressAllowRequestSchema,
  decideEgressAllowRequestSchema,
  deleteConversationRequestSchema,
  emergencyStopSlackBindingRequestSchema,
  hideConversationRequestSchema,
  MASKED_HEADER_NAME,
  patchSlackBindingRequestSchema,
  pauseSessionRequestSchema,
  postSessionAnswerInputSchema,
  putSlackBindingRequestSchema,
  recoveryDecisionRequestSchema,
  reenableSlackBindingRequestSchema,
  restoreHiddenConversationRequestSchema,
  returnOpenEgressAllowRequestsSchema,
  reviewAchievementRequestSchema,
  revokeMemberApiKeyRequestSchema,
  setAccessRequestSchema,
  terminateSessionRequestSchema,
  workspaceEmergencyStopRequestSchema,
} from "@werft-ai/contracts";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import type { z } from "zod";
import { fakeWebSessions } from "../testing/web-session.ts";
import { createApiApp, parseJsonBody, WRITTEN_REASON_FIELDS } from "./app.ts";
import { generateApiKey } from "./keys.ts";
import { registerConversationTurnRoutes } from "./routes/surface/conversation-turns.ts";

// A key of the platform's own shape, new each run.
const PASTED = generateApiKey();
const WRITTEN = `it was ${PASTED} in the channel`;
const SHOWN = "it was [REDACTED] in the channel";

type Field = (typeof WRITTEN_REASON_FIELDS)[number];
interface Case {
  readonly routes: readonly string[];
  readonly field: Field;
  readonly schema: z.ZodType;
  /** The rest of a body the schema takes. */
  readonly body: Record<string, unknown>;
}

const id = () => crypto.randomUUID();
const revision = { expected_revision: 1 };
const RECOVERY = [
  "POST /v1/workspace/sessions/{id}/recovery-decisions",
  "POST /v1/sessions/{id}/recovery-decisions",
];
const AUDIT_READ = [
  "POST /v1/sessions/{id}/audit-read",
  "POST /v1/sessions/{id}/turns/{turn_id}/audit-tool-calls",
  "POST /v1/conversations/{conversation_id}/audit-read",
];

// Every field of a request body in which a person writes why.
const CASES: readonly Case[] = [
  {
    routes: [
      "POST /v1/workspaces/{id}/emergency-stop",
      "POST /v1/workspaces/{id}/reenable",
    ],
    field: "reason",
    schema: workspaceEmergencyStopRequestSchema,
    body: {},
  },
  {
    routes: [
      "POST /v1/agents/{id}/emergency-stop",
      "POST /v1/agents/{id}/reenable",
    ],
    field: "reason",
    schema: agentEmergencyStopRequestSchema,
    body: {},
  },
  {
    routes: ["POST /v1/agents/{id}/slack-bindings/{binding_id}/emergency-stop"],
    field: "reason",
    schema: emergencyStopSlackBindingRequestSchema,
    body: {},
  },
  {
    routes: ["POST /v1/agents/{id}/slack-bindings/{binding_id}/reenable"],
    field: "reason",
    schema: reenableSlackBindingRequestSchema,
    body: {},
  },
  {
    routes: ["PUT /v1/agents/{id}/slack-bindings"],
    field: "reason",
    schema: putSlackBindingRequestSchema,
    body: { channel_id: null, channel_kind: "dm", mode: "on" },
  },
  {
    routes: ["PATCH /v1/agents/{id}/slack-bindings"],
    field: "reason",
    schema: patchSlackBindingRequestSchema,
    body: { channel_id: "C0OPS", mode: "on" },
  },
  {
    routes: ["POST /v1/workspace/sessions/{id}/terminate"],
    field: "justification",
    schema: adminTerminateSessionRequestSchema,
    body: revision,
  },
  {
    routes: RECOVERY,
    field: "reason",
    schema: recoveryDecisionRequestSchema,
    body: { ...revision, decision: "abandon", target_turn_id: id() },
  },
  {
    routes: RECOVERY,
    field: "evidence_ref",
    schema: recoveryDecisionRequestSchema,
    body: {
      ...revision,
      decision: "confirm_completed",
      target_turn_id: id(),
      reason: "checked",
    },
  },
  {
    routes: ["POST /v1/sessions/{id}/pause"],
    field: "reason",
    schema: pauseSessionRequestSchema,
    body: revision,
  },
  {
    routes: ["POST /v1/sessions/{id}/close"],
    field: "reason",
    schema: closeSessionRequestSchema,
    body: revision,
  },
  {
    routes: ["POST /v1/sessions/{id}/terminate"],
    field: "reason",
    schema: terminateSessionRequestSchema,
    body: revision,
  },
  {
    routes: ["POST /v1/sessions/{id}/answers"],
    field: "reason",
    schema: postSessionAnswerInputSchema,
    body: { request_id: id(), kind: "permission", action: "deny" },
  },
  {
    routes: ["POST /v1/workspace/sessions/{id}/pull-requests/close"],
    field: "justification",
    schema: adminClosePullRequestsRequestSchema,
    body: {},
  },
  {
    routes: ["POST /v1/workspace/hidden-conversations"],
    field: "justification",
    schema: hideConversationRequestSchema,
    body: { conversation: id() },
  },
  {
    routes: ["POST /v1/workspace/hidden-conversations/{id}/restore"],
    field: "justification",
    schema: restoreHiddenConversationRequestSchema,
    body: {},
  },
  {
    routes: ["POST /v1/workspace/conversation-deletions"],
    field: "justification",
    schema: deleteConversationRequestSchema,
    body: { conversation: id() },
  },
  {
    routes: AUDIT_READ,
    field: "justification",
    schema: auditReadRequestSchema,
    body: {},
  },
  {
    routes: AUDIT_READ,
    field: "justification_reference",
    schema: auditReadRequestSchema,
    body: {},
  },
  {
    routes: ["POST /v1/members/{user_id}/api-keys/{key_id}/revoke"],
    field: "reason",
    schema: revokeMemberApiKeyRequestSchema,
    body: {},
  },
  {
    routes: [
      "POST /v1/members/{user_id}/disable",
      "POST /v1/members/{user_id}/enable",
      "POST /v1/users/{user_id}/disable",
      "POST /v1/users/{user_id}/enable",
    ],
    field: "reason",
    schema: setAccessRequestSchema,
    body: {},
  },
  {
    routes: ["POST /v1/workspace/egress-allow-requests/{id}/decision"],
    field: "reason",
    schema: decideEgressAllowRequestSchema,
    body: { decision: "return" },
  },
  {
    routes: ["POST /v1/workspace/egress-allow-requests/return-open"],
    field: "reason",
    schema: returnOpenEgressAllowRequestsSchema,
    body: {},
  },
  {
    routes: ["POST /v1/agents/{id}/egress-allow-requests"],
    field: "note",
    schema: createEgressAllowRequestSchema,
    body: { host: "api.example.invalid", port: 443 },
  },
  {
    routes: ["POST /v1/achievements/{id}/review"],
    field: "note",
    schema: reviewAchievementRequestSchema,
    body: { action: "reject" },
  },
];

type Property = { enum?: unknown[]; anyOf?: { enum?: unknown[] }[] };

/** `METHOD path field` of every /v1 body field the document names so. */
function documentedFields(): string[] {
  const document = JSON.parse(
    readFileSync(
      join(import.meta.dir, "../../../../docs/openapi.json"),
      "utf8",
    ),
  );
  const names = (node: Record<string, unknown> | undefined): string[] => {
    if (!node) return [];
    if (typeof node.$ref === "string") {
      return names(
        document.components.schemas[node.$ref.split("/").pop() ?? ""],
      );
    }
    const parts = [node.allOf, node.anyOf, node.oneOf].flatMap(
      (list) => (list as Record<string, unknown>[] | undefined) ?? [],
    );
    // A reason chosen from a list is not written.
    const written = Object.entries(
      (node.properties as Record<string, Property> | undefined) ?? {},
    ).filter(([, property]) =>
      (property.anyOf ?? [property]).every((one) => one.enum === undefined),
    );
    return [...written.map(([name]) => name), ...parts.flatMap(names)];
  };
  const found = new Set<string>();
  for (const [path, methods] of Object.entries(document.paths)) {
    if (!path.startsWith("/v1/")) continue;
    for (const [method, operation] of Object.entries(
      methods as Record<string, { requestBody?: { content?: object } }>,
    )) {
      for (const media of Object.values(operation.requestBody?.content ?? {})) {
        for (const name of names(media.schema)) {
          if ((WRITTEN_REASON_FIELDS as readonly string[]).includes(name)) {
            found.add(`${method.toUpperCase()} ${path} ${name}`);
          }
        }
      }
    }
  }
  return [...found].sort();
}

const sink = new MemoryLogSink();
const web = fakeWebSessions(id());
const cookie = web.cookieFor("owner");
const conversationReads: unknown[] = [];
const app = createApiApp({
  identity: web.identity,
  logger: new StructuredLogger({ sinks: [sink] }),
  registerRoutes(router) {
    registerConversationTurnRoutes(router, {
      async auditReadConversation(_caller, conversationId, body) {
        conversationReads.push(body);
        return conversationAuditReadResponseSchema.parse({
          conversation: { id: conversationId, kind: "dm", agent_id: id() },
          items: [],
          next_cursor: null,
        });
      },
      listConversationTurns: () => Promise.reject(new Error("not called")),
      readConversationTurn: () => Promise.reject(new Error("not called")),
    });
    for (const [index, one] of CASES.entries()) {
      router.post(`/written/${index}`, async (context) =>
        context.json(
          (await parseJsonBody(context, one.schema)) as Record<string, unknown>,
        ),
      );
    }
  },
});
const send = (index: number, body: unknown) =>
  app.request(`/v1/written/${index}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: cookie,
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
    },
    body: JSON.stringify(body),
  });

describe("a key pasted into a field a person writes why in", () => {
  test("every such field of the API document has a case here", () => {
    expect(
      [
        ...new Set(
          CASES.flatMap((one) =>
            one.routes.map((route) => `${route} ${one.field}`),
          ),
        ),
      ].sort(),
    ).toEqual(documentedFields());
  });

  test("the conversation audit read is handed the reason already masked", async () => {
    const response = await app.request(`/v1/conversations/${id()}/audit-read`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
        [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      },
      body: JSON.stringify({
        justification_category: "security_incident",
        justification: WRITTEN,
        justification_reference: WRITTEN,
        topic_id: null,
      }),
    });
    expect(response.status).toBe(200);
    expect(conversationReads).toMatchObject([
      { justification: SHOWN, justification_reference: SHOWN },
    ]);
  });

  test("a body that is `null` is refused as any other wrong body", async () => {
    expect((await send(0, null)).status).toBe(400);
  });

  for (const [index, one] of CASES.entries()) {
    const name = `${one.routes[0]} ${one.field}`;

    test(`${name}: reaches the handler masked, and the answer says so`, async () => {
      const response = await send(index, { ...one.body, [one.field]: WRITTEN });
      expect(response.status).toBe(200);
      expect(response.headers.get(MASKED_HEADER_NAME)).toBe("true");
      const read = (await response.json()) as Record<string, unknown>;
      expect(read[one.field]).toBe(SHOWN);

      const plain = await send(index, { ...one.body, [one.field]: "a leak" });
      expect(plain.status).toBe(200);
      expect(plain.headers.get(MASKED_HEADER_NAME)).toBeNull();
    });

    test(`${name}: a refused body puts the key in no error and no log`, async () => {
      const response = await send(index, {
        ...one.body,
        [one.field]: WRITTEN,
        unexpected: true,
      });
      expect(response.status).toBe(400);
      expect(await response.text()).not.toContain(PASTED);
      expect(sink.records.length).toBeGreaterThan(0);
      expect(JSON.stringify(sink.records)).not.toContain(PASTED);
    });
  }
});
