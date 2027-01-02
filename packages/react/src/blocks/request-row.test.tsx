import { afterEach, describe, expect, jest, mock, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createApiClient } from "@werft-ai/client";
import {
  type PendingRequest,
  presentPendingRequest,
  THREAD_POST_REQUEST_TOOL,
} from "@werft-ai/contracts";
import { withQueryScope } from "@werft-ai/core";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import type { ReactNode } from "react";
import type { PermissionAllow } from "./request-row.tsx";

const { act, fireEvent, render } = await setupDom();
const { WerftProvider } = await import("../provider.tsx");
const { InboxRowAnswer } = await import("./inbox-request.tsx");
const { PermissionRow, QuestionRow, RequestCall } = await import(
  "./request-row.tsx"
);

type Permission = Extract<PendingRequest, { kind: "permission" }>;
type Question = Extract<PendingRequest, { kind: "question" }>;

afterEach(() => {
  jest.useRealTimers();
});

/** A request as the server lists it, its line made from its input. */
const asked = (
  tool: string,
  input: NonNullable<unknown>,
  more: Partial<Permission> = {},
): Permission => ({
  request_id: "req_1",
  turn_id: "1",
  attempt_id: "att_1",
  kind: "permission",
  tool,
  input,
  summary: presentPendingRequest(tool, input),
  created_at: "2026-10-21T00:59:00.000Z",
  expires_at: "2099-01-01T00:00:00.000Z",
  ...more,
});

const MERGE = "gh pr merge 214 --squash\ngit push origin --delete fix/retry";
const FETCH = asked("WebFetch", { url: "https://example.com" });

const show = (body: ReactNode, locale: "en" | "ko" | "ja" = "en") => {
  const client = withQueryScope(
    createApiClient({
      baseUrl: "https://console.test",
      fetch: (() => new Promise<Response>(() => {})) as unknown as typeof fetch,
    }),
    { actor: "user:u-1", workspace: "w-1" },
  );
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <WerftProvider client={client} locale={locale} renderLink={() => null}>
        {body}
      </WerftProvider>
    </QueryClientProvider>,
  );
};

const SHARED = {
  pending: false,
  blocked: false,
  readOnly: false,
  reason: undefined,
  error: undefined,
  expiredText: "lapsed",
};

const row = (request: Permission) => {
  const onAllow = mock((_: PermissionAllow) => {});
  const onDeny = mock((..._: unknown[]) => {});
  const view = show(
    <PermissionRow
      {...SHARED}
      request={request}
      onAllow={onAllow}
      onDeny={onDeny}
    />,
  );
  const title = view.container.querySelector(
    "[data-request-title]",
  ) as HTMLElement;
  /** The whole command, where it can be read. */
  const command = () => {
    const text = view.container.querySelector('[data-slot="command-text"]');
    return text === null || text.closest("[hidden]") ? null : text.textContent;
  };
  return { view, title, command, onAllow, onDeny };
};

