import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import type { AccountNoticeItem } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID } from "../test-support/fake-agents.ts";
import { apiError, json, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const LIST = "GET /v1/pending-requests";
const ROWS = { name: "답할 요청" };

const notice = (over: Partial<AccountNoticeItem> = {}) =>
  ({
    id: crypto.randomUUID(),
    need: "choose",
    account: "own",
    answers: ["use", "decline"],
    server_name: "linear",
    session_id: crypto.randomUUID(),
    session_title: "스프린트 정리",
    agent_id: AGENT_ID,
    agent_name: "배포 지기",
    asked_at: "2026-12-07T08:25:30.000Z",
    expires_at: null,
    ...over,
  }) as AccountNoticeItem;

/** The inbox over `one`, which is gone once `answer` took it. */
function inboxOver(
  one: AccountNoticeItem,
  answer: () => Response = () => new Response(null, { status: 204 }),
) {
  const answered: unknown[] = [];
  let open = true;
  const shown = renderAt("/inbox", {
    "GET /v1/auth/me": () => json(200, memberMe()),
    [LIST]: () =>
      json(200, {
        items: [],
        more: false,
        account_notices: open ? [one] : [],
      }),
    [`POST /v1/account-asks/${one.id}/answer`]: async (request: Request) => {
      answered.push(await request.json());
      const response = answer();
      open = false;
      return response;
    },
  });
  return { ...shown, answered };
}

const panelOf = async () => {
  await screen.findByRole("list", ROWS);
  return screen.findByRole("complementary", { name: "상세" });
};

beforeEach(() => setSystemTime(new Date("2026-12-07T09:00:00.000Z")));
afterEach(() => setSystemTime());

test("a question about the reader's account is a line of its own kind, and leaves once it is answered", async () => {
  const user = await setupUser();
  const { answered } = inboxOver(notice());
  const panel = await panelOf();
  expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
    "전체 1",
    "계정 연결 1",
    "알림",
  ]);
  const list = screen.getByRole("list", ROWS);
  expect(list.textContent).toContain("내 linear 계정을 이 일에 쓸까요?");
  expect(list.textContent).toContain("34분");
  expect(panel.textContent).toContain("스프린트 정리");
  // The icons say nothing the words do not, and are not read out.
  const icons = [
    ...list.querySelectorAll("svg"),
    ...panel.querySelectorAll("svg"),
  ];
  expect(icons.length).toBeGreaterThan(0);
  for (const icon of icons) {
    expect(icon.closest("[aria-hidden=true]")).not.toBeNull();
  }
  await user.click(within(panel).getByRole("button", { name: "쓰기" }));
  await waitFor(() => expect(answered).toEqual([{ choice: "use" }]));
  await waitFor(() =>
    expect(screen.queryAllByRole("list", ROWS)).toHaveLength(0),
  );
});

test("an answer that is refused says why by its button, which stays and can be pressed again", async () => {
  const user = await setupUser();
  const sent: unknown[] = [];
  const one = notice();
  const refusal = Promise.withResolvers<Response>();
  renderAt("/inbox", {
    "GET /v1/auth/me": () => json(200, memberMe()),
    [LIST]: () => json(200, { items: [], more: false, account_notices: [one] }),
    [`POST /v1/account-asks/${one.id}/answer`]: async (request: Request) => {
      sent.push(await request.json());
      return refusal.promise;
    },
  });
  const panel = await panelOf();
  const use = within(panel).getByRole("button", { name: "쓰기" });
  const decline = within(panel).getByRole("button", { name: "하지 않기" });
  await user.click(use);
  await waitFor(() => expect(use.getAttribute("aria-disabled")).toBe("true"));
  // Neither is taken away meanwhile, and neither is sent twice.
  expect(document.activeElement).toBe(use);
  await user.click(decline);
  expect(sent).toEqual([{ choice: "use" }]);
  refusal.resolve(apiError(403, "FORBIDDEN", "no"));
  await waitFor(() =>
    expect(document.querySelector("[data-refusal-note]")).not.toBeNull(),
  );
  expect(use.isConnected).toBe(true);
  expect(use.getAttribute("aria-disabled")).toBeNull();
});

test("one answered in Slack meanwhile says so", async () => {
  const user = await setupUser();
  inboxOver(notice(), () =>
    apiError(409, "REQUEST_EXPIRED", "The question is already answered"),
  );
  const panel = await panelOf();
  await user.click(within(panel).getByRole("button", { name: "하지 않기" }));
  await waitFor(() =>
    expect(document.body.textContent).toContain(
      "이미 답했거나 더는 답할 수 없는 물음입니다.",
    ),
  );
});

test.each([
  ["own", "/account?server=linear#linked-accounts"],
  ["agent", `/agents/${AGENT_ID}?tab=mcp&server=linear`],
  ["workspace", "/settings/workspace/mcp-servers?server=linear"],
] as const)(
  "an account of the kind %s is connected where it is kept",
  async (account, href) => {
    inboxOver(notice({ need: "reconnect", account, answers: [] }));
    const panel = await panelOf();
    expect(
      within(panel)
        .getByRole("link", { name: "다시 연결하러 가기" })
        .getAttribute("href"),
    ).toBe(href);
    expect(within(panel).queryByRole("button", { name: "쓰기" })).toBeNull();
  },
);

test("one who cannot connect it is told whom to ask, with no way that would refuse them", async () => {
  inboxOver(notice({ need: "reconnect", account: null, answers: [] }));
  const panel = await panelOf();
  expect(panel.textContent).toContain(
    "에이전트 관리자나 워크스페이스 오너에게 부탁하세요.",
  );
  expect(
    within(panel).queryByRole("link", { name: "다시 연결하러 가기" }),
  ).toBeNull();
  expect(panel.querySelector("[data-window-answers]")).toBeNull();
});
