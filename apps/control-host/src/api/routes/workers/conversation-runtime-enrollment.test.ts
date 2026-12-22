import { describe, expect, test } from "bun:test";
import {
  CONVERSATION_RUNTIME_ENROLLMENT_REFUSED,
  CONVERSATION_RUNTIME_ROUTES,
  conversationIdSchema,
  conversationInputIdSchema,
  conversationRuntimeEnrollResponseSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
} from "@werft-ai/contracts";
import {
  type ConversationReadTools,
  type ConversationTurnQueue,
  createConversationRuntimeEnrollment,
  createConversationRuntimeTurns,
  createMemoryConversationRuntimeTokenStore,
  createMemoryConversationTurnQueue,
  hashToken,
  type WorkerGateway,
  WorkerGatewayError,
} from "@werft-ai/platform";
import {
  clusterSigner,
  mintServiceAccountToken,
  runtimePodClaims,
  TEST_CLUSTER_IDENTITY,
} from "../../../testing/kubernetes-tokens.ts";
import { createApiApp } from "../../app.ts";
import { conversationRuntimeTokenOf } from "../../conversation-runtime.ts";
import { conversationRuntimeEnrollmentSocketApp } from "../../conversation-runtime-enrollment.ts";
import { createKubernetesEnrollment } from "../../kubernetes-enrollment.ts";
import { registerConversationRuntimeRoutes } from "./conversation-runtime.ts";
import { registerWorkerRoutes } from "./worker.ts";

const ENV_BEARER = [
  "runtime",
  "bearer",
  "from",
  "env",
  crypto.randomUUID(),
].join("-");
const WORKER_BEARER = ["wsc", crypto.randomUUID()].join("_");
const ENROLL = "/conversation-runtime/enroll";
const START = Date.parse("2026-12-16T09:00:00.000Z");

type Line = { level: "info" | "warn"; message: string; fields: unknown };

