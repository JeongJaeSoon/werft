import { describe, expect, test } from "bun:test";
import type { MemberView } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberPage,
  USER_ID,
} from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const TAB = `/agents/${AGENT_ID}?tab=proposals`;
const LIST = "/v1/task-proposals";

const owner: MemberView = {
  user_id: USER_ID,
  email: "owner@example.com",
  display_name: "Owner",
  role: "admin",
  disabled_at: null,
  created_at: "2026-10-01T00:00:00.000Z",
};

function proposal(over: Record<string, unknown> = {}) {
  return {
    id: crypto.randomUUID(),
    agent_id: AGENT_ID,
    agent_name: "Release helper",
    opened_at: "2026-11-24T00:00:09.000Z",
    expires_at: "2026-11-25T00:00:09.000Z",
    title: "Bump the lodash fix",
    goal: "Bump the lodash fix\nand open a pull request",
    done_when: "A pull request is open",
    words: "lodash를 올리는 PR을 열까요?",
    reason: "보안 공지가 쓰는 판을 가리킴",
    repository_reads: [
      {
        kind: "pull_request",
        repository: "acme/web",
        path: null,
        number: 7,
        commit: null,
        read_at: "2026-11-24T00:00:05.000Z",
      },
    ],
    slack_thread: {
      team_id: "T0123456",
      channel_id: "C0123456",
      thread_ts: "1763942400.000100",
      url: "https://slack.com/archives/C0123456/p1763942400000100",
    },
    withheld: false,
    ...over,
  };
}

const withheld = (over: Record<string, unknown> = {}) =>
  proposal({
    title: null,
    goal: null,
    done_when: null,
    words: null,
    reason: null,
    repository_reads: null,
    slack_thread: null,
    withheld: true,
    ...over,
  });

function serve(
  more: Record<string, (request: Request) => Response | Promise<Response>> = {},
) {
  return renderAt(
    TAB,
    {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner], next_cursor: null })),
      ...more,
    },
    "ko",
    "strict",
  );
}

// The other tabs' panels are hidden, so this tab's table is the one shown.
const table = () =>
  screen.findByRole("table", {}, { timeout: 5000 }) as Promise<HTMLElement>;

async function pick(name: string) {
  const user = await setupUser();
  await user.click(await within(await table()).findByRole("button", { name }));
  // The test window is never measured, so the panel stays the column, not a sheet.
  return {
    user,
    panel: await screen.findByRole("complementary", { name: "제안 상세" }),
  };
}

