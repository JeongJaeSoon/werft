import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { translate } from "../i18n/i18n.tsx";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberPage,
  type Recorded,
  USER_ID,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const AT = "2026-12-20T05:00:00.000Z";
const MATE = crypto.randomUUID();
const SESSION = crypto.randomUUID();
const CONVERSATION = crypto.randomUUID();
const TOPIC = crypto.randomUUID();
const SESSION_READS = `세션 ${SESSION.slice(0, 8)}, 배포 지기 열람`;
const SESSION_READ = `POST /v1/sessions/${SESSION}/audit-read`;
const SLACK_SWITCH = `/v1/workspaces/${WORKSPACE_ID}/audit-slack-text`;

function primary() {
  const signedIn = me();
  return { ...signedIn, user: { ...signedIn.user, primary_owner: true } };
}

const person = (user_id: string, name: string, extra = {}) => ({
  user_id,
  email: `${name.toLowerCase()}@example.com`,
  display_name: name,
  role: "member" as const,
  disabled_at: null,
  created_at: AT,
  ...extra,
});

const members = () =>
  json(
    200,
    memberPage({
      items: [
        person(USER_ID, "Owner", { role: "owner", primary_owner: true }),
        person(MATE, "Mate"),
      ],
      next_cursor: null,
    }),
  );

const targets = () =>
  json(200, {
    items: [
      {
        kind: "conversation",
        id: CONVERSATION,
        topic_id: TOPIC,
        conversation_kind: "dm",
        agent_id: AGENT_ID,
        last_activity_at: AT,
        hidden_at: null,
        turn_count: 1,
      },
      {
        kind: "session",
        id: SESSION,
        agent_id: AGENT_ID,
        last_activity_at: AT,
        hidden_at: null,
        status: "idle",
        share_scope: "private",
        frozen: true,
      },
    ],
    next_cursor: null,
  });

const sessionRead = () =>
  json(200, {
    session: { id: SESSION, title: "비밀 작업" },
    turns: {
      items: [
        {
          turn_id: "1",
          session_id: SESSION,
          created_at: AT,
          message: "지운 지시",
          message_hidden: false,
          source_deleted_at: AT,
          slack_permalink: null,
          answer: "에이전트의 답",
          tools: [{ name: "Bash", count: 2 }],
        },
      ],
      next_cursor: null,
    },
    title_hidden: false,
  });

const conversationRead = () =>
  json(200, {
    conversation: { id: CONVERSATION, kind: "dm", agent_id: AGENT_ID },
    items: [
      {
        turn: { id: "t1", started_at: AT },
        messages: [
          {
            id: "m1",
            source: "slack",
            body: null,
            body_state: "no_access",
            slack: null,
          },
          {
            id: "m2",
            source: "web",
            body: null,
            body_state: "unavailable",
            slack: null,
          },
          {
            id: "m3",
            source: "slack",
            body: null,
            body_state: "hidden",
            slack: null,
          },
        ],
        slack_only: null,
        answer: { body: "대화의 답", body_state: null },
        session_ids: [SESSION],
      },
    ],
    next_cursor: null,
  });

const routes = (who = primary()) => ({
  "GET /v1/auth/me": () => json(200, who),
  "GET /v1/members": members,
  "GET /v1/agents": () =>
    json(200, {
      items: [
        { ...agentServer().detail().agent, id: AGENT_ID, name: "배포 지기" },
      ],
      next_cursor: null,
    }),
  "GET /v1/workspace/audit-targets": targets,
  [SESSION_READ]: sessionRead,
  [`POST /v1/conversations/${CONVERSATION}/audit-read`]: conversationRead,
  [`POST ${SLACK_SWITCH}`]: () =>
    json(200, {
      audit_slack_text_hidden: true,
      receipt_id: crypto.randomUUID(),
    }),
});

/** The read responses carry only what the screen shows. */
const open = (who = primary()) =>
  renderAt("/audit-log/view", routes(who), "ko", "warn");