function harness(options: { keysUnavailable?: boolean } = {}) {
  let clock = START;
  const now = () => new Date(clock);
  const lines: Line[] = [];
  const logger = {
    info: (message: string, fields?: unknown) =>
      void lines.push({ level: "info", message, fields }),
    warn: (message: string, fields?: unknown) =>
      void lines.push({ level: "warn", message, fields }),
    withContext: <T>(_context: unknown, run: () => T) => run(),
  };
  // Each reads the other, as the table and the queue in the database do.
  const queue: ConversationTurnQueue = createMemoryConversationTurnQueue({
    tokenLive: async (tokenId) =>
      (await tokens.list()).some(
        (token) => token.id === tokenId && token.revokedAt === null,
      ),
  });
  const tokens = createMemoryConversationRuntimeTokenStore({ queue });
  const lookups = { count: 0 };
  const runtimeTokenOf = conversationRuntimeTokenOf({
    byHash: (hash) => {
      lookups.count += 1;
      return tokens.byHash(hash);
    },
  });
  const service = createConversationRuntimeEnrollment({ tokens, logger, now });
  const cluster = clusterSigner();
  const kubernetes = createKubernetesEnrollment({
    own: TEST_CLUSTER_IDENTITY,
    readKeys: async () => {
      if (options.keysUnavailable === true) {
        return { unavailable: "status 403" };
      }
      return [cluster.jwk];
    },
    now,
  });
  const turns = createConversationRuntimeTurns({
    queue,
    now,
    sleep: async (ms) => {
      clock += ms;
    },
  });
  const readTools: Pick<ConversationReadTools, "call" | "decide"> = {
    call: async () => ({ outcome: "read", text: "{}" }),
    decide: async () => ({ outcome: "accepted" }),
  };
  // A gateway that knows no bearer but a session worker's.
  const gateway = {
    async authenticate(token: string | null) {
      if (token !== WORKER_BEARER) {
        throw new WorkerGatewayError(401, "UNAUTHORIZED", "Unknown credential");
      }
      return { kind: "bootstrap" };
    },
  } as unknown as WorkerGateway;
  const app = createApiApp({
    registerInternalRoutes: (router) => {
      registerConversationRuntimeRoutes(router, {
        turns,
        readTools,
        runtimeTokenOf,
        enrollment: { service, kubernetes },
        logger,
      });
      registerWorkerRoutes(router, gateway);
    },
  });
  const post = (path: string, bearer: string | null, body: unknown) =>
    app.request(`/internal${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(bearer === null ? {} : { authorization: `Bearer ${bearer}` }),
      },
      body: JSON.stringify(body),
    });
  const pod = (name = "werft-conversation-runtime-0") => ({
    name,
    uid: crypto.randomUUID(),
  });
  /** The token the kubelet gives `of`'s runtime container now. */
  const podToken = (
    of: { name: string; uid: string },
    change: Record<string, unknown> = {},
  ) => mintServiceAccountToken(cluster, runtimePodClaims(now(), of, change));
  /** Enrols a new runtime process of `of`: its id and the bearer it was given. */
  async function enroll(of: { name: string; uid: string }) {
    const runtimeId = crypto.randomUUID();
    const response = await post(ENROLL, podToken(of), {
      runtime_id: runtimeId,
      seat: of.name,
    });
    expect(response.status).toBe(200);
    const enrolled = conversationRuntimeEnrollResponseSchema.parse(
      await response.json(),
    );
    return { runtimeId, ...enrolled };
  }
  async function enqueue() {
    const turnId = conversationTurnIdSchema.parse(crypto.randomUUID());
    await queue.enqueue(
      {
        turn_id: turnId,
        scope: {
          workspace_id: crypto.randomUUID(),
          agent_id: crypto.randomUUID(),
          conversation_id: conversationIdSchema.parse(crypto.randomUUID()),
          topic_id: conversationTopicIdSchema.parse(crypto.randomUUID()),
        },
        model: "claude-haiku-5",
        provider: {
          kind: "anthropic",
          endpoint: "https://api.anthropic.com",
          auth: { kind: "egress_token", token: ["wec", "one-call"].join("_") },
        },
        call: { max_tokens: 1_024 },
        input: { id: crypto.randomUUID(), text: "hello" },
        fresh_input: { id: crypto.randomUUID(), text: "hello" },
      },
      {
        inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
        attempt: 1,
        priorityClass: "called",
        requester: { kind: "user", id: "U0ENROLL" },
        takeBy: new Date(clock + 30_000),
        now: now(),
      },
    );
    return turnId;
  }
  /** Takes the next turn as `runtime`: the turn's id and lease. */
  async function take(runtime: { runtimeId: string; token: string }) {
    const response = await post(
      "/conversation-runtime/next-turn",
      runtime.token,
      {
        runtime_id: runtime.runtimeId,
      },
    );
    expect(response.status).toBe(200);
    const { turn } = (await response.json()) as {
      turn: { turn_id: string; lease_id: string } | null;
    };
    if (turn === null) throw new Error("no turn was taken");
    return turn;
  }
  const nextTurnStatus = async (bearer: string, runtimeId: string) =>
    (
      await post("/conversation-runtime/next-turn", bearer, {
        runtime_id: runtimeId,
      })
    ).status;
  const logged = (message: string) =>
    lines.filter((line) => line.message === message).map((line) => line.fields);
  return {
    app,
    post,
    pod,
    podToken,
    enroll,
    enqueue,
    take,
    nextTurnStatus,
    logged,
    lines,
    tokens,
    queue,
    service,
    lookups,
    cluster,
    now,
    advance: (ms: number) => {
      clock += ms;
    },
    outcome: (turnId: string) =>
      queue.outcome(conversationTurnIdSchema.parse(turnId), now()),
  };
}

const refusedBody = {
  error: {
    code: "UNAUTHORIZED",
    message: "Enrolment was refused",
    retryable: false,
    details: { reason_code: CONVERSATION_RUNTIME_ENROLLMENT_REFUSED },
  },
};
const aLease = () => ({
  turn_id: crypto.randomUUID(),
  lease_id: crypto.randomUUID(),
});
/** A refusal's body without the request it answered. */
async function refusal(response: Response) {
  const body = (await response.json()) as {
    error: { request_id?: string } & Record<string, unknown>;
  };
  const { request_id: _request, ...error } = body.error;
  return { status: response.status, body: { error } };
}

describe("a conversation runtime enrolling with its Pod's token", () => {
  test("is given a bearer of its own for its Pod's seat, which opens the runtime's routes", async () => {
    const h = harness();
    const of = h.pod("werft-conversation-runtime-7c9d-x2k4q");
    const runtime = await h.enroll(of);

    expect(runtime.token.startsWith("wrt_")).toBe(true);
    expect(runtime.seat).toBe("werft-conversation-runtime-7c9d-x2k4q");
    expect(await h.tokens.byHash(hashToken(runtime.token))).toEqual({
      id: runtime.token_id,
      seat: of.name,
      origin: "enrolled",
      runtimeId: runtime.runtimeId,
    });
    expect(await h.nextTurnStatus(runtime.token, runtime.runtimeId)).toBe(200);
    expect(h.logged("conversation_runtime.enrolled")).toEqual([
      {
        runtime_token_id: runtime.token_id,
        seat: of.name,
        enrolled_via: "kubernetes",
        pod_uid: of.uid,
        runtime_id: runtime.runtimeId,
        replaced_ids: [],
        ended_turn_ids: [],
        replaced_last_used_at: null,
      },
    ]);
  });

  test("takes the seat from the token, whatever seat the runtime says", async () => {
    const h = harness();
    const of = h.pod("werft-conversation-runtime-0");
    const response = await h.post(ENROLL, h.podToken(of), {
      runtime_id: crypto.randomUUID(),
      seat: "another-runtimes-pod",
    });
    expect(((await response.json()) as { seat: string }).seat).toBe(of.name);
  });

  test("B20 /internal enrols no one without a Pod's token: no bearer, a runtime's and a worker's are none", async () => {
    const h = harness();
    await h.tokens.adoptEnv([hashToken(ENV_BEARER)], h.now());
    const enrolled = await h.enroll(h.pod("werft-conversation-runtime-0"));
    const before = await h.tokens.list();
    h.lookups.count = 0;

    for (const bearer of [null, ENV_BEARER, enrolled.token, WORKER_BEARER]) {
      const response = await h.post(ENROLL, bearer, {
        runtime_id: crypto.randomUUID(),
        seat: "claimed-seat",
      });
      expect(await refusal(response)).toEqual({
        status: 401,
        body: refusedBody,
      });
    }
    expect(await h.tokens.list()).toEqual(before);
    // Neither the runtime's token table nor a worker's credential is asked.
    expect(h.lookups.count).toBe(0);
    // With no bearer the body is not read: no seat was claimed.
    expect(h.logged("conversation_runtime.enrollment_refused")).toEqual([
      { reason: "credential", seat: null },
      ...Array.from({ length: 3 }, () => ({
        reason: "credential",
        seat: "claimed-seat",
      })),
    ]);
  });

  test("B17 B18 B19 a token that fails any one check is refused with one answer, and its reason is logged alone", async () => {
    const h = harness();
    const of = h.pod();
    const good = runtimePodClaims(h.now(), of)["kubernetes.io"] as Record<
      string,
      unknown
    >;
    const stranger = clusterSigner();
    const cases: [string, string][] = [
      ["audience", h.podToken(of, { aud: ["https://kubernetes.default.svc"] })],
      [
        "account",
        h.podToken(of, {
          "kubernetes.io": {
            ...good,
            serviceaccount: { name: "werft-worker" },
          },
        }),
      ],
      [
        "account",
        h.podToken(of, { "kubernetes.io": { ...good, namespace: "other" } }),
      ],
      [
        "expired",
        h.podToken(of, { exp: Math.floor(h.now().getTime() / 1_000) }),
      ],
      [
        "signature",
        mintServiceAccountToken(
          { ...stranger, kid: h.cluster.kid },
          runtimePodClaims(h.now(), of),
        ),
      ],
      ["pod", h.podToken(of, { "kubernetes.io": { ...good, pod: {} } })],
      ["issuer", h.podToken(of, { iss: "https://another.example.test" })],
    ];
    const answers = [];
    for (const [, token] of cases) {
      answers.push(
        await refusal(
          await h.post(ENROLL, token, {
            runtime_id: crypto.randomUUID(),
            seat: of.name,
          }),
        ),
      );
    }
    expect(answers).toEqual(
      cases.map(() => ({ status: 401, body: refusedBody })),
    );
    expect(await h.tokens.list()).toEqual([]);
    expect(h.logged("conversation_runtime.enrollment_refused")).toEqual(
      cases.map(([reason]) => ({ reason, seat: of.name })),
    );
  });

  test("is told to ask again when the cluster's keys cannot be read: no verdict, no refusal", async () => {
    const h = harness({ keysUnavailable: true });
    const of = h.pod();
    const response = await h.post(ENROLL, h.podToken(of), {
      runtime_id: crypto.randomUUID(),
      seat: of.name,
    });
    expect(response.status).toBe(503);
    const body = (await response.json()) as {
      error: { code: string; details?: unknown };
    };
    expect(body.error.code).toBe("NOT_READY");
    expect(JSON.stringify(body)).not.toContain(
      CONVERSATION_RUNTIME_ENROLLMENT_REFUSED,
    );
    expect(h.logged("conversation_runtime.enrollment_refused")).toEqual([]);
    expect(h.logged("conversation_runtime.signing_keys_unavailable")).toEqual([
      { reason: "status 403" },
    ]);
  });

  test("B21 its seat enrolling again takes back the token before and ends its turns at once; another seat's stay", async () => {
    const h = harness();
    const seatA = h.pod("werft-conversation-runtime-a");
    const first = await h.enroll(seatA);
    const other = await h.enroll(h.pod("werft-conversation-runtime-b"));
    await h.enqueue();
    await h.enqueue();
    await h.enqueue();
    const held = [await h.take(first), await h.take(first)];
    const kept = await h.take(other);
    const lastAsked = h.now().toISOString();
    h.advance(1_000);

    // The container came up again in the same Pod.
    const again = await h.enroll(seatA);

    expect(await h.nextTurnStatus(first.token, first.runtimeId)).toBe(403);
    for (const turn of held) {
      expect(await h.outcome(turn.turn_id)).toMatchObject({
        outcome: "failed",
        reason: "lease_expired",
      });
    }
    expect(await h.outcome(kept.turn_id)).toBe("pending");
    expect(await h.nextTurnStatus(other.token, other.runtimeId)).toBe(200);
    expect(await h.nextTurnStatus(again.token, again.runtimeId)).toBe(200);
    expect(h.logged("conversation_runtime.enrolled").at(-1)).toEqual({
      runtime_token_id: again.token_id,
      seat: seatA.name,
      enrolled_via: "kubernetes",
      pod_uid: seatA.uid,
      runtime_id: again.runtimeId,
      replaced_ids: [first.token_id],
      ended_turn_ids: held.map((turn) => turn.turn_id),
      replaced_last_used_at: lastAsked,
    });
  });

  test("B24 a Pod an operator revoked enrols no more; the next Pod of the seat does", async () => {
    const h = harness();
    const of = h.pod("werft-conversation-runtime-0");
    const first = await h.enroll(of);
    await h.service.revokeByOperator({
      id: first.token_id,
      operator: { user: "root", host: "werft-api-0" },
    });

    const response = await h.post(ENROLL, h.podToken(of), {
      runtime_id: crypto.randomUUID(),
      seat: of.name,
    });
    expect(await refusal(response)).toEqual({ status: 401, body: refusedBody });
    expect(h.logged("conversation_runtime.enrollment_refused")).toEqual([
      { reason: "revoked_seat", seat: of.name },
    ]);
    const next = await h.enroll(h.pod("werft-conversation-runtime-0"));
    expect(await h.nextTurnStatus(next.token, next.runtimeId)).toBe(200);
  });
});

describe("an enrolled runtime's bearer", () => {
  const runtimeRoutes = (runtimeId: string) =>
    Object.keys(CONVERSATION_RUNTIME_ROUTES).map((path) => ({
      path: `/conversation-runtime${path}`,
      body: {
        runtime_id: runtimeId,
        ...(path === "/heartbeat" ? { leases: [aLease()] } : {}),
        ...(path === "/turn-result"
          ? {
              turn_id: crypto.randomUUID(),
              lease_id: crypto.randomUUID(),
              result: { outcome: "completed", text: "answer" },
            }
          : {}),
        ...(path === "/read-tool"
          ? {
              turn_id: crypto.randomUUID(),
              lease_id: crypto.randomUUID(),
              tool: "read_thread",
            }
          : {}),
        ...(path === "/decision-tool"
          ? {
              turn_id: crypto.randomUUID(),
              lease_id: crypto.randomUUID(),
              decision: { tool: "reply", body: "Here it is.", reason: "asked" },
            }
          : {}),
        ...(path === "/follow-up-tool"
          ? {
              turn_id: crypto.randomUUID(),
              lease_id: crypto.randomUUID(),
              args: { action: "cancel" },
            }
          : {}),
      },
    }));

  test("B22 used by another process is taken back at once, with the turns it holds, on every route", async () => {
    for (const route of runtimeRoutes(crypto.randomUUID())) {
      const h = harness();
      const of = h.pod();
      const runtime = await h.enroll(of);
      await h.enqueue();
      const held = await h.take(runtime);
      const thief = route.body.runtime_id;

      // A copy of the bearer, under a runtime id of the copier's own.
      const stolen = await h.post(route.path, runtime.token, route.body);

      expect({ path: route.path, status: stolen.status }).toEqual({
        path: route.path,
        status: 403,
      });
      // The process it was given to is refused from then on as well.
      expect(await h.nextTurnStatus(runtime.token, runtime.runtimeId)).toBe(
        403,
      );
      expect(await h.tokens.byHash(hashToken(runtime.token))).toBeNull();
      expect(await h.outcome(held.turn_id)).toMatchObject({
        outcome: "failed",
        reason: "lease_expired",
      });
      expect(
        (await h.tokens.list()).map((token) => token.revokeReason),
      ).toEqual(["misuse"]);
      expect(h.logged("conversation_runtime.revoked_misuse")).toEqual([
        {
          runtime_token_id: runtime.token_id,
          seat: of.name,
          bound_runtime_id: runtime.runtimeId,
          used_runtime_id: thief,
          ended_turn_ids: [held.turn_id],
        },
      ]);
    }
  });

  test("B22 taken back for another process's use, its own runtime enrols again by itself and runs on", async () => {
    const h = harness();
    const of = h.pod();
    const runtime = await h.enroll(of);
    expect(await h.nextTurnStatus(runtime.token, crypto.randomUUID())).toBe(
      403,
    );
    expect(await h.nextTurnStatus(runtime.token, runtime.runtimeId)).toBe(403);

    // Refused, the runtime goes down and comes up in the same Pod: no one
    // revoked the seat, so its Pod's token enrols it again.
    const again = await h.enroll(of);

    expect(again.token).not.toBe(runtime.token);
    await h.enqueue();
    expect((await h.take(again)).turn_id).toEqual(expect.any(String));
    expect(
      (await h.tokens.list()).map((token) => [token.id, token.revokeReason]),
    ).toEqual([
      [again.token_id, null],
      [runtime.token_id, "misuse"],
    ]);
  });

  test("an env bearer is any process's: another runtime id does not take it back", async () => {
    const h = harness();
    await h.tokens.adoptEnv([hashToken(ENV_BEARER)], h.now());
    expect(await h.nextTurnStatus(ENV_BEARER, crypto.randomUUID())).toBe(200);
    expect(await h.nextTurnStatus(ENV_BEARER, crypto.randomUUID())).toBe(200);
    expect(h.logged("conversation_runtime.revoked_misuse")).toEqual([]);
  });

  test("B23 leaving gives up its own token alone: another runtime runs on", async () => {
    const h = harness();
    const leaving = await h.enroll(h.pod("werft-conversation-runtime-a"));
    const staying = await h.enroll(h.pod("werft-conversation-runtime-b"));

    const left = await h.post("/conversation-runtime/leave", leaving.token, {
      runtime_id: leaving.runtimeId,
    });

    expect(left.status).toBe(200);
    expect(await left.json()).toEqual({ left: true });
    expect(await h.nextTurnStatus(leaving.token, leaving.runtimeId)).toBe(403);
    await h.enqueue();
    expect((await h.take(staying)).turn_id).toEqual(expect.any(String));
    expect(
      (await h.tokens.list()).map((token) => [token.id, token.revokeReason]),
    ).toEqual([
      [staying.token_id, null],
      [leaving.token_id, "left"],
    ]);
    expect(h.logged("conversation_runtime.left")).toEqual([
      {
        runtime_token_id: leaving.token_id,
        seat: "werft-conversation-runtime-a",
        ended_turn_ids: [],
      },
    ]);
  });

  test("is noted as used each time its runtime asks for a turn, and at each beat", async () => {
    const h = harness();
    const runtime = await h.enroll(h.pod());
    const read = async () =>
      (await h.tokens.list()).find((token) => token.id === runtime.token_id);
    expect(await read()).toMatchObject({ reportedAt: null, firstUsedAt: null });

    h.advance(5_000);
    const first = h.now().toISOString();
    await h.post("/conversation-runtime/next-turn", runtime.token, {
      runtime_id: runtime.runtimeId,
      turns_at_once: 8,
    });
    expect((await read())?.reportedAt?.toISOString()).toBe(first);
    expect((await read())?.turnsAtOnce).toBe(8);

    // Running as many turns as it may, a runtime asks for none: it beats.
    h.advance(20_000);
    const beat = await h.post(
      "/conversation-runtime/heartbeat",
      runtime.token,
      {
        runtime_id: runtime.runtimeId,
        leases: [aLease()],
      },
    );
    expect(beat.status).toBe(200);
    expect((await read())?.reportedAt?.toISOString()).toBe(
      h.now().toISOString(),
    );
    expect((await read())?.firstUsedAt?.toISOString()).toBe(first);
  });
});

describe("the enrolment socket", () => {
  const socket = (h: ReturnType<typeof harness>) =>
    conversationRuntimeEnrollmentSocketApp(h.service);
  const ask = (app: ReturnType<typeof socket>, path: string, method = "POST") =>
    app.request(path, {
      method,
      ...(method === "GET"
        ? {}
        : {
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              runtime_id: crypto.randomUUID(),
              seat: "3f2a9c1d7b44",
              id: crypto.randomUUID(),
              operator: { user: "root", host: "werft-api" },
            }),
          }),
    });

  test("enrols the runtime that reaches it under the hostname it says, with no credential", async () => {
    const h = harness();
    const runtimeId = crypto.randomUUID();
    const response = await socket(h).request(`/internal${ENROLL}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ runtime_id: runtimeId, seat: "3f2a9c1d7b44" }),
    });

    expect(response.status).toBe(200);
    const enrolled = conversationRuntimeEnrollResponseSchema.parse(
      await response.json(),
    );
    expect(enrolled.seat).toBe("3f2a9c1d7b44");
    expect(await h.nextTurnStatus(enrolled.token, runtimeId)).toBe(200);
    expect(h.logged("conversation_runtime.enrolled")).toEqual([
      {
        runtime_token_id: enrolled.token_id,
        seat: "3f2a9c1d7b44",
        enrolled_via: "socket",
        pod_uid: null,
        runtime_id: runtimeId,
        replaced_ids: [],
        ended_turn_ids: [],
        replaced_last_used_at: null,
      },
    ]);
  });

  test("takes enrolment and nothing else: no runtime route, no leaving, and nothing an operator may do", async () => {
    const h = harness();
    const enrolled = await h.enroll(h.pod());
    const app = socket(h);
    const before = await h.tokens.list();

    const others = [
      ...Object.keys(CONVERSATION_RUNTIME_ROUTES).map(
        (path) => `/internal/conversation-runtime${path}`,
      ),
      "/internal/conversation-runtime/revoke",
      "/internal/conversation-runtime-tokens",
      "/conversation-runtime-tokens",
      "/conversation-runtime-tokens/revoke",
      `/v1/conversation-runtime-tokens/${enrolled.token_id}/revoke`,
      `/v1/conversation-runtime-tokens/${enrolled.token_id}`,
      "/enroll",
      "/",
    ];
    const seen = [];
    for (const path of others) {
      for (const method of ["POST", "GET", "DELETE"]) {
        seen.push({
          path,
          method,
          status: (await ask(app, path, method)).status,
        });
      }
    }
    expect(seen).toEqual(
      others.flatMap((path) =>
        ["POST", "GET", "DELETE"].map((method) => ({
          path,
          method,
          status: 404,
        })),
      ),
    );
    expect((await ask(app, `/internal${ENROLL}`, "GET")).status).toBe(404);
    expect(await h.tokens.list()).toEqual(before);
    // Whatever is mounted on it later shows here: one route, enrolment.
    expect(
      app.routes
        .filter((route) => route.method !== "ALL")
        .map((route) => `${route.method} ${route.path}`),
    ).toEqual([`POST /internal${ENROLL}`]);
  });

  test("B24 a hostname an operator revoked enrols no more through it; another does", async () => {
    const h = harness();
    const app = socket(h);
    const enrol = (seat: string) =>
      app.request(`/internal${ENROLL}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runtime_id: crypto.randomUUID(), seat }),
      });
    const first = conversationRuntimeEnrollResponseSchema.parse(
      await (await enrol("3f2a9c1d7b44")).json(),
    );
    await h.service.revokeByOperator({
      id: first.token_id,
      operator: { user: "root", host: "werft-api" },
    });

    expect(await refusal(await enrol("3f2a9c1d7b44"))).toEqual({
      status: 401,
      body: refusedBody,
    });
    expect((await enrol("9b1e0c5a2d77")).status).toBe(200);
  });
});

describe("what enrolling, refusing, leaving and revoking leave behind", () => {
  test("B25 names tokens by id and seat: never a bearer's text, its hash, or the credential it enrolled with", async () => {
    const h = harness();
    const secrets: string[] = [];
    const keep = (text: string) => {
      secrets.push(
        text,
        Buffer.from(hashToken(text)).toString("hex"),
        Buffer.from(hashToken(text)).toString("base64"),
      );
      return text;
    };
    const enrolWith = async (credential: string, of: { name: string }) => {
      const runtimeId = crypto.randomUUID();
      const response = await h.post(ENROLL, keep(credential), {
        runtime_id: runtimeId,
        seat: of.name,
      });
      const body = (await response.json()) as {
        token?: string;
        token_id?: string;
      };
      if (body.token !== undefined) keep(body.token);
      return {
        runtimeId,
        token: body.token ?? "",
        token_id: body.token_id ?? "",
      };
    };

    // Enrolled, refused, enrolled over, left, used by another, revoked.
    const seat = h.pod("werft-conversation-runtime-a");
    await enrolWith(h.podToken(seat), seat);
    await enrolWith(h.podToken(seat, { aud: ["another"] }), seat);
    await enrolWith(keep(ENV_BEARER), seat);
    const again = await enrolWith(h.podToken(seat), seat);
    await h.post("/conversation-runtime/leave", again.token, {
      runtime_id: again.runtimeId,
    });
    const copied = await enrolWith(h.podToken(seat), seat);
    await h.nextTurnStatus(copied.token, crypto.randomUUID());
    const revoked = await enrolWith(h.podToken(seat), seat);
    await h.service.revokeByOperator({
      id: revoked.token_id,
      operator: { user: "root", host: "werft-api" },
    });

    expect(h.lines.map((line) => line.message)).toEqual([
      "conversation_runtime.enrolled",
      "conversation_runtime.enrollment_refused",
      "conversation_runtime.enrollment_refused",
      "conversation_runtime.enrolled",
      "conversation_runtime.left",
      "conversation_runtime.enrolled",
      "conversation_runtime.revoked_misuse",
      "conversation_runtime.enrolled",
      "conversation_runtime.revoked_by_operator",
    ]);
    expect(h.lines.at(-1)?.fields).toEqual({
      runtime_token_id: revoked.token_id,
      seat: seat.name,
      operator_user: "root",
      operator_host: "werft-api",
      ended_turn_ids: [],
    });
    const written = JSON.stringify([h.lines, await h.tokens.list()]);
    expect(secrets.length).toBeGreaterThan(20);
    for (const secret of secrets) {
      expect(written.includes(secret)).toBe(false);
    }
  });
});
