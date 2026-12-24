import { describe, expect, test } from "bun:test";
import { scopesForRole } from "@werft-ai/contracts";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import {
  type AuthorizationPolicy,
  callerFor,
} from "../access-control/policy.ts";
import { SessionServiceError } from "../access-control/service-errors.ts";
import { testCatalog, testConnection } from "../testing/catalog-fakes.ts";
import { createSessionService } from "./session-service.ts";

type Sessions = ReturnType<typeof createSessionService>;
type Caller = ReturnType<typeof callerFor>;

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const SESSION = crypto.randomUUID();
const RECEIPT = crypto.randomUUID();
const RESPONSE = { receipt_id: RECEIPT, marker: crypto.randomUUID() };

const decided = (outcome: "allow" | "deny", reason_code: string) =>
  ({
    outcome,
    reason_code,
    effective_scopes: [],
    policy_version: "test",
    decision_id: crypto.randomUUID(),
  }) as never;
const allowAll: AuthorizationPolicy = {
  authorize: async () => decided("allow", "ok"),
};
// Sending to a session refused as a private agent's, which the write is told.
const privateAgent: AuthorizationPolicy = {
  authorize: async (request) =>
    request.action === "session.submit"
      ? decided("deny", "agent_private")
      : decided("allow", "ok"),
};

const STORE_CALLS = [
  "acceptInputAtomic",
  "appendInputAtomic",
  "terminateAtomic",
  "pauseAtomic",
  "closeAtomic",
  "decideRecoveryAtomic",
  "resumeAtomic",
] as const;
type StoreCall = (typeof STORE_CALLS)[number];

function sessionsAnswering(
  call: StoreCall,
  result: unknown,
  authorization: AuthorizationPolicy = allowAll,
  seen: unknown[] = [],
): Sessions {
  const store = Object.fromEntries(
    STORE_CALLS.map((name) => [
      name,
      async (input: unknown) => {
        if (name !== call) throw new Error(`${name} must not be reached`);
        seen.push(input);
        return result;
      },
    ]),
  );
  return createSessionService({
    place: { observe: async () => {} },
    authorization,
    inputs: store as never,
    controls: store as never,
    reader: {} as never,
    catalog: testCatalog({
      connections: {
        "conn-1": testConnection({ models: ["claude-opus-5-5"] }),
      },
    }),
    releases: {
      resolveRelease: async (_workspaceId, releaseId) => ({
        id: releaseId,
        agent_id: AGENT,
        approved_at: "2026-01-01T00:00:00.000Z",
        connection_id: "conn-1",
        repository_id: null,
        runtime_config_snapshot: {
          model: "claude-opus-5-5",
          runtime: { kind: "claude_agent_sdk", version: "0.3.270" },
        },
        effective_tools: { tools: ["Read"], mcp: [] },
        policy_pins: {},
      }),
      activeReleaseOf: async (_workspaceId, releaseId) => releaseId,
      activeReleaseOfAgent: async () => null,
      notRunnableReason: async () => null,
      agentGitHubSettings: async () => null,
      repositoryCeiling: async () => null,
    },
    limits: {
      storageLimitBytes: 1e15,
      sessionCostLimitUsd: 1_000,
      sessionTokenLimit: null,
    },
  });
}

const caller = callerFor(
  {
    kind: "user",
    id: crypto.randomUUID(),
    workspace_id: WORKSPACE,
    role: "member",
    scopes: [...scopesForRole("member")],
  },
  { kind: "web" },
  "r",
);

