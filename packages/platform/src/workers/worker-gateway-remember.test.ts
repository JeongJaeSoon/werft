import { describe, expect, test } from "bun:test";
import {
  type AuthorizationRequest,
  type AuthorizationSubject,
  bootstrapClaimResponseSchema,
  type PostSessionAnswerRequest,
  pendingControlResponseSchema,
  type WorkerCapabilities,
} from "@werft-ai/contracts";
import { z } from "zod";
import {
  type AuthorizationPolicy,
  AuthorizationUndecidedError,
} from "../access-control/index.ts";
import type {
  DeliveredAnswer,
  WorkerPendingStore,
} from "../sessions/ports/pending-requests.ts";
import { testBinding, testCatalog } from "../testing/catalog-fakes.ts";
import { acceptAllCheckpoints } from "../testing/checkpoints.ts";
import {
  APPROVER_CHANGED_MESSAGE,
  REFUSED_CALL_APPROVER_CHANGED_MESSAGE,
} from "./answer-recheck.ts";
import type { WorkerUnitOfWork } from "./ports/worker-unit-of-work.ts";
import { createWorkerGateway } from "./worker-gateway.ts";

const SESSION = "0b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const HASH = "a".repeat(64);
const scope = {
  session_id: SESSION,
  turn_id: null,
  attempt_id: "att_1",
  lease_epoch: 1,
  execution_generation: 1,
  auth_revision: 0,
};
const principal = {
  kind: "session",
  attemptId: "att_1",
  sessionId: SESSION,
  leaseEpoch: 1,
  executionGeneration: 1,
  authRevision: 0,
} as const;
const catalog = testCatalog();

const OFFER = [{ tool_name: "Read" }];
const POLICY = "d".repeat(64);

// The schemas of a worker image from before `remember`: every object strict,
// as they were. A field they do not know refuses the whole message.
const oldAnswers = z.object({
  answers: z.array(
    z
      .object({
        sequence: z.number(),
        input_hash: z.string(),
        answer: z
          .object({
            request_id: z.string(),
            kind: z.literal("permission"),
            decision: z.enum(["allow", "deny"]),
            reason: z.string().optional(),
          })
          .strict(),
      })
      .strict(),
  ),
});
const oldGrant = z
  .object({
    request_id: z.string(),
    turn_id: z.string(),
    tool: z.string(),
    input_hash: z.string(),
  })
  .strict();

const BOUND = { approval_remember: true, session_allow_check: true } as const;

// A stored giver for a faked policy: only its shape and channel matter here.
// The real policy judges a taken-over giver through this gateway in
// policy-private-channel-writes.test.ts, as a web member.
const SLACK_SUBJECT: AuthorizationSubject = {
  principal: {
    kind: "user",
    id: "11111111-1111-4111-8111-111111111111",
    workspace_id: "22222222-2222-4222-8222-222222222222",
    role: "member",
    scopes: ["sessions:approve"],
  },
  actor_user_id: "11111111-1111-4111-8111-111111111111",
  surface: {
    kind: "slack",
    agent_id: "33333333-3333-4333-8333-333333333333",
    channel_id: "C0PRIVATE",
  },
};

