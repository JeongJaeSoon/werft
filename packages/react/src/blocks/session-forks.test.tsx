import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ApiClientOptions, createApiClient } from "@werft-ai/client";
import type { SessionFork } from "@werft-ai/contracts";
import { withQueryScope } from "@werft-ai/core";
import { setupDom } from "@werft-ai/ui/test-support/dom";

const { render } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists.
const { WerftProvider } = await import("../provider.tsx");
const { SessionForkGroup } = await import("./session-forks.tsx");

const client = withQueryScope(
  createApiClient({
    baseUrl: "https://console.test",
    fetch: (() =>
      Promise.reject(
        new Error("no request expected"),
      )) as unknown as NonNullable<ApiClientOptions["fetch"]>,
  }),
  { actor: "user:u-1", workspace: "w-1" },
);

const fork = (title: string, status: string): SessionFork => ({
  id: randomUUID(),
  title,
  // A status this build may not know, as a newer server could send it.
  status: status as SessionFork["status"],
  created_at: "2026-12-17T05:00:00.000Z",
  revision: 2,
});

function renderForks(forks: SessionFork[]) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <WerftProvider
        client={client}
        locale="ko"
        renderLink={({ id, children, ...rest }) => (
          <a href={`/sessions/${id}`} {...rest}>
            {children}
          </a>
        )}
      >
        <SessionForkGroup session={{ forked_from: null, forks }} />
      </WerftProvider>
    </QueryClientProvider>,
  );
}

const statusOf = (row: Element) =>
  row.querySelector<HTMLElement>("[data-axis=session]");

describe("상세 탭 갈래 행의 상태", () => {
  test("상태는 알약이 아니라 점과 글로 그린다", () => {
    const view = renderForks([fork("v2 브랜치에도 고치기", "running")]);
    const [row] = view.container.querySelectorAll("li");
    const status = row ? statusOf(row) : null;
    expect(status?.classList.contains("werft-status")).toBe(false);
    expect(status?.querySelector("[data-slot=status-dot]")).toBeTruthy();
    expect(status?.textContent).toContain("작업 중");
  });

  test("모르는 상태 값과 constructor도 화면을 무너뜨리지 않고 보낸 값 그대로 읽힌다", () => {
    const view = renderForks([
      fork("새 상태", "hibernating"),
      fork("객체 이름", "constructor"),
    ]);
    const rows = [...view.container.querySelectorAll("li")];
    expect(rows.map((row) => statusOf(row)?.dataset.tone)).toEqual([
      "unknown",
      "unknown",
    ]);
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^새 상태.*hibernating$/),
      expect.stringMatching(/^객체 이름.*constructor$/),
    ]);
  });
});