const KEY = "k";
const RUN = {
  create: [
    "acceptInputAtomic",
    (s: Sessions, c: Caller) =>
      s.createSession(c, {
        idempotencyKey: KEY,
        body: { agent_release_id: "rel-1", message: "hi" } as never,
      }),
  ],
  append: [
    "appendInputAtomic",
    (s: Sessions, c: Caller) =>
      s.appendMessage(c, SESSION, {
        idempotencyKey: KEY,
        body: { message: "hi", mode: "enqueue" },
      }),
  ],
  push: [
    "appendInputAtomic",
    (s: Sessions) =>
      s.queuePushFollowUp(WORKSPACE, SESSION, {
        idempotencyKey: KEY,
        message: "hi",
        pushRequestId: "p",
        decision: "approve",
      }),
  ],
  terminate: [
    "terminateAtomic",
    (s: Sessions, c: Caller) =>
      s.terminateSession(c, SESSION, {
        idempotencyKey: KEY,
        body: { expected_revision: 1 },
      }),
  ],
  pause: [
    "pauseAtomic",
    (s: Sessions, c: Caller) =>
      s.pauseSession(c, SESSION, {
        idempotencyKey: KEY,
        body: { expected_revision: 1 },
      }),
  ],
  close: [
    "closeAtomic",
    (s: Sessions, c: Caller) =>
      s.closeSession(c, SESSION, {
        idempotencyKey: KEY,
        body: { expected_revision: 1 },
      }),
  ],
  recover: [
    "decideRecoveryAtomic",
    (s: Sessions, c: Caller) =>
      s.decideRecovery(c, SESSION, {
        idempotencyKey: KEY,
        body: {
          decision: "abandon",
          expected_revision: 1,
          target_turn_id: "1",
          reason: "r",
        },
      }),
  ],
  resume: [
    "resumeAtomic",
    (s: Sessions, c: Caller) =>
      s.resumeSession(c, SESSION, {
        idempotencyKey: KEY,
        body: { expected_revision: 1 },
      }),
  ],
} as const satisfies Record<
  string,
  readonly [StoreCall, (s: Sessions, c: Caller) => Promise<unknown>]
>;
type Method = keyof typeof RUN;

async function seenFrom(
  method: Method,
  result: unknown,
  authorization: AuthorizationPolicy = allowAll,
): Promise<unknown> {
  const [call, run] = RUN[method];
  const sessions = sessionsAnswering(call, result, authorization);
  try {
    return { answer: await run(sessions, caller) };
  } catch (thrown) {
    if (!(thrown instanceof SessionServiceError)) {
      return { error: (thrown as Error).message };
    }
    return {
      code: thrown.code,
      message: thrown.message,
      status: API_ERROR_DEFINITIONS[thrown.code].status,
      retry: thrown.retry,
      details: thrown.details,
    };
  }
}

const error = (
  code: string,
  message: string,
  status: number,
  details: unknown = null,
  retry: unknown = undefined,
) => ({ code, message, status, retry, details });

const ANSWERED = { answer: RESPONSE };
const IDEMPOTENCY = error(
  "IDEMPOTENCY_CONFLICT",
  "Idempotency-Key was already used with a different payload",
  409,
);
const NOT_FOUND = error("NOT_FOUND", "Resource not found", 404);
const REVISION = error(
  "REVISION_CONFLICT",
  "expected_revision does not match the current revision 3",
  409,
);
const ACTOR_INACTIVE = error(
  "FORBIDDEN",
  "This principal is no longer a member of the workspace",
  403,
);
const AGENT_PRIVATE = error(
  "FORBIDDEN",
  "This agent is private; it is open only to the teams its administrators chose",
  403,
  { reason_code: "agent_private" },
);
const CALLER_LIMITED = error(
  "FORBIDDEN",
  "A limit set on the people who use this agent does not allow this mcp server",
  403,
  { reason_code: "caller_limited", dimension: "mcp_server" },
);
const PREVIEW_REFUSED = error(
  "FORBIDDEN",
  "Only a person who manages this agent, signed in to the console, feeds its preview session",
  403,
  { reason_code: "role" },
);
const SOURCE_DELETED = error(
  "SOURCE_DELETED",
  "This session holds a deleted message",
  409,
);
const SESSION_SOURCE_DELETED = error(
  "SOURCE_DELETED",
  "A message this session drew on was deleted; it takes no messages and cannot be resumed, only closed",
  409,
);
const EMERGENCY_STOPPED = error(
  "FORBIDDEN",
  "An admin emergency-stopped this agent where the session works; it takes no input and cannot be resumed until that is turned on again",
  403,
);
const agentDeleted = (method: Method): Row => [
  method,
  { outcome: "agent_deleted" },
  error(
    "FORBIDDEN",
    "The agent of this session was deleted; the session takes no input and cannot go on",
    403,
    { reason_code: "agent_deleted" },
  ),
];
const WORKSPACE_STOPPED_WORDS =
  "An admin emergency-stopped this workspace; it starts no session, takes no input and makes no call out until it is turned on again";