describe("a request to run a command", () => {
  test.each(["Bash", "Monitor"])(
    "by %s is folded to the command, and opens to what the agent says it is for",
    (tool) => {
      // The two need not agree: what an allow runs is the command.
      const { view, title, command } = row(
        asked(tool, {
          command: "git push origin main",
          description: "Look at the open pull requests",
        }),
      );
      expect(title.getAttribute("aria-expanded")).toBe("false");
      expect(title.querySelector("code")?.textContent).toBe(
        "git push origin main",
      );
      expect(title.textContent).not.toContain("Look at");
      expect(command()).toBeNull();
      expect(view.getByText(/^Until /).closest("[hidden]")).not.toBeNull();
      fireEvent.click(title);
      expect(title.textContent).toBe("Look at the open pull requests");
      expect(command()).toBe("git push origin main");
      expect(view.getByText(/^Until /).closest("[hidden]")).toBeNull();
    },
  );

  test("of several lines is its first with a mark, still folded with both answers", () => {
    const { view, title, command } = row(asked("Bash", { command: MERGE }));
    expect(title.getAttribute("aria-expanded")).toBe("false");
    expect(title.querySelector("code")?.textContent).toBe(
      "gh pr merge 214 --squash …",
    );
    expect(view.getByRole("button", { name: /^Deny: / }).textContent).toBe(
      "Deny",
    );
    expect(view.getByRole("button", { name: /^Allow: / }).textContent).toBe(
      "Allow",
    );
    fireEvent.click(title);
    expect(command()).toBe(MERGE);
  });

  test("of the assistant's own to a connected tool stands open and does not fold", () => {
    const call = asked("mcp__notes__keep", { text: "Hello" });
    const agents = row(call);
    expect(agents.title.getAttribute("aria-expanded")).toBe("false");
    agents.view.unmount();
    const { view, title } = row({ ...call, read_whole: true });
    fireEvent.click(title);
    expect(view.getByText(/Hello/).closest("[hidden]")).toBeNull();
    expect(
      view.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Deny", "Allow"]);
  });

  test("spells out letters that cannot be seen", () => {
    const { title } = row(asked("Bash", { command: "echo a\u202eb" }));
    expect(title.textContent).toContain("echo a\\u{202e}b");
  });

  test("shows markup in either as the letters it is", () => {
    const markup = 'echo "<img src=x onerror=alert(1)>"';
    const { view, title, command } = row(
      asked("Bash", { command: markup, description: "<b>Safe</b>" }),
    );
    expect(title.querySelector("code")?.textContent).toBe(markup);
    fireEvent.click(title);
    expect(title.textContent).toBe("<b>Safe</b>");
    expect(command()).toBe(markup);
    expect(view.container.querySelector("img")).toBeNull();
  });
});

test.each([
  ["payments/", "payments/"],
  [".", "Top folder of the workspace"],
  [null, "Outside the workspace"],
])("a call made in %p says so once opened", (folder, words) => {
  const request = asked("Grep", { pattern: "retry" });
  const { view, title } = row({
    ...request,
    summary: { ...(request.summary as object), folder } as NonNullable<
      Permission["summary"]
    >,
  });
  fireEvent.click(title);
  expect(
    [...view.container.querySelectorAll("dt")].map((name) => [
      name.textContent,
      name.nextElementSibling?.textContent,
    ]),
  ).toContainEqual(["Folder", words]);
});

test("a request that names no folder has no such row", () => {
  const { view, title } = row(asked("Bash", { command: "ls" }));
  fireEvent.click(title);
  expect(view.queryByText("Folder")).toBeNull();
});

test("denies at one press, with nowhere to write why", () => {
  const { view, onDeny, onAllow } = row(asked("Bash", { command: "ls" }));
  expect(view.queryByRole("textbox")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: /^Deny: / }));
  expect(onDeny.mock.calls).toEqual([[]]);
  expect(onAllow).not.toHaveBeenCalled();
});

describe("an allow for the session", () => {
  const RULES = [{ tool_name: "Bash", rule_content: "git push:*" }];

  test("is behind the allow's arrow, and says what it stops asking about", () => {
    const { view, onAllow } = row(
      asked("Bash", { command: "git push" }, { session_allow: RULES }),
    );
    fireEvent.click(view.getByRole("button", { name: /^Allow: / }));
    expect(onAllow.mock.calls).toEqual([[{}]]);
    fireEvent.click(view.getByRole("button", { name: "Other ways to allow" }));
    fireEvent.click(
      view.getByText(
        "Always allow in this session: commands that start with git push",
      ),
    );
    expect(onAllow.mock.calls).toEqual([[{}], [{ remember: "session" }]]);
  });

  test("is not offered where the server sends no rules", () => {
    const { view } = row(asked("Bash", { command: "git push" }));
    expect(
      view.queryByRole("button", { name: "Other ways to allow" }),
    ).toBeNull();
  });
});