const reads = (calls: readonly Recorded[]) =>
  calls.filter((call) => call.path.endsWith("/audit-read"));

async function pickMate(user: Awaited<ReturnType<typeof setupUser>>) {
  await user.click(await screen.findByRole("link", { name: "대상 보기" }));
}

async function giveReason(user: Awaited<ReturnType<typeof setupUser>>) {
  const dialog = await screen.findByRole("dialog");
  const confirm = within(dialog).getByRole("button", { name: "열람" });
  const off = () => confirm.getAttribute("aria-disabled");
  expect(off()).toBe("true");
  await user.selectOptions(
    within(dialog).getByRole("combobox", { name: "종류" }),
    "security_incident",
  );
  const text = within(dialog).getByRole("textbox", { name: "사유" });
  const reference = within(dialog).getByRole("textbox", { name: "근거 번호" });
  await user.type(text, "유출");
  expect(off()).toBe("true");
  // Zero-width characters are no reference.
  await user.type(reference, "\u200b\u2060");
  expect(off()).toBe("true");
  await user.clear(reference);
  await user.type(reference, "SEC-1");
  await user.click(confirm);
}

/** An owner who is not the primary owner, told who is (null: no one). */
function anotherAdmin(workspace_primary_owner: object | null) {
  const who = me();
  return {
    ...who,
    principal: { ...who.principal, id: MATE },
    user: { ...who.user, id: MATE },
    workspace_primary_owner,
  } as never;
}

test("another owner is told who may read, and no one is listed", async () => {
  // Someone the first page of the member list would not hold.
  const { api } = open(
    anotherAdmin({ user_id: crypto.randomUUID(), display_name: "Far" }),
  );
  expect(
    await screen.findByText(/프라이머리 오너는 Far 님입니다/),
  ).toBeTruthy();
  expect(document.body.textContent).not.toContain("운영자 명령");
  expect(screen.queryByRole("link", { name: "대상 보기" })).toBeNull();
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.queryByRole("link", { name: "감사 보기" })).toBeNull();
  expect(api.calls.some((c) => c.path === "/v1/workspace/audit-targets")).toBe(
    false,
  );
});

test("with no primary owner, an owner is told how to name one", async () => {
  open(anotherAdmin(null));
  await screen.findByText("프라이머리 오너만 볼 수 있습니다.");
  await screen.findByText(/운영자 명령으로 프라이머리 오너를 정하세요/);
});

test("a read needs all three parts of the reason, sends them, and asks again after it ends", async () => {
  const { api } = open();
  const user = await setupUser();
  // Only the other person can be picked.
  await pickMate(user);
  // The list says which agent and what state, never a title or text.
  const list = await screen.findByRole("table", { name: "대상" });
  await waitFor(() =>
    expect(list.textContent).toContain(`세션 ${SESSION.slice(0, 8)}배포 지기`),
  );
  expect(list.textContent).toContain("얼림");
  expect(list.textContent).not.toContain("비밀 작업");
  await user.click(screen.getByRole("button", { name: SESSION_READS }));
  await giveReason(user);

  expect(await screen.findByText("에이전트의 답")).toBeTruthy();
  expect(screen.getByText(/감사 보기 중: 세션 · SEC-1 · 유출/)).toBeTruthy();
  expect(screen.getByText(/Bash 2번/)).toBeTruthy();
  expect(screen.getByText(/감사 보기에서만 보입니다/)).toBeTruthy();
  expect(reads(api.calls).map((call) => call.body)).toEqual([
    {
      justification_category: "security_incident",
      justification: "유출",
      justification_reference: "SEC-1",
      limit: 50,
    },
  ]);
  expect(JSON.stringify([localStorage, sessionStorage])).not.toContain("SEC-1");

  await user.click(screen.getByRole("button", { name: "열람 끝내기" }));
  expect(screen.queryByText("에이전트의 답")).toBeNull();
  await user.click(await screen.findByRole("button", { name: SESSION_READS }));
  const again = await screen.findByRole("dialog");
  expect(
    (
      within(again).getByRole("textbox", {
        name: "근거 번호",
      }) as HTMLInputElement
    ).value,
  ).toBe("");
  expect(reads(api.calls)).toHaveLength(1);
});