const workspaceStopped = (method: Method): Row => [
  method,
  { outcome: "emergency_stopped", workspaceStopped: true, receiptId: RECEIPT },
  error("FORBIDDEN", WORKSPACE_STOPPED_WORDS, 403, {
    reason_code: "workspace_stopped",
    receipt_id: RECEIPT,
  }),
];
const STORAGE = error(
  "STORAGE_LIMIT_EXCEEDED",
  "The installation has no storage left for this message",
  413,
);
const PIN_NO_INPUT = error(
  "UNSUPPORTED_CAPABILITY",
  "This session has no runtime spec pinned on its own model, so it takes no more input; create a new session",
  422,
);
const PIN_NO_RUN = error(
  "UNSUPPORTED_CAPABILITY",
  "This session has no runtime spec pinned on its own model, so it cannot run again; create a new session",
  422,
);
const REVOKED = error(
  "FORBIDDEN",
  "An operator revoked this session's execution authority; it cannot run again until the operator restores it",
  403,
);
const ADMIN_TERMINATED = error(
  "FORBIDDEN",
  "An admin terminated this session, so it cannot be resumed; start a new session to carry on",
  403,
  { reason_code: "admin_terminated" },
);
const ADMISSION: [string, string, string, number][] = [
  ["pausing", "SESSION_PAUSED", "Session is pausing", 409],
  ["paused", "SESSION_PAUSED", "Session is paused", 409],
  ["resuming", "SESSION_RESUMING", "Session is resuming", 409],
  [
    "stopping",
    "SESSION_STOPPED",
    "Session is stopping; resume it before sending messages",
    409,
  ],
  [
    "stopped",
    "SESSION_STOPPED",
    "Session is stopped; resume it before sending messages",
    409,
  ],
  [
    "recovery_required",
    "RECOVERY_REQUIRED",
    "Session requires an operator recovery decision",
    409,
  ],
  ["closing", "SESSION_CLOSING", "Session is closing", 409],
  ["closed", "SESSION_CLOSED", "Session is closed", 409],
];
const CLOSED = error("SESSION_CLOSED", "Session is closed", 409);

type Row = [Method, Record<string, unknown>, unknown];
const rejectedRows = (
  method: Method,
  states: [string, string, string, number][],
): Row[] =>
  states.map(([admissionState, code, message, status]) => [
    method,
    { outcome: "rejected", admissionState },
    error(code, message, status),
  ]);