describe("a call its MCP server asks about", () => {
  const LASTS =
    "Always allowing applies to every agent that uses this account. It lasts 90 days, which is Google's rule.";
  const confirm = (
    more: Partial<NonNullable<Permission["confirm"]>> = {},
  ): NonNullable<Permission["confirm"]> => ({
    server: "google-drive",
    message: "Move <b>Sales</b> to the trash?",
    options: [
      { value: "ALLOW_ONCE", label: "Allow once", kind: "once" },
      { value: "ALLOW_FILE", label: "Always allow this file", kind: "lasting" },
      { value: "DENY", label: "Deny", kind: "refusal" },
    ],
    account: { owner: "workspace" },
    lasting_days: 90,
    lasting_answerable: true,
    ...more,
  });
  const trash = (more?: Partial<NonNullable<Permission["confirm"]>>) =>
    asked(
      "mcp__google-drive__trash_file",
      { file: "Sales" },
      { confirm: confirm(more) },
    );
  const menu = (view: ReturnType<typeof row>["view"]) => {
    fireEvent.click(view.getByRole("button", { name: "Other ways to allow" }));
    return view.getAllByRole("menuitem");
  };
  /** The letters shown by their codes. */
  const spelled = (part: Element | null) =>
    [...(part?.querySelectorAll('[data-slot="unseen-character"]') ?? [])].map(
      (one) => one.getAttribute("data-code"),
    );

  test("allows this once at one press, and as the server offers behind the arrow", () => {
    const { view, onAllow } = row(trash());
    fireEvent.click(view.getByRole("button", { name: /^Allow: / }));
    const items = menu(view);
    expect(items.map((item) => item.textContent)).toEqual([
      "Allow this once",
      `Always allow this file${LASTS}`,
    ]);
    fireEvent.click(items[1] as HTMLElement);
    expect(onAllow.mock.calls).toEqual([
      [{ choice: "ALLOW_ONCE" }],
      [{ choice: "ALLOW_FILE" }],
    ]);
  });

  test.each([
    ["workspace", "Only a workspace owner can always allow."],
    ["agent", "Only an agent manager or a workspace owner can always allow."],
    ["user", "Only the person this account belongs to can always allow."],
  ] as const)(
    "on the %s's account keeps the lasting option dim for who may not give it, and says who may",
    (owner, who) => {
      const { view, onAllow } = row(
        trash({ account: { owner }, lasting_answerable: false }),
      );
      const [once, lasting] = menu(view);
      expect(once?.getAttribute("aria-disabled")).toBeNull();
      expect(lasting?.getAttribute("aria-disabled")).toBe("true");
      expect(lasting?.textContent).toContain(who);
      fireEvent.click(lasting as HTMLElement);
      expect(onAllow).not.toHaveBeenCalled();
    },
  );

  test("opens to the server's own words, its account and what lasts", () => {
    const { view, title } = row(trash());
    fireEvent.click(title);
    const asks = view.container.querySelector('[data-slot="server-asks"]');
    expect(
      [...(asks?.querySelectorAll("p") ?? [])].map((p) => p.textContent),
    ).toEqual([
      "The MCP server google-drive asks you to confirm",
      "Move <b>Sales</b> to the trash?",
      LASTS,
    ]);
    expect(view.getByText("Workspace connection")).toBeTruthy();
  });

  test("of another server has every option behind the allow, as one that lasts", () => {
    const { view, onAllow } = row(
      trash({
        options: [
          { value: "yes", label: "Yes", kind: "lasting" },
          { value: "no", label: "No", kind: "lasting" },
        ],
        lasting_days: undefined,
      }),
    );
    fireEvent.click(view.getByRole("button", { name: /^Allow: / }));
    expect(onAllow).not.toHaveBeenCalled();
    const items = view.getAllByRole("menuitem");
    const lasts =
      "Werft cannot tell whether an option of this server is for one call only, so it treats each as always allowing. Always allowing applies to every agent that uses this account.";
    expect(items.map((item) => item.textContent)).toEqual([
      `Yes${lasts}`,
      `No${lasts}`,
    ]);
    fireEvent.click(items[0] as HTMLElement);
    expect(onAllow.mock.calls).toEqual([[{ choice: "yes" }]]);
  });

  test("spells out letters that cannot be seen, in the server's words and in each option", () => {
    const { view, title } = row(
      trash({
        message: "Move a\u202eb?",
        options: [
          { value: "a", label: "Once\u200b here", kind: "once" },
          { value: "b", label: "Once\u200b there", kind: "once" },
          { value: "c", label: "Always\u200b", kind: "lasting" },
        ],
      }),
    );
    fireEvent.click(view.getByRole("button", { name: /^Allow: / }));
    expect(view.getAllByRole("menuitem").map(spelled)).toEqual([
      ["\\u{200b}"],
      ["\\u{200b}"],
      ["\\u{200b}"],
    ]);
    fireEvent.click(title);
    expect(
      spelled(view.container.querySelector('[data-slot="server-asks"]')),
    ).toEqual(["\\u{202e}"]);
  });

  test("spells them out in an option the reader may not give, too", () => {
    const { view } = row(
      trash({
        options: [
          { value: "ALLOW_ONCE", label: "Allow once", kind: "once" },
          { value: "c", label: "Always\u200b", kind: "lasting" },
        ],
        lasting_answerable: false,
      }),
    );
    expect(spelled(menu(view)[1] ?? null)).toEqual(["\\u{200b}"]);
  });
});