function wired(
  options: {
    grant?: { ownerScope: string; subject: unknown } | null;
    outcome?: "allow" | "deny";
    /** Thrown by the policy instead of a decision. */
    failure?: Error;
    authorization?: false;
    /** What the store reads once the policy has answered. */
    after?: "lease_expired" | null;
    /** A caller limit the store finds: before the policy, or only after. */
    callerLimited?: { dimension: "tool" | "mcp_server"; after?: true };
    /** The claim also holds an allow for a call auto mode refused. */
    refusedCall?: true;
    /** The claim also holds an allow given for a call made here. */
    folder?: string | null;
    /** The stored answer, an allow kept for the session when left out. */
    stored?: PostSessionAnswerRequest;
    /** Why the policy says no. */
    reason?: string;
    /** What the store says of the allow a poll hands over. */
    allow?: DeliveredAnswer["allow"];
    /** What the store answers when a no is to be kept. */
    withdraw?: "lease_expired";
  } = {},
) {
  const withdrawn: string[] = [];
  const reads: { allow: string; grantRequestId: string }[] = [];
  const unjudged: unknown[] = [];
  const stored: PostSessionAnswerRequest = options.stored ?? {
    request_id: "req_1",
    kind: "permission",
    decision: "allow",
    remember: "session",
  };
  const asked: AuthorizationRequest[] = [];
  const authorization = {
    async authorize(request: AuthorizationRequest) {
      asked.push(request);
      if (options.failure !== undefined) throw options.failure;
      return {
        outcome: options.outcome ?? "allow",
        reason_code:
          options.reason ?? (options.outcome === "deny" ? "not_found" : "ok"),
        effective_scopes: [],
        policy_version: "test",
        decision_id: "44444444-4444-4444-8444-444444444444",
      };
    },
  } as unknown as AuthorizationPolicy;
  const pending = {
    pendingControlDue: async () => true,
    withdrawAllowAtomic: async ({ requestId }: { requestId: string }) => {
      if (options.withdraw !== undefined) return { outcome: options.withdraw };
      withdrawn.push(requestId);
      return { outcome: "ok" };
    },
    sessionAllowAtomic: async (input: {
      allow: string;
      grantRequestId: string;
    }) => {
      reads.push({ allow: input.allow, grantRequestId: input.grantRequestId });
      const limited = options.callerLimited;
      const callerLimited =
        limited !== undefined && (limited.after !== true || asked.length > 0)
          ? { callerLimited: limited.dimension }
          : {};
      if (asked.length > 0 && options.after === "lease_expired") {
        return { outcome: "lease_expired" };
      }
      if (asked.length > 0 && options.after === null) {
        return { outcome: "ok", grant: null };
      }
      return {
        outcome: "ok",
        grant:
          options.grant === undefined
            ? { ownerScope: "owner-a", subject: SLACK_SUBJECT }
            : options.grant,
        ...callerLimited,
      };
    },
    pendingControlAtomic: async () => ({
      outcome: "ok",
      control: null,
      answers: [
        {
          sequence: 1,
          answer: stored,
          inputHash: HASH,
          answerSurface: "slack",
          allow: options.allow ?? {
            ownerScope: "owner-a",
            subject: SLACK_SUBJECT,
          },
        },
      ],
    }),
  } as unknown as WorkerPendingStore;
  const binding = testBinding({
    sessionId: SESSION,
    attemptId: "att_1",
    costUsd: 0,
    providerTokens: 0,
    repository: null,
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 0,
    leaseExpiresAt: new Date("2026-09-22T00:00:30Z"),
    leaseRemainingMs: 29_950,
    unmetered: false,
    ownerScope: "owner-a",
    restore: null,
    grants: [
      {
        request_id: "req_parked",
        turn_id: "1",
        tool: "Read",
        input_hash: HASH,
        remember_offer: OFFER,
        policy_digest: POLICY,
      },
      { request_id: "req_plain", turn_id: "1", tool: "Read", input_hash: HASH },
      ...(options.refusedCall === true
        ? [
            {
              request_id: "req_refused",
              turn_id: "1",
              tool: "Bash",
              input_hash: HASH,
              refused_call: true as const,
            },
          ]
        : []),
      ...(options.folder === undefined
        ? []
        : [
            {
              request_id: "req_folder",
              turn_id: "1",
              tool: "Bash",
              input_hash: HASH,
              folder: options.folder,
            },
          ]),
    ],
  });
  const work = new Proxy(
    {
      claimAtomic: async () => ({ outcome: "claimed", binding }),
      recordLaunch: async () => {},
    },
    {
      get(target, key) {
        if (key in target) return target[key as keyof typeof target];
        return () => {
          throw new Error(`not reached: ${String(key)}`);
        };
      },
    },
  ) as unknown as WorkerUnitOfWork;
  const gateway = createWorkerGateway({
    work,
    catalog,
    pending,
    checkpoints: acceptAllCheckpoints,
    ...(options.authorization === false ? {} : { authorization }),
    onAnswerJudgeError: (...told) => unjudged.push(told),
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 30_000,
    },
  });
  const claim = (capabilities?: WorkerCapabilities) =>
    gateway.bootstrapClaim(
      { kind: "bootstrap" },
      {
        ...(capabilities === undefined ? {} : { capabilities }),
        execution_id: "e",
        execution_generation: 1,
        credential: { kind: "launch_nonce", nonce: "n" },
      },
    );
  const poll = (capabilities?: WorkerCapabilities) =>
    gateway.pendingControl(principal, {
      ...scope,
      ...(capabilities === undefined ? {} : { capabilities }),
      answers_after: 0,
    });
  const check = () =>
    gateway.sessionAllow(principal, {
      ...scope,
      turn_id: "1",
      grant_request_id: "req_1",
      tool_call_id: "toolu_2",
      input_hash: HASH,
    });
  const allowCheck = (allow: "session" | "grant") =>
    gateway.allowCheck(principal, {
      ...scope,
      turn_id: "1",
      allow,
      request_id: "req_1",
      tool_call_id: "toolu_2",
      input_hash: HASH,
    });
  return { claim, poll, check, allowCheck, asked, reads, unjudged, withdrawn };
}

