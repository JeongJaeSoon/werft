import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Read, not imported: tsc would infer a type for the whole document.
const spec: {
  components: { schemas: Record<string, unknown> };
  paths: Record<string, { get?: { responses: unknown } }>;
} = JSON.parse(
  readFileSync(join(import.meta.dir, "../docs/openapi.json"), "utf8"),
);

// Every GET whose answer names a session or a conversation says here which
// shared decision leaves out what the reader may not see, and where it is
// called; or, in words, why it calls none. A read is known by the property
// names in NAMES: a new one that uses any fails until it is here, and one that
// names a session only by other words is not found.
// /v1/sessions/{id}/** is not listed: each asks for `session.read` first.

const DB = "packages/db/src";
const PLATFORM = "packages/platform/src";
const ROUTINE_CARDS = "apps/control-host/src/wiring/console-routine-cards.ts";

type Call = readonly [file: string, call: string];

const MODEL_CALLS: readonly Call[] = [
  [`${DB}/usage/model-call-reads.ts`, "seenOnly("],
  [`${DB}/usage/model-call-reach.ts`, "sessionVisibleTo("],
  [`${DB}/usage/model-call-reach.ts`, "conversationVisibleTo("],
];

const READS: Record<string, readonly Call[] | string> = {
  "/v1/sessions": [
    [`${DB}/sessions/postgres-unit-of-work.ts`, "sessionFilter("],
    [`${DB}/sessions/session-fleet.ts`, "sessionVisibleTo("],
  ],
  "/v1/timeline": [
    [`${DB}/sessions/timeline-events.ts`, "sessionVisibleTo("],
    [`${DB}/conversations/timeline-replies.ts`, "conversationSeenBy("],
  ],
  "/v1/console/stream": [
    [`${DB}/sessions/console-changes.ts`, "sessionFilter("],
    [`${DB}/sessions/session-fleet.ts`, "sessionVisibleTo("],
  ],
  "/v1/pending-requests": [
    [`${PLATFORM}/sessions/pending-service.ts`, "mayAnswer("],
    [`${DB}/waits/stopped-waits.ts`, "sessionVisibleTo("],
  ],
  "/v1/watches": [
    [`${DB}/waits/wait-list.ts`, "sessionVisibleTo("],
    [`${DB}/conversations/follow-ups.ts`, "conversationSeenBy("],
  ],
  "/v1/notices": [[`${DB}/surface/notices-now.ts`, "sessionShownTo("]],
  "/v1/agents": [[`${DB}/agents/agent-summaries.ts`, "sessionVisibleTo("]],
  "/v1/agents/{id}/departed-requester-sessions": [
    [`${DB}/access-control/members.ts`, "sessionVisibleTo("],
  ],
  "/v1/agents/shadow-day-results": [
    [`${DB}/surface/shadow-day-results.ts`, "conversationsSeenBy("],
  ],
  "/v1/agents/{id}/slack/judgments": [
    [`${DB}/surface/judgment-review.ts`, "conversationsSeenBy("],
  ],
  "/v1/agents/{id}/conversation-turns": [
    [`${DB}/conversations/conversation-turn-list.ts`, "conversationSeenBy("],
  ],
  "/v1/agents/{id}/conversation-turns/{turn_id}": [
    [
      `${PLATFORM}/access-control/conversation-turn-list.ts`,
      '"conversation.view"',
    ],
    [`${DB}/conversations/turn-channel-reads.ts`, "conversationSeenBy("],
  ],
  "/v1/task-proposals": [
    [`${DB}/conversations/task-proposals.ts`, "conversationSeenBy("],
  ],
  "/v1/agents/{id}/follow-ups": [
    [`${DB}/conversations/follow-ups.ts`, "conversationSeenBy("],
  ],
  "/v1/agents/{id}/dm/messages": [
    [
      `${PLATFORM}/conversations/direct-message-reads.ts`,
      '"conversation.view"',
    ],
    [`${DB}/conversations/direct-message-reads.ts`, "sessionVisibleTo("],
  ],
  "/v1/agents/{id}/dm/talk": [
    [
      `${PLATFORM}/conversations/direct-message-reads.ts`,
      '"conversation.view"',
    ],
    [`${DB}/conversations/dm-talk-reads.ts`, "sessionVisibleTo("],
  ],
  "/v1/agents/{id}/dm/threads": [
    [
      `${PLATFORM}/conversations/direct-message-reads.ts`,
      '"conversation.view"',
    ],
    [`${DB}/conversations/dm-talk-reads.ts`, "sessionVisibleTo("],
  ],
  "/v1/agents/{id}/dm/topics": [
    [
      `${PLATFORM}/conversations/direct-message-reads.ts`,
      '"conversation.view"',
    ],
    [`${DB}/conversations/direct-message-reads.ts`, "sessionVisibleTo("],
  ],
  "/v1/agents/{id}/dm/topics/{topic_id}": [
    [
      `${PLATFORM}/conversations/direct-message-reads.ts`,
      '"conversation.view"',
    ],
    [`${DB}/conversations/direct-message-reads.ts`, "sessionVisibleTo("],
  ],
  "/v1/agents/{id}/team-talk": [
    [`${PLATFORM}/conversations/team-talk.ts`, '"conversation.view"'],
    [`${DB}/conversations/team-talk-reads.ts`, "insideAgent("],
    [`${DB}/conversations/team-talk-reads.ts`, "sessionVisibleTo("],
  ],
  "/v1/agents/{id}/team-talk/threads": [
    [`${PLATFORM}/conversations/team-talk.ts`, '"conversation.view"'],
    [`${DB}/conversations/team-talk-reads.ts`, "insideAgent("],
    [`${DB}/conversations/team-talk-reads.ts`, "conversationSeenBy("],
    [`${DB}/conversations/team-talk-reads.ts`, "sessionVisibleTo("],
  ],
  "/v1/routine-cards": [
    [`${PLATFORM}/routines/routine-card-views.ts`, "deps.readable("],
    [ROUTINE_CARDS, "deps.sessions.getSession("],
    [`${PLATFORM}/sessions/session-reads.ts`, '"session.read"'],
    [ROUTINE_CARDS, "deps.directMessages.readTopic("],
    [
      `${PLATFORM}/conversations/direct-message-reads.ts`,
      '"conversation.view"',
    ],
  ],
  "/v1/routines/{id}": [
    [`${DB}/routines/routine-store.ts`, "sessionVisibleTo("],
    [`${DB}/routines/routine-store.ts`, "sessionCostSeenBy("],
  ],
  "/v1/agents/{id}/github/activity": [
    [`${DB}/github/agent-github.ts`, "sessionVisibleTo("],
  ],
  "/v1/execution-queue": [
    [`${DB}/sessions/execution-queue.ts`, "sessionVisibleTo("],
  ],
  "/v1/usage/achievements": [
    [`${DB}/usage/usage-reader.ts`, "sessionVisibleTo("],
  ],
  "/v1/usage/model-calls": MODEL_CALLS,
  "/v1/usage/model-calls/find": MODEL_CALLS,
  "/v1/usage/model-calls/{id}": MODEL_CALLS,
  "/v1/usage/tools/{name}/calls": [
    [`${DB}/sessions/tool-call-pages.ts`, "sessionVisibleTo("],
  ],
  "/v1/usage/sessions": [
    [`${DB}/usage/costliest-sessions.ts`, "sessionVisibleTo("],
    [`${DB}/usage/costliest-sessions.ts`, "sessionCostSeenBy("],
  ],
  "/v1/receipts/{id}": [
    [`${PLATFORM}/sessions/session-reads.ts`, "readsReceipt("],
    [`${PLATFORM}/sessions/receipt-readers.ts`, '"session.read"'],
    [`${PLATFORM}/sessions/receipt-readers.ts`, '"conversation.view"'],
  ],
  "/v1/repository-environments/{repository_id}": [
    [`${DB}/environments/screen-store.ts`, "shownTo("],
  ],
  "/v1/workspace/package-security/updates": [
    [`${DB}/package-security/repository-updates.ts`, "shownTo("],
  ],
  "/v1/workspace/package-security/update": [
    [`${DB}/package-security/repository-updates.ts`, "shownTo("],
  ],
  "/v1/workspace/package-security/alerts": [
    [`${DB}/package-security/package-sessions.ts`, "sessionVisibleTo("],
  ],
  "/v1/workspace/package-security/block": [
    [`${DB}/package-security/package-sessions.ts`, "sessionVisibleTo("],
  ],
  "/v1/workspace/package-security/install": [
    [`${DB}/package-security/package-sessions.ts`, "sessionVisibleTo("],
  ],
  "/v1/workspace/sessions":
    "session.workspace_list: who made each session and its state, no title",
  "/v1/workspace/conversation-hiding-preview": [
    [`${DB}/surface/hiding-places.ts`, "sessionVisibleTo("],
  ],
  "/v1/workspace/hidden-conversations": [
    [`${DB}/surface/hiding-places.ts`, "sessionVisibleTo("],
  ],
  "/v1/workspace/hidden-conversations/{id}": [
    [`${DB}/surface/hiding-places.ts`, "sessionVisibleTo("],
  ],
  "/v1/audit/events":
    "audit_log.read: the record of who opened what, a turn by its number, no content",
  "/v1/workspace/frozen-sessions":
    "member.manage: a frozen private session waits for an owner, no title",
  "/v1/agents/{id}/memory/files": [
    [`${DB}/memory/file-rows.ts`, "memoryFileReadBy("],
  ],
  "/v1/agents/{id}/memory/files/{document_id}": [
    [`${DB}/memory/file-rows.ts`, "memoryFileReadBy("],
    [`${DB}/memory/memory-files.ts`, "sessionShownTo("],
  ],
  "/v1/agents/{id}/memory/held": [
    [`${DB}/memory/refusal-list.ts`, "sessionShownTo("],
  ],
  "/v1/agents/{id}/memory/held/{document_id}/{revision}": [
    [`${DB}/memory/refusal-list.ts`, "sessionShownTo("],
  ],
  "/v1/agents/{id}/routines":
    "agent.read: where a routine posts is the agent's setting",
  "/v1/assistant/routines":
    "the reader's own routines, read by their own id alone, with their runs",
  "/v1/workspace/egress-requests": [
    [`${DB}/sessions/egress-access-reads.ts`, "sessionVisibleTo("],
  ],
  "/v1/agents/{id}/egress-requests": [
    [`${DB}/sessions/egress-access-reads.ts`, "sessionVisibleTo("],
  ],
  "/v1/workspace/egress-log": [
    [`${DB}/sessions/egress-log-reads.ts`, "sessionShownTo("],
  ],
  "/v1/agents/{id}/egress-log": [
    [`${DB}/sessions/egress-log-reads.ts`, "sessionShownTo("],
  ],
  "/v1/agents/{id}/emergency-stop":
    "agent.emergency_stop: totals only, of every session the stop would reach",
  "/v1/achievement-rules": "the title is the achievement's: no session named",
};

