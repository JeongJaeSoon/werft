import { describe, expect, test } from "bun:test";
import { settingsDocumentSchema } from "@werft-ai/contracts";
import { z } from "zod";
import { type ApiRouter, createApiApp, parseJsonBody } from "./app.ts";
import { buildOpenApiDocument } from "./openapi.ts";
import { renamedIn, renamedPath } from "./renamed.ts";
import { requireQuery } from "./routes/errors.ts";
import {
  bearerFor,
  testKeyStore,
  withTestPeople,
} from "./test-support/bearer.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const ID = "019a0000-0000-7000-8000-0000000000c1";

// A schema that drops what it does not know, so only the table can refuse.
const LOOSE = z.object({});
const app = createApiApp({
  identity: withTestPeople(),
  keyStore: testKeyStore,
  registerRoutes: (router: ApiRouter) => {
    router.post("/sessions", async (context) => {
      await parseJsonBody(context, LOOSE);
      return context.json({ taken: true });
    });
    router.get("/sessions", (context) => {
      requireQuery(context, LOOSE);
      return context.json({ taken: true });
    });
  },
});
const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: {
      Authorization: bearerFor(WORKSPACE),
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const refusal = async (response: Response) => {
  const { error } = (await response.json()) as {
    error: { code: string; message: string; details: unknown };
  };
  return [response.status, error.code, error.message, error.details];
};

describe("a name from before the roles were renamed", () => {
  for (const [body, says] of [
    [{ role: "admin" }, "`owner`"],
    [{ role: "lead" }, "`manager`"],
    [{ org_admin_key_max_days: 30 }, "`workspace_key_max_days`"],
    [{ emergency_admin_user_id: ID }, "only the primary owner"],
    [{ emergency_admin_user_id: null }, "only the primary owner"],
    [{ keep: { admin_user_ids: [] } }, "`keep.manager_user_ids`"],
    [{ keep: { admin_team_ids: [] } }, "`keep.additional_team_ids`"],
    [
      { version: 2, settings: { org_admin_key_max_days: 30 } },
      "`settings.workspace_key_max_days`",
    ],
  ] as const) {
    test(`a body with ${JSON.stringify(body)} is refused with the name it has now`, async () => {
      expect(await refusal(await send("POST", "/v1/sessions", body))).toEqual([
        400,
        "BAD_REQUEST",
        expect.stringContaining(says),
        { reason_code: "renamed" },
      ]);
    });
  }

  test("a settings file keeps the old name past its own schema, so the table is what refuses it", () => {
    expect(
      settingsDocumentSchema.safeParse({
        version: 2,
        settings: { org_admin_key_max_days: 30 },
      }).success,
    ).toBe(true);
  });

  for (const [query, says] of [
    ["ownerless=true", "`without_manager`"],
    ["relation=administered", "`assigned`"],
  ] as const) {
    test(`a query with ${query} is refused with the name it has now`, async () => {
      expect(await refusal(await send("GET", `/v1/sessions?${query}`))).toEqual(
        [
          400,
          "BAD_REQUEST",
          expect.stringContaining(says),
          { reason_code: "renamed" },
        ],
      );
    });
  }

  test("the names of now, and the old words where they are someone's own text, pass", async () => {
    for (const body of [
      { role: "owner" },
      { role: "manager" },
      { role: "member" },
      { text: "admin", items: [{ role: "admin" }] },
      { keep: { manager_user_ids: [] } },
    ]) {
      expect((await send("POST", "/v1/sessions", body)).status).toBe(200);
    }
    expect((await send("GET", "/v1/sessions?relation=assigned")).status).toBe(
      200,
    );
    for (const none of [null, "admin", ["admin"], { role: { admin: 1 } }]) {
      expect(renamedIn(none)).toBeNull();
    }
  });

  for (const [method, path, now] of [
    ["GET", "/v1/admin/sessions", "/v1/workspace/"],
    ["POST", `/v1/admin/sessions/${ID}/terminate`, "/v1/workspace/"],
    ["GET", `/v1/agents/${ID}/admins`, "/v1/agents/{id}/managers"],
    [
      "DELETE",
      `/v1/agents/${ID}/admins/users/${ID}`,
      "/v1/agents/{id}/managers/{user_id}",
    ],
    [
      "DELETE",
      `/v1/agents/${ID}/admins/teams/${ID}`,
      "/v1/agents/{id}/additional-teams/{team_id}",
    ],
    ["GET", "/v1/administered-agents", "/v1/assigned-agents"],
    ["GET", "/v1/ownerless-agents", "/v1/agents-without-manager"],
    [
      "POST",
      `/v1/ownerless-agents/${ID}/admins`,
      "/v1/agents-without-manager/{id}/assignment",
    ],
  ] as const) {
    test(`${method} ${path} answers 404 with the path it has now`, async () => {
      expect(await refusal(await send(method, path))).toEqual([
        404,
        "NOT_FOUND",
        expect.stringContaining(now),
        { reason_code: "renamed" },
      ]);
    });
  }

  test("a path that never was answers as before", async () => {
    expect(await refusal(await send("GET", "/v1/nowhere"))).toEqual([
      404,
      "NOT_FOUND",
      "Resource not found",
      null,
    ]);
  });

  test("no path the API has now is one of the old ones", () => {
    const now = Object.keys(buildOpenApiDocument().paths ?? {});
    expect(now.length).toBeGreaterThan(100);
    expect(now.filter((path) => renamedPath(path) !== null)).toEqual([]);
  });
});