describe("an answer remembered for the session, across worker versions", () => {
  test("a poll that announces session_allow_check gets the answer as stored", async () => {
    const response = await wired().poll(BOUND);
    expect(
      pendingControlResponseSchema.parse(response).answers[0],
    ).toMatchObject({ answer: { decision: "allow", remember: "session" } });
  });

  test("a poller with approval_remember alone gets the plain allow: its engine would keep the rule for anyone", async () => {
    const response = await wired().poll({ approval_remember: true });
    expect(response.answers[0]?.answer).toEqual({
      request_id: "req_1",
      kind: "permission",
      decision: "allow",
    });
  });

  test("an older poller gets the plain allow, which its strict parser takes", async () => {
    const response = await wired().poll();
    expect(response.answers[0]?.answer).toEqual({
      request_id: "req_1",
      kind: "permission",
      decision: "allow",
    });
    expect(oldAnswers.safeParse(response).success).toBe(true);
  });

  test("the same response with remember is what the older parser refuses", async () => {
    const response = await wired().poll(BOUND);
    expect(oldAnswers.safeParse(response).success).toBe(false);
  });

  test("answer_surface reaches only a poller that announced it", async () => {
    const announced = pendingControlResponseSchema.parse(
      await wired().poll({ answer_surface: true }),
    );
    expect(announced.answers[0]?.answer_surface).toBe("slack");

    for (const response of [await wired().poll(), await wired().poll(BOUND)]) {
      expect(response.answers[0]).not.toHaveProperty("answer_surface");
    }
  });

  test.each([
    ["the policy says no", { outcome: "deny" }, []],
    [
      "the policy cannot be read, which is told apart",
      { failure: new Error("storage") },
      [[new Error("storage"), { sessionId: SESSION, requestId: "req_1" }]],
    ],
    ["there is no policy to ask", { authorization: false }, []],
  ] as const)(
    "an allow goes out as a denial that asks for a new one when %s",
    async (_when, options, told) => {
      const { poll, unjudged } = wired(options);
      const response = pendingControlResponseSchema.parse(await poll(BOUND));
      expect(unjudged).toEqual([...told]);
      expect(response.answers.map(({ answer }) => answer)).toEqual([
        {
          request_id: "req_1",
          kind: "permission",
          decision: "deny",
          reason: APPROVER_CHANGED_MESSAGE,
        },
      ]);
    },
  );

  const REFUSED_CALL = {
    ownerScope: "owner-a",
    subject: SLACK_SUBJECT,
    refusedCall: true,
  };

  test.each([
    ["the policy's no is kept on record", { outcome: "deny" }, ["req_1"]],
    [
      "a policy that failed keeps none",
      { outcome: "deny", reason: "error" },
      [],
    ],
    [
      "a policy that cannot be read keeps none",
      { failure: new Error("storage") },
      [],
    ],
    ["no policy to ask keeps none", { authorization: false }, []],
    [
      "a giver that cannot be read keeps none",
      { allow: { ...REFUSED_CALL, subject: { sort: "unknown" } } },
      [],
    ],
    [
      "one refused before is refused with no policy asked, whatever it says now",
      { allow: { ...REFUSED_CALL, withdrawn: true } },
      [],
    ],
  ] as const)(
    "an allow of a call auto mode refused goes out as a denial that asks for no new one: %s",
    async (_, options, kept) => {
      const { poll, withdrawn, asked } = wired({
        allow: REFUSED_CALL,
        ...options,
      });
      const response = pendingControlResponseSchema.parse(await poll(BOUND));
      expect(response.answers[0]?.answer).toMatchObject({
        decision: "deny",
        reason: REFUSED_CALL_APPROVER_CHANGED_MESSAGE,
      });
      expect(withdrawn).toEqual([...kept]);
      if ("allow" in options) expect(asked).toEqual([]);
    },
  );

  test("the no of an ordinary allow is not kept: its call asks again", async () => {
    const { poll, withdrawn } = wired({ outcome: "deny" });
    await poll(BOUND);
    expect(withdrawn).toEqual([]);
  });

  test("a denial keeps its own words when whoever gave it may no longer approve", async () => {
    const stored = {
      request_id: "req_1",
      kind: "permission",
      decision: "deny",
      reason: "not on main",
    } as const;
    const response = pendingControlResponseSchema.parse(
      await wired({ stored, outcome: "deny" }).poll(BOUND),
    );
    expect(response.answers.map(({ answer }) => answer)).toEqual([stored]);
  });

  test("a claim that announces it carries the rules a parked allow keeps", async () => {
    const claimed = bootstrapClaimResponseSchema.parse(
      await wired().claim(BOUND),
    );
    expect(claimed.grants?.map((grant) => grant.remember_offer)).toEqual([
      OFFER,
      undefined,
    ]);
  });

  test("a claim with approval_remember alone carries no rules", async () => {
    const claimed = await wired().claim({ approval_remember: true });
    expect(claimed.grants?.every((g) => !("remember_offer" in g))).toBe(true);
  });

  test("a claim that announces grant_policy names the policy each grant was allowed under", async () => {
    const claimed = bootstrapClaimResponseSchema.parse(
      await wired().claim({ grant_policy: true }),
    );
    expect(claimed.grants?.map((grant) => grant.policy_digest)).toEqual([
      POLICY,
      undefined,
    ]);
    for (const response of [
      await wired().claim(BOUND),
      await wired().claim(),
    ]) {
      expect(response.grants?.every((g) => !("policy_digest" in g))).toBe(true);
    }
  });

  test.each([
    ["classifier_approval", "to ask a person for a call auto mode refused"],
    ["session_allow_rules", "to report the rules a session allow covered by"],
    ["classifier_blocked", "to say which calls auto mode blocked"],
  ] as const)("only a claim that announces %s is told %s", async (key) => {
    const announced = bootstrapClaimResponseSchema.parse(
      await wired().claim({ [key]: true }),
    );
    expect(announced.runtime_config[key]).toBe(true);
    for (const response of [
      await wired().claim(BOUND),
      await wired().claim(),
    ]) {
      expect(response.runtime_config).not.toHaveProperty(key);
    }
  });

  test("only a claim that announces classifier_park is told such a wait parks, and is handed the allow for a refused call", async () => {
    const parks = { classifier_approval: true, classifier_park: true } as const;
    const announced = bootstrapClaimResponseSchema.parse(
      await wired({ refusedCall: true }).claim(parks),
    );
    expect(announced.runtime_config.classifier_park).toBe(true);
    expect(announced.grants?.map((grant) => grant.request_id)).toEqual([
      "req_parked",
      "req_plain",
      "req_refused",
    ]);
    expect(announced.grants?.[2]?.refused_call).toBe(true);
    // Without the key the allow is left out whole: a worker that read it as
    // any grant would answer an ask of its own with it.
    for (const capabilities of [
      { classifier_approval: true },
      { classifier_park: true },
      undefined,
    ] as const) {
      const response = await wired({ refusedCall: true }).claim(capabilities);
      expect(response.runtime_config).not.toHaveProperty("classifier_park");
      expect(response.grants?.map((grant) => grant.request_id)).toEqual([
        "req_parked",
        "req_plain",
      ]);
    }
  });

  test("an allow for a folder is handed only to a claim that announces grant_folder; any other is left without it, and asks again", async () => {
    for (const folder of ["api", null]) {
      const handed = async (capabilities?: WorkerCapabilities) =>
        bootstrapClaimResponseSchema
          .parse(await wired({ folder }).claim(capabilities))
          .grants?.map((grant) => [grant.request_id, grant.folder]);
      const others = [
        ["req_parked", undefined],
        ["req_plain", undefined],
      ];
      expect(await handed({ grant_folder: true })).toEqual([
        ...others,
        ["req_folder", folder],
      ]);
      expect(await handed(BOUND)).toEqual(others);
      expect(await handed()).toEqual(others);
    }
  });

  test("an older claimer gets grants its strict parser takes", async () => {
    const claimed = await wired().claim();
    expect(claimed.grants?.every((g) => !("remember_offer" in g))).toBe(true);
    for (const grant of claimed.grants ?? []) {
      expect(oldGrant.safeParse(grant).success).toBe(true);
    }
  });
});