describe("에이전트 상세의 제안 탭", () => {
  test("lists this agent's open proposals alone; a withheld one says it cannot be seen", async () => {
    const { api } = serve({
      [`GET ${LIST}`]: () =>
        json(200, {
          items: [proposal(), withheld()],
          next_cursor: null,
        }),
    });
    const list = await table();
    const rows = await waitFor(() => {
      const found = within(list).getAllByRole("row").slice(1);
      expect(found.length).toBe(2);
      return found;
    });

    expect(
      rows.map(
        (row) => within(row).getAllByRole("button")[0]?.textContent ?? "",
      ),
    ).toEqual(["Bump the lodash fix", "이 대화를 볼 권한이 없습니다"]);
    const reads = api.calls.filter(
      (call) => call.method === "GET" && call.path === LIST,
    );
    expect(reads.map((call) => call.search)).toEqual([`?agent_id=${AGENT_ID}`]);
  });

  test("heads its columns with the proposal, when it was proposed and when it closes", async () => {
    serve({
      [`GET ${LIST}`]: () =>
        json(200, { items: [proposal()], next_cursor: null }),
    });
    const heads = within(await table()).getAllByRole("columnheader");
    expect(heads.map((head) => head.textContent)).toEqual([
      "제안",
      "제안한 때",
      "닫히는 때",
    ]);
  });

  test("a first read that fails says so, and its retry reads again", async () => {
    let reads = 0;
    serve({
      [`GET ${LIST}`]: () => {
        reads += 1;
        return reads === 1
          ? apiError(500, "INTERNAL", "boom", true)
          : json(200, { items: [proposal()], next_cursor: null });
      },
    });
    const user = await setupUser();
    const failed = await screen.findByRole("alert");
    expect(within(failed).getByText("불러오지 못했습니다")).toBeTruthy();
    expect(screen.queryByText("열린 제안이 없습니다")).toBeNull();
    await user.click(within(failed).getByRole("button", { name: "다시 시도" }));
    await within(await table()).findByRole("button", {
      name: "Bump the lodash fix",
    });
    expect(reads).toBe(2);
  });

  test("[더 보기] pressed again while its page is read asks nothing more", async () => {
    let done = () => {};
    const open = new Promise<void>((resolve) => {
      done = resolve;
    });
    const { api } = serve({
      [`GET ${LIST}`]: (request) =>
        new URL(request.url).searchParams.get("cursor") === "page-2"
          ? open.then(() =>
              json(200, {
                items: [proposal({ title: "둘째 제안" })],
                next_cursor: null,
              }),
            )
          : json(200, {
              items: [proposal({ title: "첫 제안" })],
              next_cursor: "page-2",
            }),
    });
    const user = await setupUser();
    const more = await screen.findByRole("button", { name: "더 보기" });
    await user.click(more);
    await waitFor(() =>
      expect(more.getAttribute("aria-disabled")).toBe("true"),
    );
    await user.click(more);
    done();
    await within(await table()).findByRole("button", { name: "둘째 제안" });
    expect(
      api.calls.filter(
        (call) => call.method === "GET" && call.search.includes("page-2"),
      ),
    ).toHaveLength(1);
  });

  test("with none open it says so", async () => {
    serve({
      [`GET ${LIST}`]: () => json(200, { items: [], next_cursor: null }),
    });
    await screen.findByText("열린 제안이 없습니다");
    expect(screen.queryByRole("table")).toBeNull();
  });

  test("[더 보기] reads the next page from its cursor", async () => {
    const first = proposal({ title: "첫 제안" });
    const second = proposal({ title: "둘째 제안" });
    const { api } = serve({
      [`GET ${LIST}`]: (request) =>
        new URL(request.url).searchParams.get("cursor") === "page-2"
          ? json(200, { items: [second], next_cursor: null })
          : json(200, { items: [first], next_cursor: "page-2" }),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "더 보기" }));

    await within(await table()).findByRole("button", { name: "둘째 제안" });
    expect(screen.queryByRole("button", { name: "더 보기" })).toBeNull();
    expect(
      api.calls
        .filter((call) => call.method === "GET" && call.path === LIST)
        .map((call) => call.search),
    ).toEqual([`?agent_id=${AGENT_ID}`, `?agent_id=${AGENT_ID}&cursor=page-2`]);
  });

  test("[더 보기] that fails says so above the rows it keeps", async () => {
    serve({
      [`GET ${LIST}`]: (request) =>
        new URL(request.url).searchParams.get("cursor") === "page-2"
          ? apiError(500, "INTERNAL", "boom", true)
          : json(200, {
              items: [proposal({ title: "첫 제안" })],
              next_cursor: "page-2",
            }),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "더 보기" }));

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("불러오지 못했습니다")).toBeTruthy();
    within(await table()).getByRole("button", { name: "첫 제안" });
  });

  test("a picked proposal shows what it proposes, why, what it read and its thread", async () => {
    serve({
      [`GET ${LIST}`]: () =>
        json(200, { items: [proposal()], next_cursor: null }),
    });
    const { panel } = await pick("Bump the lodash fix");

    expect(panel.textContent).toContain(
      "할 일Bump the lodash fix\nand open a pull request",
    );
    expect(panel.textContent).toContain("끝났다고 볼 때A pull request is open");
    expect(panel.textContent).toContain(
      "판단 까닭보안 공지가 쓰는 판을 가리킴",
    );
    expect(panel.textContent).toContain("lodash를 올리는 PR을 열까요?");
    expect(panel.textContent).toContain("acme/web · 풀 리퀘스트 · #7");
    expect(
      within(panel).getByRole("link", { name: "Slack 스레드" }),
    ).toHaveProperty(
      "href",
      "https://slack.com/archives/C0123456/p1763942400000100",
    );
    expect(panel.textContent).toContain(
      "시작하면 내가 요청자가 되고 세션이 열립니다.",
    );
    within(panel).getByRole("button", { name: "시작" });
  });

  test("[시작] presses it, reads the list again, and keeps the result once it has left the list", async () => {
    const open = proposal();
    const START = `POST /v1/agents/${AGENT_ID}/task-proposals/${open.id}/start`;
    let reads = 0;
    const { api } = serve({
      [`GET ${LIST}`]: () => {
        reads += 1;
        return json(200, {
          items: reads === 1 ? [open] : [],
          next_cursor: null,
        });
      },
      [START]: () => json(200, { result: "started", reason: null }),
    });
    const { user, panel } = await pick("Bump the lodash fix");
    await user.click(within(panel).getByRole("button", { name: "시작" }));

    expect((await within(panel).findByRole("status")).textContent).toBe(
      "작업을 시작했습니다.",
    );
    await waitFor(() => expect(reads).toBe(2));
    await waitFor(() =>
      expect(within(panel).queryByRole("button", { name: "시작" })).toBeNull(),
    );
    expect(panel.textContent).not.toContain("시작하면 내가 요청자가 되고");
    expect(
      api.calls.filter((call) => `${call.method} ${call.path}` === START),
    ).toHaveLength(1);
  });

  test("a withheld proposal's panel says why, and offers no [시작]", async () => {
    serve({
      [`GET ${LIST}`]: () =>
        json(200, { items: [withheld()], next_cursor: null }),
    });
    const { panel } = await pick("이 대화를 볼 권한이 없습니다");

    expect(panel.textContent).toContain(
      "제안 내용과 시작은 그 대화를 볼 수 있는 사람에게만 열립니다.",
    );
    expect(within(panel).queryByRole("button", { name: "시작" })).toBeNull();
  });

  test("[시작] refused because the conversation is withheld says only its viewers may start it", async () => {
    const open = proposal();
    serve({
      [`GET ${LIST}`]: () => json(200, { items: [open], next_cursor: null }),
      [`POST /v1/agents/${AGENT_ID}/task-proposals/${open.id}/start`]: () =>
        apiError(403, "FORBIDDEN", "forbidden", false, {
          reason_code: "conversation_withheld",
        }),
    });
    const { user, panel } = await pick("Bump the lodash fix");
    await user.click(within(panel).getByRole("button", { name: "시작" }));

    expect((await within(panel).findByRole("alert")).textContent).toBe(
      "이 대화를 볼 수 있는 사람만 시작할 수 있습니다.",
    );
  });
});