// Reads that hand out a session's title under a plain `name`, which NAMES
// cannot tell from any other name.
const PLAIN_NAMES: Record<string, readonly Call[]> = {
  "/v1/audit/events": [
    [`${DB}/conversations/audit-target-names.ts`, "sessionVisibleTo("],
  ],
};

const NAMES = new Set([
  "session_id",
  "session_title",
  "title",
  "turn_id",
  "slack_thread",
  "thread_ts",
  "channel_id",
  "conversation_id",
  "messages",
  "open_sessions",
]);

const { schemas } = spec.components;

/** Whether a schema has a property of NAMES, at any depth. */
function names(schema: unknown, seen: ReadonlySet<string>): boolean {
  if (Array.isArray(schema)) return schema.some((part) => names(part, seen));
  if (typeof schema !== "object" || schema === null) return false;
  return Object.entries(schema).some(([key, value]) => {
    if (key === "$ref") {
      const name = String(value).split("/").at(-1) ?? "";
      return !seen.has(name) && names(schemas[name], new Set([...seen, name]));
    }
    return key === "properties"
      ? Object.entries(value as object).some(
          ([property, of]) => NAMES.has(property) || names(of, seen),
        )
      : names(value, seen);
  });
}

test("every read that names a session or a conversation calls the shared decision, or says why not", () => {
  const naming = Object.entries(spec.paths)
    .filter(
      ([path, { get }]) =>
        !path.startsWith("/v1/sessions/{id}") &&
        get !== undefined &&
        names(get.responses, new Set()),
    )
    .map(([path]) => path);
  expect(naming.sort()).toEqual(Object.keys(READS).sort());
});

test.each(
  Object.entries({ ...READS, ...PLAIN_NAMES }).flatMap(([path, calls]) =>
    typeof calls === "string"
      ? []
      : calls.map(([file, call]) => [path, file, call] as const),
  ),
)("%s is decided in %s by %s", (_path, file, call) => {
  expect(readFileSync(join(import.meta.dir, "..", file), "utf8")).toContain(
    call,
  );
});
