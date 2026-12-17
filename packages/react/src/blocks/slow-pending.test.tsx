import { afterEach, describe, expect, jest, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ApiClientOptions, createApiClient } from "@werft-ai/client";
import type {
  PendingRequest,
  SessionDetail as SessionDetailData,
} from "@werft-ai/contracts";
import { withQueryScope } from "@werft-ai/core";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import { act } from "react";

const { render, fireEvent } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists, for every later file in the run too.
const { WerftProvider } = await import("../provider.tsx");
const { PendingAnswers, SessionComposer } = await import(
  "./session-actions.tsx"
);
const { SLOW_PENDING_MS, useSlowPending } = await import("../slow-pending.ts");
const { sessionsEn, sessionsJa, sessionsKo } = await import(
  "../messages/sessions.ts"
);

const SESSION_ID = "0192f0c4-3d1e-4c7a-9b2f-5e6d7c8a9b01";
const WAIT_LINE = "Working through earlier requests.";

afterEach(() => {
  jest.useRealTimers();
});

const tick = (ms: number) => act(() => jest.advanceTimersByTime(ms));

// Every drawn state, in order: the line must not come back for a frame once
// the command ended.
const drawn: string[] = [];

function Probe({ pending }: { readonly pending: boolean }) {
  const state = useSlowPending(pending) ? "slow" : "quiet";
  drawn.push(state);
  return <p>{state}</p>;
}

describe("useSlowPending", () => {
  test("3초는 코드 상수 하나다", () => {
    expect(SLOW_PENDING_MS).toBe(3_000);
  });

  test("2.999초까지는 조용하고 3초가 되면 보이고, 끝나면 바로 사라진다", () => {
    jest.useFakeTimers();
    const view = render(<Probe pending />);
    tick(2_999);
    expect(view.container.textContent).toBe("quiet");
    tick(1);
    expect(view.container.textContent).toBe("slow");
    view.rerender(<Probe pending={false} />);
    expect(view.container.textContent).toBe("quiet");
  });

  test("3초 안에 끝나면 시간이 더 지나도 보이지 않는다", () => {
    jest.useFakeTimers();
    const view = render(<Probe pending />);
    tick(2_999);
    view.rerender(<Probe pending={false} />);
    tick(60_000);
    expect(view.container.textContent).toBe("quiet");
  });

  test("끝난 그 렌더부터 안내를 그리지 않는다", () => {
    jest.useFakeTimers();
    const view = render(<Probe pending />);
    tick(3_000);
    const before = drawn.length;
    view.rerender(<Probe pending={false} />);
    expect(drawn.slice(before).every((state) => state === "quiet")).toBe(true);
    expect(drawn.length).toBeGreaterThan(before);
  });

  test("끝난 뒤 다시 시작하면 3초를 처음부터 센다", () => {
    jest.useFakeTimers();
    const view = render(<Probe pending />);
    tick(10_000);
    view.rerender(<Probe pending={false} />);
    view.rerender(<Probe pending />);
    expect(view.container.textContent).toBe("quiet");
    tick(2_999);
    expect(view.container.textContent).toBe("quiet");
    tick(1);
    expect(view.container.textContent).toBe("slow");
  });
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** A server that answers a command only when the test says so. */
function slowServer() {
  const waiting: Array<(response: Response) => void> = [];
  const fakeFetch = (request: Request) => {
    if (request.method !== "POST") {
      return Promise.resolve(
        json(404, { error: { code: "NOT_FOUND", message: request.url } }),
      );
    }
    return new Promise<Response>((resolve) => waiting.push(resolve));
  };
  const client = withQueryScope(
    createApiClient({
      baseUrl: "https://console.test",
      fetch: fakeFetch as unknown as NonNullable<ApiClientOptions["fetch"]>,
    }),
    { actor: "user:u-1", workspace: "w-1" },
  );
  const settle = async (response: Response) => {
    await act(async () => {
      waiting.shift()?.(response);
    });
    await flush();
  };
  return {
    client,
    answer: () =>
      settle(json(202, { receipt_id: "rcpt_1", receipt_status: "accepted" })),
    conflict: () =>
      settle(json(409, { error: { code: "CONFLICT", message: "no" } })),
  };
}

function renderWith(
  client: ReturnType<typeof slowServer>["client"],
  body: React.ReactNode,
) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <WerftProvider
        client={client}
        locale="en"
        renderLink={({ id, children, ...rest }) => (
          <a href={`/sessions/${id}`} {...rest}>
            {children}
          </a>
        )}
      >
        {body}
      </WerftProvider>
    </QueryClientProvider>,
  );
}

const SESSION = {
  id: SESSION_ID,
  admission_state: "active",
  pause_reason: null,
} as unknown as SessionDetailData;

