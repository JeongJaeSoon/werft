import { describe, expect, test } from "bun:test";
import {
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  SESSION_SCOPE_VALUES,
} from "@werft-ai/contracts";
import type { SessionServiceError } from "../access-control/index.ts";
import { callerFor } from "../access-control/policy.ts";
import type {
  CallerLimitDimension,
  CallerLimitGate,
} from "../access-control/ports/agent-caller-limits-store.ts";
import { messageOrigin } from "../conversations/message-origin.ts";
import { testCatalog } from "../testing/catalog-fakes.ts";
import type { OriginRefusal, OriginWording } from "./ports/origin-wording.ts";
import type {
  AcceptSessionInput,
  AcceptSessionResult,
  AppendMessageInput,
  AppendMessageResult,
} from "./ports/session-unit-of-work.ts";
import { createSessionService } from "./session-service.ts";

// A stand-in for the words the API and Slack processes are put together with.
const SLACK_WORDS: Record<OriginRefusal, string> = {
  source_deleted: "This session holds a deleted Slack message",
  session_source_deleted:
    "A Slack message this session drew on was deleted; it takes no messages and cannot be resumed, only closed",
  emergency_stopped:
    "An admin emergency-stopped this agent in the session's Slack channel; it takes no input and cannot be resumed until the channel is turned on again",
};
const slackWords: OriginWording = (refusal) => SLACK_WORDS[refusal];

const AGENT = "019a0000-0000-7000-8000-00000000b0a1";
const SESSION = "019a0000-0000-7000-8000-00000000e0a1";
const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const USER = "019a0000-0000-7000-8000-0000000000a1";
const RECEIPT = "019a0000-0000-7000-8000-00000000c0a1";

function setup(options: {
  gate?: CallerLimitDimension | null;
  accept?: AcceptSessionResult;
  append?: AppendMessageResult;
  plainWords?: true;
}) {
  const asked: Parameters<CallerLimitGate["startRefusal"]>[0][] = [];
  const accepted: AcceptSessionInput[] = [];
  const appended: AppendMessageInput[] = [];
  const service = createSessionService({
    place: { observe: async () => {} },
    ...(options.plainWords ? {} : { originWording: slackWords }),
    authorization: {
      async authorize() {
        return {
          outcome: "allow",
          reason_code: "ok",
          effective_scopes: [],
          policy_version: "test",
          decision_id: "019a0000-0000-7000-8000-00000000d0a1",
        };
      },
    },
    catalog: testCatalog({ repositories: {} }),
    controls: {} as never,
    reader: { getSession: async () => null } as never,
    limits: {
      storageLimitBytes: 1e9,
      sessionCostLimitUsd: 100,
      sessionTokenLimit: null,
    },
    callerLimits: {
      async startRefusal(input) {
        asked.push(input);
        return options.gate ?? null;
      },
    },
    releases: {
      activeReleaseOf: async (_workspaceId, releaseId) => releaseId,
      activeReleaseOfAgent: async () => null,
      async resolveRelease(_workspaceId, releaseId) {
        return {
          id: releaseId,
          agent_id: AGENT,
          approved_at: "2026-01-01T00:00:00.000Z",
          connection_id: "test-connection",
          repository_id: null,
          effective_tools: { tools: [], mcp: [] },
          runtime_config_snapshot: {},
          policy_pins: {},
        };
      },
      notRunnableReason: async () => null,
      agentGitHubSettings: async () => null,
      repositoryCeiling: async () => null,
    },
    inputs: {
      async acceptInputAtomic(input) {
        accepted.push(input);
        if (input.callerLimited !== undefined && options.accept === undefined) {
          return { outcome: "caller_limited", dimension: input.callerLimited };
        }
        return (
          options.accept ?? {
            outcome: "accepted",
            response: {
              session_id: SESSION,
              turn_id: "1",
              receipt_id: RECEIPT,
              receipt_status: "accepted",
              status: "queued",
            },
          }
        );
      },
      async appendInputAtomic(input) {
        appended.push(input);
        return (
          options.append ?? {
            outcome: "accepted",
            response: {
              turn_id: "2",
              receipt_id: RECEIPT,
              receipt_status: "accepted",
            },
          }
        );
      },
    },
  });
  return { service, asked, accepted, appended };
}

const actor = callerFor(
  {
    kind: "user",
    id: USER,
    workspace_id: WORKSPACE,
    role: "member",
    scopes: SESSION_SCOPE_VALUES.filter(
      (scope) => scope !== "sessions:recover",
    ),
  },
  { kind: "slack", channel_id: "C0ABC" } as never,
  "req-1",
);
const start = {
  idempotencyKey: "key-1",
  body: { agent_release_id: "rel-1", message: "hello" },
};