test("a hidden conversation is marked by its id and only read, and the others can be hidden from here", async () => {
  const kept = crypto.randomUUID();
  const row = (topic_id: string | null, hidden_at: string | null) => ({
    kind: "conversation",
    id: CONVERSATION,
    topic_id,
    conversation_kind: "dm",
    agent_id: AGENT_ID,
    last_activity_at: AT,
    hidden_at,
    turn_count: 1,
  });
  // The one the address asks for is on the second page.
  const { api } = renderAt(
    `/audit-log/view?person=${MATE}&ask=${TOPIC}`,
    {
      ...routes(),
      "GET /v1/workspace/audit-targets": (request) =>
        json(
          200,
          new URL(request.url).searchParams.has("cursor")
            ? { items: [row(TOPIC, AT)], next_cursor: null }
            : { items: [row(kept, null), row(null, null)], next_cursor: "2" },
        ),
    },
    "ko",
    "warn",
  );
  const user = await setupUser();
  await giveReason(user);
  expect(await screen.findByText("대화의 답")).toBeTruthy();
  expect(reads(api.calls).map((call) => call.body)).toMatchObject([
    { topic_id: TOPIC, justification_reference: "SEC-1" },
  ]);

  // Asked once: the list is what is left.
  await user.click(screen.getByRole("button", { name: "열람 끝내기" }));
  const list = await screen.findByRole("table", { name: "대상" });
  expect(screen.queryByRole("dialog") === null).toBe(true);
  expect(screen.getByText(/^Mate 님의 .*숨긴 대화입니다/)).toBeTruthy();
  const rows = within(list).getAllByRole("row").slice(1);
  expect(
    rows.map((one) => [
      one.textContent?.includes("숨김"),
      within(one).queryByRole("link")?.getAttribute("href") ?? null,
    ]),
  ).toEqual([
    [false, `/sessions/hidden/new?conversation=${kept}`],
    // Written in no topic, so nothing names it.
    [false, null],
    [true, null],
  ]);
  expect(rows[2]?.textContent).toContain(`개인 대화 ${TOPIC.slice(0, 8)}`);
});

test("the next page carries the same reason, and nothing writes to the session", async () => {
  let asked = 0;
  const first = async () => {
    const body = await sessionRead().json();
    asked += 1;
    body.turns.next_cursor = asked === 1 ? "next" : null;
    if (asked > 1) {
      body.turns.items[0].turn_id = "2";
      // As an api before the field answers.
      delete body.turns.items[0].tools;
    }
    return json(200, body);
  };
  const { api } = renderAt(
    "/audit-log/view",
    { ...routes(), [SESSION_READ]: first },
    "ko",
    "warn",
  );
  const user = await setupUser();
  await pickMate(user);
  await user.click(await screen.findByRole("button", { name: SESSION_READS }));
  await giveReason(user);
  await user.click(await screen.findByRole("button", { name: "더 보기" }));

  await waitFor(() => expect(reads(api.calls)).toHaveLength(2));
  expect(reads(api.calls)[1]?.body).toEqual({
    ...(reads(api.calls)[0]?.body as object),
    cursor: "next",
  });
  const read = screen.getByRole("region", { name: "감사 보기 중" });
  await waitFor(() =>
    expect(within(read).getAllByRole("article")).toHaveLength(2),
  );
  expect(
    within(read)
      .queryAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["열람 끝내기"]);
  expect(within(read).queryAllByRole("textbox")).toEqual([]);
});

