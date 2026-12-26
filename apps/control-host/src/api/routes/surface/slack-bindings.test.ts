import { describe, expect, test } from "bun:test";
import {
  DEFAULT_SURFACE_CEILING,
  emergencyStopSlackBindingResponseSchema,
  listSlackBindingsResponseSchema,
  putSlackBindingResponseSchema,
  REQUEST_BODY_MAX_BYTES,
  reenableSlackBindingResponseSchema,
  removeSlackBindingResponseSchema,
  resolveSlackBindingResponseSchema,
  type SurfaceBinding,
} from "@werft-ai/contracts";
import {
  SessionServiceError,
  type SurfaceBindingService,
} from "@werft-ai/platform";
import { errorOf } from "../../../testing/api-error.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerSlackBindingRoutes } from "./slack-bindings.ts";

const createApiApp = recordRouteErrors("routes/surface/slack-bindings.test.ts");

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const AGENT = "019a0000-0000-7000-8000-0000000000b1";
const BINDING = "019a0000-0000-7000-8000-0000000000d1";
const INSTALLATION = "019a0000-0000-7000-8000-0000000000c1";
const RECEIPT = "019a0000-0000-7000-8000-0000000000e1";
const owner = {
  Authorization: bearerFor(WORKSPACE),
  "Content-Type": "application/json",
};

const VIEW: SurfaceBinding = {
  id: BINDING,
  workspace_id: WORKSPACE,
  owner_id: WORKSPACE,
  surface: "slack",
  installation_id: INSTALLATION,
  external_surface_id: "C0OPS",
  surface_kind: "public_channel",
  agent_id: AGENT,
  mode: "on",
  listen: "free",
  m1_judgments_per_hour: 12,
  report_mode: null,
  ceiling: DEFAULT_SURFACE_CEILING,
  home: true,
  memory_write_policy: "deny",
  status: "ready",
  muted: false,
  revision: 1,
  created_at: "2026-10-23T00:00:00.000Z",
  revoked_at: null,
};

const BODY = {
  channel_id: "C0OPS",
  channel_kind: "public_channel",
  mode: "on",
  home: true,
};

const outage = () =>
  Promise.reject(
    Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }),
  );

function app(service: Partial<SurfaceBindingService>) {
  return createApiApp({
    registerRoutes: (router) =>
      registerSlackBindingRoutes(router, {
        service: service as SurfaceBindingService,
      }),
  });
}

function put(api: ReturnType<typeof app>, body: unknown, agent = AGENT) {
  return api.request(`/v1/agents/${agent}/slack-bindings`, {
    method: "PUT",
    headers: owner,
    body: JSON.stringify(body),
  });
}

