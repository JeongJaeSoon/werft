import { describe, expect, test } from "bun:test";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import type { ReactNode } from "react";

const { renderHook, act, waitFor } = await setupDom();
// After the DOM: the route modules pull in the UI.
const { QueryClient, QueryClientProvider } = await import(
  "@tanstack/react-query"
);
const { ApiError, createApiClient } = await import("@werft-ai/client");
const { QueryScopeProvider, WerftProvider } = await import("@werft-ai/react");
const { I18nProvider } = await import("../i18n/i18n.tsx");
const { fakeApi, json, me } = await import("../test-support/fake-api.ts");
const { useProviderWrite } = await import("../routes/login-providers.tsx");
const { useSettingsWrite } = await import("../routes/settings-entries.tsx");
const { useSkillWrite } = await import("../routes/settings-skills.tsx");
const { useServerWrite } = await import("../routes/workspace-mcp-servers.tsx");

const SCOPE = { actor: "user:u-1", workspace: "w-1" } as const;
const S = { actor: "user:u-1", workspace: "w-1" };

/** What a write did, in order: its handler and every read it refreshed. */
function harness() {
  const queryClient = new QueryClient();
  const events: string[] = [];
  const invalidate = queryClient.invalidateQueries.bind(queryClient);
  queryClient.invalidateQueries = ((filters, options) => {
    events.push(`reread ${JSON.stringify(filters?.queryKey)}`);
    return invalidate(filters, options);
  }) as typeof queryClient.invalidateQueries;
  const client = createApiClient({
    baseUrl: "https://console.test",
    fetch: fakeApi({ "GET /v1/auth/me": () => json(200, me()) }).fetch,
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <I18nProvider locale="ko">
      <QueryClientProvider client={queryClient}>
        <WerftProvider client={client} locale="ko" renderLink={() => null}>
          <QueryScopeProvider scope={SCOPE}>{children}</QueryScopeProvider>
        </WerftProvider>
      </QueryClientProvider>
    </I18nProvider>
  );
  const handlers = {
    onDone: () => events.push("done"),
    onRefused: (text: string) => events.push(`refused ${text}`),
  };
  return { queryClient, events, wrapper, handlers };
}

type Write = {
  readonly mutate: (variables: string) => void;
  readonly isSuccess: boolean;
  readonly isError: boolean;
};

const refused = (status: number, code: string, reason?: string) =>
  new ApiError(status, code as "REVISION_CONFLICT", "server words", {
    details: reason === undefined ? null : { reason_code: reason },
  });

/** Renders `use` under the console's providers and runs one write. */
async function write(
  use: (h: ReturnType<typeof harness>["handlers"]) => Write,
) {
  const h = harness();
  const { result, unmount } = renderHook(() => use(h.handlers), {
    wrapper: h.wrapper,
  });
  act(() => result.current.mutate("v"));
  await waitFor(() =>
    expect(result.current.isSuccess || result.current.isError).toBe(true),
  );
  return { events: h.events, queryClient: h.queryClient, unmount };
}

/** Settled writes the cache still holds once their screen is gone. */
async function keptAfterLeaving(
  done: Awaited<ReturnType<typeof write>>,
): Promise<number> {
  done.unmount();
  // A mutation is collected on a timer after its last observer leaves.
  await new Promise((resolve) => setTimeout(resolve, 10));
  return done.queryClient.getMutationCache().getAll().length;
}

const answer =
  <R,>(value: R) =>
  () =>
    Promise.resolve(value);
const refuse = (error: Error) => () => Promise.reject(error);

describe("로그인 공급자 쓰기", () => {
  const reread = [
    `reread ${JSON.stringify([S, "login-providers"])}`,
    `reread ${JSON.stringify([S, "login-settings"])}`,
  ];

  test("받아들여지면 목록과 로그인 설정을 다시 읽는다", async () => {
    const { events } = await write((h) => useProviderWrite(answer({}), h));
    expect(events).toEqual(["done", ...reread]);
  });

  test("거절돼도 다시 읽고, 거절은 화면 문구로 말한다", async () => {
    const { events } = await write((h) =>
      useProviderWrite(
        refuse(refused(409, "REVISION_CONFLICT", "provider_enabled")),
        h,
      ),
    );
    expect(events).toEqual([
      "refused 켜진 공급자에서는 할 수 없습니다. 먼저 끄세요.",
      ...reread,
    ]);
  });
});

describe("설정 항목 쓰기", () => {
  test("받아들여지면 설정, 연결, 성과 판정 모델을 다시 읽는다", async () => {
    const { events } = await write((h) =>
      useSettingsWrite("connection", answer({} as never), h),
    );
    expect(events).toEqual([
      "done",
      `reread ${JSON.stringify([S, "installation-settings"])}`,
      `reread ${JSON.stringify([S, "connections"])}`,
      `reread ${JSON.stringify([S, "achievement-judge"])}`,
    ]);
  });

  test("거절되면 다시 읽지 않고, 거절은 화면 문구로 말한다", async () => {
    const { events } = await write((h) =>
      useSettingsWrite(
        "connection",
        refuse(refused(409, "REVISION_CONFLICT", "needs_value")),
        h,
      ),
    );
    expect(events).toEqual([
      "refused 저장된 키가 없어 다시 켤 수 없습니다. 새 연결을 만드세요.",
    ]);
  });
});

describe("스킬 목록 쓰기", () => {
  const reread = [`reread ${JSON.stringify([S, "skills"])}`];

  test("받아들여지면 스킬 목록을 다시 읽는다", async () => {
    const { events } = await write((h) => useSkillWrite(answer({}), h));
    expect(events).toEqual(["done", ...reread]);
  });

  test("거절돼도 다시 읽고, 거절은 화면 문구로 말한다", async () => {
    const { events } = await write((h) =>
      useSkillWrite(
        refuse(refused(409, "REVISION_CONFLICT", "not_approved")),
        h,
      ),
    );
    expect(events).toEqual([
      "refused 승인된 버전만 지정할 수 있습니다.",
      ...reread,
    ]);
  });
});

describe("워크스페이스 MCP 서버 쓰기", () => {
  test("받아들여지면 서버 목록을 다시 읽고, 끝난 쓰기를 곧바로 버린다", async () => {
    const done = await write((h) => useServerWrite(answer({}), h));
    expect(done.events).toEqual([
      "done",
      `reread ${JSON.stringify([S, "workspace-mcp-servers"])}`,
    ]);
    // A write may carry a credential:nothing keeps it once it settled.
    expect(await keptAfterLeaving(done)).toBe(0);
  });

  test("거절돼도 다시 읽고, 거절은 화면 문구로 말한다", async () => {
    const { events } = await write((h) =>
      useServerWrite(refuse(refused(400, "BAD_REQUEST", "url_invalid")), h),
    );
    expect(events).toEqual([
      "refused URL이 올바르지 않습니다. URL 형식이어야 하고, 계정 정보(user@)나 #이 없어야 하며, https 주소는 IP 주소가 아닌 호스트 이름이어야 합니다.",
      `reread ${JSON.stringify([S, "workspace-mcp-servers"])}`,
    ]);
  });

  test("다른 화면의 쓰기는 끝난 뒤에도 남는다", async () => {
    const done = await write((h) => useSkillWrite(answer({}), h));
    expect(await keptAfterLeaving(done)).toBe(1);
  });
});
