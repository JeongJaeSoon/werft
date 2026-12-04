import { describe, expect, test } from "bun:test";
import { ApiError, createApiClient, unwrap } from "@werft-ai/client";

import { errorFromResponse } from "./request.ts";

const TAGS = { attempts: 1, idempotencyKey: undefined };

// The same failed answer, read by the console's client and by the SDK.
async function bothRead(
  status: number,
  body: string,
  headers: Record<string, string>,
): Promise<{
  client: { retryable: unknown; retryAfterMs: unknown };
  sdk: { retryable: unknown; retryAfterMs: unknown };
}> {
  const answer = () =>
    new Response(body, {
      status,
      headers: { "content-type": "application/json", ...headers },
    });
  const api = createApiClient({
    baseUrl: "https://api.test",
    fetch: (async () => answer()) as unknown as typeof fetch,
  });
  const fromClient = (await unwrap(api.GET("/v1/auth/me")).catch(
    (error) => error,
  )) as ApiError;
  expect(fromClient).toBeInstanceOf(ApiError);
  const response = answer();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(await response.clone().text());
  } catch {}
  const fromSdk = errorFromResponse(response, parsed, TAGS);
  const pick = (error: { retryable: unknown }) => ({
    retryable: error.retryable,
    retryAfterMs: (error as { retryAfterMs?: unknown }).retryAfterMs,
  });
  return { client: pick(fromClient), sdk: pick(fromSdk) };
}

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
    expect(read.client).toEqual({ retryable: true, retryAfterMs: 3000 });
    expect(read.sdk).toEqual({ retryable: true, retryAfterMs: 3000 });
  });

  test("retryable false, Retry-After 0초", async () => {
    const read = await bothRead(503, apiBody(false), { "retry-after": "0" });
    expect(read.client).toEqual({ retryable: false, retryAfterMs: 0 });
    expect(read.sdk).toEqual({ retryable: false, retryAfterMs: 0 });
  });

  test("retryable이 없는 본문, Retry-After 날짜 꼴", async () => {
    const read = await bothRead(503, apiBody(), {
      "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT",
    });
    expect(read.client).toEqual({ retryable: false, retryAfterMs: undefined });
    expect(read.sdk).toEqual({ retryable: false, retryAfterMs: undefined });
  });

  test("retryable이 없는 본문, Retry-After 빈 값", async () => {
    const read = await bothRead(429, apiBody(), { "retry-after": "" });
    expect(read.client).toEqual({ retryable: false, retryAfterMs: undefined });
    expect(read.sdk).toEqual({ retryable: false, retryAfterMs: undefined });
  });

  test("API가 아닌 본문(프록시 페이지), Retry-After 120초", async () => {
    const read = await bothRead(502, "<html>bad gateway</html>", {
      "retry-after": "120",
    });
    expect(read.client).toEqual({ retryable: false, retryAfterMs: 120000 });
    expect(read.sdk).toEqual({ retryable: false, retryAfterMs: 120000 });
  });
});
