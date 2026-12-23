import { expect, test } from "bun:test";
import { ApiError, createApiClient, unwrap } from "@werft-ai/client";

import { BASE, fakeApi, werft } from "../testing/fake-api.ts";
import { APIError } from "./errors.ts";

async function bothRead(answer: () => Response) {
  const { fetch } = fakeApi(answer);
  const api = createApiClient({ baseUrl: BASE, fetch });
  const client = await unwrap(api.GET("/v1/auth/me")).catch((e: unknown) => e);
  const sdk = await werft(fetch, { maxRetries: 0 })
    .auth.me()
    .catch((e: unknown) => e);
  expect(client).toBeInstanceOf(ApiError);
  expect(sdk).toBeInstanceOf(APIError);
  return { client, sdk };
}

test("a non-string code discards the body only in the SDK", async () => {
  const { client, sdk } = await bothRead(() =>
    Response.json(
      {
        error: {
          code: 42,
          message: "From body",
          request_id: "body-id",
          details: { count: 1 },
          retryable: true,
        },
      },
      {
        status: 400,
        statusText: "Bad Request",
        headers: { "x-request-id": "header-id" },
      },
    ),
  );
  expect(client).toMatchObject({
    code: "UNKNOWN",
    message: "From body",
    requestId: "body-id",
    details: { count: 1 },
    retryable: false,
  });
  expect(sdk).toMatchObject({
    code: "UNKNOWN",
    message: "Bad Request",
    requestId: "header-id",
    details: null,
    retryable: false,
  });
});

test("only the SDK supplies a message for an empty status text", async () => {
  const { client, sdk } = await bothRead(() =>
    Response.json({ error: { code: "NOT_FOUND" } }, { status: 404 }),
  );
  expect(client).toMatchObject({ code: "NOT_FOUND", message: "" });
  expect(sdk).toMatchObject({ code: "NOT_FOUND", message: "HTTP 404" });
});

for (const [status, retryable, header, retryAfterMs] of [
  [503, true, "3", 3000],
  [503, false, "0", 0],
  [503, undefined, "Wed, 21 Oct 2026 07:28:00 GMT", undefined],
  [429, undefined, "", undefined],
] as const) {
  test(`both clients read retryable=${retryable} and Retry-After "${header}"`, async () => {
    const error = {
      code: "BACKEND_UNAVAILABLE",
      message: "Storage is unavailable",
      request_id: "req-1",
      retryable,
    };
    const { client, sdk } = await bothRead(() =>
      Response.json({ error }, { status, headers: { "retry-after": header } }),
    );
    const expected = {
      message: error.message,
      requestId: error.request_id,
      retryable: retryable ?? false,
      retryAfterMs,
    };
    expect(client).toMatchObject(expected);
    expect(sdk).toMatchObject(expected);
  });
}

test("both clients keep Retry-After on a proxy page", async () => {
  const { client, sdk } = await bothRead(
    () =>
      new Response("<html>bad gateway</html>", {
        status: 502,
        headers: { "content-type": "application/json", "retry-after": "120" },
      }),
  );
  const expected = { retryable: false, retryAfterMs: 120000 };
  expect(client).toMatchObject(expected);
  expect(sdk).toMatchObject(expected);
});
