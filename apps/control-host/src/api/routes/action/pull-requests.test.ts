import { describe, expect, test } from "bun:test";
import {
  apiErrorResponseSchema,
  commentPullRequestResponseSchema,
  listPullRequestsResponseSchema,
  listSessionPushesResponseSchema,
  openPullRequestResponseSchema,
  type SessionPush,
  type SessionScope,
  updatePullRequestResponseSchema,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  createAuthorizationPolicy,
  createSessionPushList,
} from "@werft-ai/platform";
import {
  HEAD,
  MOVED,
  PUSHED,
  type PullRequestWorldOptions,
  pullRequestWorld,
  RECORDED,
  SESSION,
  WORKSPACE,
} from "@werft-ai/platform/testing/pull-request-world";
import { hashApiKey } from "../../keys.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerPullRequestRoutes } from "./pull-requests.ts";

const createApiApp = recordRouteErrors("routes/action/pull-requests.test.ts");

const ADMIN = crypto.randomUUID();
const AGENT = "019a0000-0000-7000-8000-0000000000e1";
/** A session of another workspace, or one the caller may not see. */
const UNSEEN = "22222222-2222-4222-8222-222222222222";
/** A session whose rows the database does not answer. */
const DOWN = "44444444-4444-4444-8444-444444444444";
const OUTAGE = () =>
  Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" });
const KEYS: Record<string, readonly SessionScope[]> = {
  csp_reader: ["sessions:read"],
  csp_writer: ["sessions:read", "sessions:write"],
  csp_approver: ["sessions:read", "sessions:approve"],
  csp_agent: ["sessions:read", "sessions:write"],
};
/** A push of the session whose end is known. */
const SETTLED = "33333333-3333-4333-8333-333333333334";
const PUSH: SessionPush = {
  id: "33333333-3333-4333-8333-333333333333",
  session_id: SESSION,
  turn_id: "3",
  repository_id: "app",
  ref: `refs/heads/${HEAD}`,
  previous_commit: null,
  commit: PUSHED,
  state: "pushed",
  reason: null,
  sent_at: "2026-10-13T00:00:00.000Z",
};

function app(
  options: PullRequestWorldOptions & {
    opened?: boolean;
  } = {},
) {
  const authorization =
    options.authorization ??
    createAuthorizationPolicy({
      // The approver's key is an admin's; the others stand for no person.
      identity: {
        reread: async ({ principal }) => ({
          status: "ok",
          principal,
          ...(principal.id === "key-csp_approver" && {
            keyCreator: { userId: ADMIN, role: "owner" },
          }),
        }),
      },
      sessions: {
        visibleTo: async (_ownerId, sessionId) =>
          sessionId === SESSION || sessionId === DOWN,
        originOf: async () => ({ creatorUserId: null, creatorApiKeyId: null }),
        cleanedUp: async () => null,
        hiddenByAdmin: async () => false,
        frozen: async () => options.frozen === true,
      },
    });
  const world = pullRequestWorld({ ...options, authorization });
  if (options.opened) world.opened();
  const service: typeof world.service = {
    ...world.service,
    list: async (actor, sessionId) => {
      if (sessionId === DOWN) throw OUTAGE();
      return await world.service.list(actor, sessionId);
    },
  };
  const listed: string[] = [];
  const ended: unknown[] = [];
  const api = createApiApp({
    keyStore: {
      async find(hash) {
        const key = Object.keys(KEYS).find((candidate) =>
          Buffer.from(hash).equals(Buffer.from(hashApiKey(candidate))),
        );
        if (!key) return null;
        const agent = key === "csp_agent";
        return {
          id: `key-${key}`,
          ownerId: WORKSPACE,
          workspaceId: WORKSPACE,
          kind: agent ? ("agent" as const) : ("personal" as const),
          agentId: agent ? AGENT : null,
          ...(key === "csp_approver"
            ? { createdByUserId: ADMIN, creatorRole: "owner" as const }
            : { createdByUserId: null, creatorRole: null }),
          scopes: [...(KEYS[key] ?? [])],
        };
      },
    },
    registerRoutes: (router) =>
      registerPullRequestRoutes(
        router,
        service,
        createSessionPushList({
          authorization,
          records: {
            list: async (_ownerId, sessionId) => {
              if (sessionId === DOWN) throw OUTAGE();
              listed.push(sessionId);
              return [PUSH];
            },
          },
          catalog: { repositories: {} },
          looks: {
            endByPerson: async (input) => {
              ended.push(input);
              if (input.pushId === PUSH.id) return "ended";
              return input.pushId === SETTLED ? "settled" : null;
            },
          },
        }),
      ),
  });
  return { api, world, listed, ended };
}
type App = ReturnType<typeof app>;