const ROWS: Row[] = [
  ["create", { outcome: "accepted", response: RESPONSE }, ANSWERED],
  ["create", { outcome: "replayed", response: RESPONSE }, ANSWERED],
  ["create", { outcome: "conflict" }, IDEMPOTENCY],
  [
    "create",
    { outcome: "unsupported" },
    error(
      "UNSUPPORTED_CAPABILITY",
      "Repository null is not in this host's catalog",
      422,
    ),
  ],
  ["create", { outcome: "actor_inactive" }, ACTOR_INACTIVE],
  ["create", { outcome: "agent_use_refused" }, NOT_FOUND],
  ["create", { outcome: "agent_private" }, NOT_FOUND],
  [
    "create",
    { outcome: "caller_limited", dimension: "mcp_server" },
    CALLER_LIMITED,
  ],
  ["create", { outcome: "preview_refused" }, PREVIEW_REFUSED],
  [
    "create",
    { outcome: "not_runnable", reason: "agent_inactive" },
    error(
      "AGENT_NOT_RUNNABLE",
      "This agent is paused or archived and starts no new session",
      409,
      { reason_code: "agent_inactive", agent_id: AGENT, release_id: "rel-1" },
    ),
  ],
  [
    "create",
    { outcome: "not_runnable", reason: "release_unapproved" },
    error(
      "AGENT_NOT_RUNNABLE",
      "This agent is not published yet; publish it before starting a session",
      409,
      {
        reason_code: "release_unapproved",
        agent_id: AGENT,
        release_id: "rel-1",
      },
    ),
  ],
  [
    "create",
    { outcome: "not_runnable", reason: "workspace_stopped" },
    error("AGENT_NOT_RUNNABLE", WORKSPACE_STOPPED_WORDS, 409, {
      reason_code: "workspace_stopped",
      agent_id: AGENT,
      release_id: "rel-1",
    }),
  ],
  ["create", { outcome: "source_deleted" }, SOURCE_DELETED],
  ["create", { outcome: "emergency_stopped" }, EMERGENCY_STOPPED],
  ["create", { outcome: "storage_exhausted" }, STORAGE],

  ["append", { outcome: "accepted", response: RESPONSE }, ANSWERED],
  ["append", { outcome: "replayed", response: RESPONSE }, ANSWERED],
  ["append", { outcome: "conflict" }, IDEMPOTENCY],
  ["append", { outcome: "not_found" }, NOT_FOUND],
  [
    "append",
    { outcome: "already_queued" },
    { error: "Only a push follow-up is queued once" },
  ],
  ["push", { outcome: "already_queued" }, { answer: null }],
  ["push", { outcome: "accepted", response: RESPONSE }, ANSWERED],
  [
    "append",
    { outcome: "superseded" },
    error(
      "CONTROL_SUPERSEDED",
      "A later turn of the session already goes on from this one",
      409,
    ),
  ],
  ["append", { outcome: "agent_private" }, AGENT_PRIVATE],
  [
    "append",
    { outcome: "caller_limited", dimension: "mcp_server" },
    CALLER_LIMITED,
  ],
  ["append", { outcome: "preview_refused" }, PREVIEW_REFUSED],
  ...rejectedRows("append", ADMISSION),
  [
    "append",
    { outcome: "checkpoint_unavailable", reason: "disk gone" },
    error(
      "CHECKPOINT_UNAVAILABLE",
      "Session cannot be checkpointed: disk gone",
      409,
    ),
  ],
  [
    "append",
    { outcome: "awaiting_takeover" },
    error(
      "FORBIDDEN",
      "The person who asked for this session is disabled; it takes no more input",
      403,
      { reason_code: "requester_inactive" },
    ),
  ],
  ["append", { outcome: "emergency_stopped" }, EMERGENCY_STOPPED],
  workspaceStopped("append"),
  agentDeleted("append"),
  ["append", { outcome: "actor_inactive" }, ACTOR_INACTIVE],
  ["append", { outcome: "pin_required" }, PIN_NO_INPUT],
  ["append", { outcome: "source_deleted" }, SOURCE_DELETED],
  [
    "append",
    { outcome: "source_deleted", sessionStopped: true },
    SESSION_SOURCE_DELETED,
  ],
  ["append", { outcome: "storage_exhausted" }, STORAGE],

  [
    "terminate",
    { outcome: "accepted", response: RESPONSE },
    { answer: { ...RESPONSE, external_effects_reverted: false } },
  ],
  [
    "terminate",
    { outcome: "replayed", response: RESPONSE },
    { answer: { ...RESPONSE, external_effects_reverted: false } },
  ],
  ["terminate", { outcome: "conflict" }, IDEMPOTENCY],
  ["terminate", { outcome: "not_found" }, NOT_FOUND],
  ["terminate", { outcome: "revision_conflict", currentRevision: 3 }, REVISION],
  [
    "terminate",
    {
      outcome: "admission_conflict",
      admissionState: "paused",
      currentRevision: 4,
    },
    error(
      "REVISION_CONFLICT",
      "expected_admission_state does not match the current admission paused (revision 4)",
      409,
    ),
  ],
  ["terminate", { outcome: "rejected", admissionState: "closed" }, CLOSED],
  [
    "terminate",
    { outcome: "unsupported" },
    error(
      "UNSUPPORTED_CAPABILITY",
      "This session runs on a legacy pod binding that cannot be force-terminated",
      422,
    ),
  ],

  ["pause", { outcome: "accepted", response: RESPONSE }, ANSWERED],
  ["pause", { outcome: "replayed", response: RESPONSE }, ANSWERED],
  ["pause", { outcome: "conflict" }, IDEMPOTENCY],
  ["pause", { outcome: "not_found" }, NOT_FOUND],
  ["pause", { outcome: "revision_conflict", currentRevision: 3 }, REVISION],
  ...rejectedRows("pause", [
    ["pausing", "SESSION_PAUSED", "Session is already pausing", 409],
    ["paused", "SESSION_PAUSED", "Session is already paused", 409],
    ["resuming", "SESSION_RESUMING", "Session is resuming", 409],
    ["stopping", "SESSION_STOPPED", "Session is stopping", 409],
    ["stopped", "SESSION_STOPPED", "Session is stopped", 409],
    [
      "recovery_required",
      "RECOVERY_REQUIRED",
      "Session requires an operator recovery decision",
      409,
    ],
    ["closing", "SESSION_CLOSING", "Session is closing", 409],
    ["closed", "SESSION_CLOSED", "Session is closed", 409],
  ]),
  [
    "pause",
    { outcome: "checkpoint_unavailable" },
    error(
      "CHECKPOINT_UNAVAILABLE",
      "No trusted committed checkpoint covers the last turn that ran, so a pause would have nothing to restore from; terminate instead",
      409,
    ),
  ],
  [
    "pause",
    { outcome: "unsupported" },
    error(
      "UNSUPPORTED_CAPABILITY",
      "This session runs on a legacy pod binding that cannot be paused",
      422,
    ),
  ],

  ["close", { outcome: "accepted", response: RESPONSE }, ANSWERED],
  ["close", { outcome: "replayed", response: RESPONSE }, ANSWERED],
  ["close", { outcome: "conflict" }, IDEMPOTENCY],
  ["close", { outcome: "not_found" }, NOT_FOUND],
  ["close", { outcome: "revision_conflict", currentRevision: 3 }, REVISION],
  ...rejectedRows("close", [
    [
      "pausing",
      "SESSION_PAUSED",
      "Session is pausing; close it once it is paused",
      409,
    ],
    ["resuming", "SESSION_RESUMING", "Session is resuming", 409],
    [
      "stopping",
      "SESSION_STOPPED",
      "Session is stopping; close it once the terminate receipt has settled",
      409,
    ],
    ["closing", "SESSION_CLOSING", "Session is already closing", 409],
    ["closed", "SESSION_CLOSED", "Session is closed", 409],
  ]),
  [
    "close",
    { outcome: "recovery_required" },
    error(
      "RECOVERY_REQUIRED",
      "The session needs a recovery decision, not a close; end it with a recovery close (decision: close)",
      409,
    ),
  ],
  [
    "close",
    { outcome: "checkpoint_unavailable" },
    error(
      "CHECKPOINT_UNAVAILABLE",
      "No trusted committed checkpoint covers the last turn that ran, so the session cannot be closed on its work; terminate it and use a recovery close instead",
      409,
    ),
  ],
  [
    "close",
    { outcome: "unsupported" },
    error(
      "UNSUPPORTED_CAPABILITY",
      "This session runs on a legacy pod binding that cannot be closed",
      422,
    ),
  ],

  ["recover", { outcome: "accepted", response: RESPONSE }, ANSWERED],
  ["recover", { outcome: "replayed", response: RESPONSE }, ANSWERED],
  ["recover", { outcome: "conflict" }, IDEMPOTENCY],
  ["recover", { outcome: "not_found" }, NOT_FOUND],
  ["recover", { outcome: "revision_conflict", currentRevision: 3 }, REVISION],
  ["recover", { outcome: "rejected", admissionState: "closed" }, CLOSED],
  [
    "recover",
    { outcome: "execution_unconfirmed" },
    error(
      "RECOVERY_REQUIRED",
      "The previous execution has not been confirmed gone; decide once its termination is observed",
      409,
    ),
  ],
  ["recover", { outcome: "turn_not_unknown", turnStatus: null }, NOT_FOUND],
  [
    "recover",
    { outcome: "turn_not_unknown", turnStatus: "succeeded" },
    error(
      "REQUEST_STALE",
      "target_turn_id names a turn whose outcome is succeeded, not unknown",
      409,
    ),
  ],
  [
    "recover",
    { outcome: "unsupported" },
    error(
      "UNSUPPORTED_CAPABILITY",
      "This session runs on a legacy pod binding that has no recovery path",
      422,
    ),
  ],
  [
    "recover",
    { outcome: "checkpoint_not_covering" },
    error(
      "CHECKPOINT_UNAVAILABLE",
      "No committed checkpoint reaches the target turn, so a resume would lose the confirmed work; abandon or close instead",
      409,
    ),
  ],
  [
    "recover",
    { outcome: "not_in_recovery", admissionState: "active" },
    error(
      "REQUEST_STALE",
      "Session is active with nothing to recover; a recovery close applies only to recovery_required, stopping, or a stopped session that cannot be resumed, and start_fresh only to recovery_required or a stopped session that cannot be resumed",
      409,
    ),
  ],
  [
    "recover",
    { outcome: "unknown_turn_left", turnId: "7" },
    error(
      "RECOVERY_REQUIRED",
      "Turn 7 has an unknown outcome on a session with a committed checkpoint; abandon or confirm it before starting fresh",
      409,
    ),
  ],
  [
    "recover",
    { outcome: "workspace_reclaiming" },
    error(
      "BACKEND_UNAVAILABLE",
      "The stopped session's workspace is being reclaimed; retry the same request shortly",
      503,
      null,
      { afterSeconds: 10 },
    ),
  ],
  ["recover", { outcome: "pin_required" }, PIN_NO_RUN],
  ["recover", { outcome: "execution_revoked" }, REVOKED],
  ["recover", { outcome: "source_deleted" }, SESSION_SOURCE_DELETED],
  ["recover", { outcome: "emergency_stopped" }, EMERGENCY_STOPPED],
  workspaceStopped("recover"),
  agentDeleted("recover"),
  ["recover", { outcome: "admin_terminated" }, ADMIN_TERMINATED],
  [
    "recover",
    { outcome: "not_restore_failed", admissionState: "stopped" },
    error(
      "REQUEST_STALE",
      "Session is stopped and was not stopped by failed checkpoint restores; retry_restore applies only to a recovery_required session whose RESTORE_FAILED attention reached its limit, reports incompatible_checkpoint or runtime_retired, or reports an engine that does not support the session's settings",
      409,
    ),
  ],

  ["resume", { outcome: "accepted", response: RESPONSE }, ANSWERED],
  ["resume", { outcome: "replayed", response: RESPONSE }, ANSWERED],
  ["resume", { outcome: "conflict" }, IDEMPOTENCY],
  ["resume", { outcome: "not_found" }, NOT_FOUND],
  ["resume", { outcome: "revision_conflict", currentRevision: 3 }, REVISION],
  ...rejectedRows("resume", [
    ["active", "REQUEST_STALE", "Session is already active", 409],
    ["resuming", "SESSION_RESUMING", "Session is already resuming", 409],
    ["closing", "SESSION_CLOSING", "Session is closing", 409],
    ["closed", "SESSION_CLOSED", "Session is closed", 409],
  ]),
  [
    "resume",
    { outcome: "pause_committing" },
    error(
      "PAUSE_COMMITTING",
      "The pause has already been committed and is waiting for its execution to end; resume once the session is paused",
      409,
    ),
  ],
  [
    "resume",
    { outcome: "recovery_required", unconfirmedTurnId: null },
    error(
      "RECOVERY_REQUIRED",
      "The previous execution has not been confirmed gone; an operator recovery decision is required",
      409,
    ),
  ],
  [
    "resume",
    { outcome: "recovery_required", unconfirmedTurnId: "5" },
    error(
      "RECOVERY_REQUIRED",
      "Turn 5 has an unknown outcome; an operator recovery decision is required",
      409,
    ),
  ],
  [
    "resume",
    { outcome: "checkpoint_unavailable" },
    error(
      "CHECKPOINT_UNAVAILABLE",
      "No committed checkpoint the session can be restored from; close it through a recovery decision or create a new session",
      409,
    ),
  ],
  [
    "resume",
    { outcome: "unsupported" },
    error(
      "UNSUPPORTED_CAPABILITY",
      "This session runs on a legacy pod binding that cannot be resumed",
      422,
    ),
  ],
  [
    "resume",
    { outcome: "workspace_reclaiming" },
    error(
      "BACKEND_UNAVAILABLE",
      "The session's workspace is being reclaimed; retry the same request shortly",
      503,
      null,
      { afterSeconds: 10 },
    ),
  ],
  ["resume", { outcome: "emergency_stopped" }, EMERGENCY_STOPPED],
  workspaceStopped("resume"),
  agentDeleted("resume"),
  [
    "resume",
    { outcome: "budget_exceeded" },
    error(
      "BUDGET_EXCEEDED",
      "The session reached its token limit, so it cannot carry on; it can once an admin raises the limit",
      403,
    ),
  ],
  ["resume", { outcome: "pin_required" }, PIN_NO_RUN],
  ["resume", { outcome: "execution_revoked" }, REVOKED],
  ["resume", { outcome: "source_deleted" }, SESSION_SOURCE_DELETED],
  ["resume", { outcome: "admin_terminated" }, ADMIN_TERMINATED],
  [
    "resume",
    { outcome: "pending_requests_open", waitingFor: 2 },
    error(
      "PENDING_REQUESTS_OPEN",
      "2 request(s) of the parked turn are neither answered nor expired; answer them or wait for them to expire",
      409,
    ),
  ],
  ["resume", { outcome: "preview_refused" }, PREVIEW_REFUSED],
];