const PERMISSION: PendingRequest = {
  request_id: "req_1",
  turn_id: "1",
  attempt_id: "att_1",
  kind: "permission",
  tool: "Bash",
  input: { command: "ls" },
  created_at: "2026-10-21T00:59:00.000Z",
  expires_at: "2099-01-01T00:00:00.000Z",
};

// React Query hands a mutation's state to the page on a zero-delay timer, so
// under fake timers the pending render waits for this.
const flush = () =>
  act(async () => {
    jest.advanceTimersByTime(0);
  });

describe("보내기 버튼", () => {
  async function sendMessage() {
    jest.useFakeTimers();
    const server = slowServer();
    const view = renderWith(
      server.client,
      <SessionComposer session={SESSION} />,
    );
    fireEvent.change(view.getByRole("textbox"), { target: { value: "hi" } });
    fireEvent.submit(view.getByRole("textbox").closest("form") as HTMLElement);
    await flush();
    return { server, view };
  }

  test("3초 안에 끝나면 안내가 보이지 않는다", async () => {
    const { server, view } = await sendMessage();
    tick(2_999);
    await server.answer();
    tick(60_000);
    expect(view.container.textContent).not.toContain(WAIT_LINE);
  });

  test("2.999초에는 보이지 않고 3초가 되면 보이며, 끝나면 사라진다", async () => {
    const { server, view } = await sendMessage();
    tick(2_999);
    expect(view.container.textContent).not.toContain(WAIT_LINE);
    tick(1);
    expect(view.container.textContent).toContain(WAIT_LINE);
    await server.answer();
    expect(view.container.textContent).not.toContain(WAIT_LINE);
  });

  test("3초 뒤 안내가 보인 다음 오류로 끝나면 안내가 사라진다", async () => {
    const { server, view } = await sendMessage();
    tick(3_000);
    expect(view.container.textContent).toContain(WAIT_LINE);
    await server.conflict();
    tick(10_000);
    expect(view.container.textContent).not.toContain(WAIT_LINE);
  });

  test("3초 안에 끝나고 바로 다시 보내면 둘째 요청은 3초 전에 안내가 없다", async () => {
    const { server, view } = await sendMessage();
    tick(2_500);
    await server.answer();
    fireEvent.change(view.getByRole("textbox"), { target: { value: "again" } });
    fireEvent.submit(view.getByRole("textbox").closest("form") as HTMLElement);
    await flush();
    tick(600);
    expect(view.container.textContent).not.toContain(WAIT_LINE);
    tick(2_400);
    expect(view.container.textContent).toContain(WAIT_LINE);
  });
});

describe("승인 버튼", () => {
  async function allow() {
    jest.useFakeTimers();
    const server = slowServer();
    const view = renderWith(
      server.client,
      <PendingAnswers
        sessionId={SESSION_ID}
        items={[PERMISSION]}
        answerable
        layout="summary"
      />,
    );
    fireEvent.click(view.getByRole("button", { name: /^Allow/ }));
    await flush();
    return { server, view };
  }

  test("3초 안에 끝나면 안내가 보이지 않는다", async () => {
    const { server, view } = await allow();
    tick(2_999);
    await server.answer();
    tick(60_000);
    expect(view.container.textContent).not.toContain(WAIT_LINE);
  });

  test("2.999초에는 보이지 않고 3초가 되면 보이며, 끝나면 사라진다", async () => {
    const { server, view } = await allow();
    tick(2_999);
    expect(view.container.textContent).not.toContain(WAIT_LINE);
    tick(1);
    expect(view.container.textContent).toContain(WAIT_LINE);
    await server.answer();
    expect(view.container.textContent).not.toContain(WAIT_LINE);
  });

  test("3초 뒤 안내가 보인 다음 오류로 끝나면 안내가 사라진다", async () => {
    const { server, view } = await allow();
    tick(3_000);
    expect(view.container.textContent).toContain(WAIT_LINE);
    await server.conflict();
    tick(10_000);
    expect(view.container.textContent).not.toContain(WAIT_LINE);
  });

  test("3초 안에 끝나고 바로 다시 누르면 둘째 요청은 3초 전에 안내가 없다", async () => {
    const { server, view } = await allow();
    tick(2_500);
    await server.answer();
    fireEvent.click(view.getByRole("button", { name: /^Allow/ }));
    await flush();
    tick(600);
    expect(view.container.textContent).not.toContain(WAIT_LINE);
    tick(2_400);
    expect(view.container.textContent).toContain(WAIT_LINE);
  });
});

test("안내 문구는 세 언어에 모두 있다", () => {
  expect(sessionsEn["session.wait.queued"]).toBe(WAIT_LINE);
  expect(sessionsKo["session.wait.queued"]).toBe(
    "앞선 요청을 처리하고 있습니다.",
  );
  expect(sessionsJa["session.wait.queued"]).toBe("先の依頼を処理しています。");
});
