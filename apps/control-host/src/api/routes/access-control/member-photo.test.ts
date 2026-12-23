import { expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { WEB_SESSION_COOKIE_NAME } from "@werft-ai/contracts";
import type {
  IdentityStore,
  ProfileStore,
  ResolvedWebSession,
} from "@werft-ai/platform";
import { generateApiKey, hashApiKey } from "../../keys.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { registerMemberPhotoRoute } from "./member-photo.ts";

const createApiApp = recordRouteErrors(
  "routes/access-control/member-photo.test.ts",
);
const API_KEY = generateApiKey();
const PHOTO = {
  contentType: "image/webp" as const,
  bytes: randomBytes(48),
  version: "a1b2",
};

/** Two workspaces' people; only `owner` has a photo. */
function harness(readPhoto?: ProfileStore["readPhoto"]) {
  const workspaceId = randomUUID();
  const owner = randomUUID();
  const sessionIn = (workspace: string): ResolvedWebSession => ({
    sessionId: randomUUID(),
    userId: randomUUID(),
    email: "ada@example.com",
    displayName: "Ada",
    locale: null,
    workspaceId: workspace,
    role: "member",
    expiresAt: new Date(Date.now() + 60_000),
  });
  let session = sessionIn(workspaceId);
  const app = createApiApp({
    identity: {
      resolveWebSession: async () => session,
      renewWebSession: async () => null,
    } as unknown as IdentityStore,
    keyStore: {
      find: async (hash) =>
        Buffer.from(hash).equals(Buffer.from(hashApiKey(API_KEY)))
          ? {
              id: "key-id",
              ownerId: workspaceId,
              workspaceId: null,
              kind: "operator" as const,
              createdByUserId: null,
              creatorRole: null,
              scopes: ["sessions:read" as const],
            }
          : null,
    },
    registerRoutes: (router) =>
      registerMemberPhotoRoute(router, {
        readPhoto:
          readPhoto ??
          (async (workspace, user) =>
            workspace === workspaceId && user === owner ? PHOTO : null),
      }),
  });
  const read = (
    user: string = owner,
    headers: Record<string, string> = {},
    query = "v=old",
  ) =>
    app.request(`/v1/members/${user}/photo?${query}`, {
      headers: {
        Cookie: `${WEB_SESSION_COOKIE_NAME}=${randomUUID()}`,
        ...headers,
      },
    });
  return {
    app,
    owner,
    read,
    moveToAnotherWorkspace: () => {
      session = sessionIn(randomUUID());
    },
  };
}

test("a member of the workspace reads the photo as the format it is stored in, and a browser may only draw it", async () => {
  const h = harness();
  const answer = await h.read();
  expect(answer.status).toBe(200);
  expect(Buffer.from(await answer.arrayBuffer())).toEqual(PHOTO.bytes);
  const headers = Object.fromEntries(answer.headers);
  expect(headers).toMatchObject({
    "content-type": "image/webp",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    "cross-origin-resource-policy": "same-origin",
    "cache-control": "private, no-cache",
    etag: '"a1b2"',
  });
});

test("an unchanged photo answers 304, a changed one its bytes", async () => {
  const h = harness();
  const same = await h.read(h.owner, { "If-None-Match": '"a1b2"' });
  expect(same.status).toBe(304);
  expect(await same.text()).toBe("");
  expect(same.headers.get("Cache-Control")).toBe("private, no-cache");
  expect((await h.read(h.owner, { "If-None-Match": '"old"' })).status).toBe(
    200,
  );
});

test("another workspace's person reads what they read for nobody", async () => {
  const h = harness();
  const answerOf = async (response: Response) => {
    const { error } = await response.json();
    return [response.status, error.code, error.message, error.details];
  };
  const nobody = await answerOf(await h.read(randomUUID()));
  expect(nobody.slice(0, 2)).toEqual([404, "NOT_FOUND"]);
  h.moveToAnotherWorkspace();
  expect(await answerOf(await h.read())).toEqual(nobody);
});

test("knowing the address is not enough: no session is 401 and an API key 403", async () => {
  const h = harness();
  const path = `/v1/members/${h.owner}/photo`;
  expect((await h.app.request(path)).status).toBe(401);
  expect(
    (
      await h.app.request(path, {
        headers: { Authorization: `Bearer ${API_KEY}` },
      })
    ).status,
  ).toBe(403);
});

test("a malformed id is nobody's, an unknown parameter 400, and a database that cannot be reached 503", async () => {
  const h = harness();
  expect((await h.read("me")).status).toBe(404);
  expect((await h.read(h.owner, {}, "size=9")).status).toBe(400);
  const out = harness(async () => {
    throw Object.assign(new Error("connection refused"), {
      code: "ECONNREFUSED",
    });
  });
  expect((await out.read()).status).toBe(503);
});