describe("a session allow judged again before a call it covers", () => {
  test("the giver is judged on session.approve for the request they answered, without their click's channel", async () => {
    const { check, asked } = wired();
    expect(await check()).toEqual({ allowed: true });
    expect(asked).toHaveLength(1);
    const { surface, ...rest } = SLACK_SUBJECT;
    const { channel_id: _channel, ...unclicked } = surface;
    expect(asked[0]).toEqual({
      subject: { ...rest, surface: { ...unclicked, judged_again: true } },
      action: "session.approve",
      resource: {
        kind: "session",
        id: SESSION,
        owner_scope: "owner-a",
        pending_request_id: "req_1",
        lasting: true,
      },
      request_id: "toolu_2",
    });
  });

  test("a giver who no longer passes ends the allow", async () => {
    expect(await wired({ outcome: "deny" }).check()).toEqual({
      allowed: false,
    });
  });

  test("a request that is no session allow with its giver on record stands for nothing", async () => {
    const { check, asked } = wired({ grant: null });
    expect(await check()).toEqual({ allowed: false });
    expect(asked).toHaveLength(0);
  });

  test("a stored subject that no longer parses stands for nothing", async () => {
    const { check, asked } = wired({
      grant: { ownerScope: "owner-a", subject: { principal: "someone" } },
    });
    expect(await check()).toEqual({ allowed: false });
    expect(asked).toHaveLength(0);
  });

  test("a lease lost while the policy was asked is refused, not allowed", async () => {
    await expect(
      wired({ after: "lease_expired" }).check(),
    ).rejects.toMatchObject({
      code: "LEASE_EXPIRED",
    });
  });

  test("an allow gone by the time the policy answers stands for nothing", async () => {
    const { check, asked } = wired({ after: null });
    expect(await check()).toEqual({ allowed: false });
    expect(asked).toHaveLength(1);
  });

  test("a policy that could not read its store is a retryable 503, never an allow", async () => {
    const { check, asked } = wired({
      failure: new AuthorizationUndecidedError(new Error("down")),
    });
    await expect(check()).rejects.toMatchObject({
      status: 503,
      code: "BACKEND_UNAVAILABLE",
      retryable: true,
    });
    expect(asked).toHaveLength(1);
  });

  test("any other policy failure is not turned into a retry", async () => {
    const failure = new Error("boom");
    await expect(wired({ failure }).check()).rejects.toBe(failure);
  });

  test("a gateway with no policy allows nothing", async () => {
    expect(await wired({ authorization: false }).check()).toEqual({
      allowed: false,
    });
  });
});