test("an empty list and a refused read are said in words", async () => {
  const { api } = renderAt(
    "/audit-log/view",
    {
      ...routes(),
      [SESSION_READ]: () => apiError(403, "FORBIDDEN", "raw refusal"),
    },
    "ko",
    "warn",
  );
  const user = await setupUser();
  await pickMate(user);
  await user.click(await screen.findByRole("button", { name: SESSION_READS }));
  await giveReason(user);
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByText("raw refusal")).toBeNull();
  expect(reads(api.calls)).toHaveLength(1);
  cleanup();

  renderAt(
    "/audit-log/view",
    {
      ...routes(),
      "GET /v1/workspace/audit-targets": () =>
        json(200, { items: [], next_cursor: null }),
    },
    "ko",
    "warn",
  );
  await pickMate(user);
  expect(
    await screen.findByText("이 사람에게는 열람할 비공개 대화가 없습니다."),
  ).toBeTruthy();
});

test("a conversation says why text is missing and asks a reason for its session", async () => {
  const { api } = open();
  const user = await setupUser();
  await pickMate(user);
  await user.click(
    await screen.findByRole("button", { name: /^개인 대화, .+ 열람$/ }),
  );
  await giveReason(user);

  expect(await screen.findByText(/지금은 읽을 수 없습니다/)).toBeTruthy();
  expect(screen.getByText("남아 있던 글이 정리되었습니다")).toBeTruthy();
  expect(screen.getByText("설정으로 가려짐")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "세션 열람 1" }));
  expect(await screen.findByRole("dialog")).toBeTruthy();
  expect(reads(api.calls)).toHaveLength(1);
});

const AUTHORS = {
  ko: ["게스트", "다른 회사", "소속을 확인하지 못함"],
  en: ["Guest", "Another company", "Company could not be checked"],
  ja: ["ゲスト", "他社", "所属を確認できませんでした"],
} as const;
const badges = () =>
  [...document.querySelectorAll("article")].map((article) => [
    article.querySelector("[data-slot=badge]")?.textContent ?? null,
    article.textContent?.includes("쓴 글") ?? false,
  ]);

/** Opens the reading of the nth target, with all three parts of a reason. */
async function openTarget(row: number, spoken: "ko" | "en" | "ja") {
  const t = (key: Parameters<typeof translate>[1]) => translate(spoken, key);
  const user = await setupUser();
  await user.click(
    await screen.findByRole("link", { name: t("auditView.pick") }),
  );
  const read = await screen.findAllByText(t("auditView.read"), {
    selector: "button",
  });
  await user.click(read[row] as HTMLElement);
  const dialog = within(await screen.findByRole("dialog"));
  await user.selectOptions(dialog.getByRole("combobox"), "other");
  for (const name of [
    "auditView.reason.text",
    "auditView.reason.reference",
  ] as const) {
    await user.type(dialog.getByRole("textbox", { name: t(name) }), "SEC-1");
  }
  await user.click(dialog.getByRole("button", { name: t("auditView.read") }));
}

describe.each(["ko", "en", "ja"] as const)("in %s", (spoken) => {
  const kinds = ["guest", "external", "unconfirmed", "member", null];
  const marked = [...AUTHORS[spoken], null, null].map((name) => [name, true]);

  test("a conversation marks who of another company, or a guest, wrote each text", async () => {
    const said = (author_kind: string | null) => ({
      body: "쓴 글",
      body_state: null,
      slack: null,
      author_kind,
    });
    // One kept message each, then the same of ones whose record is gone.
    const items = [false, true].flatMap((gone) =>
      kinds.map((kind, index) => ({
        turn: { id: `${gone}${index}`, started_at: AT },
        messages: gone ? [] : [{ id: "m", source: "slack", ...said(kind) }],
        slack_only: gone ? said(kind) : null,
        answer: null,
        session_ids: [],
      })),
    );
    const read = () =>
      json(200, {
        conversation: { id: CONVERSATION, kind: "dm", agent_id: AGENT_ID },
        items,
        next_cursor: null,
      });
    renderAt(
      "/audit-log/view",
      {
        ...routes(),
        [`POST /v1/conversations/${CONVERSATION}/audit-read`]: read,
      },
      spoken,
      "warn",
    );
    await openTarget(0, spoken);
    await waitFor(() => expect(badges()).toEqual([...marked, ...marked]));
  });

  test("a session marks who sent each instruction", async () => {
    const read = () =>
      json(200, {
        session: { id: SESSION, title: null },
        turns: {
          items: kinds.map((author_kind, index) => ({
            turn_id: String(index),
            session_id: SESSION,
            created_at: AT,
            message: "쓴 글",
            message_hidden: false,
            source_deleted_at: null,
            slack_permalink: null,
            answer: null,
            author_kind,
          })),
          next_cursor: null,
        },
        title_hidden: false,
      });
    renderAt(
      "/audit-log/view",
      { ...routes(), [SESSION_READ]: read },
      spoken,
      "warn",
    );
    await openTarget(1, spoken);
    await waitFor(() => expect(badges()).toEqual(marked));
  });
});

