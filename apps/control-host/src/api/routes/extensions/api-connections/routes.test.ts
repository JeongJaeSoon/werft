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
const base = "/v1/workspace/api-connections";
const keyPath = `${base}/${connectionId}/key`;
const agentPath = `${base}/${connectionId}/agents/${agentId}`;
const standIn = "fakevalue-for-tests";
const keyRequest = {
  subject: { kind: "workspace" },
  fields: [{ field_no: 1, value: standIn }],
};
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
        putKey: async (_caller, _id, { fields }) => ({
          version: 1,
          fields: fields.map(({ field_no, value }) => ({
            field_no,
            last4: value.slice(-4),
          })),
        }),
        setEnabled: async (_caller, _id, _agentId, enabled) => ({ enabled }),
        ...overrides,
      }),
  });
}

function send(target: ReturnType<typeof app>, path: string, body: unknown) {
  return target.request(path, {
    method: path === base ? "POST" : "PUT",
    headers: {
      Authorization: bearerFor(workspaceId),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

test("parses registrations, keys and agent switches through the management routes", async () => {
  const target = app();
  expect((await send(target, base, registration)).status).toBe(201);
  const saved = await send(target, keyPath, {
    ...keyRequest,
    fields: [{ field_no: 1, value: "abcd1234" }],
  });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({
    version: 1,
    fields: [{ field_no: 1, last4: "1234" }],
  });
  expect(
    await (await send(target, agentPath, { enabled: true })).json(),
  ).toEqual({ enabled: true });
});

test("rejects personal credential scope even for a workspace admin without echoing input", async () => {
  let called = false;
  const target = app({
    putKey: async () => {
      called = true;
      return { version: 1, fields: [] };
    },
  });
  const personal = await send(target, keyPath, {
    ...keyRequest,
    subject: { kind: "user", user_id: agentId },
  });
  expect(personal.status).toBe(400);
  expect((await personal.text()).includes(standIn)).toBe(false);
  const unexpected = await send(target, keyPath, {
    ...keyRequest,
    [standIn]: true,
  });
  expect(unexpected.status).toBe(400);
  expect((await unexpected.text()).includes(standIn)).toBe(false);
  const short = await send(target, keyPath, {
    ...keyRequest,
    fields: [{ field_no: 1, value: "abcd123" }],
  });
  expect(short.status).toBe(400);
  expect(called).toBe(false);
});

test("rejects invalid header names and accepts only boolean switch states", async () => {
  const target = app();
  const invalid = {
    ...registration,
    fields: [{ ...registration.fields[0], param_name: "invalid header" }],
  };
  expect((await send(target, base, invalid)).status).toBe(400);
  expect((await send(target, agentPath, { enabled: "true" })).status).toBe(400);
});

test("returns documented errors for oversized requests, existing names and missing targets", async () => {
  const fail =
    (code: ConstructorParameters<typeof SessionServiceError>[0]) =>
    async () => {
      throw new SessionServiceError(code, "The test request failed");
    };
  const target = app({
    create: fail("ALREADY_EXISTS"),
    putKey: fail("NOT_FOUND"),
    setEnabled: fail("NOT_FOUND"),
  });
  expect((await send(target, base, registration)).status).toBe(409);
  expect((await send(target, keyPath, keyRequest)).status).toBe(404);
  expect((await send(target, agentPath, { enabled: false })).status).toBe(404);
  const oversized = { content: "x".repeat(REQUEST_BODY_MAX_BYTES) };
  for (const path of [base, keyPath, agentPath])
    expect((await send(target, path, oversized)).status).toBe(413);
});