describe("each store outcome keeps its code, words, status and details byte for byte", () => {
  for (const [method, result, expected] of ROWS) {
    const extra = Object.entries(result)
      .filter(([name]) => name !== "outcome" && name !== "response")
      .map(([, value]) => String(value));
    test(`${method} → ${result.outcome}${extra.length === 0 ? "" : ` (${extra.join(", ")})`}`, async () => {
      expect(await seenFrom(method, result)).toEqual(expected);
    });
  }

  test("append → agent_private the policy already refused throws that refusal's words", async () => {
    expect(
      await seenFrom("append", { outcome: "agent_private" }, privateAgent),
    ).toEqual(AGENT_PRIVATE);
  });

  // An outcome no write answers, and a name every object inherits, are no
  // refusal: the answer goes back as it came.
  for (const outcome of [
    "unheard_of",
    "toString",
    "constructor",
    "__proto__",
  ]) {
    for (const method of ["append", "pause"] as const) {
      test(`${method} → ${outcome} is no refusal`, async () => {
        expect(await seenFrom(method, { outcome, response: RESPONSE })).toEqual(
          ANSWERED,
        );
      });
    }
  }
});

describe("only a terminate with a justification is an admin's stop", () => {
  const ACCEPTED = { outcome: "accepted", response: RESPONSE };

  test("a requester's terminate carries no admin reason", async () => {
    const seen: unknown[] = [];
    await sessionsAnswering(
      "terminateAtomic",
      ACCEPTED,
      allowAll,
      seen,
    ).terminateSession(caller, SESSION, {
      idempotencyKey: KEY,
      body: { expected_revision: 1, reason: "done here" },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toHaveProperty("adminReason");
  });

  test("the admin's end alone is asked of the policy with its mark", async () => {
    const asked: unknown[] = [];
    const recording: AuthorizationPolicy = {
      authorize: async (request) => {
        if (request.action === "session.control") {
          asked.push(request.resource.admin_end);
        }
        return decided("allow", "ok");
      },
    };
    for (const method of ["terminate", "pause", "close", "resume"] as const) {
      await seenFrom(method, ACCEPTED, recording);
    }
    await sessionsAnswering(
      "terminateAtomic",
      ACCEPTED,
      recording,
    ).terminateSession(caller, SESSION, {
      idempotencyKey: KEY,
      body: { expected_revision: 1 },
      justification: "Leaked a customer list",
    });
    expect(asked).toEqual([undefined, undefined, undefined, undefined, true]);
  });

  test("an admin's terminate carries the justification as the admin reason", async () => {
    const seen: unknown[] = [];
    await sessionsAnswering(
      "terminateAtomic",
      ACCEPTED,
      allowAll,
      seen,
    ).terminateSession(caller, SESSION, {
      idempotencyKey: KEY,
      body: { expected_revision: 1 },
      justification: "Leaked a customer list",
    });
    expect(seen[0]).toMatchObject({
      reason: "Leaked a customer list",
      adminReason: "Leaked a customer list",
    });
  });
});