function call(
  target: App,
  method: "GET" | "POST" | "PATCH",
  path: string,
  body?: unknown,
  { key = "csp_approver", session = SESSION } = {},
) {
  return target.api.request(`/v1/sessions/${session}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${key}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
type As = Parameters<typeof call>[4];
const open = (target: App, body: object = {}, as?: As) =>
  call(target, "POST", "/pull-requests", { head: HEAD, ...body }, as);
const update = (target: App, body: unknown, as?: As) =>
  call(target, "PATCH", "/pull-requests/7", body, as);
const comment = (target: App, body: unknown, as?: As) =>
  call(target, "POST", "/pull-requests/7/comments", body, as);

async function errorOf(response: Response | Promise<Response>) {
  const settled = await response;
  const { error } = apiErrorResponseSchema.parse(await settled.json());
  return { status: settled.status, code: error.code, details: error.details };
}

describe("what a session pushed, and its pull requests", () => {
  test("are listed for whoever may read the session", async () => {
    const target = app({ opened: true });
    const as = { key: "csp_reader" };
    const pushes = await call(target, "GET", "/pushes", undefined, as);
    expect(pushes.status).toBe(200);
    expect(listSessionPushesResponseSchema.parse(await pushes.json())).toEqual({
      items: [PUSH],
    });
    const pulls = await call(target, "GET", "/pull-requests", undefined, as);
    expect(pulls.status).toBe(200);
    expect(listPullRequestsResponseSchema.parse(await pulls.json())).toEqual({
      items: [RECORDED],
    });
  });

  test("are not there for anyone else, who is told of no session and for whom nothing is read", async () => {
    const target = app({ opened: true });
    for (const path of ["/pushes", "/pull-requests"]) {
      const get = (from: App, as?: As) =>
        errorOf(call(from, "GET", path, undefined, as));
      expect(await get(target, { session: UNSEEN })).toMatchObject({
        status: 404,
        code: "NOT_FOUND",
      });
      expect(await get(target, { key: "csp_nobody" })).toMatchObject({
        status: 401,
      });
      expect(await get(target, { session: DOWN })).toMatchObject({
        status: 503,
      });
    }
    expect(target.listed).toEqual([]);
  });
});

describe("saying how a push ended", () => {
  // Signed in, as an admin of the workspace.
  const PERSON = bearerFor(WORKSPACE);
  const say = (
    target: App,
    pushId: string,
    {
      session = SESSION,
      as = PERSON,
      body = JSON.stringify({ pushed: false }),
    } = {},
  ) =>
    target.api.request(`/v1/sessions/${session}/pushes/${pushId}/end`, {
      method: "POST",
      headers: { Authorization: as, "Content-Type": "application/json" },
      body,
    });

  test("is done by a person, and answers the pushes after it", async () => {
    const target = app();
    const said = await say(target, PUSH.id.toUpperCase());
    expect(said.status).toBe(200);
    expect(listSessionPushesResponseSchema.parse(await said.json())).toEqual({
      items: [PUSH],
    });
    expect(target.ended).toEqual([
      {
        ownerId: WORKSPACE,
        sessionId: SESSION,
        pushId: PUSH.id,
        pushed: false,
        actor: expect.objectContaining({ actor_user_id: WORKSPACE }),
      },
    ]);
  });

  test("writes nothing for a key, a session the person cannot see, or a body that does not say", async () => {
    const target = app();
    for (const [over, status] of [
      [{ as: "Bearer csp_nobody" }, 401],
      [{ as: "Bearer csp_approver" }, 403],
      [{ session: UNSEEN }, 404],
      [{ body: JSON.stringify({ pushed: "yes" }) }, 400],
      [{ body: JSON.stringify({ pushed: "x".repeat(2_000_000) }) }, 413],
    ] as const) {
      expect(await errorOf(say(target, PUSH.id, over))).toMatchObject({
        status,
      });
    }
    expect(target.ended).toEqual([]);
  });

  test("answers 409 for a push whose end is known, 404 for one the session does not have, and 503 with the database down", async () => {
    const target = app();
    expect(await errorOf(say(target, SETTLED))).toMatchObject({
      status: 409,
      code: "REVISION_CONFLICT",
    });
    expect(
      await errorOf(say(target, PUSH.id, { session: DOWN })),
    ).toMatchObject({ status: 503 });
    expect(await errorOf(say(target, crypto.randomUUID()))).toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
  });
});

describe("pull request routes", () => {
  test("open with 201, and answer the same pull request with 200 after", async () => {
    const target = app();
    const first = await open(target, { title: "Result" });
    expect(first.status).toBe(201);
    expect(
      openPullRequestResponseSchema.parse(await first.json()),
    ).toMatchObject({
      created: true,
      pull_request: { number: 7, head: HEAD, base: "develop" },
    });
    const again = await open(target);
    expect(again.status).toBe(200);
    expect(
      openPullRequestResponseSchema.parse(await again.json()).created,
    ).toBe(false);
  });

  test("change, close and reopen it", async () => {
    const target = app({ opened: true });
    for (const [body, state, changed] of [
      [{ title: "Ready" }, "open", false],
      [{ state: "closed" }, "closed", true],
      [{ state: "open" }, "open", true],
    ] as const) {
      const response = await update(target, body);
      expect(response.status).toBe(200);
      expect(
        updatePullRequestResponseSchema.parse(await response.json()),
      ).toMatchObject({ state, changed, pull_request: { number: 7 } });
    }
    expect(target.world.pulls.get(7)?.title).toBe("Ready");
  });

  test("comment with 201 each time, and edit the marked one with 200", async () => {
    const target = app({ opened: true });
    const posted = async (body: object) => {
      const response = await comment(target, body);
      const { comment: made } = commentPullRequestResponseSchema.parse(
        await response.json(),
      );
      return [response.status, made.created, made.marker];
    };
    expect(await posted({ body: "Started" })).toEqual([201, true, null]);
    expect(await posted({ body: "Going on" })).toEqual([201, true, null]);
    const marked = { body: "Half done", marker: "status" };
    expect(await posted(marked)).toEqual([201, true, "status"]);
    expect(await posted(marked)).toEqual([200, false, "status"]);
  });

  test("an agent key that may only submit to the session writes, and its receipts name it", async () => {
    const target = app();
    const as = { key: "csp_agent" };
    expect((await open(target, { title: "Result" }, as)).status).toBe(201);
    expect((await update(target, { title: "Ready" }, as)).status).toBe(200);
    expect((await comment(target, { body: "Done" }, as)).status).toBe(201);
    expect(target.world.receipts).toHaveLength(3);
    for (const { actor } of target.world.receipts) {
      expect(actor).toMatchObject({
        principal: { kind: "api_key", id: "key-csp_agent" },
        agent_id: AGENT,
      });
    }
  });

  test("a branch this session did not push, or that moved since, opens none", async () => {
    expect(await errorOf(open(app(), { head: "someone/elses" }))).toMatchObject(
      {
        status: 409,
        code: "PUSH_NOT_PUSHED",
        details: { refusal: "not_pushed" },
      },
    );
    const moved = app();
    moved.world.branches.set(HEAD, MOVED);
    expect(await errorOf(open(moved))).toMatchObject({
      status: 409,
      code: "REVISION_CONFLICT",
      details: { refusal: "head_moved" },
    });
  });

  test("a pull request that is not the session's is neither changed nor commented on", async () => {
    for (const write of [
      () => update(app(), { title: "x" }),
      () => comment(app(), { body: "x" }),
    ]) {
      expect(await errorOf(write())).toMatchObject({
        status: 409,
        code: "PULL_REQUEST_MISSING",
      });
    }
  });

  const writes = {
    open: (target: App, as?: As) => open(target, { body: "x" }, as),
    update: (target: App, as?: As) => update(target, { body: "x" }, as),
    comment: (target: App, as?: As) => comment(target, { body: "x" }, as),
  };
  for (const [name, write] of Object.entries(writes)) {
    test(`${name}: every other refusal has its status and changes nothing on GitHub`, async () => {
      const refused = async (target: App, as?: As) => {
        const answer = await errorOf(write(target, as));
        expect(target.world.comments).toEqual([]);
        expect(
          target.world.calls.filter((made) => /^(create|update)/.test(made)),
        ).toEqual([]);
        return answer;
      };
      const opened = name !== "open";
      expect(
        await refused(app({ opened }), { key: "csp_reader" }),
      ).toMatchObject({
        status: 403,
        code: "FORBIDDEN",
        details: { refusal: "missing_scope" },
      });
      expect(
        await refused(app({ opened }), { key: "csp_nobody" }),
      ).toMatchObject({ status: 401 });
      expect(await refused(app({ opened }), { session: UNSEEN })).toMatchObject(
        { status: 404, code: "NOT_FOUND" },
      );
      expect(
        await refused(app({ opened, gateRefusal: "github_disabled" })),
      ).toMatchObject({
        code: "GITHUB_REFUSED",
        details: { refusal: "github_refused", reason_code: "github_disabled" },
      });
      expect(await refused(app({ opened, secrets: ["x"] }))).toMatchObject({
        status: 400,
        details: { refusal: "secret_found" },
      });
      expect(
        await refused(
          app({
            opened,
            scanAnswer: () => ({ kind: "failed", reason: "timeout" }),
          }),
        ),
      ).toMatchObject({
        status: 503,
        details: { refusal: "secret_check_unfinished" },
      });
    });

    test(`${name}: GitHub failing the call is a 503`, async () => {
      const target = app({ opened: name !== "open" });
      target.world.failing = true;
      expect(await errorOf(write(target))).toMatchObject({
        status: 503,
        code: "BACKEND_UNAVAILABLE",
        details: { refusal: "forge_failed" },
      });
    });
  }

  test("a body or a number the routes do not take is refused", async () => {
    const bad = { status: 400, code: "BAD_REQUEST" };
    const long = "x".repeat(70 * 1024);
    for (const write of [open, update, comment]) {
      const target = app({ opened: true });
      expect(
        await errorOf(write(target, { body: "x", unknown: "main" })),
      ).toMatchObject(bad);
      expect(await errorOf(write(target, { body: long }))).toMatchObject({
        status: 413,
        code: "PAYLOAD_TOO_LARGE",
      });
    }
    const target = app({ opened: true });
    expect(await errorOf(update(target, {}))).toMatchObject(bad);
    expect(
      await errorOf(comment(target, { body: "x", marker: "Bad Marker" })),
    ).toMatchObject(bad);
    expect(
      await errorOf(call(target, "PATCH", "/pull-requests/0", { title: "x" })),
    ).toMatchObject({ status: 404 });
  });

  test("close a frozen session's pull requests for an admin, and no other session's", async () => {
    const close = (target: App, body: unknown) =>
      target.api.request(
        `/v1/workspace/sessions/${SESSION}/pull-requests/close`,
        {
          method: "POST",
          headers: {
            Authorization: bearerFor("019a0000-0000-7000-8000-0000000000f1"),
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        },
      );
    const body = { justification: "left the company" };

    const frozen = await close(app({ opened: true, frozen: true }), body);
    expect(frozen.status).toBe(200);
    const url = "https://github.com/acme/app/pull/7";
    const closed = { pull_requests: [{ number: 7, state: "closed", url }] };
    expect(await frozen.json()).toEqual(closed);
    const named = (urls: unknown) =>
      close(app({ opened: true, frozen: true }), { ...body, urls });
    expect(await (await named([url])).json()).toEqual(closed);
    // An empty list is not every one.
    for (const urls of [[], null, ["7"]]) {
      expect(await errorOf(named(urls))).toMatchObject({ status: 400 });
    }
    expect(await errorOf(named([url, `${url}0`]))).toMatchObject({
      status: 409,
      code: "PULL_REQUEST_MISSING",
    });
    expect(await errorOf(close(app({ opened: true }), body))).toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
    expect(await errorOf(close(app(), {}))).toMatchObject({ status: 400 });
    expect(
      await errorOf(
        close(app(), { justification: "x".repeat(2 * 1024 * 1024) }),
      ),
    ).toMatchObject({ status: 413 });
    const hidden = app({
      authorization: {
        authorize: async () => ({ outcome: "deny", reason_code: "not_found" }),
      } as unknown as AuthorizationPolicy,
    });
    expect(await errorOf(close(hidden, body))).toMatchObject({ status: 404 });
  });
});