describe("PUT /v1/agents/{id}/slack-bindings", () => {
  test("sets the binding and answers 200 with the receipt", async () => {
    let asked: unknown;
    const response = await put(
      app({
        putSlackBinding: async (_caller, agentId, request) => {
          asked = { agentId, request };
          return {
            slack_binding: VIEW,
            receipt_id: RECEIPT,
            dropped_buffered: 2,
          };
        },
      }),
      { channel_id: null, channel_kind: "dm", mode: "off" },
    );
    expect(response.status).toBe(200);
    expect(putSlackBindingResponseSchema.parse(await response.json())).toEqual({
      slack_binding: VIEW,
      receipt_id: RECEIPT,
      dropped_buffered: 2,
    });
    // `home` defaults off; no ceiling means the service's default.
    expect(asked).toEqual({
      agentId: AGENT,
      request: {
        channel_id: null,
        channel_kind: "dm",
        mode: "off",
        home: false,
      },
    });
  });

  test("the agent account switch reaches the service as sent, off for the DM too, and the reply names it", async () => {
    const asked: unknown[] = [];
    const api = app({
      putSlackBinding: async (_caller, _agentId, request) => {
        asked.push(request.agent_account);
        return {
          slack_binding: {
            ...VIEW,
            agent_account: request.agent_account ?? false,
          },
          receipt_id: RECEIPT,
          dropped_buffered: 0,
        };
      },
    });
    const on = await put(api, { ...BODY, agent_account: true });
    expect(on.status).toBe(200);
    expect(
      putSlackBindingResponseSchema.parse(await on.json()).slack_binding
        .agent_account,
    ).toBe(true);
    const dmOff = await put(api, {
      channel_id: null,
      channel_kind: "dm",
      mode: "on",
      agent_account: false,
    });
    expect(dmOff.status).toBe(200);
    expect(asked).toEqual([true, false]);
  });

  test("turning the agent account on in a shared channel, or one with a guest, answers 400 with its reason code", async () => {
    for (const reason_code of [
      "agent_account_external_shared",
      "sharing_unknown",
      "guest_in_channel",
      "guest_unknown",
    ]) {
      const response = await put(
        app({
          putSlackBinding: async () => {
            throw new SessionServiceError("BAD_REQUEST", "공유", undefined, {
              reason_code,
            });
          },
        }),
        { ...BODY, agent_account: true },
      );
      expect(response.status).toBe(400);
      expect(await errorOf(response)).toMatchObject({
        code: "BAD_REQUEST",
        details: { reason_code },
      });
    }
  });

  test("a malformed body, agent id or oversized body never reaches the service", async () => {
    const untouched = app({});
    for (const body of [
      { ...BODY, mode: "all" },
      { ...BODY, channel_id: "c0-lowercase" },
      { ...BODY, channel_id: null },
      { ...BODY, channel_kind: "dm" },
      { channel_id: null, channel_kind: "dm", mode: "on", home: true },
      {
        ...BODY,
        ceiling: { actions: ["session.recover"], disclosure: "full" },
      },
      { ...BODY, name: "#ops" },
      { channel_id: null, channel_kind: "dm", mode: "on", agent_account: true },
      { ...BODY, agent_account: "on" },
    ]) {
      expect((await put(untouched, body)).status).toBe(400);
    }
    expect((await put(untouched, BODY, "not-an-agent")).status).toBe(404);
    expect(
      (
        await put(untouched, {
          ...BODY,
          pad: "x".repeat(REQUEST_BODY_MAX_BYTES),
        })
      ).status,
    ).toBe(413);
  });

  test("each refusal keeps its code and status", async () => {
    const cases: [SessionServiceError, number][] = [
      [
        new SessionServiceError("FORBIDDEN", "no", undefined, {
          reason_code: "role",
        }),
        403,
      ],
      [new SessionServiceError("NOT_FOUND", "Resource not found"), 404],
      [new SessionServiceError("SLACK_NOT_INSTALLED", "연결"), 409],
      [new SessionServiceError("REVISION_CONFLICT", "동시에"), 409],
    ];
    for (const [error, status] of cases) {
      const response = await put(
        app({
          putSlackBinding: async () => {
            throw error;
          },
        }),
        BODY,
      );
      expect(response.status).toBe(status);
      expect(await errorOf(response)).toMatchObject({
        code: error.code,
        message: error.message,
      });
    }
    expect((await put(app({ putSlackBinding: outage }), BODY)).status).toBe(
      503,
    );
  });
});