test("hiding Slack originals is confirmed first", async () => {
  const { api } = open();
  const user = await setupUser();
  const toggle = await screen.findByRole("switch", {
    name: "열람할 때 Slack 원문 보이기",
  });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  await user.click(toggle);
  const posted = () => api.calls.filter((c) => c.path === SLACK_SWITCH);
  expect(posted()).toEqual([]);
  await user.click(
    within(await screen.findByRole("dialog")).getByRole("button", {
      name: "가리기",
    }),
  );
  await waitFor(() =>
    expect(posted().map((c) => c.body)).toEqual([
      { audit_slack_text_hidden: true },
    ]),
  );
});

test("a switch that could not be saved keeps its value and says why", async () => {
  renderAt(
    "/audit-log/view",
    {
      ...routes(),
      [`POST ${SLACK_SWITCH}`]: () => apiError(403, "FORBIDDEN", "no"),
    },
    "ko",
    "warn",
  );
  const user = await setupUser();
  const toggle = await screen.findByRole("switch", {
    name: "열람할 때 Slack 원문 보이기",
  });
  await user.click(toggle);
  await user.click(
    within(await screen.findByRole("dialog")).getByRole("button", {
      name: "가리기",
    }),
  );
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(toggle.getAttribute("aria-checked")).toBe("true");
});

test("a hidden instruction and title say they are hidden", async () => {
  const hidden = () =>
    json(200, {
      session: { id: SESSION, title: null },
      turns: {
        items: [
          {
            turn_id: "1",
            session_id: SESSION,
            created_at: AT,
            message: "",
            message_hidden: true,
            source_deleted_at: null,
            slack_permalink: null,
            answer: null,
            tools: [],
          },
        ],
        next_cursor: null,
      },
      title_hidden: true,
    });
  renderAt(
    "/audit-log/view",
    { ...routes(), [SESSION_READ]: hidden },
    "ko",
    "warn",
  );
  const user = await setupUser();
  await pickMate(user);
  await user.click(await screen.findByRole("button", { name: SESSION_READS }));
  await giveReason(user);
  expect(await screen.findAllByText("설정으로 가려짐")).toHaveLength(2);
  expect(screen.queryByText("제목 없음")).toBeNull();
});

test("a moved answer and a turn without one read differently, and an older api claims neither", async () => {
  const turn = (turn_id: string, extra: object) => ({
    turn_id,
    session_id: SESSION,
    created_at: AT,
    message: "지시",
    message_hidden: false,
    source_deleted_at: null,
    slack_permalink: null,
    answer: null,
    tools: [],
    ...extra,
  });
  const turns = () =>
    json(200, {
      session: { id: SESSION, title: "제목" },
      turns: {
        items: [
          turn("1", { answer_archived: true }),
          turn("2", { answer_archived: false }),
          turn("3", {}),
        ],
        next_cursor: null,
      },
      title_hidden: false,
    });
  renderAt(
    "/audit-log/view",
    { ...routes(), [SESSION_READ]: turns },
    "ko",
    "warn",
  );
  const user = await setupUser();
  await pickMate(user);
  await user.click(await screen.findByRole("button", { name: SESSION_READS }));
  await giveReason(user);

  const read = await screen.findByRole("region", { name: "감사 보기 중" });
  await waitFor(() =>
    expect(within(read).getAllByRole("article")).toHaveLength(3),
  );
  const [moved, none, old] = within(read)
    .getAllByRole("article")
    .map((article) => article.textContent);
  expect(moved).toContain("보관소로 옮겨져 여기서는 볼 수 없습니다.");
  expect(none).toContain("이 턴에서 쓴 답이 없습니다.");
  expect(old).not.toContain("에이전트 답");
  expect(within(read).getAllByText(/나간 답과 다를 수 있습니다/)).toHaveLength(
    1,
  );
});

