import { expect, test } from "bun:test";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { createGitHubConnection } from "./forge-github.ts";
import type { RequestBound } from "./request-bound.ts";
import { ANSWER_MAX_BYTES } from "./timed-send.ts";

const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs1", format: "pem" })
  .toString();
const repo = { owner: "acme", name: "app" };
const issued = { username: "x-access-token", password: randomUUID() };
const REPOSITORY = { id: 7, default_branch: "main", private: true };

type Answer = (url: string, init: RequestInit) => Promise<Response> | Response;

function connected(answer: Answer, bound?: RequestBound) {
  const sent: string[] = [];
  const connection = createGitHubConnection({
    apiBase: "https://github.test",
    credentials: { kind: "app", appId: 101, installationId: 1, privateKey },
    paced: false,
    // A wait GitHub names in seconds takes as many milliseconds.
    retryAfterBaseMs: 1,
    fetch: Object.assign(
      async (input: RequestInfo | URL, init: RequestInit = {}) => {
        sent.push(new URL(String(input)).pathname);
        return await answer(String(input), init);
      },
      { preconnect: fetch.preconnect },
    ),
    ...(bound === undefined ? {} : { bound }),
  });
  return { connection, api: connection.api(repo, issued), sent };
}

const within =
  (remainingMs: number, signal = new AbortController().signal): RequestBound =>
  () => ({ remainingMs: () => remainingMs, signal });

test.each<[string, RequestBound, number]>([
  ["with less left than GitHub's wait", within(30_000), 1],
  ["with more left", within(90_000), 2],
  ["outside a request", () => undefined, 2],
])("a rate limit %s", async (_, bound, sends) => {
  let refusals = 1;
  const { api, sent } = connected(
    () =>
      refusals-- > 0
        ? Response.json(
            { message: "You have exceeded a secondary rate limit." },
            { status: 403, headers: { "retry-after": "60" } },
          )
        : Response.json(REPOSITORY),
    bound,
  );
  const [read] = await Promise.allSettled([api.getRepository()]);
  expect(read?.status).toBe(sends === 1 ? "rejected" : "fulfilled");
  expect(sent).toHaveLength(sends);
});

/** Answers only once its request is cut. */
const silent: Answer = (_, { signal }) =>
  new Promise((_, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason));
  });

test("a request past its deadline cuts what it sent, and sends no more", async () => {
  const deadline = new AbortController();
  const asked = Promise.withResolvers<void>();
  const { api, sent } = connected(
    (url, init) => {
      asked.resolve();
      return silent(url, init);
    },
    within(30_000, deadline.signal),
  );
  const reading = Promise.allSettled([api.getRepository()]);
  await asked.promise;
  deadline.abort();
  expect((await reading)[0]?.status).toBe("rejected");
  expect(sent).toHaveLength(1);
});

test("a token others wait for is issued past the deadline of the request that asked", async () => {
  const deadline = new AbortController();
  const { connection } = connected(
    (url, { signal }) => {
      if (url.endsWith("/installation")) {
        return Response.json({
          id: 1,
          permissions: {},
          suspended_at: null,
          updated_at: new Date().toISOString(),
        });
      }
      deadline.abort();
      signal?.throwIfAborted();
      return Response.json(
        {
          token: issued.password,
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          permissions: {},
        },
        { status: 201 },
      );
    },
    within(30_000, deadline.signal),
  );
  const { credential } = await connection.credential(
    repo,
    { contents: "read" },
    "session",
  );
  expect(credential.password).toBe(issued.password);
});

/** An answer that never ends; `taken` counts what was read of it. */
function endless() {
  const chunk = new Uint8Array(1024 * 1024);
  const seen = { taken: 0, cancelled: false };
  const answer = () =>
    new Response(
      new ReadableStream({
        pull(controller) {
          seen.taken += chunk.byteLength;
          controller.enqueue(chunk);
        },
        cancel() {
          seen.cancelled = true;
        },
      }),
      { headers: { "content-type": "application/json" } },
    );
  return { seen, answer };
}

test("an answer past the longest is given up before its end, with the reason", async () => {
  const { seen, answer } = endless();
  const { api, sent } = connected(answer);
  await expect(api.getRepository()).rejects.toMatchObject({
    status: 413,
    said: "answer_too_large",
  });
  expect(seen.cancelled).toBe(true);
  expect(seen.taken).toBeLessThan(ANSWER_MAX_BYTES + 4 * 1024 * 1024);
  expect(sent).toHaveLength(1);
});

test("an answer that says it is past the longest is not read", async () => {
  const { seen, answer } = endless();
  const { api } = connected(() => {
    const said = answer();
    said.headers.set("content-length", String(ANSWER_MAX_BYTES + 1));
    return said;
  });
  await expect(api.getRepository()).rejects.toThrow("(413)");
  expect(seen.cancelled).toBe(true);
  expect(seen.taken).toBeLessThan(4 * 1024 * 1024);
});

test("a write whose answer is too long may have been done", async () => {
  const { answer } = endless();
  const { connection } = connected(answer);
  const api = connection.writeApi(async () => {}, repo, issued);
  const [opened] = await Promise.allSettled([
    api.createPullRequest({
      head: "topic",
      base: "main",
      title: "A title",
      body: "",
    }),
  ]);
  expect(opened).toMatchObject({
    status: "rejected",
    reason: { unanswered: true },
  });
});

test("a body that broke off is a failure, not an empty answer", async () => {
  const { api, sent } = connected(
    () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(new Error("broke off"));
          },
        }),
        { headers: { "content-type": "application/json" } },
      ),
  );
  await expect(api.getRepository()).rejects.toThrow("failed");
  expect(sent.length).toBeGreaterThan(1);
});