describe("PATCH /v1/agents/{id}/slack-bindings", () => {
  const patch = (api: ReturnType<typeof app>, body: unknown, agent = AGENT) =>
    api.request(`/v1/agents/${agent}/slack-bindings`, {
      method: "PATCH",
      headers: owner,
      body: JSON.stringify(body),
    });

  test("the service gets only what the body names, with nothing filled in", async () => {
    const asked: unknown[] = [];
    const api = app({
      patchSlackBinding: async (_caller, agentId, request) => {
        asked.push({ agentId, request });
        return { slack_binding: VIEW, receipt_id: RECEIPT };
      },
    });
    const bodies = [
      { channel_id: "C0OPS", listen: "mention" },
      { channel_id: "C0OPS", report_mode: null },
      { channel_id: "C0OPS", agent_account: false },
      { channel_id: "C0OPS", home: true },
      { channel_id: "C0OPS", mode: "on", reason: "checked" },
    ];
    for (const body of bodies) {
      const response = await patch(api, body);
      expect(response.status).toBe(200);
      expect(
        putSlackBindingResponseSchema.parse(await response.json()),
      ).toEqual({ slack_binding: VIEW, receipt_id: RECEIPT });
    }
    expect(asked).toEqual(
      bodies.map((request) => ({ agentId: AGENT, request })),
    );
  });

  test("a body that changes nothing, names no channel or names the ceiling never reaches the service", async () => {
    const untouched = app({});
    for (const body of [
      { channel_id: "C0OPS" },
      { channel_id: "C0OPS", reason: "checked" },
      { channel_id: null, mode: "on" },
      { mode: "on" },
      { channel_id: "C0OPS", mode: "all" },
      {
        channel_id: "C0OPS",
        ceiling: { actions: ["session.read"], disclosure: "full" },
      },
    ]) {
      expect((await patch(untouched, body)).status).toBe(400);
    }
    expect(
      (
        await patch(
          untouched,
          { channel_id: "C0OPS", mode: "on" },
          "not-an-agent",
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await patch(untouched, {
          channel_id: "C0OPS",
          mode: "on",
          pad: "x".repeat(REQUEST_BODY_MAX_BYTES),
        })
      ).status,
    ).toBe(413);
  });

  test("each refusal keeps its code and status", async () => {
    const cases: [SessionServiceError, number][] = [
      [
        new SessionServiceError("FORBIDDEN", "no", undefined, {
          reason_code: "role",
        }),
        403,
      ],
      [new SessionServiceError("NOT_FOUND", "Resource not found"), 404],
      [new SessionServiceError("SLACK_NOT_INSTALLED", "연결"), 409],
      [new SessionServiceError("REVISION_CONFLICT", "동시에"), 409],
    ];
    const body = { channel_id: "C0OPS", listen: "mention" };
    for (const [error, status] of cases) {
      const response = await patch(
        app({
          patchSlackBinding: async () => {
            throw error;
          },
        }),
        body,
      );
      expect(response.status).toBe(status);
      expect(await errorOf(response)).toMatchObject({ code: error.code });
    }
    expect((await patch(app({ patchSlackBinding: outage }), body)).status).toBe(
      503,
    );
  });
});

describe("DELETE /v1/agents/{id}/slack-bindings/{binding_id}", () => {
  const remove = (
    api: ReturnType<typeof app>,
    binding = BINDING,
    agent = AGENT,
  ) =>
    api.request(`/v1/agents/${agent}/slack-bindings/${binding}`, {
      method: "DELETE",
      headers: owner,
    });

  test("answers the id and the receipt, null when it was off the list already", async () => {
    for (const receipt_id of [RECEIPT, null]) {
      let asked: unknown;
      const response = await remove(
        app({
          removeSlackBinding: async (_caller, agentId, bindingId) => {
            asked = { agentId, bindingId };
            return { surface_binding_id: BINDING, receipt_id };
          },
        }),
      );
      expect(response.status).toBe(200);
      expect(
        removeSlackBindingResponseSchema.parse(await response.json()),
      ).toEqual({ surface_binding_id: BINDING, receipt_id });
      expect(asked).toEqual({ agentId: AGENT, bindingId: BINDING });
    }
  });

  test("a bad id never reaches the service; each refusal keeps its code and status", async () => {
    expect((await remove(app({}), "not-a-binding")).status).toBe(404);
    expect((await remove(app({}), BINDING, "not-an-agent")).status).toBe(404);
    const cases: [SessionServiceError, number][] = [
      [
        new SessionServiceError("FORBIDDEN", "no", undefined, {
          reason_code: "role",
        }),
        403,
      ],
      [new SessionServiceError("NOT_FOUND", "Resource not found"), 404],
      [
        new SessionServiceError("REVISION_CONFLICT", "없어진", undefined, {
          reason_code: "not_gone",
        }),
        409,
      ],
    ];
    for (const [error, status] of cases) {
      const response = await remove(
        app({
          removeSlackBinding: async () => {
            throw error;
          },
        }),
      );
      expect(response.status).toBe(status);
      expect(await errorOf(response)).toMatchObject({
        code: error.code,
        ...(error.details === undefined ? {} : { details: error.details }),
      });
    }
    expect((await remove(app({ removeSlackBinding: outage }))).status).toBe(
      503,
    );
  });
});

describe.each(["approve", "reject"] as const)(
  "POST /v1/agents/{id}/slack-bindings/{binding_id}/%s",
  (decision) => {
    const method =
      decision === "approve" ? "approveSlackBinding" : "rejectSlackBinding";
    const post = (
      api: ReturnType<typeof app>,
      body: unknown,
      path = `/v1/agents/${AGENT}/slack-bindings/${BINDING}/${decision}`,
    ) =>
      api.request(path, {
        method: "POST",
        headers: owner,
        body: JSON.stringify(body),
      });

    test("passes the revision the caller read and answers 200 with the binding", async () => {
      let asked: unknown;
      const response = await post(
        app({
          [method]: async (
            _caller: unknown,
            agentId: string,
            bindingId: string,
            request: unknown,
          ) => {
            asked = { agentId, bindingId, request };
            return { slack_binding: VIEW, receipt_id: RECEIPT };
          },
        }),
        { revision: 3 },
      );
      expect(response.status).toBe(200);
      expect(
        resolveSlackBindingResponseSchema.parse(await response.json()),
      ).toEqual({ slack_binding: VIEW, receipt_id: RECEIPT });
      expect(asked).toEqual({
        agentId: AGENT,
        bindingId: BINDING,
        request: { revision: 3 },
      });
    });

    test("a decision already made answers 200 with a null receipt", async () => {
      const response = await post(
        app({
          [method]: async () => ({ slack_binding: VIEW, receipt_id: null }),
        }),
        { revision: 3 },
      );
      expect(response.status).toBe(200);
      expect((await response.json()).receipt_id).toBeNull();
    });

    test("a malformed body or id never reaches the service", async () => {
      const untouched = app({});
      for (const body of [
        {},
        { revision: -1 },
        { revision: "3" },
        { revision: 3, extra: 1 },
      ]) {
        expect((await post(untouched, body)).status).toBe(400);
      }
      expect(
        (
          await post(
            untouched,
            { revision: 3 },
            `/v1/agents/${AGENT}/slack-bindings/not-a-binding/${decision}`,
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await post(
            untouched,
            { revision: 3 },
            `/v1/agents/not-an-agent/slack-bindings/${BINDING}/${decision}`,
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await post(untouched, {
            revision: 3,
            pad: "x".repeat(REQUEST_BODY_MAX_BYTES),
          })
        ).status,
      ).toBe(413);
    });

    test("each refusal keeps its code and status", async () => {
      const cases: [SessionServiceError, number][] = [
        [
          new SessionServiceError("FORBIDDEN", "no", undefined, {
            reason_code: "role",
          }),
          403,
        ],
        [new SessionServiceError("NOT_FOUND", "Resource not found"), 404],
        [new SessionServiceError("REVISION_CONFLICT", "바뀌었어요"), 409],
      ];
      for (const [error, status] of cases) {
        const response = await post(
          app({
            [method]: async () => {
              throw error;
            },
          }),
          { revision: 3 },
        );
        expect(response.status).toBe(status);
        expect(await errorOf(response)).toMatchObject({
          code: error.code,
          message: error.message,
        });
      }
      expect(
        (await post(app({ [method]: outage }), { revision: 3 })).status,
      ).toBe(503);
    });
  },
);

describe("GET /v1/agents/{id}/slack-bindings", () => {
  test("answers who changed a channel's listen, when and where", async () => {
    const changed: SurfaceBinding = {
      ...VIEW,
      listen: "mention",
      listen_changed: {
        at: "2026-12-20T03:04:05.000Z",
        by_name: "Ada",
        via: "slack",
      },
    };
    const listed = await app({
      listSlackBindings: async () => ({ items: [changed] }),
    }).request(`/v1/agents/${AGENT}/slack-bindings`, { headers: owner });
    expect(listed.status).toBe(200);
    const { items } = (await listed.json()) as {
      items: { listen_changed: unknown }[];
    };
    expect(items.map((item) => item.listen_changed)).toEqual([
      { at: "2026-12-20T03:04:05.000Z", by_name: "Ada", via: "slack" },
    ]);
  });

  test("lists, refuses and fails closed", async () => {
    const path = `/v1/agents/${AGENT}/slack-bindings`;
    const listed = await app({
      listSlackBindings: async () => ({ items: [VIEW] }),
    }).request(path, { headers: owner });
    expect(listed.status).toBe(200);
    expect(
      listSlackBindingsResponseSchema.parse(await listed.json()).items,
    ).toEqual([VIEW]);

    const refused = await app({
      listSlackBindings: async () => {
        throw new SessionServiceError("FORBIDDEN", "no");
      },
    }).request(path, { headers: owner });
    expect(refused.status).toBe(403);
    expect(
      (
        await app({}).request("/v1/agents/not-an-agent/slack-bindings", {
          headers: owner,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await app({ listSlackBindings: outage }).request(path, {
          headers: owner,
        })
      ).status,
    ).toBe(503);
  });
});

describe("POST /v1/agents/{id}/slack-bindings/{binding_id}/emergency-stop", () => {
  const stop = (
    api: ReturnType<typeof app>,
    body: unknown,
    path = `/v1/agents/${AGENT}/slack-bindings/${BINDING}/emergency-stop`,
  ) =>
    api.request(path, {
      method: "POST",
      headers: owner,
      body: JSON.stringify(body),
    });

  test("stops with the trimmed reason and answers the counts, no channel content", async () => {
    let asked: unknown;
    const stopped = {
      slack_binding: {
        ...VIEW,
        mode: "off" as const,
        emergency_stop: {
          stopped_at: "2026-11-26T00:00:00.000Z",
          stopped_by: { user_id: WORKSPACE, name: "admin" },
          reason: "leak",
        },
      },
      stopped: { sessions: 2, turns: 3, posts: 1 },
      receipt_id: RECEIPT,
    };
    const response = await stop(
      app({
        emergencyStopSlackBinding: async (
          _caller,
          agentId,
          bindingId,
          body,
        ) => {
          asked = { agentId, bindingId, body };
          return stopped;
        },
      }),
      { reason: "  leak  " },
    );
    expect(response.status).toBe(200);
    expect(
      emergencyStopSlackBindingResponseSchema.parse(await response.json()),
    ).toEqual(stopped);
    expect(asked).toEqual({
      agentId: AGENT,
      bindingId: BINDING,
      body: { reason: "leak" },
    });
  });

  test("an empty, blank, missing or long reason, or a bad id, never reaches the service", async () => {
    const untouched = app({});
    for (const body of [
      {},
      { reason: "" },
      { reason: "   " },
      { reason: "x".repeat(501) },
      { reason: "leak", extra: true },
    ]) {
      expect((await stop(untouched, body)).status).toBe(400);
    }
    expect(
      (
        await stop(
          untouched,
          { reason: "leak" },
          `/v1/agents/${AGENT}/slack-bindings/not-a-binding/emergency-stop`,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await stop(untouched, {
          reason: "leak",
          pad: "x".repeat(REQUEST_BODY_MAX_BYTES),
        })
      ).status,
    ).toBe(413);
  });

  test("each refusal keeps its code and status", async () => {
    const cases: [SessionServiceError, number][] = [
      [
        new SessionServiceError("FORBIDDEN", "no", undefined, {
          reason_code: "role",
        }),
        403,
      ],
      [new SessionServiceError("NOT_FOUND", "Resource not found"), 404],
      [new SessionServiceError("BAD_REQUEST", "DM"), 400],
      [new SessionServiceError("REVISION_CONFLICT", "이미 멈췄어요"), 409],
    ];
    for (const [error, status] of cases) {
      const response = await stop(
        app({
          emergencyStopSlackBinding: async () => {
            throw error;
          },
        }),
        { reason: "leak" },
      );
      expect(response.status).toBe(status);
      expect(await errorOf(response)).toMatchObject({
        code: error.code,
        message: error.message,
      });
    }
    expect(
      (
        await stop(app({ emergencyStopSlackBinding: outage }), {
          reason: "leak",
        })
      ).status,
    ).toBe(503);
  });
});

describe("POST /v1/agents/{id}/slack-bindings/{binding_id}/reenable", () => {
  const turnOn = (
    api: ReturnType<typeof app>,
    body: unknown,
    path = `/v1/agents/${AGENT}/slack-bindings/${BINDING}/reenable`,
  ) =>
    api.request(path, {
      method: "POST",
      headers: owner,
      body: JSON.stringify(body),
    });

  test("turns the channel on with the trimmed reason and answers ids only", async () => {
    let asked: unknown;
    const turnedOn = { surface_binding_id: BINDING, receipt_id: RECEIPT };
    const response = await turnOn(
      app({
        reenableSlackBinding: async (_caller, agentId, bindingId, body) => {
          asked = { agentId, bindingId, body };
          return turnedOn;
        },
      }),
      { reason: "  checked with the team  " },
    );
    expect(response.status).toBe(200);
    expect(
      reenableSlackBindingResponseSchema.parse(await response.json()),
    ).toEqual(turnedOn);
    expect(asked).toEqual({
      agentId: AGENT,
      bindingId: BINDING,
      body: { reason: "checked with the team" },
    });
  });

  test("a channel on already answers 200 with a null receipt", async () => {
    const response = await turnOn(
      app({
        reenableSlackBinding: async () => ({
          surface_binding_id: BINDING,
          receipt_id: null,
        }),
      }),
      { reason: "checked" },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      surface_binding_id: BINDING,
      receipt_id: null,
    });
  });

  test("no reason, an empty, blank or long one, or a bad id, never reaches the service", async () => {
    const untouched = app({});
    for (const body of [
      {},
      { reason: "" },
      { reason: "   " },
      { reason: "x".repeat(501) },
      { reason: "checked", extra: true },
    ]) {
      expect((await turnOn(untouched, body)).status).toBe(400);
    }
    expect(
      (
        await turnOn(
          untouched,
          { reason: "checked" },
          `/v1/agents/${AGENT}/slack-bindings/not-a-binding/reenable`,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await turnOn(untouched, {
          reason: "checked",
          pad: "x".repeat(REQUEST_BODY_MAX_BYTES),
        })
      ).status,
    ).toBe(413);
  });

  test("each refusal keeps its code, status and reason code", async () => {
    const cases: [SessionServiceError, number][] = [
      ...(
        [
          "not_channel_member",
          "channel_member_unconfirmed",
          "not_private_channel",
          "role",
        ] as const
      ).map((reason_code): [SessionServiceError, number] => [
        new SessionServiceError("FORBIDDEN", "no", undefined, {
          reason_code,
        }),
        403,
      ]),
      [new SessionServiceError("NOT_FOUND", "Resource not found"), 404],
    ];
    for (const [error, status] of cases) {
      const response = await turnOn(
        app({
          reenableSlackBinding: async () => {
            throw error;
          },
        }),
        { reason: "checked" },
      );
      expect(response.status).toBe(status);
      expect(await errorOf(response)).toMatchObject({
        code: error.code,
        message: error.message,
        ...(error.details === undefined ? {} : { details: error.details }),
      });
    }
    expect(
      (
        await turnOn(app({ reenableSlackBinding: outage }), {
          reason: "checked",
        })
      ).status,
    ).toBe(503);
  });
});
