import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { REQUEST_BODY_MAX_BYTES } from "@werft-ai/contracts";
import {
  type ApiConnectionService,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../../route-error-coverage.ts";
import { bearerFor } from "../../../test-support/bearer.ts";
import { registerApiConnectionRoutes } from "./routes.ts";

const createApiApp = recordRouteErrors(
  "routes/extensions/api-connections/routes.test.ts",
);
const workspaceId = randomUUID();
const connectionId = randomUUID();
const agentId = randomUUID();
/** The same four operations under the workspace and under one agent. */
const base = "/v1/workspace/api-connections";
const levels = [
  [null, base],
  [agentId, `/v1/agents/${agentId}/api-connections`],
] as const;
const standIn = "fakevalue-for-tests";
const keyRequest = { fields: [{ field_no: 1, value: standIn }] };
const registration = {
  name: "Example API",
  hosts: [{ host: "api.example.invalid" }],
  fields: [
    {
      placement: "header",
      field_no: 1,
      env_name: "EXAMPLE_TOKEN",
      param_name: "x-api-token",
    },
  ],
};

function app(overrides: Partial<ApiConnectionService> = {}) {
  return createApiApp({
    registerRoutes: (router) =>
      registerApiConnectionRoutes(router, {
        create: async () => ({ id: connectionId }),
        update: async () => ({ id: connectionId }),
        putKey: async () => ({ version: 1 }),
        remove: async () => ({ id: connectionId }),
        list: async () => ({ connections: [] }),
        listForAgent: async () => ({ connections: [] }),
        ...overrides,
      }),
  });
}

function send(
  target: ReturnType<typeof app>,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
) {
  return target.request(path, {
    method,
    headers: {
      Authorization: bearerFor(workspaceId),
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

test("each operation reaches the service at the level its path names", async () => {
  const asked: unknown[] = [];
  const target = app({
    create: async (_caller, level) => {
      asked.push(["create", level]);
      return { id: connectionId };
    },
    putKey: async (_caller, level, id) => {
      asked.push(["putKey", level, id]);
      return { version: 1 };
    },
    remove: async (_caller, level, id) => {
      asked.push(["remove", level, id]);
      return { id };
    },
    list: async () => {
      asked.push(["list", null]);
      return { connections: [] };
    },
    listForAgent: async (_caller, level) => {
      asked.push(["list", level]);
      return { connections: [] };
    },
  });
  for (const [level, path] of levels) {
    asked.length = 0;
    const one = `${path}/${connectionId}`;
    expect((await send(target, "GET", path)).status).toBe(200);
    expect((await send(target, "POST", path, registration)).status).toBe(201);
    const saved = await send(target, "PUT", `${one}/key`, keyRequest);
    expect(await saved.json()).toEqual({ version: 1 });
    expect((await send(target, "DELETE", one)).status).toBe(200);
    expect(asked).toEqual([
      ["list", level],
      ["create", level],
      ["putKey", level, connectionId],
      ["remove", level, connectionId],
    ]);
  }
});

test("[보안] rejects a malformed key request without echoing its input", async () => {
  let called = false;
  const target = app({
    create: async () => {
      called = true;
      return { id: connectionId };
    },
    putKey: async () => {
      called = true;
      return { version: 1 };
    },
  });
  for (const body of [
    { ...keyRequest, subject: { kind: "workspace" } },
    { ...keyRequest, [standIn]: true },
    { fields: [{ field_no: 1, value: "abcd123" }] },
  ]) {
    for (const [, path] of levels) {
      const refused = await send(
        target,
        "PUT",
        `${path}/${connectionId}/key`,
        body,
      );
      expect(refused.status).toBe(400);
      expect((await refused.text()).includes(standIn)).toBe(false);
    }
  }
  const [field] = registration.fields;
  for (const body of [
    { ...registration, [standIn]: true },
    { ...registration, fields: [{ ...field, [standIn]: standIn }] },
    { ...registration, fields: [{ ...field, value: `${standIn} ` }] },
    // Where the value goes is one thing only: its address.
    { ...registration, fields: [{ ...field, value: standIn, use: "file" }] },
  ]) {
    for (const [, path] of levels) {
      const refused = await send(target, "POST", path, body);
      expect(refused.status).toBe(400);
      expect((await refused.text()).includes(standIn)).toBe(false);
    }
  }
  expect(called).toBe(false);
});

test("[보안] an address sent whole reaches the service as its host and port, and one refused is not repeated", async () => {
  const word = randomUUID();
  const login = ["someone", word].join(":");
  const asked: unknown[] = [];
  const target = app({
    create: async (_caller, level, request) => {
      asked.push([level, request.hosts]);
      return { id: connectionId };
    },
  });
  for (const [level, path] of levels) {
    asked.length = 0;
    const sent = (host: string) =>
      send(target, "POST", path, { ...registration, hosts: [{ host }] });
    const made = await sent(
      `https://${login}@api.example.invalid:8443/v1?key=${word}`,
    );
    expect(made.status).toBe(201);
    expect(asked).toEqual([
      [level, [{ host: "api.example.invalid", port: 8443 }]],
    ]);
    const refused = await sent(`https://${login}/`);
    expect(refused.status).toBe(400);
    expect(await refused.text()).not.toContain(word);
    expect(asked).toHaveLength(1);
  }
});

test("a change of the requests a key goes with reaches the service as sent, and one that names nothing to change is refused", async () => {
  const asked: unknown[] = [];
  const target = app({
    update: async (_caller, id, request) => {
      asked.push([id, request]);
      return { id };
    },
  });
  const one = `${base}/${connectionId}`;
  const change = {
    methods: ["GET", "POST"],
    path_patterns: ["^/v1/"],
    expected_rules: { methods: null, path_patterns: [], follows_allowed: true },
  };
  const changed = await send(target, "PATCH", one, change);
  expect(changed.status).toBe(200);
  expect(await changed.json()).toEqual({ id: connectionId });
  for (const body of [
    {},
    { methods: ["TRACE"] },
    // What was read alone changes nothing.
    { expected_rules: change.expected_rules },
    { ...change, value: standIn },
  ]) {
    const refused = await send(target, "PATCH", one, body);
    expect(refused.status).toBe(400);
    expect((await refused.text()).includes(standIn)).toBe(false);
  }
  expect(asked).toEqual([[connectionId, change]]);
});

test("rejects invalid header names and the removed agent switch route", async () => {
  const target = app();
  const invalid = {
    ...registration,
    fields: [{ ...registration.fields[0], param_name: "invalid header" }],
  };
  for (const [, path] of levels) {
    expect((await send(target, "POST", path, invalid)).status).toBe(400);
  }
  const removed = await send(
    target,
    "PUT",
    `${base}/${connectionId}/agents/${agentId}`,
    { enabled: true },
  );
  expect(removed.status).toBe(404);
});

test("returns documented errors for refused callers, oversized requests, existing names and missing targets", async () => {
  const failing = (
    code: ConstructorParameters<typeof SessionServiceError>[0],
  ) => {
    const fail = async () => {
      throw new SessionServiceError(code, "The test request failed");
    };
    return app({
      create: fail,
      update: fail,
      putKey: fail,
      remove: fail,
      list: fail,
      listForAgent: fail,
    });
  };
  const oversized = { content: "x".repeat(REQUEST_BODY_MAX_BYTES) };
  for (const [level, path] of levels) {
    const one = `${path}/${connectionId}`;
    const calls = [
      ["GET", path, undefined],
      ["POST", path, registration],
      ["PUT", `${one}/key`, keyRequest],
      ["DELETE", one, undefined],
      ...(level === null ? [["PATCH", one, { methods: null }] as const] : []),
    ] as const;
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
    ] as const) {
      const target = failing(code);
      // The workspace's list and create name nothing that can be missing.
      for (const [method, url, body] of level === null && status === 404
        ? calls.slice(2)
        : calls) {
        expect((await send(target, method, url, body)).status).toBe(status);
      }
    }
    const taken = failing("ALREADY_EXISTS");
    expect((await send(taken, "POST", path, registration)).status).toBe(409);
    expect((await send(app(), "POST", path, oversized)).status).toBe(413);
    expect((await send(app(), "PUT", `${one}/key`, oversized)).status).toBe(
      413,
    );
  }
  const one = `${base}/${connectionId}`;
  const moved = failing("REVISION_CONFLICT");
  expect((await send(moved, "PATCH", one, { methods: null })).status).toBe(409);
  expect((await send(app(), "PATCH", one, oversized)).status).toBe(413);
});