test("a press in a request's first half second is dropped, a key's is not", () => {
  let now = 1_000;
  const clock = jest.spyOn(performance, "now").mockImplementation(() => now);
  try {
    const { view, onAllow } = row(asked("Bash", { command: "ls" }));
    const allow = view.getByRole("button", { name: /^Allow: / });
    now += 499;
    fireEvent.click(allow, { detail: 1 });
    expect(onAllow).not.toHaveBeenCalled();
    fireEvent.click(allow, { detail: 0 });
    expect(onAllow).toHaveBeenCalledTimes(1);
    now += 1;
    fireEvent.click(allow, { detail: 1 });
    expect(onAllow).toHaveBeenCalledTimes(2);
  } finally {
    clock.mockRestore();
  }
});

test.each([
  [9 * 60_000, "9 min left"],
  [11 * 60_000, null],
])("with %d ms to answer it, the folded line says %p", (left, words) => {
  const { view } = row(
    asked(
      "Bash",
      { command: "ls" },
      { expires_at: new Date(Date.now() + left).toISOString() },
    ),
  );
  expect(view.queryByText(/min left/)?.textContent ?? null).toBe(words);
});

test("who may not answer reads who may, and gets no answers", () => {
  const view = show(
    <PermissionRow
      {...SHARED}
      readOnly={true}
      reason="An owner can answer"
      request={asked("Bash", { command: "ls" })}
      onAllow={() => {}}
      onDeny={() => {}}
    />,
  );
  expect(view.getByText("An owner can answer")).toBeTruthy();
  expect(
    view.queryAllByRole("button").map((button) => button.textContent),
  ).toHaveLength(1);
  expect(view.container.querySelector('[data-mark="others"]')).not.toBeNull();
});

test("a question's options are its answers, one press each", async () => {
  const onSubmit = mock((_: unknown) => {});
  const request: Question = {
    request_id: "req_q",
    turn_id: "1",
    attempt_id: "att_1",
    kind: "question",
    created_at: "2026-10-21T00:59:00.000Z",
    expires_at: "2099-01-01T00:00:00.000Z",
    questions: [
      {
        question_id: "q1",
        prompt: "Which branch?",
        multi_select: false,
        allow_free_text: false,
        options: [
          { option_id: "dev", label: "dev" },
          { option_id: "main", label: "main" },
        ],
      },
    ],
  };
  const view = show(
    <QuestionRow
      {...SHARED}
      typed={false}
      request={request}
      onSubmit={onSubmit}
    />,
  );
  await act(async () => {
    fireEvent.click(view.getByRole("button", { name: "main" }));
  });
  expect(onSubmit.mock.calls).toMatchObject([
    [[{ question_id: "q1", selected_option_ids: ["main"] }]],
  ]);
});

describe("the end of a request's row in a list", () => {
  const answers = (request: Permission) =>
    show(
      <InboxRowAnswer
        sessionId="0192f0c4-3d1e-4c7a-9b2f-5e6d7c8a9b01"
        request={request}
        at={0}
      />,
    )
      .queryAllByRole("button")
      .map((button) => button.textContent);

  test.each([
    ["a command", asked("Bash", { command: MERGE })],
    [
      "what a file is changed to",
      asked("Write", { file_path: "a.ts", content: "x" }),
    ],
    ["a text that leaves", asked(THREAD_POST_REQUEST_TOOL, { text: "Hello" })],
    [
      "a call auto mode refused",
      asked(
        "WebFetch",
        { url: "https://example.com" },
        {
          classifier: { verdict: "blocked" } as unknown as NonNullable<
            Permission["classifier"]
          >,
        },
      ),
    ],
    ["a call its sentence tells in full", FETCH],
  ])("denies or allows %s", (_, request) => {
    expect(answers(request)).toEqual(["Deny", "Allow"]);
  });

  test("has nothing for what the assistant writes, answered where it is read", () => {
    expect(
      answers(
        asked("mcp__notes__keep", { text: "Hello" }, { read_whole: true }),
      ),
    ).toEqual([]);
  });

  test.each([
    [1, ["Deny", "Allow"]],
    [2, []],
  ])(
    "for a call its MCP server asks about with %d options for once has %p",
    (count, shown) => {
      const options = Array.from({ length: count }, (_, at) => ({
        value: `once-${at}`,
        label: `Once ${at}`,
        kind: "once" as const,
      }));
      expect(
        answers({
          ...FETCH,
          confirm: {
            server: "google-drive",
            message: "Go on?",
            options,
            account: { owner: "agent" },
          },
        }),
      ).toEqual(shown);
    },
  );

  test("has nothing for who may not answer", () => {
    expect(answers({ ...FETCH, answerable: false })).toEqual([]);
  });
});