test("a turn's tool calls are read when first unfolded, with the reason, and not again", async () => {
  const path = `POST /v1/sessions/${SESSION}/turns/1/audit-tool-calls`;
  const { api } = renderAt(
    "/audit-log/view",
    {
      ...routes(),
      [path]: () =>
        json(200, {
          calls: [
            {
              tool_call_id: "a",
              name: "Bash",
              input: { command: "ls" },
              result: { is_error: true, text: "no such file" },
            },
            ...(
              [
                "personal_connection",
                "connection_not_recorded",
                "may_hold_personal",
              ] as const
            ).map((reason) => ({
              tool_call_id: reason,
              name: `mcp__docs__${reason}`,
              input: { query: reason },
              result: null,
              result_withheld: {
                reason,
                is_error: false,
                at: "2026-12-24T05:00:00.000Z",
              },
            })),
          ],
          withheld: false,
          truncated: false,
        }),
    },
    "ko",
    "warn",
  );
  const user = await setupUser();
  await pickMate(user);
  await user.click(await screen.findByRole("button", { name: SESSION_READS }));
  await giveReason(user);

  const summary = await screen.findByText("도구 호출 내용 보기");
  const toolReads = () =>
    api.calls.filter((call) => call.path.endsWith("/audit-tool-calls"));
  expect(toolReads()).toHaveLength(0);
  await user.click(summary);
  expect(await screen.findByText("no such file")).toBeTruthy();
  expect(screen.getByText("결과 (오류)")).toBeTruthy();
  for (const why of [
    "개인 연결로 받은 결과라 보이지 않습니다.",
    "어느 연결로 받은 결과인지 기록이 없어 보이지 않습니다.",
    "개인 연결로 받은 자료가 들어 있을 수 있어 가렸습니다.",
  ]) {
    expect(screen.getByText(why)).toBeTruthy();
  }
  expect(screen.getAllByText(/^결과 · 2026/)).toHaveLength(3);
  await user.click(summary);
  await user.click(summary);
  expect(toolReads().map((call) => call.body)).toEqual([
    {
      justification_category: "security_incident",
      justification: "유출",
      justification_reference: "SEC-1",
    },
  ]);
});

test.each([
  ["whose old records were lost says so and offers no retry", "lost"],
  ["that could not be read for now offers a retry", "for now"],
] as const)("a turn %s", async (_, kind) => {
  const lost = "이 턴의 도구 호출이 들었을 수 있는 파일을 잃었습니다";
  renderAt(
    "/audit-log/view",
    {
      ...routes(),
      [`POST /v1/sessions/${SESSION}/turns/1/audit-tool-calls`]: () =>
        json(503, {
          error: {
            code: "BACKEND_UNAVAILABLE",
            message: "x",
            ...(kind === "lost"
              ? { details: { reason_code: "archived_events_lost" } }
              : {}),
          },
        }),
    },
    "ko",
    "warn",
  );
  const user = await setupUser();
  await pickMate(user);
  await user.click(await screen.findByRole("button", { name: SESSION_READS }));
  await giveReason(user);
  await user.click(await screen.findByText("도구 호출 내용 보기"));
  if (kind === "lost") {
    expect(await screen.findByText(new RegExp(lost))).toBeTruthy();
    expect(screen.queryByRole("button", { name: "다시 시도" })).toBeNull();
  } else {
    expect(
      await screen.findByRole("button", { name: "다시 시도" }),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain(lost);
  }
});
