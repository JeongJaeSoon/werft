import { describe, expect, test } from "bun:test";
import { createApiClient, unwrap } from "@werft-ai/client";

import { retryingFetch } from "../../../api/retry.ts";
import { translate } from "../../../i18n/i18n.tsx";
import { slackFailure } from "./shared.ts";

const t = ((key, vars) => translate("ko", key, vars)) as Parameters<
  typeof slackFailure
>[1];

async function failureOf(answer: () => Response): Promise<unknown> {
  const client = createApiClient({
    baseUrl: "https://api.test",
    fetch: retryingFetch(async () => answer(), []) as unknown as typeof fetch,
  });
  return unwrap(client.GET("/v1/auth/me")).catch((error) => error);
}

test("공유했거나 초대 중인 채널이라 거절된 듣기는 그 까닭을 말한다", async () => {
  const refused = async (reason_code: string) =>
    slackFailure(
      await failureOf(() =>
        Response.json(
          {
            error: {
              code: "BAD_REQUEST",
              message: "refused",
              retryable: false,
              request_id: "req-1",
              details: { reason_code },
            },
          },
          { status: 400 },
        ),
      ),
      t,
    );
  const shared = "다른 조직에 공유했거나 초대 중인 채널이라 멘션만 듣습니다.";
  expect(await refused("external_shared_channel")).toBe(shared);
  expect(await refused("something_new")).not.toBe(shared);
});

describe("Slack 화면의 서버 응답 없음 문구", () => {
  test("게이트웨이 페이지(502/503/504)는 곧 다시 시도하라는 문구로 남는다", async () => {
    for (const status of [502, 503, 504]) {
      const error = await failureOf(
        () =>
          new Response("<html>gateway</html>", {
            status,
            headers: { "content-type": "text/html" },
          }),
      );
      expect(slackFailure(error, t)).toBe(
        "서버가 응답하지 않습니다 — 잠시 뒤 다시 시도하세요.",
      );
    }
  });

  test("API가 retryable false로 답한 모르는 원인은 코드 이름을 보인다", async () => {
    const error = await failureOf(
      () =>
        new Response(
          JSON.stringify({
            error: {
              code: "BACKEND_UNAVAILABLE",
              message: "refused",
              retryable: false,
              request_id: "req-1",
              details: { reason_code: "something_new" },
            },
          }),
          { status: 503, headers: { "content-type": "application/json" } },
        ),
    );
    expect(slackFailure(error, t)).toBe(
      translate("ko", "slack.error.unknown", { code: "something_new" }),
    );
  });
});