async function failure(promise: Promise<unknown>) {
  return promise.then(
    () => {
      throw new Error("expected a refusal");
    },
    (error: unknown) => error as SessionServiceError,
  );
}

describe("a start against the caller's limit", () => {
  test("asks the gate about the caller, their channel and the repositories", async () => {
    const { service, asked, accepted } = setup({});
    await service.createSession(actor, start as never);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      workspaceId: WORKSPACE,
      agentId: AGENT,
      releaseId: "rel-1",
      channelId: "C0ABC",
      repositoryIds: [],
    });
    expect(accepted[0]?.callerLimited).toBeUndefined();
    expect(accepted[0]?.callerSubject).toBe(actor.subject);
  });

  test("is refused 403 caller_limited with the dimension and nothing else, and the write replays by key", async () => {
    const { service, accepted } = setup({ gate: "repository" });
    const error = await failure(service.createSession(actor, start as never));
    expect(error.code).toBe("FORBIDDEN");
    expect(error.details).toEqual({
      reason_code: "caller_limited",
      dimension: "repository",
    });
    expect(accepted[0]?.callerLimited).toBe("repository");
  });

  test("answers the write's own refusal the same way, whatever the gate said", async () => {
    const { service } = setup({
      accept: { outcome: "caller_limited", dimension: "credential" },
    });
    const error = await failure(service.createSession(actor, start as never));
    expect(error.code).toBe("FORBIDDEN");
    expect(error.details).toEqual({
      reason_code: "caller_limited",
      dimension: "credential",
    });
  });
});

describe("an input against the sender's limit", () => {
  test("hands the write who asked and is refused with the write's dimension", async () => {
    const { service, appended } = setup({
      append: { outcome: "caller_limited", dimension: "tool" },
    });
    const error = await failure(
      service.appendMessage(actor, SESSION, {
        idempotencyKey: "key-2",
        body: { message: "more" },
      } as never),
    );
    expect(error.code).toBe("FORBIDDEN");
    expect(error.details).toEqual({
      reason_code: "caller_limited",
      dimension: "tool",
    });
    expect(appended[0]?.callerSubject).toBe(actor.subject);
  });
});

describe("a write whose turn would carry a source deleted in Slack", () => {
  test("an input is refused SOURCE_DELETED; an accepted one before it was not", async () => {
    const before = setup({});
    expect(
      await before.service.appendMessage(actor, SESSION, {
        idempotencyKey: "key-3",
        body: { message: "more" },
      } as never),
    ).toMatchObject({ turn_id: "2" });
    const { service } = setup({ append: { outcome: "source_deleted" } });
    const error = await failure(
      service.appendMessage(actor, SESSION, {
        idempotencyKey: "key-3",
        body: { message: "more" },
      } as never),
    );
    expect(error.code).toBe("SOURCE_DELETED");
    expect(error.message).toBe("This session holds a deleted Slack message");
    const stopped = await failure(
      setup({
        append: { outcome: "source_deleted", sessionStopped: true },
      }).service.appendMessage(actor, SESSION, {
        idempotencyKey: "key-3",
        body: { message: "more" },
      } as never),
    );
    expect(stopped.code).toBe("SOURCE_DELETED");
    expect(stopped.message).toBe(
      "A Slack message this session drew on was deleted; it takes no messages and cannot be resumed, only closed",
    );
  });

  test("a start from a deleted Slack message is refused SOURCE_DELETED", async () => {
    const { service } = setup({ accept: { outcome: "source_deleted" } });
    const error = await failure(service.createSession(actor, start as never));
    expect(error.code).toBe("SOURCE_DELETED");
  });
});

