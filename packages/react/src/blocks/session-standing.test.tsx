import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createApiClient } from "@werft-ai/client";
import type { SessionDetail } from "@werft-ai/contracts";
import { withQueryScope } from "@werft-ai/core";
import { setupDom } from "@werft-ai/ui/test-support/dom";

const { cleanup, render } = await setupDom();
const { WerftProvider } = await import("../provider.tsx");
const { SessionStanding } = await import("./session-standing.tsx");

afterEach(cleanup);

const client = withQueryScope(
  createApiClient({ baseUrl: "https://host.test" }),
  { actor: "user:u-1", workspace: "w-1" },
);

function standing(
  locale: "ko" | "en" | "ja",
  session: Partial<Pick<SessionDetail, "state" | "status" | "wait_reason">>,
) {
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <WerftProvider client={client} locale={locale} renderLink={() => null}>
        <SessionStanding
          session={
            {
              admission_state: "active",
              status: "queued",
              waiting_since: new Date().toISOString(),
              ...session,
            } as SessionDetail
          }
        />
      </WerftProvider>
    </QueryClientProvider>,
  );
  return container.textContent ?? "";
}

test.each([
  ["ko", "저장소에서 이력을 다시 받는 중"],
  ["en", "Fetching the repository's history again"],
  ["ja", "リポジトリから履歴を取得し直しています"],
] as const)(
  "a session whose history is fetched again says so at once, and not once it is over (%s)",
  (locale, words) => {
    const fetching = { wait_reason: "fetching_history" } as const;
    expect(standing(locale, fetching)).toContain(words);
    expect(standing(locale, { ...fetching, state: "resuming" })).toContain(
      words,
    );
    expect(standing(locale, { wait_reason: null })).not.toContain(words);
  },
);

test("a session stopped meanwhile says only that", () => {
  expect(
    standing("ko", { wait_reason: "fetching_history", state: "stopped" }),
  ).not.toContain("이력");
});