describe("a call to a connected tool", () => {
  const facts = (locale: "en" | "ko" | "ja", more: Partial<Permission>) =>
    [
      ...show(
        <RequestCall
          request={asked("mcp__helpdesk__close", { ticket: "4821" }, more)}
        />,
        locale,
      ).container.querySelectorAll("dt, dd"),
    ].map(({ textContent }) => textContent);
  const CALL = ["ticket", "4821"];

  test.each([
    ["ko", "하는 일", "계정", "김 · 워크스페이스 연결", "도구"],
    ["en", "What it does", "Account", "김 · Workspace connection", "Tool"],
    ["ja", "すること", "アカウント", "김 · ワークスペースの接続", "ツール"],
  ] as const)(
    "%s: says what it does and whose connection its server knows it by",
    (locale, does, account, whose, tool) => {
      expect(
        facts(locale, {
          connected_tool: {
            does: "Closes it.",
            account: { owner: "workspace", name: "김" },
          },
        }),
      ).toEqual([
        does,
        "Closes it.",
        ...CALL,
        account,
        whose,
        tool,
        "mcp__helpdesk__close",
      ]);
    },
  );

  test("says only what is known of it", () => {
    const told = ["도구", "mcp__helpdesk__close"];
    expect(
      facts("ko", {
        connected_tool: { does: null, account: { owner: "agent", name: null } },
      }),
    ).toEqual([...CALL, "계정", "에이전트 연결", ...told]);
    expect(facts("ko", {})).toEqual([...CALL, ...told]);
  });
});

describe("why auto mode refused a call", () => {
  const ENGINE = "The engine's notice.\n\nLatest: Deletes files";
  const note = (
    locale: "en" | "ko" | "ja",
    more: Partial<Permission>,
    over = false,
  ) =>
    show(
      <RequestCall
        over={over}
        request={asked(
          "Bash",
          { command: "ls" },
          { classifier: { verdict: "blocked", reason: ENGINE }, ...more },
        )}
      />,
      locale,
    ).container.querySelector('[data-slot="classifier-note"]')?.textContent;

  test.each([
    ["ko", "in_a_row", 3, "3번 이어서 막혔습니다."],
    ["ko", "in_all", 20, "모두 20번 막혔습니다."],
    ["en", "in_a_row", 4, "4 calls were blocked in a row."],
    ["en", "in_all", 20, "20 calls were blocked in all."],
    ["ja", "in_a_row", 3, "3回続けてブロックされました。"],
    ["ja", "in_all", 20, "合計20回ブロックされました。"],
  ] as const)(
    "%s: how many were blocked (%s, %d) is said in the reader's language; without a count the engine's words are whole",
    (locale, kind, count, said) => {
      const known = note(locale, {
        classifier_limit: { kind, count, reason: "Deletes files" },
      });
      expect(known).toContain(said);
      expect(known).toContain("Deletes files");
      expect(known).not.toContain("The engine's notice");
      expect(note(locale, {})).toContain(ENGINE);
      expect(note(locale, {})).not.toContain(said);
    },
  );

  test("what an allow does is said only while one can be given", () => {
    const once =
      "허용하면 에이전트가 같은 호출을 한 번 다시 실행할 수 있습니다.";
    expect(note("ko", {})).toContain(once);
    expect(note("ko", {}, true)).not.toContain(once);
  });
});