// What the session write is handed for a request, whatever came with it from
// Slack: a build that hands the same key and hash is answered for a request
// another build accepted.
describe("the key and the hash a write is handed", () => {
  const START_HASH =
    "a96d187f6600d9bacee43c10c1ef86874d41908664d5a1723f99f9ad5297428b";
  const INPUT_HASH =
    "298ce8c8d668893d017d18d99d1e9fd135af56f0fdc5e87977649f4655b5aa85";
  const message = {
    team_id: "T0ABC",
    channel_id: "C0ABC",
    ts: "1792800000.000100",
    thread_ts: null,
    permalink: null,
  };
  const topic = {
    topicId: conversationTopicIdSchema.parse(
      "019a0000-0000-7000-8000-0000000000d1",
    ),
    engagement: "mention" as const,
  };
  const slack = { origin: messageOrigin(message, { topic }) };

  test("a start: the caller's key and the hash of the request's body alone, with or without its Slack message", async () => {
    const { service, accepted } = setup({});
    const readBefore = {
      sources: { direct: [], inherited: [] },
      standings: [],
    };
    const foundBySearch = {
      history: [],
      search: [{ id: "C0READ", name: "read" }],
      found_at: "2026-12-03T00:00:00.000Z",
    };
    await service.createSession(actor, start as never);
    await service.createSession(actor, {
      ...start,
      ...slack,
      parentConversationId: "019a0000-0000-7000-8000-0000000000c1",
      closedToGuests: { channels: ["C0READ"] },
      foundBySearch,
      readBefore,
    } as never);
    expect(
      accepted.map((input) => [input.idempotencyKey, input.payloadHash]),
    ).toEqual([
      ["key-1", START_HASH],
      ["key-1", START_HASH],
    ]);
    expect(accepted[1]).toMatchObject({
      channel: "slack",
      ...slack,
      parentConversationId: "019a0000-0000-7000-8000-0000000000c1",
      closedToGuests: { channels: ["C0READ"] },
      foundBySearch,
      readBefore,
    });
    expect(accepted[0]).not.toHaveProperty("closedToGuests");
    expect(accepted[0]).not.toHaveProperty("foundBySearch");
    expect(accepted[0]).not.toHaveProperty("readBefore");
  });

  test("an input: the same, with or without its Slack message and the conversation turn that hands it on", async () => {
    const { service, appended } = setup({});
    const input = {
      idempotencyKey: "key-2",
      body: { message: "more", mode: "enqueue" },
    };
    const handed = {
      conversationTurnId: conversationTurnIdSchema.parse(
        "019a0000-0000-7000-8000-0000000000e1",
      ),
      origin: messageOrigin(message, {
        topic,
        sources: { direct: [], inherited: [] },
        standings: [],
      }),
    };
    await service.appendMessage(actor, SESSION, input as never);
    await service.appendMessage(actor, SESSION, {
      ...input,
      ...handed,
    } as never);
    expect(
      appended.map((sent) => [sent.idempotencyKey, sent.payloadHash]),
    ).toEqual([
      ["key-2", INPUT_HASH],
      ["key-2", INPUT_HASH],
    ]);
    expect(appended[1]).toMatchObject({ channel: "slack", ...handed });
  });
});

test("a run of a person's routine came in on no surface, so it is posted as nobody's message", async () => {
  const { service, accepted } = setup({});
  const wokenBy = {
    method: "person_routine",
    routine_id: "019a0000-0000-7000-8000-0000000000d1",
    asked_on: { method: "web_session", web_session_id: RECEIPT },
  } as const;
  await service.createSession(actor, { ...start, wokenBy } as never);
  expect(accepted[0]).toMatchObject({ wokenBy });
  expect(accepted[0]).not.toHaveProperty("channel");
});

describe("a write Slack's side of the acceptance refuses, in the words the API gives", () => {
  const STOPPED =
    "An admin emergency-stopped this agent in the session's Slack channel; it takes no input and cannot be resumed until the channel is turned on again";

  test("a start and an input in a channel under an emergency stop are refused FORBIDDEN", async () => {
    const started = await failure(
      setup({ accept: { outcome: "emergency_stopped" } }).service.createSession(
        actor,
        start as never,
      ),
    );
    expect([started.code, started.message]).toEqual(["FORBIDDEN", STOPPED]);
    const sent = await failure(
      setup({ append: { outcome: "emergency_stopped" } }).service.appendMessage(
        actor,
        SESSION,
        { idempotencyKey: "key-4", body: { message: "more" } } as never,
      ),
    );
    expect([sent.code, sent.message]).toEqual(["FORBIDDEN", STOPPED]);
  });

  test("a start from a deleted Slack message says which", async () => {
    const error = await failure(
      setup({ accept: { outcome: "source_deleted" } }).service.createSession(
        actor,
        start as never,
      ),
    );
    expect(error.message).toBe("This session holds a deleted Slack message");
  });

  test("given no surface's words, the refusals name no surface", async () => {
    const said = await Promise.all(
      (["emergency_stopped", "source_deleted"] as const).map(
        async (outcome) =>
          (
            await failure(
              setup({
                accept: { outcome },
                plainWords: true,
              }).service.createSession(actor, start as never),
            )
          ).message,
      ),
    );
    expect(said).toEqual([
      "An admin emergency-stopped this agent where the session works; it takes no input and cannot be resumed until that is turned on again",
      "This session holds a deleted message",
    ]);
  });
});
