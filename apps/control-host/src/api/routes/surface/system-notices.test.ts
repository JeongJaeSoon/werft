import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  listSystemNoticesResponseSchema,
  REQUEST_BODY_MAX_BYTES,
  USER_LOCALE_VALUES,
} from "@werft-ai/contracts";
import { everyNotice } from "@werft-ai/contracts/notice-samples";
import {
  LISTED_NOTICE_KINDS,
  type ListedNotice,
} from "@werft-ai/contracts/notices";
import {
  type AuthorizationPolicy,
  createSystemNoticeService,
  SessionServiceError,
  type SystemNoticeStore,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerSystemNoticeRoutes } from "./system-notices.ts";

const createApiApp = recordRouteErrors("routes/surface/system-notices.test.ts");

const WORKSPACE = randomUUID();
const READER = { workspaceId: WORKSPACE, userId: WORKSPACE };

function send(
  store: Partial<SystemNoticeStore>,
  path: string,
  body?: unknown,
): Response | Promise<Response> {
  const unused = async () => {
    throw new Error("not expected");
  };
  const service = createSystemNoticeService({
    authorization: {
      privateChannelsOf: async () => ({ agentIds: [], conversationIds: [] }),
    } as unknown as AuthorizationPolicy,
    notices: { list: unused, markRead: unused, ...store },
  });
  return createApiApp({
    registerRoutes: (router) => registerSystemNoticeRoutes(router, service),
  }).request(path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Authorization: bearerFor(WORKSPACE),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const listed = everyNotice().flatMap(({ notice }) =>
  (LISTED_NOTICE_KINDS as readonly string[]).includes(notice.kind)
    ? [notice as ListedNotice]
    : [],
);
const LIST = "/v1/notices?locale=en";
const READ = "/v1/notices/read";

describe("GET /v1/notices", () => {
  test.each(USER_LOCALE_VALUES)(
    "answers every notice the tab may list, in %s",
    async (locale) => {
      const response = await send(
        {
          list: async (reader, viewer) => {
            expect([reader, viewer.userId]).toEqual([
              READER,
              WORKSPACE as never,
            ]);
            return listed.map((notice, at) => ({
              id: randomUUID(),
              notice,
              createdAt: new Date(0),
              readAt: at === 0 ? new Date(1) : null,
            }));
          },
        },
        `/v1/notices?locale=${locale}`,
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const { items } = listSystemNoticesResponseSchema.parse(
        await response.json(),
      );
      expect(items.map(({ kind }) => kind)).toEqual(
        listed.map(({ kind }) => kind),
      );
      expect(items.map(({ read }) => read).indexOf(false)).toBe(1);
    },
  );

  test("refuses a query without a language it speaks", async () => {
    for (const query of ["", "?locale=fr"]) {
      const refused = await send({}, `/v1/notices${query}`);
      expect(refused.status).toBe(400);
    }
  });
});

test("POST /v1/notices/read marks the ids for the reader alone", async () => {
  const marked: unknown[] = [];
  const ids = [randomUUID(), randomUUID()];
  const response = await send(
    { markRead: async (...of) => void marked.push(of) },
    READ,
    { ids },
  );
  expect(response.status).toBe(204);
  expect(marked).toEqual([[READER, ids]]);
  const refused = await Promise.all(
    [
      { ids: [] },
      { ids: ["one"] },
      {},
      { ids: ["x".repeat(REQUEST_BODY_MAX_BYTES)] },
    ].map(async (body) => (await send({}, READ, body)).status),
  );
  expect(refused).toEqual([400, 400, 400, 413]);
});

test.each([
  [LIST, undefined],
  [READ, { ids: [randomUUID()] }],
])("%s keeps a refusal and an outage", async (path, body) => {
  for (const [code, status] of [
    ["FORBIDDEN", 403],
    ["BACKEND_UNAVAILABLE", 503],
  ] as const) {
    const fails = async () => {
      throw new SessionServiceError(code, "no");
    };
    const response = await send({ list: fails, markRead: fails }, path, body);
    expect(response.status).toBe(status);
  }
});