describe("an allow the worker holds, judged again on /allow-check", () => {
  test("a parked allow's grant is judged as a session allow is, on the request it answered", async () => {
    const { allowCheck, asked, reads } = wired();
    expect(await allowCheck("grant")).toEqual({ allowed: true });
    expect(reads).toEqual([
      { allow: "grant", grantRequestId: "req_1" },
      { allow: "grant", grantRequestId: "req_1" },
    ]);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      action: "session.approve",
      resource: { pending_request_id: "req_1" },
      request_id: "toolu_2",
    });
  });

  test.each([
    ["the policy's no on a grant is kept", "grant", { outcome: "deny" }, true],
    ["not one on a session allow", "session", { outcome: "deny" }, false],
    [
      "not a policy that failed",
      "grant",
      { outcome: "deny", reason: "error" },
      false,
    ],
    ["not a request that is no such allow", "grant", { grant: null }, false],
    [
      "not a giver that cannot be read",
      "grant",
      { grant: { ownerScope: "owner-a", subject: null } },
      false,
    ],
  ] as const)("%s", async (_, allow, options, kept) => {
    const { allowCheck, withdrawn } = wired(options);
    expect(await allowCheck(allow)).toEqual({ allowed: false });
    expect(withdrawn).toEqual(kept ? ["req_1"] : []);
  });

  test("a no that cannot be kept, the lease gone, is not given", async () => {
    const { allowCheck } = wired({
      outcome: "deny",
      withdraw: "lease_expired",
    });
    await expect(allowCheck("grant")).rejects.toMatchObject({ status: 409 });
  });

  test("a grant whose giver no longer passes allows nothing", async () => {
    expect(await wired({ outcome: "deny" }).allowCheck("grant")).toEqual({
      allowed: false,
    });
  });

  test.each(["session", "grant"] as const)(
    "a caller limit that now refuses the requester refuses the %s's call with an input refusal's words, without asking the policy",
    async (allow) => {
      const { allowCheck, asked } = wired({
        callerLimited: { dimension: "mcp_server" },
      });
      expect(await allowCheck(allow)).toEqual({
        allowed: false,
        caller_limited: {
          dimension: "mcp_server",
          message:
            "A limit set on the people who use this agent does not allow this mcp server",
        },
      });
      expect(asked).toHaveLength(0);
    },
  );

  test("a caller limit found once the policy has answered refuses too", async () => {
    const { allowCheck, asked } = wired({
      callerLimited: { dimension: "tool", after: true },
    });
    expect(await allowCheck("grant")).toMatchObject({
      allowed: false,
      caller_limited: { dimension: "tool" },
    });
    expect(asked).toHaveLength(1);
  });

  test("a caller limit found once the policy has said no refuses rather than asks", async () => {
    const { allowCheck, reads } = wired({
      outcome: "deny",
      callerLimited: { dimension: "tool", after: true },
    });
    expect(await allowCheck("grant")).toMatchObject({
      allowed: false,
      caller_limited: { dimension: "tool" },
    });
    expect(reads).toHaveLength(2);
  });

  test("an older worker's /session-allow hears a caller limit as a plain no, so the call goes to a person", async () => {
    const { check, reads } = wired({ callerLimited: { dimension: "tool" } });
    expect(await check()).toEqual({ allowed: false });
    expect(reads).toEqual([{ allow: "session", grantRequestId: "req_1" }]);
  });
});
