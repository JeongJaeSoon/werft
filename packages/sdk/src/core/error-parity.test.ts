import { describe, expect, test } from "bun:test";
import { ApiError, createApiClient, unwrap } from "@werft-ai/client";

import { BASE, fakeApi, werft } from "../testing/fake-api.ts";
import { APIError } from "./errors.ts";

async function bothRead(
  status: number,
  body: string,
  headers: Record<string, string> = {},
  statusText = "",
) {
  const { fetch } = fakeApi(
    () =>
      new Response(body, {
        status,
        statusText,
        headers: { "content-type": "application/json", ...headers },
      }),
  );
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
  const body = JSON.stringify({
    error: {
      code: 42,
      message: "From body",
      request_id: "body-id",
      details: { count: 1 },
      retryable: true,
    },
  });
  const { client, sdk } = await bothRead(
    400,
    body,
    { "x-request-id": "header-id" },
    "Bad Request",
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
  const { client, sdk } = await bothRead(
    404,
    JSON.stringify({ error: { code: "NOT_FOUND" } }),
  );
  expect(client).toMatchObject({ code: "NOT_FOUND", message: "" });
  expect(sdk).toMatchObject({ code: "NOT_FOUND", message: "HTTP 404" });
});

const apiBody = (retryable?: boolean) =>
  JSON.stringify({
    error: {
      code: "BACKEND_UNAVAILABLE",
      message: "Storage is unavailable",
      request_id: "req-1",
      details: null,
      ...(retryable === undefined ? {} : { retryable }),
    },
  });

describe("client와 sdk는 같은 오류 응답에서 같은 retryable·Retry-After를 낸다", () => {
  test("retryable true, Retry-After 3초", async () => {
    const read = await bothRead(503, apiBody(true), { "retry-after": "3" });
    const expected = {
      message: "Storage is unavailable",
      requestId: "req-1",
      retryable: true,
      retryAfterMs: 3000,
    };
    expect(read.client).toMatchObject(expected);
    expect(read.sdk).toMatchObject(expected);
  });

  test("retryable false, Retry-After 0초", async () => {
    const read = await bothRead(503, apiBody(false), { "retry-after": "0" });
    expect(read.client).toMatchObject({ retryable: false, retryAfterMs: 0 });
    expect(read.sdk).toMatchObject({ retryable: false, retryAfterMs: 0 });
  });

  test("retryable이 없는 본문, Retry-After 날짜 꼴", async () => {
    const read = await bothRead(503, apiBody(), {
      "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT",
    });
    expect(read.client).toMatchObject({
      retryable: false,
      retryAfterMs: undefined,
    });
    expect(read.sdk).toMatchObject({
      retryable: false,
      retryAfterMs: undefined,
    });
  });

  test("retryable이 없는 본문, Retry-After 빈 값", async () => {
    const read = await bothRead(429, apiBody(), { "retry-after": "" });
    expect(read.client).toMatchObject({
      retryable: false,
      retryAfterMs: undefined,
    });
    expect(read.sdk).toMatchObject({
      retryable: false,
      retryAfterMs: undefined,
    });
  });

  test("API가 아닌 본문(프록시 페이지), Retry-After 120초", async () => {
    const read = await bothRead(502, "<html>bad gateway</html>", {
      "retry-after": "120",
    });
    expect(read.client).toMatchObject({
      retryable: false,
      retryAfterMs: 120000,
    });
    expect(read.sdk).toMatchObject({ retryable: false, retryAfterMs: 120000 });
  });
});
